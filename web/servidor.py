"""
servidor.py: sirve la web del brazo 24G6 y mantiene la conexión con la cámara DroidCam del celular.

Por qué hace falta:
  * DroidCam no envía cabeceras CORS. Si la web abre su vídeo directamente
    (http://IP:4747/video), Chrome no deja leer los píxeles y la visión no funciona.
  * DroidCam admite UNA sola conexión. Este servidor abre esa única conexión, la reparte a la
    página y, si el Wi-Fi se corta o el celular bloquea la pantalla, vuelve a conectar solo.

Uso (solo Python 3, sin instalar nada):
    python servidor.py            -> abre http://localhost:8000
    python servidor.py 8080       -> otro puerto
    python servidor.py --no-browser

Rutas de la cámara (solo direcciones de red local: 192.168.x.x, 10.x.x.x, 172.16-31.x.x):
    /cam/frame.jpg?ip=IP&port=PUERTO&after=N   último fotograma (espera hasta 2 s a uno más nuevo que N)
    /cam/status?ip=IP&port=PUERTO              estado en JSON
    /cam/release                               suelta la cámara para que la use otro programa
    /droidcam/IP/PUERTO/video                  vídeo MJPEG continuo (compatibilidad)

Rutas del asistente de IA (ver ia_backend.py; la clave de API nunca sale de este PC):
    GET  /api/ia/config    proveedor, modelo y si hay clave (sin mostrarla)
    POST /api/ia/config    guarda proveedor, modelo, URL y clave
    GET  /api/ia/models    modelos disponibles con esa clave
    POST /api/ia/chat      conversación + herramientas -> texto y herramientas a ejecutar en la web

El servidor solo escucha en este PC (127.0.0.1).
"""

import concurrent.futures
import http.server
import ipaddress
import json
import os
import socket
import sys
import threading
import time
import urllib.request
from urllib.parse import parse_qs, quote, urlparse

import ia_backend
import salud_backend

WEB_DIR = os.path.dirname(os.path.abspath(__file__))
IDLE_RELEASE_S = 15      # sin nadie mirando durante este tiempo -> se suelta la cámara
READ_TIMEOUT_S = 5       # sin datos durante este tiempo -> conexión colgada, se reconecta
MAX_BUFFER = 4 * 1024 * 1024


def log(msg):
    sys.stderr.write(time.strftime("[%H:%M:%S] ") + "[cámara] " + msg + "\n")


def parse_target(ip, port):
    """Valida la IP y el puerto del celular. Lanza ValueError con un motivo legible."""
    try:
        addr = ipaddress.ip_address((ip or "").strip())
    except ValueError:
        raise ValueError("la IP no es válida")
    if addr.version != 4 or not addr.is_private or addr.is_loopback:
        raise ValueError("solo se aceptan IP de la red local (por ejemplo 192.168.x.x)")
    try:
        port = int(port)
    except (TypeError, ValueError):
        raise ValueError("el puerto no es un número")
    if not 1 <= port <= 65535:
        raise ValueError("puerto fuera de rango")
    return str(addr), port


