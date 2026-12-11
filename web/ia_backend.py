"""
ia_backend.py: puente entre la web del brazo y un modelo de IA (Gemini u otro compatible con OpenAI).

Reparto de papeles:
  * La web (el navegador) es el cerebro: conoce la cámara, la postura y las piezas, decide y valida
    cada acción con sus protecciones, y manda las órdenes al Arduino por USB o Bluetooth.
  * El Arduino Nano solo ejecuta las órdenes (A, M, STOP, ...).
  * Este módulo solo traduce: recibe la conversación y la lista de herramientas de la web, añade la
    clave de API (que nunca llega al navegador) y devuelve el texto y las herramientas que el modelo
    quiere usar. Las herramientas las ejecuta la web.

Formato neutro de mensajes (el mismo para todos los proveedores):
  {"role": "user", "text": "..."}
  {"role": "assistant", "text": "...", "calls": [{"id", "name", "args"}], "raw": {...}}
  {"role": "tool", "results": [{"id", "name", "result"}]}
'raw' guarda la respuesta original del proveedor (Gemini exige devolver sus firmas de razonamiento).

La configuración se guarda en ~/.robotarm24g6/ia_config.json, fuera de la carpeta que sirve la web.
También se puede dar la clave con la variable de entorno GEMINI_API_KEY u OPENAI_API_KEY.
"""

import json
import os
import re
import urllib.error
import urllib.request

CONFIG_DIR = os.path.join(os.path.expanduser("~"), ".robotarm24g6")
CONFIG_PATH = os.path.join(CONFIG_DIR, "ia_config.json")
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
TIMEOUT_S = int(__import__("os").environ.get("IA_TIMEOUT", "60"))

DEFAULTS = {
    "provider": "gemini",          # gemini | openai (cualquier API compatible: OpenAI, Groq, OpenRouter, Ollama...)
    "model": "",                   # vacío: se elige solo el mejor "flash" disponible
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "",
}


class IAError(Exception):
    pass


# ---------------------------------------------------------------- configuración
def load_config():
    cfg = dict(DEFAULTS)
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            cfg.update({k: v for k, v in json.load(f).items() if k in DEFAULTS})
    except (OSError, ValueError):
        pass
    if not cfg["apiKey"]:
        cfg["apiKey"] = os.environ.get("GEMINI_API_KEY" if cfg["provider"] == "gemini" else "OPENAI_API_KEY", "")
    return cfg


def save_config(update):
    cfg = load_config()
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            stored_key = json.load(f).get("apiKey", "")
    except (OSError, ValueError):
        stored_key = ""
    provider = update.get("provider", cfg["provider"])
    if provider not in ("gemini", "openai"):
        raise IAError("Proveedor desconocido.")
    new = {
        "provider": provider,
        "model": str(update.get("model", cfg["model"]) or "").strip()[:100],
        "baseUrl": str(update.get("baseUrl", cfg["baseUrl"]) or DEFAULTS["baseUrl"]).strip().rstrip("/")[:300],
        "apiKey": stored_key,
    }
    if update.get("clearKey"):
        new["apiKey"] = ""
    elif update.get("apiKey"):
        new["apiKey"] = str(update["apiKey"]).strip()
    if provider != cfg["provider"] and not update.get("apiKey"):
        new["model"] = str(update.get("model") or "")
    os.makedirs(CONFIG_DIR, exist_ok=True)
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(new, f, indent=2)
    return public_config()


def public_config():
    """Lo que puede ver el navegador: nunca la clave completa."""
    cfg = load_config()
    key = cfg["apiKey"]
    return {
        "provider": cfg["provider"],
        "model": cfg["model"],
        "baseUrl": cfg["baseUrl"],
        "hasKey": bool(key),
        "keyHint": ("…" + key[-4:]) if len(key) >= 8 else ("sí" if key else ""),
    }


