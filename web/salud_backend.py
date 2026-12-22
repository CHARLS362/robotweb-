"""salud_backend.py: registro de esfuerzo y fallos de los servos del brazo 24G6.

La web (el cerebro) detecta los eventos y los envía aquí. Este módulo:
  - los guarda, uno por línea, en registros/eventos.jsonl (la base de datos);
  - regenera registros/RETROALIMENTACION.md con el resumen: qué servo sufre, en qué ángulos,
    caídas de voltaje, reinicios y recomendaciones;
  - devuelve los eventos para que la web reconstruya su mapa de riesgo al abrirse.
"""

import json
import threading
import time
from collections import Counter, defaultdict
from pathlib import Path

DIR = Path(__file__).resolve().parent / "registros"
EVENTS = DIR / "eventos.jsonl"
REPORT = DIR / "RETROALIMENTACION.md"
MAX_EVENTS = 20000            # al pasar de aquí se conservan los más recientes
_lock = threading.Lock()

SERVOS = ["A Base", "B Hombro", "C Codo", "D Muñeca", "E Giro pinza", "F Pinza"]
TIPOS = {
    "reinicio": "El Nano se reinició (caída de voltaje)",
    "voltaje": "Caída de voltaje durante un movimiento",
    "carga": "Postura con mucha carga en un servo",
    "calor": "Servo sostenido con carga mucho tiempo",
    "freno": "Movimiento frenado por protección",
    "limite": "Orden fuera del recorrido del servo",
    "posicion": "La pieza quedó lejos de donde se ordenó",
    "conexion": "Se perdió la conexión",
    "calibracion": "Calibración de velocidad y fuerza",
    "tope": "Un motor llegó a su tope",
    "sin_respuesta": "El brazo no confirmó un movimiento",
    "sesion": "Resumen de uso de una sesión",
    "ajuste": "Autoajuste de velocidad de un motor",
    "diagnostico": "Diagnóstico de un motor que no responde",
    "vista": "Lo que vio la cámara",
}
AJUSTE = DIR / "autoajuste.json"   # lo que el brazo aprendió solo (velocidad segura de cada motor)
CAMPOS = ("t", "tipo", "servo", "angulos", "destino", "valor", "detalle", "vmin", "datos")
LOGS = DIR / "logs"                # registro completo de la web, un archivo por día
LOG_DAYS = 30                      # días de registro que se conservan


class SaludError(Exception):
    pass


def _clean(ev):
    if not isinstance(ev, dict):
        raise SaludError("Evento inválido.")
    tipo = str(ev.get("tipo", ""))
    if tipo not in TIPOS:
        raise SaludError(f"Tipo de evento desconocido: {tipo!r}")
    out = {"t": float(ev.get("t") or time.time()), "tipo": tipo}
    if ev.get("servo") is not None:
        s = int(ev["servo"])
        if not 0 <= s <= 5:
            raise SaludError("Servo fuera de rango.")
        out["servo"] = s
    for k in ("angulos", "destino"):
        ang = ev.get(k)
        if isinstance(ang, list) and len(ang) == 6:
            out[k] = [round(float(a), 1) for a in ang]
    datos = ev.get("datos")
    if isinstance(datos, dict):
        clean = {}
        for k, v in list(datos.items())[:60]:
            if isinstance(v, (int, float)) and v == v and abs(v) < 1e9:
                clean[str(k)[:40]] = round(float(v), 2)
        if clean:
            out["datos"] = clean
    for k in ("valor", "vmin"):
        if ev.get(k) is not None:
            v = float(ev[k])
            if v == v and abs(v) < 1e9:      # descarta NaN e infinitos
                out[k] = round(v, 2)
    if ev.get("detalle"):
        out["detalle"] = str(ev["detalle"])[:300]
    return out


def load_events():
    if not EVENTS.exists():
        return []
    out = []
    with EVENTS.open(encoding="utf-8") as f:
        for line in f:
            try:
                out.append(json.loads(line))
            except ValueError:
                continue
    return out