class CamHub:
    """Una sola conexión con DroidCam, compartida por todas las peticiones de la página."""

    def __init__(self, ip, port):
        self.ip, self.port = ip, port
        self.cond = threading.Condition()
        self.frame = None
        self.seq = 0
        self.frame_time = 0.0
        self.connected = False
        self.error = ""
        self.fps = 0.0
        self.reconnects = 0
        self.last_client = time.time()
        self.stopped = False
        self.thread = threading.Thread(target=self._run, name=f"cam-{ip}", daemon=True)
        self.thread.start()

    @property
    def url(self):
        return f"http://{self.ip}:{self.port}/video"

    def touch(self):
        self.last_client = time.time()

    def stop(self):
        self.stopped = True
        with self.cond:
            self.cond.notify_all()

    def status(self):
        age = (time.time() - self.frame_time) * 1000 if self.frame_time else None
        return {
            "target": f"{self.ip}:{self.port}",
            "connected": self.connected,
            "fps": round(self.fps, 1),
            "seq": self.seq,
            "lastFrameAgeMs": None if age is None else int(age),
            "reconnects": self.reconnects,
            "error": self.error,
        }

    def wait_frame(self, after, timeout):
        """Devuelve (seq, jpeg) más nuevo que `after`, o (seq, None) si no llegó a tiempo."""
        self.touch()
        deadline = time.time() + timeout
        with self.cond:
            while self.seq <= after and not self.stopped:
                left = deadline - time.time()
                if left <= 0:
                    break
                self.cond.wait(left)
            if self.seq > after and self.frame is not None:
                return self.seq, self.frame
            return self.seq, None

    def _run(self):
        backoff = 1.0
        while not self.stopped:
            if time.time() - self.last_client > IDLE_RELEASE_S:
                log(f"nadie está mirando: se suelta {self.ip}:{self.port}")
                break
            try:
                self._stream_once()
                backoff = 1.0
            except Exception as exc:  # Wi-Fi caído, app cerrada, otro programa usando la cámara...
                if self.stopped:
                    break
                was = self.connected
                self.connected = False
                self.error = self._explain(exc)
                if was:
                    log(f"se perdió la conexión: {self.error}")
                self.reconnects += 1
                time.sleep(backoff)
                backoff = min(backoff * 1.6, 5.0)
        self.connected = False
        self.stopped = True
        with self.cond:
            self.cond.notify_all()

    @staticmethod
    def _explain(exc):
        text = str(getattr(exc, "reason", "") or exc)
        low = text.lower()
        if "timed out" in low or "timeout" in low:
            return ("el celular no responde: abre DroidCam, deja la pantalla encendida y revisa que esté en la misma Wi-Fi. "
                    "Si ya lo está y sigue sin responder, esa Wi-Fi bloquea la conexión entre aparatos (pasa en redes de "
                    "universidades o empresas): conecta el PC al punto de acceso del celular y usa la IP que muestre DroidCam")
        if "refused" in low or "10061" in low:
            return "el celular rechaza la conexión: abre la app DroidCam"
        if "unreachable" in low or "10065" in low or "10051" in low:
            return "no se llega al celular: revisa la IP y que estén en la misma red"
        if "busy" in low or "503" in low or "409" in low:
            return "DroidCam está ocupada por otro programa (cierra DroidCam Client u OBS)"
        return text[:160] or exc.__class__.__name__

    def _stream_once(self):
        req = urllib.request.Request(self.url, headers={"User-Agent": "brazo24g6"})
        with urllib.request.urlopen(req, timeout=READ_TIMEOUT_S) as up:
            ctype = up.headers.get("Content-Type", "")
            if "multipart" not in ctype and "jpeg" not in ctype:
                raise IOError(f"respuesta inesperada de DroidCam ({ctype or 'sin tipo'}); quizá está ocupada")
            log(f"conectada a {self.ip}:{self.port}")
            self.error = ""
            buf = bytearray()
            window_start, window_frames = time.time(), 0
            while not self.stopped:
                if time.time() - self.last_client > IDLE_RELEASE_S:
                    self.stopped = True
                    log(f"nadie está mirando: se suelta {self.ip}:{self.port}")
                    return
                chunk = up.read1(64 * 1024)
                if not chunk:
                    raise IOError("DroidCam cerró la conexión")
                buf += chunk
                # Extraer todos los JPEG completos (SOI FFD8 ... EOI FFD9).
                while True:
                    start = buf.find(b"\xff\xd8")
                    if start < 0:
                        del buf[:-1]
                        break
                    end = buf.find(b"\xff\xd9", start + 2)
                    if end < 0:
                        if start:
                            del buf[:start]
                        break
                    jpeg = bytes(buf[start:end + 2])
                    del buf[:end + 2]
                    with self.cond:
                        self.frame = jpeg
                        self.seq += 1
                        self.frame_time = time.time()
                        self.connected = True
                        self.cond.notify_all()
                    window_frames += 1
                if len(buf) > MAX_BUFFER:
                    buf.clear()
                now = time.time()
                if now - window_start >= 1.0:
                    self.fps = window_frames / (now - window_start)
                    window_start, window_frames = now, 0