# ---------------------------------------------------------------- HTTP
def _request(url, body=None, headers=None, timeout=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET",
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout or TIMEOUT_S) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(detail)
            detail = (j.get("error") or {}).get("message") or j.get("message") or detail
        except ValueError:
            pass
        if e.code in (401, 403):
            raise IAError(f"La clave de API no es válida o no tiene permiso ({e.code}): {detail[:300]}")
        if e.code == 429:
            raise IAError(f"Límite de uso del proveedor alcanzado (429). Espera un poco: {detail[:200]}")
        raise IAError(f"El proveedor respondió {e.code}: {detail[:400]}")
    except urllib.error.URLError as e:
        raise IAError(f"No se pudo contactar con el proveedor de IA ({e.reason}). ¿Hay internet?")
    except TimeoutError:
        raise IAError("El proveedor de IA tardó demasiado en responder.")


def _need_key(cfg):
    if not cfg["apiKey"] and cfg["provider"] == "gemini":
        raise IAError("Falta la clave de API. Ponla en el panel del asistente → Configurar IA.")


# ---------------------------------------------------------------- modelos
def list_models():
    cfg = load_config()
    _need_key(cfg)
    if cfg["provider"] == "gemini":
        out, token = [], ""
        for _ in range(5):
            url = f"{GEMINI_BASE}/models?pageSize=200" + (f"&pageToken={token}" if token else "")
            j = _request(url, headers={"x-goog-api-key": cfg["apiKey"]})
            for m in j.get("models", []):
                if "generateContent" in m.get("supportedGenerationMethods", []):
                    out.append(m["name"].split("/", 1)[-1])
            token = j.get("nextPageToken", "")
            if not token:
                break
        return out
    headers = {"Authorization": f"Bearer {cfg['apiKey']}"} if cfg["apiKey"] else {}
    j = _request(f"{cfg['baseUrl']}/models", headers=headers)
    return [m.get("id") for m in j.get("data", []) if m.get("id")]


def _version_key(name):
    nums = [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)", name)[:1]] or [0]
    return (nums[0], "preview" not in name and "exp" not in name, -len(name))


def gemini_candidates(models):
    """Modelos 'flash' (rápidos y baratos, de sobra para decidir acciones del brazo), del más nuevo al más viejo.
    Los 'lite' van al final como reserva."""
    bad = ("image", "tts", "audio", "live", "embedding", "vision", "thinking", "learnlm", "gemma", "robotics", "omni", "latest")
    pool = [m for m in models if m.startswith("gemini") and "flash" in m and not any(b in m for b in bad)]
    full = sorted([m for m in pool if "lite" not in m], key=_version_key, reverse=True)
    lite = sorted([m for m in pool if "lite" in m], key=_version_key, reverse=True)
    return full + lite


def pick_gemini_model(models, probe=None):
    cands = gemini_candidates(models)
    if not cands:
        raise IAError("La cuenta no tiene ningún modelo Gemini 'flash' disponible: indica uno en Configurar IA.")
    if not probe:
        return cands[0]
    # Algunos modelos recién salidos tardan más de medio minuto o no están abiertos a todas las cuentas.
    # Se prueban a la vez con una petición mínima y se queda el que contesta antes: para un brazo
    # que espera órdenes, la rapidez importa más que tener el modelo más nuevo.
    import concurrent.futures as cf
    errors = []
    pool = cf.ThreadPoolExecutor(max_workers=6)
    futures = {pool.submit(probe, m): m for m in cands[:6]}
    try:
        for fut in cf.as_completed(futures, timeout=25):
            try:
                fut.result()
                return futures[fut]
            except IAError as exc:
                errors.append(f"{futures[fut]}: {exc}")
    except cf.TimeoutError:
        pass
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    raise IAError("Ningún modelo Gemini respondió a tiempo. " + " | ".join(errors[:3]))


_auto_model = {}


def resolve_model(cfg):
    if cfg["model"]:
        return cfg["model"]
    if cfg["provider"] != "gemini":
        raise IAError("Indica el nombre del modelo en Configurar IA.")
    key = cfg["apiKey"][-6:]
    if key not in _auto_model:
        def probe(model):
            _request(f"{GEMINI_BASE}/models/{model}:generateContent",
                     {"contents": [{"role": "user", "parts": [{"text": "Responde: ok"}]}]},
                     {"x-goog-api-key": cfg["apiKey"]}, timeout=20)
        _auto_model[key] = pick_gemini_model(list_models(), probe)
    return _auto_model[key]