def add_events(batch):
    if not isinstance(batch, list) or len(batch) > 500:
        raise SaludError("Se espera una lista de hasta 500 eventos.")
    evs = [_clean(e) for e in batch]
    with _lock:
        DIR.mkdir(exist_ok=True)
        # La web reenvía un lote si la respuesta falla: un evento idéntico a uno ya guardado
        # (mismo instante, tipo, motor y detalle) no se vuelve a escribir.
        known = {_ev_key(e) for e in load_events()[-3000:]}
        nuevos = []
        for e in evs:
            k = _ev_key(e)
            if k not in known:
                known.add(k)
                nuevos.append(e)
        with EVENTS.open("a", encoding="utf-8") as f:
            for e in nuevos:
                f.write(json.dumps(e, ensure_ascii=False) + "\n")
        all_ev = load_events()
        if len(all_ev) > MAX_EVENTS:
            all_ev = all_ev[-MAX_EVENTS:]
            EVENTS.write_text("".join(json.dumps(e, ensure_ascii=False) + "\n" for e in all_ev), encoding="utf-8")
    # El informe es secundario: si falla, los eventos ya quedaron guardados y la web no debe reenviarlos.
    try:
        with _lock:
            write_report(all_ev)
    except Exception as exc:  # noqa: BLE001
        print(f"[salud] no se pudo rehacer el informe: {exc!r}")
    return {"guardados": len(nuevos), "repetidos": len(evs) - len(nuevos), "total": len(all_ev)}


def _ev_key(e):
    return (round(float(e.get("t", 0)), 3), e.get("tipo"), e.get("servo"), e.get("detalle"))


def clear_events():
    with _lock:
        if EVENTS.exists():
            stamp = time.strftime("%Y%m%d-%H%M%S")
            EVENTS.rename(DIR / f"eventos-{stamp}.jsonl")   # se archiva, no se borra
        write_report([])
    return {"ok": True}


def append_log(lines):
    """Guarda las líneas del registro de la web en registros/logs/AAAA-MM-DD.log."""
    if not isinstance(lines, list):
        raise SaludError("Se esperaba una lista de líneas.")
    lines = lines[:2000]
    with _lock:
        LOGS.mkdir(parents=True, exist_ok=True)
        byday = defaultdict(list)
        for ln in lines:
            if not isinstance(ln, dict):
                continue
            t = float(ln.get("t") or time.time())
            kind = str(ln.get("tipo") or "info")[:8]
            msg = str(ln.get("msg") or "").replace("\n", " ")[:500]
            byday[time.strftime("%Y-%m-%d", time.localtime(t))].append(
                f"{time.strftime('%H:%M:%S', time.localtime(t))} [{kind}] {msg}\n")
        for day, rows in byday.items():
            with open(LOGS / f"{day}.log", "a", encoding="utf-8") as f:
                f.writelines(rows)
        # se borran los días viejos
        files = sorted(LOGS.glob("*.log"))
        for old in files[:-LOG_DAYS]:
            old.unlink(missing_ok=True)
    return {"guardadas": sum(len(r) for r in byday.values())}


VISTAS = DIR / "vistas"            # fotos de la cámara guardadas cuando pasa algo
MAX_VISTAS = 300


def save_vista(data):
    """Guarda una foto JPEG (base64) de la cámara con una nota; conserva las MAX_VISTAS más recientes."""
    import base64
    import re
    img = str((data or {}).get("image") or "")
    if img.startswith("data:"):
        img = img.split(",", 1)[-1]
    if not img or len(img) > 3_000_000:
        raise SaludError("Falta la imagen o es demasiado grande.")
    try:
        raw = base64.b64decode(img, validate=True)
    except ValueError:
        raise SaludError("La imagen no es válida.")
    if raw[:2] != b"\xff\xd8":
        raise SaludError("La imagen debe ser JPEG.")
    nota = re.sub(r"[^\w\-]+", "_", str((data or {}).get("nota") or "vista"))[:40].strip("_") or "vista"
    with _lock:
        VISTAS.mkdir(parents=True, exist_ok=True)
        name = time.strftime("%Y-%m-%d_%H%M%S") + f"_{nota}.jpg"
        (VISTAS / name).write_bytes(raw)
        files = sorted(VISTAS.glob("*.jpg"))
        for old in files[:-MAX_VISTAS]:
            old.unlink(missing_ok=True)
    return {"archivo": f"registros/vistas/{name}"}