# ---------------------------------------------------------------- buscar el celular en la red
# El router da al celular una IP que puede cambiar (al reiniciar el Wi-Fi o el celular). Si la IP
# guardada deja de responder, la web pide buscar DroidCam en la red local del PC.
def local_networks():
    ips = set()
    try:  # IP con la que el PC sale a la red (no envía nada: UDP sin datos)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.168.0.1", 9))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    nets = []
    for ip in ips:
        a = ipaddress.ip_address(ip)
        if a.is_private and not a.is_loopback and not ip.startswith("169.254."):
            net = ipaddress.ip_network(f"{ip}/24", strict=False)
            if net not in nets:
                nets.append(net)
    return nets, ips


def _probe(ip, port):
    try:
        with socket.create_connection((ip, port), timeout=0.4):
            pass
    except OSError:
        return None
    verified = False
    try:  # DroidCam responde en / con una página que lleva su nombre
        with urllib.request.urlopen(f"http://{ip}:{port}/", timeout=1.5) as r:
            verified = b"droidcam" in r.read(4096).lower() or "droidcam" in (r.headers.get("Server") or "").lower()
    except Exception:
        pass
    return {"ip": ip, "verificado": verified}


def find_droidcam(port=4747, prefer=None):
    nets, mine = local_networks()
    # En redes grandes (por ejemplo 255.255.128.0) el celular puede estar en otra "/24" que el PC:
    # se revisa también la /24 de la IP de antes si es de la misma red (mismos dos primeros números).
    if prefer:
        try:
            pa = ipaddress.ip_address(prefer)
            if pa.is_private and any(str(m).split(".")[:2] == prefer.split(".")[:2] for m in mine):
                n24 = ipaddress.ip_network(f"{prefer}/24", strict=False)
                if n24 not in nets:
                    nets.append(n24)
        except ValueError:
            pass
    hosts = []
    for net in nets:
        hosts += [str(h) for h in net.hosts() if str(h) not in mine]
    if prefer in hosts:  # primero la IP de antes
        hosts.remove(prefer)
        hosts.insert(0, prefer)
    # DroidCam acepta una sola conexión: la cámara que ya se está mirando no respondería a la
    # búsqueda, así que se da por encontrada si su conexión está recibiendo imágenes.
    with HUB_LOCK:
        live = [h.ip for (h_ip, h_port), h in HUBS.items() if h_port == port and h.connected and not h.stopped]
    found = [{"ip": ip, "verificado": True} for ip in live]
    hosts = [h for h in hosts if h not in live]
    with concurrent.futures.ThreadPoolExecutor(max_workers=64) as ex:
        for res in ex.map(lambda h: _probe(h, port), hosts):
            if res:
                found.append(res)
    found.sort(key=lambda r: (not r["verificado"], r["ip"] != prefer))
    return {"encontrados": found, "redes": [str(n) for n in nets]}


HUB_LOCK = threading.Lock()
# Una conexión por cámara. Antes había una sola para todo el servidor: si dos pestañas (o una IP
# vieja guardada) pedían cámaras distintas, cada petición cortaba la conexión de la otra antes de
# que llegara la primera imagen y la cámara nunca se veía ("conectada a ..." cada 1,5 s).
# Cada conexión se suelta sola cuando nadie la mira durante IDLE_RELEASE_S.
HUBS = {}


def get_hub(ip, port, create=True):
    """Conexión con la cámara pedida (se crea si no existe y create=True)."""
    with HUB_LOCK:
        for key in [k for k, h in HUBS.items() if h.stopped]:
            del HUBS[key]
        hub = HUBS.get((ip, port))
        if hub or not create:
            return hub
        hub = HUBS[(ip, port)] = CamHub(ip, port)
        return hub