# ---------------------------------------------------------------- Gemini
_GEMINI_KEYS = ("type", "description", "properties", "required", "items", "enum", "nullable")


def _gemini_schema(s):
    out = {}
    for k, v in s.items():
        if k not in _GEMINI_KEYS:
            continue
        if k == "type":
            out[k] = str(v).upper()
        elif k == "properties":
            out[k] = {name: _gemini_schema(sub) for name, sub in v.items()}
        elif k == "items":
            out[k] = _gemini_schema(v)
        else:
            out[k] = v
    return out


def _gemini_contents(messages):
    contents = []
    for m in messages:
        if m["role"] == "user":
            contents.append({"role": "user", "parts": [{"text": m.get("text", "")}]})
        elif m["role"] == "assistant":
            raw = (m.get("raw") or {})
            if raw.get("provider") == "gemini" and raw.get("content"):
                contents.append(raw["content"])           # con sus thoughtSignature intactas
                continue
            parts = [{"text": m["text"]}] if m.get("text") else []
            parts += [{"functionCall": {"name": c["name"], "args": c.get("args") or {}}} for c in m.get("calls", [])]
            contents.append({"role": "model", "parts": parts or [{"text": ""}]})
        elif m["role"] == "tool":
            parts = []
            for r in m.get("results", []):
                fr = {"name": r["name"], "response": {"result": r.get("result")}}
                if r.get("id") and not str(r["id"]).startswith("local-"):
                    fr["id"] = r["id"]
                parts.append({"functionResponse": fr})
            contents.append({"role": "user", "parts": parts})
    return contents


def _chat_gemini(cfg, model, system, messages, tools):
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": _gemini_contents(messages),
        "generationConfig": {"temperature": 0.2},
    }
    if tools:
        body["tools"] = [{"functionDeclarations": [
            {"name": t["name"], "description": t.get("description", ""),
             **({"parameters": _gemini_schema(t["parameters"])} if t.get("parameters", {}).get("properties") else {})}
            for t in tools]}]
    j = _request(f"{GEMINI_BASE}/models/{model}:generateContent", body, {"x-goog-api-key": cfg["apiKey"]})
    cands = j.get("candidates") or []
    if not cands:
        reason = (j.get("promptFeedback") or {}).get("blockReason", "sin respuesta")
        raise IAError(f"Gemini no respondió ({reason}).")
    content = cands[0].get("content") or {"role": "model", "parts": []}
    content.setdefault("role", "model")
    text, calls = [], []
    for i, p in enumerate(content.get("parts", [])):
        if "text" in p and not p.get("thought"):
            text.append(p["text"])
        if "functionCall" in p:
            fc = p["functionCall"]
            calls.append({"id": fc.get("id") or f"local-{i}", "name": fc["name"], "args": fc.get("args") or {}})
    return {"text": "".join(text).strip(), "calls": calls, "raw": {"provider": "gemini", "content": content}}


# ---------------------------------------------------------------- compatibles con OpenAI
def _openai_messages(system, messages):
    out = [{"role": "system", "content": system}]
    for m in messages:
        if m["role"] == "user":
            out.append({"role": "user", "content": m.get("text", "")})
        elif m["role"] == "assistant":
            msg = {"role": "assistant", "content": m.get("text") or None}
            if m.get("calls"):
                msg["tool_calls"] = [{"id": c["id"], "type": "function",
                                      "function": {"name": c["name"], "arguments": json.dumps(c.get("args") or {})}}
                                     for c in m["calls"]]
            out.append(msg)
        elif m["role"] == "tool":
            for r in m.get("results", []):
                out.append({"role": "tool", "tool_call_id": r["id"], "content": json.dumps(r.get("result"), ensure_ascii=False)})
    return out