def load_ajuste():
    try:
        return json.loads(AJUSTE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def save_ajuste(data):
    """Guarda el modelo de autoajuste que calcula la web (validado y acotado)."""
    if not isinstance(data, dict) or not isinstance(data.get("joints"), list) or len(data["joints"]) != 6:
        raise SaludError("Autoajuste inválido.")
    out = {"actualizado": time.time(), "joints": []}
    for j in data["joints"]:
        if not isinstance(j, dict):
            raise SaludError("Autoajuste inválido.")
        ms = float(j.get("ms", 0))
        if not 2 <= ms <= 80:
            raise SaludError("Velocidad fuera de rango.")
        out["joints"].append({"ms": round(ms, 1), **{k: int(j.get(k, 0) or 0) for k in ("buenos", "movs", "subidas", "bajadas")}})
    for k in ("vRef",):
        v = data.get(k)
        if isinstance(v, (int, float)) and 1000 < v < 7000:
            out[k] = round(float(v))
    hist = data.get("historial")
    if isinstance(hist, list):
        out["historial"] = [{"t": float(h.get("t") or 0), "servo": int(h.get("servo", 0)) % 6,
                             "de": round(float(h.get("de", 0)), 1), "a": round(float(h.get("a", 0)), 1),
                             "motivo": str(h.get("motivo") or "")[:160]}
                            for h in hist[-200:] if isinstance(h, dict)]
    ia = data.get("ia")
    if isinstance(ia, dict):
        out["ia"] = {"resumen": str(ia.get("resumen") or "")[:800], "t": float(ia.get("t") or 0)}
    with _lock:
        DIR.mkdir(exist_ok=True)
        tmp = AJUSTE.with_suffix(".tmp")
        tmp.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(AJUSTE)
    return {"ok": True}


def _ajuste_section():
    a = load_ajuste()
    if not a:
        return []
    words = lambda ms: "rápido" if ms <= 7 else "normal" if ms <= 14 else "despacio" if ms <= 25 else "muy despacio"
    out = ["## Autoajuste (lo que el brazo aprendió solo)", "",
           "Con cada movimiento el Nano informa el voltaje mínimo (`DONE,<mV>`). Si cae mucho, ese motor pasa a ir más "
           "despacio; si varios movimientos seguidos salen limpios, recupera velocidad poco a poco.", "",
           "| Motor | Velocidad segura | Movimientos | Más despacio | Más rápido |", "| :-- | :-- | --: | --: | --: |"]
    for i, j in enumerate(a.get("joints", [])):
        out.append(f"| {SERVOS[i]} | {words(j['ms'])} ({j['ms']:g} ms/°) | {j.get('movs', 0)} | {j.get('subidas', 0)} | {j.get('bajadas', 0)} |")
    if a.get("vRef"):
        out.append(f"\nVoltaje de referencia en reposo: **{a['vRef'] / 1000:.2f} V**.")
    hist = a.get("historial") or []
    if hist:
        out += ["", "Últimos ajustes:", ""]
        out += [f"- {_fmt_t(h['t'])}: {SERVOS[h['servo']]} {h['de']:g} → {h['a']:g} ms/° ({h['motivo']})" for h in hist[-8:][::-1]]
    if a.get("ia", {}).get("resumen"):
        out += ["", f"**Opinión de la IA:** {a['ia']['resumen']}"]
    out.append("")
    return out


def _fmt_t(t):
    return time.strftime("%d/%m/%Y %H:%M", time.localtime(t))


def _zone(a):
    lo = int(a // 15) * 15
    return f"{lo}–{lo + 15}°"


def build_report(evs):
    now = time.strftime("%d/%m/%Y %H:%M")
    lines = [
        "# Retroalimentación de los servos — Brazo 24G6",
        "",
        f"Generado automáticamente por la web el {now}, a partir de `registros/eventos.jsonl`.",
        "La web usa estos mismos datos como base para frenar: reduce la velocidad o rechaza los",
        "movimientos que llevan a un servo a una zona donde ya falló.",
        "",
    ]
    if not evs:
        lines += ["Todavía no hay eventos registrados. Usa el brazo y este informe se irá llenando.", ""]
        return "\n".join(lines)

    orden = [e for e in evs if e["tipo"] == "calibracion" and (e.get("detalle") or "").startswith("orden de cables")]
    if orden:
        t0 = orden[-1]["t"]
        antes = [e for e in evs if e["t"] < t0]
        evs = [e for e in evs if e["t"] >= t0]
        lines += [f"> **Orden de los cables:** {orden[-1]['detalle'][len('orden de cables: '):]} (desde {_fmt_t(t0)}).",
                  f"> Los {len(antes)} eventos anteriores se registraron con los cables en otro orden: cada botón movía otra pieza,",
                  "> así que se dejan fuera de este informe y del freno de la web (no dicen qué pieza sufrió de verdad).", ""]
    else:
        lines += ["> **Ojo:** si algún botón mueve otra pieza, el motor de cada evento es el del **pin** (A=D4, B=D5, C=D6,",
                  "> D=D7, E=D8, F=D9), no la pieza que se movió. Usa «Ordenar los motores» en «Mover el brazo» para corregirlo.", ""]
    if not evs:
        lines += ["Todavía no hay eventos con el orden de cables nuevo. Usa el brazo y este informe se irá llenando.", ""]
        return "\n".join(lines)

    tipos = Counter(e["tipo"] for e in evs)
    lines += [f"**Periodo:** {_fmt_t(evs[0]['t'])} a {_fmt_t(evs[-1]['t'])} · **{len(evs)} eventos**", "",
              "## Resumen por tipo", "", "| Evento | Veces |", "| :-- | --: |"]
    for k, n in tipos.most_common():
        lines.append(f"| {TIPOS.get(k, k)} | {n} |")
    lines.append("")

    # Por servo
    por_servo = defaultdict(list)
    for e in evs:
        if "servo" in e:
            por_servo[e["servo"]].append(e)
    lines += ["## Servos que más sufren", "",
              "| Servo | Eventos | Carga máx. | Zona con más problemas |", "| :-- | --: | --: | :-- |"]
    ranking = sorted(range(6), key=lambda s: -len(por_servo[s]))
    for s in ranking:
        lst = por_servo[s]
        if not lst:
            continue
        cargas = [e["valor"] for e in lst if e["tipo"] in ("carga", "calor", "freno") and "valor" in e]
        zonas = Counter(_zone(e["angulos"][s]) for e in lst if "angulos" in e)
        z = ", ".join(f"{k} ({n})" for k, n in zonas.most_common(2)) or "—"
        lines.append(f"| {SERVOS[s]} | {len(lst)} | {f'{max(cargas):.0f} %' if cargas else '—'} | {z} |")
    lines.append("")

    # Reinicios y voltaje: lo más grave
    graves = [e for e in evs if e["tipo"] in ("reinicio", "voltaje")]
    if graves:
        vmins = [e["vmin"] for e in graves if "vmin" in e]
        lines += ["## Caídas de voltaje y reinicios", ""]
        if vmins:
            lines.append(f"- Voltaje más bajo medido: **{min(vmins) / 1000:.2f} V** (normal: 4,8–5,1 V).")
        lines.append(f"- Reinicios del Nano: **{tipos.get('reinicio', 0)}**. Cada uno es un pico de corriente que tumbó los 5 V.")
        poses = [e["angulos"] for e in graves if "angulos" in e][-5:]
        if poses:
            lines.append("- Últimas posturas donde ocurrió (A, B, C, D, E, F):")
            for p in poses:
                lines.append(f"  - {', '.join(f'{a:g}' for a in p)}")
        lines.append("")

    # Errores de posición
    pos = [e for e in evs if e["tipo"] == "posicion" and "valor" in e]
    if pos:
        vals = [e["valor"] for e in pos]
        lines += ["## Precisión", "",
                  f"- {len(pos)} colocaciones lejos del objetivo. Error medio {sum(vals) / len(vals):.1f} mm, máximo {max(vals):.1f} mm.",
                  ""]

    # Recomendaciones
    rec = []
    if tipos.get("reinicio") or tipos.get("voltaje"):
        rec.append("La fuente no aguanta los picos: usa **12 V y 3 A o más**, pon un **condensador de 1000–2200 µF** "
                   "entre V y G de la placa, o un regulador de 5–6 V y 8–10 A solo para los servos.")
    top = ranking[0] if por_servo[ranking[0]] else None
    if top in (1, 2):
        rec.append(f"El servo **{SERVOS[top]}** carga el peso del brazo: evita tener el brazo estirado en horizontal "
                   "mucho tiempo y deja el brazo en reposo (vertical o plegado) entre tareas.")
    if top == 5 or tipos.get("calor") and any(e.get("servo") == 5 for e in evs if e["tipo"] == "calor"):
        rec.append("La **pinza** se queda apretando: cierra solo lo justo para sujetar la pieza; apretar contra la pieza "
                   "mantiene el servo forzado y lo calienta.")
    if tipos.get("limite"):
        rec.append("Hubo órdenes fuera del recorrido: revisa los límites de cada eje en el Modo avanzado.")
    if tipos.get("posicion"):
        rec.append("Hay errores de colocación: vuelve a **Ubicar el brazo** (paso 3) y deja que la precisión aprendida se ajuste.")
    if tipos.get("conexion"):
        rec.append("Se cortó el Bluetooth: si coincide con caídas de voltaje, es la misma causa (la fuente).")
    if rec:
        lines += ["## Recomendaciones", ""] + [f"{i}. {r}" for i, r in enumerate(rec, 1)] + [""]

    diags = [e for e in evs if e["tipo"] == "diagnostico" and "servo" in e]
    if diags:
        lines += ["## Diagnósticos de motores", "", "| Fecha | Motor | Resultado |", "| :-- | :-- | :-- |"]
        lines += [f"| {_fmt_t(e['t'])} | {SERVOS[e['servo']]} | {(e.get('detalle') or '').replace('|', '/')} |" for e in diags[-10:][::-1]]
        lines.append("")
    vistas = [e for e in evs if e["tipo"] == "vista"]
    if vistas:
        lines += ["## Lo que vio la cámara", "",
                  "La web compara cada movimiento ordenado con lo que cambia en la imagen y revisa la vista "
                  "(luz, nitidez, si la cámara se movió).", "",
                  "| Fecha | Motor | Observación |", "| :-- | :-- | :-- |"]
        lines += [f"| {_fmt_t(e['t'])} | {SERVOS[e['servo']] if 'servo' in e else '—'} | "
                  f"{(e.get('detalle') or '').replace('|', '/')} |" for e in vistas[-12:][::-1]]
        lines.append("")
    lines += _ajuste_section()
    lines += _usage(evs)
    lines += _updates(evs, tipos, por_servo)

    lines += ["## Últimos 25 eventos", "", "| Fecha | Evento | Servo | Valor | Detalle |", "| :-- | :-- | :-- | --: | :-- |"]
    for e in evs[-25:][::-1]:
        servo = SERVOS[e["servo"]] if "servo" in e else "—"
        val = e.get("valor")
        if e["tipo"] in ("voltaje", "reinicio") and "vmin" in e:
            val_s = f"{e['vmin'] / 1000:.2f} V"
        elif val is not None:
            val_s = f"{val:g} mm" if e["tipo"] == "posicion" else f"{val:g} %"
        else:
            val_s = "—"
        det = (e.get("detalle") or "").replace("|", "/")
        lines.append(f"| {_fmt_t(e['t'])} | {TIPOS.get(e['tipo'], e['tipo'])} | {servo} | {val_s} | {det} |")
    lines.append("")
    return "\n".join(lines)


def _side(e):
    s = e.get("servo")
    a = (e.get("destino") or e.get("angulos") or [None] * 6)[s] if s is not None else None
    if a is None:
        return "?"
    return "abajo (cerca de 0°)" if a < 90 else "arriba (cerca de 180°)"


def _usage(evs):
    """Topes, órdenes sin confirmar y uso de cada motor."""
    out = []
    topes = [e for e in evs if e["tipo"] == "tope" and "servo" in e]
    if topes:
        c = Counter((e["servo"], _side(e)) for e in topes)
        out += ["## Topes alcanzados", "", "| Motor | Lado | Veces |", "| :-- | :-- | --: |"]
        out += [f"| {SERVOS[s]} | {lado} | {n} |" for (s, lado), n in c.most_common()]
        out.append("")
    sin = [e for e in evs if e["tipo"] == "sin_respuesta"]
    if sin:
        out += ["## Movimientos sin confirmar", "",
                f"El Nano no respondió «DONE» a **{len(sin)}** movimientos. Suele ser el Bluetooth (cortes o datos perdidos) "
                "o un reinicio del Nano por falta de corriente.", ""]
    ses = [e for e in evs if e["tipo"] == "sesion" and "datos" in e]
    if ses:
        tot = Counter()
        for e in ses:
            tot.update(e["datos"])
        out += ["## Uso de cada motor", "", f"Sumando {len(ses)} resúmenes de sesión ({tot.get('minutos', 0):.0f} minutos de uso).", "",
                "| Motor | Movimientos | Grados recorridos | Frenados | Topes |", "| :-- | --: | --: | --: | --: |"]
        for i, code in enumerate("ABCDEF"):
            m = tot.get(f"mov_{code}", 0)
            if m or tot.get(f"freno_{code}", 0) or tot.get(f"tope_{code}", 0):
                out.append(f"| {SERVOS[i]} | {m:.0f} | {tot.get(f'grados_{code}', 0):.0f}° | {tot.get(f'freno_{code}', 0):.0f} | {tot.get(f'tope_{code}', 0):.0f} |")
        out.append("")
    return out


def _updates(evs, tipos, por_servo):
    """Qué cambiar en la web y en el firmware del Nano según lo registrado."""
    web, fw = [], []
    con_voltaje = any("vmin" in e and "simulación" not in (e.get("detalle") or "") for e in evs)
    reinicios = tipos.get("reinicio", 0)
    calor = Counter(e.get("servo") for e in evs if e["tipo"] == "calor")
    frenos = Counter(e.get("servo") for e in evs if e["tipo"] == "freno")
    cal = [e for e in evs if e["tipo"] == "calibracion"]

    if not con_voltaje and sum(1 for e in evs if e["tipo"] in ("voltaje", "reinicio", "sin_respuesta")) >= 5:
        fw.append("Grabar el **firmware v2.4** (`firmware/RobotArm_Pro`): mide el voltaje en cada movimiento y dice por qué se "
                  "reinició el Nano. Sin él, la web no puede medir la fuerza ni calibrar.")
    if reinicios >= 2:
        fw.append(f"Hubo {reinicios} reinicios: en `RobotArm_Pro.ino` bajar `ACCEL_FACTOR` de 3.0 a 2.0 (arranques más suaves, "
                  "menos pico de corriente) y subir `SMOOTH_TAU` de 0.08 a 0.12. Volver a grabar.")
        web.append("La velocidad general debería quedar en 20 ms/° o más hasta mejorar la fuente.")
    for s, n in calor.most_common():
        if s is None or n < 2:
            continue
        if s == 5:
            web.append("La pinza se fuerza apretando: en Modo avanzado → Automático, sube el ángulo de «pinza cerrada» unos 10° "
                       "para que sujete sin aplastar.")
        elif s in (1, 2, 3):
            web.append(f"{SERVOS[s]} se cansa sosteniendo el brazo: en Modo avanzado → Automático (Protección), baja «par máximo "
                       "permitido» de 55 % a 45 % y haz que el brazo descanse vertical entre tareas.")
    for s, n in frenos.most_common(2):
        if s is not None and n >= 3:
            web.append(f"Se frenaron {n} movimientos por {SERVOS[s]}: las tareas piden posturas al límite; acerca las piezas a la "
                       "base o baja la altura segura.")
    if tipos.get("posicion", 0) >= 3:
        web.append("Varias piezas mal colocadas: vuelve a «Ubicar el brazo» y no muevas la cámara después; si la cámara se mueve, "
                   "la conversión a milímetros deja de valer.")
    if tipos.get("limite"):
        web.append("Hubo órdenes fuera del recorrido de un servo: revisa los límites en Modo avanzado → Calibración.")
    if tipos.get("conexion", 0) >= 3:
        fw.append("El Bluetooth se cortó varias veces: si coincide con reinicios es la fuente; si no, acerca el PC y revisa que el "
                  "HC-06 tenga los 5 V bien conectados.")
    topes = Counter((e["servo"], _side(e)) for e in evs if e["tipo"] == "tope" and "servo" in e)
    for (s, lado), n in topes.most_common(3):
        if n >= 3 and s in (1, 2, 3):
            fw.append(f"{SERVOS[s]} llega a menudo a su tope {lado} ({n} veces): seguramente el brazo del servo quedó montado "
                      "girado un diente. Con el Nano en 90° (botón «Poner recto»), suelta el tornillo del brazo del servo y "
                      "colócalo recto; así recupera recorrido útil por los dos lados.")
        elif n >= 3 and s == 5:
            web.append(f"La pinza llega a su tope {lado} ({n} veces): revisa en Modo avanzado los ángulos de pinza abierta y cerrada.")
    sin = tipos.get("sin_respuesta", 0)
    if sin >= 3:
        fw.append(f"{sin} movimientos sin confirmar: comprueba que el Nano tenga el firmware v2.3 o superior (responde DONE) y la "
                  "alimentación del HC-06.")
    aj = load_ajuste()
    if aj:
        lentos = [(i, j["ms"]) for i, j in enumerate(aj.get("joints", [])) if j["ms"] >= 35]
        if lentos:
            fw.append("El autoajuste tuvo que dejar " + ", ".join(f"{SERVOS[i]} en {ms:g} ms/°" for i, ms in lentos) +
                      ": la fuente no da la corriente que piden esos servos. Una fuente de 5–6 V y 8–10 A solo para los servos "
                      "(con masa común con el Nano) les devolvería la velocidad.")
    if cal:
        web.append(f"Última calibración: {cal[-1].get('detalle', '')}. La web ya aplica esas velocidades sola.")
    else:
        web.append("Hacer la **Calibración inteligente** (Modo simple) para que cada motor use la velocidad que aguanta.")
    fw.append("El Nano (ATmega168) está al 99 % de memoria: las funciones nuevas deben ir en la web; en el firmware solo "
              "conviene cambiar constantes.")

    out = ["## Qué actualizar", "", "### En la web", ""]
    out += [f"- {x}" for x in web] or ["- Nada por ahora."]
    out += ["", "### En el Arduino Nano (firmware)", ""]
    out += [f"- {x}" for x in fw]
    out.append("")
    return out


def write_report(evs):
    DIR.mkdir(exist_ok=True)
    REPORT.write_text(build_report(evs), encoding="utf-8")


def report_text():
    with _lock:
        evs = load_events()
        write_report(evs)
    return REPORT.read_text(encoding="utf-8")