def release_hub(ip=None, port=None):
    """Suelta una cámara concreta, o todas si no se indica cuál."""
    with HUB_LOCK:
        for key, hub in list(HUBS.items()):
            if ip is None or key == (ip, port):
                log(f"cámara {hub.ip}:{hub.port} liberada desde la web")
                hub.stop()
                del HUBS[key]


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        try:
            if path == "/cam/frame.jpg":
                return self.cam_frame()
            if path == "/cam/status":
                return self.cam_status()
            if path == "/cam/release":
                release_hub()
                return self.send_json({"released": True})
            if path == "/cam/buscar":
                if not self.is_local_request():
                    return self.send_json({"error": "Solo desde la web de este PC."}, 403)
                q = parse_qs(urlparse(self.path).query)
                try:
                    port = int(q.get("port", ["4747"])[0])
                except ValueError:
                    port = 4747
                prefer = q.get("antes", [""])[0] or None
                res = find_droidcam(port, prefer)
                scan_msg = (f"búsqueda de DroidCam en {', '.join(res['redes']) or 'ninguna red'}: "
                            f"{', '.join(r['ip'] for r in res['encontrados']) or 'no encontrada'}")
                if res["encontrados"] or getattr(Handler, "_last_scan_msg", None) != scan_msg:
                    Handler._last_scan_msg = scan_msg
                    log(scan_msg)
                return self.send_json(res)
            if path.startswith("/droidcam/"):
                return self.cam_mjpeg()
            if path.startswith("/api/ia/"):
                return self.ia_route(path, None)
            if path.startswith("/api/salud/"):
                return self.salud_route(path, None)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        # navigator.sendBeacon('/cam/release') al cerrar la página
        if path == "/cam/release":
            release_hub()
            return self.send_json({"released": True})
        if path.startswith("/api/ia/") or path.startswith("/api/salud/"):
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n > 6_000_000:
                    return self.send_json({"error": "Petición demasiado grande."}, 413)
                body = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
            except ValueError:
                return self.send_json({"error": "JSON inválido."}, 400)
            if path.startswith("/api/salud/"):
                return self.salud_route(path, body)
            return self.ia_route(path, body)
        self.send_error(405)

    # Solo la propia web (servida desde este PC) puede usar el asistente: se rechazan otras páginas
    # (Origin distinto) y nombres de host ajenos (ataques de "DNS rebinding").
    def is_local_request(self):
        host = (self.headers.get("Host") or "").split(":")[0].lower()
        if host not in ("localhost", "127.0.0.1", "[::1]"):
            return False
        origin = self.headers.get("Origin")
        if origin:
            o = urlparse(origin)
            if (o.hostname or "").lower() not in ("localhost", "127.0.0.1", "::1"):
                return False
        return True

    def ia_route(self, path, body):
        if not self.is_local_request():
            return self.send_json({"error": "Solo disponible desde la web del brazo en este PC."}, 403)
        try:
            if path == "/api/ia/config" and body is None:
                return self.send_json(ia_backend.public_config())
            if path == "/api/ia/config":
                return self.send_json(ia_backend.save_config(body))
            if path == "/api/ia/models" and body is None:
                return self.send_json({"models": ia_backend.list_models()})
            if path == "/api/ia/chat" and body is not None:
                return self.send_json(ia_backend.chat(body))
            if path == "/api/ia/analizar" and body is not None:
                return self.send_json(ia_backend.analyze(body))
        except ia_backend.IAError as exc:
            return self.send_json({"error": str(exc)}, 502)
        except Exception as exc:  # error inesperado: se informa en la web en lugar de colgar la petición
            log(f"IA: {exc!r}")
            return self.send_json({"error": f"Error interno del asistente: {exc}"}, 500)
        return self.send_json({"error": "Ruta no encontrada."}, 404)

    # Registro de esfuerzo de los servos (base de datos en registros/eventos.jsonl).
    def salud_route(self, path, body):
        if not self.is_local_request():
            return self.send_json({"error": "Solo disponible desde la web del brazo en este PC."}, 403)
        try:
            if path == "/api/salud/eventos" and body is None:
                return self.send_json({"eventos": salud_backend.load_events()[-5000:]})
            if path == "/api/salud/eventos":
                return self.send_json(salud_backend.add_events(body.get("eventos")))
            if path == "/api/salud/informe" and body is None:
                return self.send_json({"md": salud_backend.report_text(), "archivo": str(salud_backend.REPORT)})
            if path == "/api/salud/ajuste" and body is None:
                return self.send_json({"ajuste": salud_backend.load_ajuste()})
            if path == "/api/salud/ajuste":
                return self.send_json(salud_backend.save_ajuste(body))
            if path == "/api/salud/log" and body is not None:
                return self.send_json(salud_backend.append_log(body.get("lineas")))
            if path == "/api/salud/vista" and body is not None:
                return self.send_json(salud_backend.save_vista(body))
            if path == "/api/salud/borrar" and body is not None:
                return self.send_json(salud_backend.clear_events())
        except salud_backend.SaludError as exc:
            return self.send_json({"error": str(exc)}, 400)
        except Exception as exc:
            log(f"Salud: {exc!r}")
            return self.send_json({"error": f"Error interno: {exc}"}, 500)
        return self.send_json({"error": "Ruta no encontrada."}, 404)

    # ---- utilidades
    def query_target(self):
        q = parse_qs(urlparse(self.path).query)
        return parse_target(q.get("ip", [""])[0], q.get("port", ["4747"])[0]), q

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def bad_target(self, exc):
        self.send_json({"connected": False, "error": f"Dirección de cámara inválida: {exc}"}, 400)

    # ---- rutas
    def cam_status(self):
        try:
            (ip, port), _ = self.query_target()
        except ValueError as exc:
            return self.bad_target(exc)
        hub = get_hub(ip, port, create=False)
        if not hub:
            return self.send_json({"target": f"{ip}:{port}", "connected": False, "fps": 0,
                                   "seq": 0, "lastFrameAgeMs": None, "reconnects": 0, "error": ""})
        return self.send_json(hub.status())

    def cam_frame(self):
        try:
            (ip, port), q = self.query_target()
            after = int(q.get("after", ["0"])[0] or 0)
        except ValueError as exc:
            return self.bad_target(exc)
        hub = get_hub(ip, port)
        if after > hub.seq:
            after = 0  # la página viene de una conexión anterior: que reciba ya el primer fotograma
        seq, jpeg = hub.wait_frame(after, timeout=2.0)
        st = hub.status()
        if jpeg is None:
            # Sin fotograma nuevo: 204 con el estado en las cabeceras para que la página lo muestre.
            self.send_response(204)
            self.send_header("X-Cam-Seq", str(seq))
            self.send_header("X-Cam-Connected", "1" if st["connected"] else "0")
            self.send_header("X-Cam-Error", quote(st["error"]))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(jpeg)))
        self.send_header("X-Cam-Seq", str(seq))
        self.send_header("X-Cam-Fps", str(st["fps"]))
        self.send_header("X-Cam-Connected", "1")
        self.end_headers()
        self.wfile.write(jpeg)

    # /droidcam/<ip>/<puerto>/video : vídeo continuo servido desde el mismo hub.
    def cam_mjpeg(self):
        parts = urlparse(self.path).path.strip("/").split("/")
        try:
            if len(parts) != 4 or parts[3] not in ("video", "mjpegfeed"):
                raise ValueError("ruta no permitida")
            ip, port = parse_target(parts[1], parts[2])
        except ValueError as exc:
            return self.bad_target(exc)
        hub = get_hub(ip, port)
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Connection", "close")
        self.end_headers()
        seq = 0
        while not hub.stopped:
            seq, jpeg = hub.wait_frame(seq, timeout=2.0)
            if jpeg is None:
                continue
            self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                             + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n")

    def log_message(self, fmt, *args):
        msg = fmt % args
        if msg.startswith("code 5"):
            log(msg)


def main():
    nums = [a for a in sys.argv[1:] if a.isdigit()]
    port = int(nums[0]) if nums else 8000
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    url = f"http://localhost:{port}/"
    print(f"Brazo 24G6: abre {url} en Chrome o Edge (Ctrl+C para cerrar).")
    if "--no-browser" not in sys.argv:
        try:
            import webbrowser
            webbrowser.open(url)
        except Exception:
            pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