def _chat_openai(cfg, model, system, messages, tools):
    body = {"model": model, "temperature": 0.2, "messages": _openai_messages(system, messages)}
    if tools:
        body["tools"] = [{"type": "function", "function": {"name": t["name"], "description": t.get("description", ""),
                                                            "parameters": t.get("parameters") or {"type": "object", "properties": {}}}}
                         for t in tools]
    headers = {"Authorization": f"Bearer {cfg['apiKey']}"} if cfg["apiKey"] else {}
    j = _request(f"{cfg['baseUrl']}/chat/completions", body, headers)
    choice = (j.get("choices") or [{}])[0].get("message") or {}
    calls = []
    for c in choice.get("tool_calls") or []:
        fn = c.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except ValueError:
            args = {}
        calls.append({"id": c.get("id") or f"local-{len(calls)}", "name": fn.get("name", ""), "args": args})
    return {"text": (choice.get("content") or "").strip(), "calls": calls, "raw": {"provider": "openai"}}


# ---------------------------------------------------------------- punto de entrada
def chat(payload):
    cfg = load_config()
    _need_key(cfg)
    messages = payload.get("messages") or []
    if not messages:
        raise IAError("No hay mensaje.")
    messages = messages[-40:]
    while messages and messages[0]["role"] != "user":   # el historial recortado debe empezar por el usuario
        messages = messages[1:]
    system = str(payload.get("system") or "")[:20000]
    tools = payload.get("tools") or []
    model = resolve_model(cfg)
    fn = _chat_gemini if cfg["provider"] == "gemini" else _chat_openai
    out = fn(cfg, model, system, messages, tools)
    out["model"] = model
    return out


# ---------------------------------------------------------------- análisis de un solo paso (datos o imagen)
def analyze(payload):
    """Una pregunta suelta al modelo, con una imagen opcional (JPEG en base64).

    La usa la web para que Gemini mire la cámara (el entorno del brazo) y para que interprete las
    medidas de la calibración. Con json=true pide la respuesta en JSON.
    """
    cfg = load_config()
    _need_key(cfg)
    prompt = str(payload.get("prompt") or "")[:20000]
    if not prompt:
        raise IAError("Falta la pregunta.")
    image = payload.get("image") or ""
    if image.startswith("data:"):
        image = image.split(",", 1)[-1]
    if len(image) > 3_000_000:
        raise IAError("La imagen es demasiado grande.")
    want_json = bool(payload.get("json"))
    system = str(payload.get("system") or "")[:8000]
    model = resolve_model(cfg)
    if cfg["provider"] == "gemini":
        parts = [{"text": prompt}]
        if image:
            parts.append({"inline_data": {"mime_type": "image/jpeg", "data": image}})
        body = {"contents": [{"role": "user", "parts": parts}],
                "generationConfig": {"temperature": 0.2, **({"responseMimeType": "application/json"} if want_json else {})}}
        if system:
            body["systemInstruction"] = {"parts": [{"text": system}]}
        j = _request(f"{GEMINI_BASE}/models/{model}:generateContent", body, {"x-goog-api-key": cfg["apiKey"]})
        cands = j.get("candidates") or []
        if not cands:
            raise IAError(f"Gemini no respondió ({(j.get('promptFeedback') or {}).get('blockReason', 'sin respuesta')}).")
        text = "".join(p.get("text", "") for p in (cands[0].get("content") or {}).get("parts", []) if not p.get("thought"))
    else:
        content = [{"type": "text", "text": prompt}]
        if image:
            content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image}"}})
        msgs = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": content}]
        body = {"model": model, "temperature": 0.2, "messages": msgs}
        if want_json:
            body["response_format"] = {"type": "json_object"}
        headers = {"Authorization": f"Bearer {cfg['apiKey']}"} if cfg["apiKey"] else {}
        j = _request(f"{cfg['baseUrl']}/chat/completions", body, headers)
        text = ((j.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
    text = text.strip()
    out = {"text": text, "model": model}
    if want_json:
        try:
            out["json"] = json.loads(text.strip("`").removeprefix("json").strip())
        except ValueError:
            out["json"] = None
    return out

