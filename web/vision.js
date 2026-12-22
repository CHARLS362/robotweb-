// vision.js: los ojos del brazo.
// Cámara del celular (DroidCam) en vivo y con reconexión, detección de varios objetos por color,
// calibración de la mesa (homografía) y medición precisa antes de recoger.
// Se carga después de app.js y usa su estado (state, el, log, ArmMath, setAllAngles...).

const VISION_W = 640;                       // ancho de trabajo del lienzo de cámara
const DETECT_W = 240;                       // ancho de la imagen reducida para detectar
const HOMO_KEY = 'robotarm_homography_v2';  // homografía en coordenadas normalizadas (0..1000)
const STALE_MS = 1500;                      // sin fotograma nuevo durante esto = imagen congelada
const SIM_QUAD = [{ x: 150, y: 170 }, { x: 850, y: 170 }, { x: 850, y: 830 }, { x: 150, y: 830 }];

const COLOR_TARGETS = [
  { id: 'rojo', name: 'Rojo', adj: 'roja', rgb: [220, 45, 45] },
  { id: 'verde', name: 'Verde', adj: 'verde', rgb: [40, 175, 75] },
  { id: 'azul', name: 'Azul', adj: 'azul', rgb: [45, 115, 230] },
  { id: 'amarillo', name: 'Amarillo', adj: 'amarilla', rgb: [230, 190, 40] }
];

const vis = {
  canvas: el.visionCanvas,
  ctx: el.visionCanvas.getContext('2d'),
  small: document.createElement('canvas'),
  sctx: null,
  w: VISION_W, h: 360,
  cam: { token: 0, ip: '', port: 4747, seq: 0, bitmap: null, lastFrameAt: 0, frames: 0, fps: 0,
    gotAny: false, serverUp: true, error: '', startedAt: 0 },
  simCanvas: document.createElement('canvas'),
  labels: null, stack: null,
  objects: [], nextId: 1, readable: true,
  targets: COLOR_TARGETS.map(t => ({ ...t })),
  targetId: 'rojo',
  homInv: null,
  measure: null, busy: false,
  listeners: new Set(),        // funciones que reciben cada análisis (modo automático)
  reachCache: new Map(), reachCacheAt: 0,
  fpsAt: performance.now()
};
vis.sctx = vis.small.getContext('2d', { willReadFrequently: true });

const visEl = {
  chip: document.getElementById('camChip'),
  chipText: document.getElementById('camChipText'),
  objectList: document.getElementById('objectList'),
  btnCamOff: document.getElementById('btnCamOff'),
  btnMeasure: document.getElementById('btnMeasure'),
  btnGoAbove: document.getElementById('btnGoAbove'),
  observeCheck: document.getElementById('observeCheck')
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const numVal = (id, def) => { const v = parseFloat(document.getElementById(id).value); return Number.isFinite(v) ? v : def; };
const viaLocalServer = () => location.protocol === 'http:' || location.protocol === 'https:';

// ---------------------------------------------------------------- colores
function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max / 255];
}
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const targetById = id => vis.targets.find(t => t.id === id);
const cssRgb = rgb => `rgb(${rgb.join(',')})`;
const inkRgb = rgb => cssRgb(rgb.map(c => Math.round(c * 0.62)));   // versión oscura para bordes y texto

function prepareTargets() {
  return vis.targets.map(t => {
    const [h, s, v] = rgbToHsv(...t.rgb);
    return { t, h, s, v, chroma: s >= 0.3 && v >= 0.2 };
  });
}

function selectTarget(id) {
  if (!targetById(id)) return;
  vis.targetId = id;
  el.targetColorSwatch.style.background = cssRgb(targetById(id).rgb);
  document.querySelectorAll('.color-chip').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.target === id)));
}

// ---------------------------------------------------------------- homografía (coordenadas 0..1000)
function invert3(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d]
    .map(v => v / det);
  return inv.map(v => v / inv[8]);
}

function setHomography(H, persist) {
  state.homography = H;
  vis.homInv = H ? invert3(H) : null;
  vis.reachCache.clear();
  if (persist) {
    if (H) localStorage.setItem(HOMO_KEY, JSON.stringify(H)); else localStorage.removeItem(HOMO_KEY);
  }
  updateHomographyBadge();
}

function loadHomography() {
  let H = null;
  try { H = JSON.parse(localStorage.getItem(HOMO_KEY) || 'null'); } catch (_) {}
  if (!H) {
    // Calibración de la versión anterior (lienzo 400x260): se convierte a coordenadas normalizadas.
    try {
      const old = JSON.parse(localStorage.getItem('robotarm_homography') || 'null');
      if (old && old.length === 9) {
        const sx = 400 / 1000, sy = 260 / 1000;
        H = [old[0] * sx, old[1] * sy, old[2], old[3] * sx, old[4] * sy, old[5], old[6] * sx, old[7] * sy, old[8]];
        localStorage.setItem(HOMO_KEY, JSON.stringify(H));
      }
    } catch (_) {}
  }
  setHomography(H, false);
}

function updateHomographyBadge() {
  const sim = state.camMode === 'sim';
  el.homographyStatus.textContent = state.homography ? (sim ? 'Mesa simulada' : 'Mesa calibrada') : 'Sin calibrar';
  el.homographyStatus.classList.toggle('is-ok', !!state.homography);
}

const toNorm = (x, y) => ({ x: x / vis.w * 1000, y: y / vis.h * 1000 });
const fromNorm = p => ({ x: p.x / 1000 * vis.w, y: p.y / 1000 * vis.h });
function pixelToWorld(x, y) {
  if (!state.homography) return null;
  const n = toNorm(x, y);
  return ArmMath.applyHomography(state.homography, n.x, n.y);
}
function worldToPixel(X, Y) {
  if (!vis.homInv) return null;
  const n = ArmMath.applyHomography(vis.homInv, X, Y);
  return n ? fromNorm(n) : null;
}

// ---------------------------------------------------------------- fuentes de vídeo
async function populateCameras() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const cams = devs.filter(d => d.kind === 'videoinput');
    el.camSelect.innerHTML = '<option value="">Cámara del PC (USB o DroidCam Client)…</option>';
    cams.forEach((c, idx) => {
      const opt = document.createElement('option');
      opt.value = c.deviceId;
      opt.textContent = c.label || `Cámara ${idx + 1}`;
      el.camSelect.appendChild(opt);
    });
  } catch (_) {}
}

function stopCamera({ release = true } = {}) {
  const wasDroid = state.camMode === 'ip' && viaLocalServer();
  const wasSim = state.camMode === 'sim';
  if (state.camStream) { state.camStream.getTracks().forEach(t => t.stop()); state.camStream = null; }
  vis.cam.token++;
  if (vis.cam.bitmap) { vis.cam.bitmap.close(); vis.cam.bitmap = null; }
  Object.assign(vis.cam, { seq: 0, gotAny: false, lastFrameAt: 0, error: '', frames: 0, fps: 0 });
  el.ipCamImg.onerror = null;
  el.ipCamImg.removeAttribute('src');
  state.camMode = 'none';
  vis.objects = []; state.detectedBlob = null;
  if (vis.measure) { vis.measure.reject(new Error('Se apagó la cámara durante la medición.')); vis.measure = null; }
  if (wasSim) loadHomography();
  // DroidCam admite una sola conexión: se suelta para que otro programa pueda usarla.
  if (wasDroid && release) fetch('/cam/release', { cache: 'no-store' }).catch(() => {});
}

async function startWebcam() {
  stopCamera();
  try {
    const devId = el.camSelect.value;
    const constraints = { video: devId ? { deviceId: { exact: devId } } : { facingMode: 'environment' } };
    state.camStream = await navigator.mediaDevices.getUserMedia(constraints);
    el.camVideo.srcObject = state.camStream;
    state.camMode = 'webcam';
    setDroidHint('Usando una cámara conectada al PC.');
    log('Cámara del PC conectada.', 'rx');
    populateCameras();
  } catch (err) {
    setDroidHint('No se pudo abrir la cámara del PC: ' + err.message, true);
  }
}

function setDroidHint(msg, isError = false) {
  if (el.droidHint.textContent === msg) return;
  el.droidHint.textContent = msg;
  el.droidHint.classList.toggle('is-error', isError);
  // El mismo aviso no se repite en el log más de una vez cada 10 min (antes llenaba el log cada minuto,
  // porque entre búsqueda y búsqueda el texto cambiaba a «Buscando…» y volvía).
  if (isError) {
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem('robotarm_hint_log') || '{}'); } catch (_) {}
    const key = msg.replace(/\d+/g, '#').slice(0, 80), now = Date.now();
    if (!seen[key] || now - seen[key] > 600000) {
      log(msg, 'err');
      seen[key] = now;
      for (const k in seen) if (now - seen[k] > 3600000) delete seen[k];
      try { localStorage.setItem('robotarm_hint_log', JSON.stringify(seen)); } catch (_) {}
    }
  }
}

// DroidCam. Con servidor.py: fotograma a fotograma por /cam/frame.jpg (mismo origen, se leen los
// colores, y el servidor reconecta solo). Abierta como archivo: solo se puede mirar el vídeo.
function startDroidCam() {
  const ip = el.droidIp.value.trim();
  const port = parseInt(el.droidPort.value, 10) || 4747;
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    setDroidHint('Escribe la IP tal como la muestra DroidCam, por ejemplo 192.168.100.56.', true);
    return;
  }
  stopCamera({ release: false });
  localStorage.setItem('robotarm_droidcam', JSON.stringify({ ip, port }));
  state.camMode = 'ip';
  Object.assign(vis.cam, { ip, port, startedAt: performance.now(), serverUp: true });
  if (viaLocalServer()) {
    setDroidHint(`Conectando con el celular (${ip}:${port})…`);
    droidLoop(vis.cam.token);
  } else {
    el.ipCamImg.src = `http://${ip}:${port}/video`;
    setDroidHint('La página está abierta como archivo: se ve el vídeo, pero el brazo no puede analizarlo. ' +
      'Ciérrala y ábrela con INICIAR_WEB.bat.', true);
  }
}

async function droidLoop(token) {
  const cam = vis.cam;
  const alive = () => token === cam.token;
  while (alive()) {
    try {
      const url = `/cam/frame.jpg?ip=${encodeURIComponent(cam.ip)}&port=${cam.port}&after=${cam.seq}`;
      const r = await fetch(url, { cache: 'no-store' });
      if (!alive()) break;
      cam.serverUp = true;
      if (r.status === 200) {
        const seq = parseInt(r.headers.get('X-Cam-Seq'), 10) || cam.seq + 1;
        const bmp = await createImageBitmap(await r.blob());
        if (!alive()) { bmp.close(); break; }
        if (cam.bitmap) cam.bitmap.close();
        cam.bitmap = bmp; cam.seq = seq; cam.lastFrameAt = performance.now();
        cam.frames++; cam.gotAny = true; cam.error = '';
        runDetection();   // cada fotograma se analiza al llegar, aunque la ventana no esté a la vista
      } else if (r.status === 204) {
        // Sin fotograma nuevo en 2 s: el servidor sigue intentando reconectar con el celular.
        const serverSeq = parseInt(r.headers.get('X-Cam-Seq'), 10) || 0;
        if (serverSeq < cam.seq) cam.seq = 0;           // el servidor abrió una conexión nueva
        cam.error = decodeURIComponent(r.headers.get('X-Cam-Error') || '');
        droidMaybeSearch(cam);
      } else {
        const j = await r.json().catch(() => ({}));
        cam.error = j.error || `El servidor respondió ${r.status}`;
        await sleep(1500);
      }
    } catch (err) {
      if (!alive()) break;
      cam.serverUp = false;
      await sleep(1500);
    }
  }
}

function simHomography() {
  return ArmMath.computeHomography(SIM_QUAD, CAL_WORLD_PTS.map(p => ({ x: p.x, y: p.y })));
}
// La cámara simulada siempre dibuja con su "cámara real" fija, aunque el brazo recalcule su ubicación:
// así se puede probar la ubicación automática igual que con el celular.
let simTruthInv = null;
function simWorldToPixel(X, Y) {
  if (!simTruthInv) simTruthInv = invert3(simHomography());
  const n = ArmMath.applyHomography(simTruthInv, X, Y);
  return n ? fromNorm(n) : null;
}

function startSimCamera() {
  stopCamera();
  state.camMode = 'sim';
  setHomography(simHomography(), false);
  setDroidHint('Cámara simulada: mesa calibrada y tres bloques de colores.');
  log('Cámara simulada activada con la mesa ya calibrada.', 'rx');
}

function simSource() {
  fitCanvas(16, 9);
  const c = vis.simCanvas;
  if (c.width !== vis.w || c.height !== vis.h) { c.width = vis.w; c.height = vis.h; }
  drawSimScene(c.getContext('2d'));
  return { img: c, w: c.width, h: c.height };
}

function currentSource() {
  if (state.camMode === 'sim') return simSource();
  if (state.camMode === 'ip' && vis.cam.bitmap) return { img: vis.cam.bitmap, w: vis.cam.bitmap.width, h: vis.cam.bitmap.height };
  if (state.camMode === 'ip' && el.ipCamImg.naturalWidth > 0) return { img: el.ipCamImg, w: el.ipCamImg.naturalWidth, h: el.ipCamImg.naturalHeight };
  if (state.camMode === 'webcam' && el.camVideo.readyState >= 2) return { img: el.camVideo, w: el.camVideo.videoWidth, h: el.camVideo.videoHeight };
  return null;
}

function fitCanvas(srcW, srcH) {
  const h = Math.round(VISION_W * srcH / srcW);
  if (h !== vis.h || vis.canvas.width !== VISION_W) {
    vis.w = VISION_W; vis.h = h;
    vis.canvas.width = VISION_W; vis.canvas.height = h;
  }
  const sh = Math.round(DETECT_W * vis.h / vis.w);
  if (vis.small.width !== DETECT_W || vis.small.height !== sh) {
    vis.small.width = DETECT_W; vis.small.height = sh;
    vis.labels = new Int8Array(DETECT_W * sh);
    vis.stack = new Int32Array(DETECT_W * sh);
  }
}

// ---------------------------------------------------------------- detección de objetos
function detectObjects(img) {
  const sw = vis.small.width, sh = vis.small.height, N = sw * sh;
  vis.sctx.drawImage(img, 0, 0, sw, sh);
  const data = vis.sctx.getImageData(0, 0, sw, sh).data;   // lanza si el vídeo no es legible
  const prepared = prepareTargets();
  const hueTol = 6 + state.colorTol * 0.3;
  const rgbTol = state.colorTol;
  const lab = vis.labels;

  for (let i = 0, p = 0; i < N; i++, p += 4) {
    const r = data[p], g = data[p + 1], b = data[p + 2];
    const [h, s, v] = rgbToHsv(r, g, b);
    let best = -1, bestD = 1e9;
    for (let k = 0; k < prepared.length; k++) {
      const t = prepared[k];
      if (t.chroma) {
        if (s < Math.max(0.25, t.s * 0.4) || v < 0.16) continue;
        // El amarillo no baja hacia el naranja: la madera y el cartón (tono 20-38°) no cuentan como amarillo.
        if (t.t.id === 'amarillo' && h < 40) continue;
        const d = hueDist(h, t.h);
        if (d <= hueTol && d < bestD) { best = k; bestD = d; }
      } else {
        const d = Math.max(Math.abs(r - t.t.rgb[0]), Math.abs(g - t.t.rgb[1]), Math.abs(b - t.t.rgb[2]));
        if (best < 0 && d < rgbTol) { best = k; bestD = 1000 + d; }   // un color con tono gana a uno gris
      }
    }
    lab[i] = best;
  }

  // Componentes conectados: cada mancha de un color es un objeto distinto.
  const minArea = Math.max(8, Math.round(N * 0.0007));
  // Una pieza nunca ocupa más del 6 % de la imagen: una mancha mayor es el fondo (una mesa roja,
  // una pared) y se ignora, avisando para que se ponga una hoja blanca debajo.
  const maxArea = Math.round(N * 0.06);
  const big = new Set();
  const comps = [];
  const stack = vis.stack;
  for (let i = 0; i < N; i++) {
    const k = lab[i];
    if (k < 0) continue;
    let top = 0; stack[top++] = i; lab[i] = -2;
    const pts = [];
    let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, x0 = sw, y0 = sh, x1 = 0, y1 = 0;
    while (top) {
      const q = stack[--top];
      const x = q % sw, y = (q - x) / sw;
      area++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      if (pts.length < 4000) pts.push(x, y);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && lab[q - 1] === k) { lab[q - 1] = -2; stack[top++] = q - 1; }
      if (x < sw - 1 && lab[q + 1] === k) { lab[q + 1] = -2; stack[top++] = q + 1; }
      if (y > 0 && lab[q - sw] === k) { lab[q - sw] = -2; stack[top++] = q - sw; }
      if (y < sh - 1 && lab[q + sw] === k) { lab[q + sw] = -2; stack[top++] = q + sw; }
    }
    // Una pieza es una mancha compacta. Las vetas de la madera, cables y bordes dan manchas finas o
    // huecas: ocupan poco de su rectángulo o son muy alargadas, y se descartan.
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const fill = area / (bw * bh), elong = Math.max(bw, bh) / Math.min(bw, bh);
    if (area > maxArea) { big.add(prepared[k].t.adj); continue; }
    if (area >= minArea && fill >= 0.35 && elong <= 5) comps.push({ k, area, sx, sy, sxx, syy, sxy, x0, y0, x1, y1, pts });
  }
  comps.sort((a, b) => b.area - a.area);
  vis.bigColor = big.size ? [...big].join(' y ') : '';

  const f = vis.w / sw;
  const prev = vis.objects;
  const next = comps.slice(0, 24).map(c => {
    const t = prepared[c.k].t;
    const u = (c.sx / c.area + 0.5) * f, v = (c.sy / c.area + 0.5) * f;
    const world = pixelToWorld(u, v);
    const obj = { targetId: t.id, name: t.name, rgb: t.rgb, u, v, area: c.area * f * f,
      box: { x: c.x0 * f, y: c.y0 * f, w: (c.x1 - c.x0 + 1) * f, h: (c.y1 - c.y0 + 1) * f },
      raw: world, world, id: 0, shape: blobShape(c, f, u, v) };
    // Seguimiento entre fotogramas: misma pieza = mismo color y cerca de donde estaba.
    let match = null, md = 30;
    prev.forEach(p => { if (p.targetId === t.id) { const d = Math.hypot(p.u - u, p.v - v); if (d < md) { md = d; match = p; } } });
    if (match) {
      obj.id = match.id;
      if (world && match.world) obj.world = { x: +(match.world.x * 0.5 + world.x * 0.5).toFixed(1), y: +(match.world.y * 0.5 + world.y * 0.5).toFixed(1) };
    } else obj.id = vis.nextId++;
    return obj;
  });
  vis.objects = next;

  const sel = selectedObject();
  state.detectedBlob = sel ? { u: sel.u, v: sel.v, worldX: sel.world ? sel.world.x : null, worldY: sel.world ? sel.world.y : null, count: sel.area } : null;
  feedMeasurement();
  vis.listeners.forEach(fn => { try { fn(vis.objects); } catch (_) {} });
}

// Forma de la pieza: rectángulo de área mínima que contiene la mancha (da el giro real también en
// piezas cuadradas, donde los momentos no definen orientación). Búsqueda gruesa cada 3° y fina cada 0,5°.
function minAreaRect(pts) {
  const n = pts.length / 2;
  const step = n > 700 ? Math.ceil(n / 700) : 1;
  const evalAt = deg => {
    const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let i = 0; i < n; i += step) {
      const x = pts[2 * i], y = pts[2 * i + 1];
      const a = x * c + y * s, b = -x * s + y * c;
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b;
    }
    return { deg, A: a1 - a0 + 0.3, B: b1 - b0 + 0.3 };   // + borde de píxel (los bordes suavizados ya suman)
  };
  let best = null;
  for (let d = 0; d < 90; d += 3) { const r = evalAt(d); if (!best || r.A * r.B < best.A * best.B) best = r; }
  for (let d = best.deg - 3; d <= best.deg + 3; d += 0.5) { const r = evalAt(d); if (r.A * r.B < best.A * best.B) best = r; }
  return best;
}

function blobShape(c, f, u, v) {
  const r = minAreaRect(c.pts);
  let th = r.deg * Math.PI / 180, L = r.A * f, W = r.B * f;
  if (W > L) { [L, W] = [W, L]; th += Math.PI / 2; }
  const e1 = { x: Math.cos(th), y: Math.sin(th) }, e2 = { x: -Math.sin(th), y: Math.cos(th) };
  const at = (a, b) => ({ x: u + a * e1.x + b * e2.x, y: v + a * e1.y + b * e2.y });
  const cornersPx = [at(L / 2, W / 2), at(L / 2, -W / 2), at(-L / 2, -W / 2), at(-L / 2, W / 2)];
  const shape = { cornersPx, lengthMm: null, widthMm: null, longYawDeg: null };
  if (state.homography) {
    const a1 = pixelToWorld(at(L / 2, 0).x, at(L / 2, 0).y), a2 = pixelToWorld(at(-L / 2, 0).x, at(-L / 2, 0).y);
    const b1 = pixelToWorld(at(0, W / 2).x, at(0, W / 2).y), b2 = pixelToWorld(at(0, -W / 2).x, at(0, -W / 2).y);
    if (a1 && a2 && b1 && b2) {
      let len = Math.hypot(a1.x - a2.x, a1.y - a2.y), wid = Math.hypot(b1.x - b2.x, b1.y - b2.y);
      let yaw = Math.atan2(a1.y - a2.y, a1.x - a2.x) * 180 / Math.PI;
      if (wid > len) { [len, wid] = [wid, len]; yaw = Math.atan2(b1.y - b2.y, b1.x - b2.x) * 180 / Math.PI; }
      shape.lengthMm = len; shape.widthMm = wid; shape.longYawDeg = ((yaw % 180) + 180) % 180;
    }
  }
  return shape;
}

// La pieza del color elegido: la más cercana a la que se seguía, o la más grande.
let lastSelected = null;
function selectedObject(targetId = vis.targetId) {
  const cands = vis.objects.filter(o => o.targetId === targetId);
  if (!cands.length) return null;
  let pick = cands[0];
  if (lastSelected && lastSelected.targetId === targetId) {
    const same = cands.find(o => o.id === lastSelected.id);
    if (same) pick = same;
  }
  lastSelected = pick;
  return pick;
}

function isReachable(world) {
  if (!world) return null;
  const now = performance.now();
  if (now - vis.reachCacheAt > 2000) { vis.reachCache.clear(); vis.reachCacheAt = now; }
  const key = `${Math.round(world.x / 4)},${Math.round(world.y / 4)}`;
  if (!vis.reachCache.has(key)) {
    const z = numVal('stkZBase', 25);
    const ok = ArmMath.inverseKinematics(world.x, world.y, z, numVal('stkPitch', -85), state.angles, 15).ok &&
      ArmMath.inverseKinematics(world.x, world.y, numVal('stkZSafe', 80), numVal('stkPitch', -85), state.angles, 15).ok;
    vis.reachCache.set(key, ok);
  }
  return vis.reachCache.get(key);
}

// ---------------------------------------------------------------- medición precisa
// Promedia la posición de la pieza durante varios fotogramas y descarta valores sueltos.
function measureObject(targetId, frames = 12, timeoutMs = 5000, near = null) {
  if (vis.measure) vis.measure.reject(new Error('Medición reemplazada por otra.'));
  return new Promise((resolve, reject) => {
    const job = { targetId, need: frames, samples: [], lastId: null, near, resolve, reject,
      timer: setTimeout(() => {
        if (vis.measure !== job) return;
        vis.measure = null;
        const t = targetById(targetId);
        reject(new Error(job.samples.length
          ? `Solo se vio la pieza ${t.adj} en ${job.samples.length} de ${frames} fotogramas: la imagen no es estable.`
          : `No se ve ninguna pieza ${t.adj} sobre la mesa calibrada.`));
      }, timeoutMs) };
    vis.measure = job;
  });
}

function feedMeasurement() {
  const job = vis.measure;
  if (!job) return;
  const cands = vis.objects.filter(o => o.targetId === job.targetId && o.raw);
  if (!cands.length) return;
  const nearest = p => cands.reduce((b, c) => (Math.hypot(c.raw.x - p.x, c.raw.y - p.y) < Math.hypot(b.raw.x - p.x, b.raw.y - p.y) ? c : b));
  const o = cands.find(c => c.id === job.lastId) || (job.near ? nearest(job.near) : cands[0]);
  if (job.near && Math.hypot(o.raw.x - job.near.x, o.raw.y - job.near.y) > 40) return;   // no es la pieza buscada
  job.lastId = o.id;
  job.samples.push({ x: o.raw.x, y: o.raw.y, shape: o.shape });
  if (job.samples.length < job.need) return;

  clearTimeout(job.timer);
  vis.measure = null;
  const stats = pts => {
    const x = pts.reduce((s, p) => s + p.x, 0) / pts.length, y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const std = Math.sqrt(pts.reduce((s, p) => s + (p.x - x) ** 2 + (p.y - y) ** 2, 0) / pts.length);
    return { x, y, std };
  };
  let s = stats(job.samples);
  const kept = job.samples.filter(p => Math.hypot(p.x - s.x, p.y - s.y) <= 2.5 * s.std + 1);
  s = stats(kept);
  // Forma: mediana de largo y ancho; orientación con media circular del ángulo doble (simetría de 180°).
  const sh = kept.map(p => p.shape).filter(q => q && q.widthMm !== null);
  const med = a => { const b = [...a].sort((m, n) => m - n); return b.length ? b[b.length >> 1] : null; };
  let yaw = null;
  if (sh.length) {
    // Media circular: periodo de 180° (rectángulo) o de 90° (cuadrado, largo y ancho se confunden).
    const period = med(sh.map(q => q.lengthMm)) / med(sh.map(q => q.widthMm)) < 1.15 ? 90 : 180;
    const k = 2 * Math.PI / period;
    const cx = sh.reduce((t, q) => t + Math.cos(q.longYawDeg * k), 0), cy = sh.reduce((t, q) => t + Math.sin(q.longYawDeg * k), 0);
    yaw = ((Math.atan2(cy, cx) / k) + period) % period;
  }
  job.resolve({ x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 10) / 10, std: s.std, n: kept.length, of: job.samples.length,
    widthMm: med(sh.map(q => q.widthMm)), lengthMm: med(sh.map(q => q.lengthMm)), longYawDeg: yaw });
}

async function observeAndMeasure() {
  const t = targetById(vis.targetId);
  if (!state.homography) throw new Error('Primero calibra la mesa con 4 puntos (o usa la cámara simulada).');
  if (state.camMode === 'none') throw new Error('Enciende la cámara primero.');
  if (!state.connected && !state.simMode) { state.simMode = true; updateConnectionUI(); }
  if (visEl.observeCheck.checked) {
    // Brazo vertical: así no tapa la mesa mientras la cámara mide.
    log('Levantando el brazo para que no tape la mesa…');
    await moveAndWait([state.angles[0], 90, 90, 90, state.angles[4], state.angles[5]]);
    await sleep(state.camMode === 'ip' ? 450 : 120);   // deja llegar fotogramas sin movimiento
  }
  log(`Midiendo la pieza ${t.adj}…`);
  const m = await measureObject(vis.targetId);
  if (m.std > 6) throw new Error(`La posición medida varía ±${m.std.toFixed(1)} mm: la pieza se mueve o la detección no es estable. Mejora la luz o baja la tolerancia de color.`);
  const size = m.widthMm ? `, ${m.lengthMm.toFixed(0)} × ${m.widthMm.toFixed(0)} mm, girada ${m.longYawDeg.toFixed(0)}°` : '';
  log(`Pieza ${t.adj} en X ${m.x} mm, Y ${m.y} mm${size} (±${m.std.toFixed(1)} mm, ${m.n}/${m.of} fotogramas).`, 'rx');
  el.visionReadout.textContent = `Medida: ${t.name} en X ${m.x} mm, Y ${m.y} mm${size}. Repetibilidad ±${m.std.toFixed(1)} mm.`;
  return m;
}

async function runVisionTask(btn, fn) {
  if (vis.busy) return;
  vis.busy = true; btn.disabled = true;
  try { await fn(); } catch (err) { log(err.message, 'err'); el.visionReadout.textContent = err.message; }
  finally { vis.busy = false; btn.disabled = false; }
}

async function goAboveObject() {
  const m = await observeAndMeasure();
  const ik = ArmMath.inverseKinematics(m.x, m.y, numVal('stkZSafe', 80), numVal('stkPitch', -85), state.angles, 15);
  if (!ik.ok) throw new Error(`La pieza está en (${m.x}, ${m.y}) mm, pero el brazo no llega: ${ik.reason}`);
  ik.angles[5] = state.angles[5];
  await moveAndWait(ik.angles);
  log('La pinza está encima de la pieza. Si no queda centrada, repite la calibración de la mesa.', 'rx');
}

async function autoPickAndStack() {
  const m = await observeAndMeasure();
  const objH = numVal('stkObjH', 22);
  const steps = ArmMath.generateStackRoutine({
    mode: 'stack', count: 1,
    srcX: m.x, srcY: m.y,
    dstX: numVal('stkDstX', 80), dstY: numVal('stkDstY', 150),
    zBase: numVal('stkZBase', 25) + state.autoStackLevel * objH,
    objHeight: objH,
    zSafe: numVal('stkZSafe', 80),
    pitch: numVal('stkPitch', -85),
    gripOpen: numVal('stkGripOpen', 110), gripClose: numVal('stkGripClose', 30),
    speed: state.speed
  });
  // generateStackRoutine usa zBase para recoger y para dejar: se recoge siempre a la altura de la mesa.
  const zTable = numVal('stkZBase', 25), pitch = numVal('stkPitch', -85);
  steps.slice(1, 3).forEach(st => {
    const ik = ArmMath.inverseKinematics(m.x, m.y, zTable, pitch, st.angles, 15);
    if (!ik.ok) throw new Error(`No se puede bajar a la pieza en (${m.x}, ${m.y}) mm: ${ik.reason}`);
    ik.angles[5] = st.angles[5]; st.angles = ik.angles;
  });
  state.autoStackLevel++;
  state.steps = steps;
  saveStepsToStorage();
  renderSteps();
  runSequence();
  log(`Recogiendo la pieza en (${m.x}, ${m.y}) mm y apilándola en el nivel ${state.autoStackLevel}.`, 'rx');
}

// ---------------------------------------------------------------- dibujo
function drawSimScene(ctx) {
  ctx.fillStyle = '#E9ECEF'; ctx.fillRect(0, 0, vis.w, vis.h);
  const quad = CAL_WORLD_PTS.map(p => simWorldToPixel(p.x, p.y));
  if (quad.every(Boolean)) {
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath(); quad.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill();
  }
  [...state.simBlocks].sort((a, b) => (a.z || 0) - (b.z || 0)).forEach(b => {
    const l = (b.l || 20) / 2, w = (b.w || 20) / 2, yr = (b.yaw || 0) * Math.PI / 180;
    const c = [[l, w], [l, -w], [-l, -w], [-l, w]].map(([a, d]) =>
      simWorldToPixel(b.x + a * Math.cos(yr) - d * Math.sin(yr), b.y + a * Math.sin(yr) + d * Math.cos(yr)));
    if (!c.every(Boolean)) return;
    ctx.fillStyle = cssRgb(b.rgb);
    ctx.beginPath(); c.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill();
    if (b.z) { ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.stroke(); }
  });
}

function drawPolyline(ctx, pts, close) {
  ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); if (close) ctx.closePath(); ctx.stroke();
}

function drawTag(ctx, x, y, text, color, bg = 'rgba(255,255,255,0.92)') {
  ctx.font = `600 12px ${UI_FONT}`;
  const w = ctx.measureText(text).width + 10;
  const tx = Math.max(2, Math.min(vis.w - w - 2, x)), ty = Math.max(2, y - 20);
  ctx.fillStyle = bg; ctx.fillRect(tx, ty, w, 18);
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(tx + 0.5, ty + 0.5, w - 1, 17);
  ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(text, tx + 5, ty + 9.5);
  ctx.textBaseline = 'alphabetic';
}

function drawOverlays(ctx) {
  // Mesa calibrada: rectángulo de calibración y rejilla cada 20 mm.
  if (vis.homInv && state.calStep < 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(29,90,166,0.35)'; ctx.lineWidth = 1;
    for (let x = -60; x <= 60; x += 20) drawPolyline(ctx, [worldToPixel(x, 110), worldToPixel(x, 210)].filter(Boolean));
    for (let y = 130; y <= 190; y += 20) drawPolyline(ctx, [worldToPixel(-80, y), worldToPixel(80, y)].filter(Boolean));
    ctx.strokeStyle = 'rgba(29,90,166,0.85)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
    const quad = CAL_WORLD_PTS.map(p => worldToPixel(p.x, p.y));
    if (quad.every(Boolean)) drawPolyline(ctx, quad, true);
    ctx.setLineDash([]);
    // Base del brazo y punta de la pinza proyectadas en la mesa.
    const base = worldToPixel(0, 0);
    if (base && base.x > -40 && base.x < vis.w + 40 && base.y > -40 && base.y < vis.h + 40) {
      ctx.fillStyle = INK.servo; ctx.beginPath(); ctx.arc(base.x, base.y, 5, 0, Math.PI * 2); ctx.fill();
      drawTag(ctx, base.x + 8, base.y, 'base', INK.graphite);
    }
    const fk = ArmMath.forwardKinematics(state.visualAngles);
    const tip = worldToPixel(fk.x, fk.y);
    if (tip && tip.x > 0 && tip.x < vis.w && tip.y > 0 && tip.y < vis.h) {
      ctx.strokeStyle = INK.graphite; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(tip.x - 9, tip.y); ctx.lineTo(tip.x + 9, tip.y); ctx.moveTo(tip.x, tip.y - 9); ctx.lineTo(tip.x, tip.y + 9); ctx.stroke();
      ctx.beginPath(); ctx.arc(tip.x, tip.y, 5, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  // Objetos detectados
  if (state.calStep < 0) {
    vis.objects.forEach(o => {
      const selected = lastSelected && o.id === lastSelected.id && o.targetId === vis.targetId;
      const ink = inkRgb(o.rgb);
      ctx.strokeStyle = ink; ctx.lineWidth = selected ? 3 : 1.5;
      drawPolyline(ctx, o.shape.cornersPx, true);   // contorno orientado de la pieza
      ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(o.u, o.v, 3, 0, Math.PI * 2); ctx.fill();
      let text = o.name;
      if (o.world) {
        text += `  ${Math.round(o.world.x)}, ${Math.round(o.world.y)} mm`;
        if (selected && o.shape.widthMm) text += `  ${Math.round(o.shape.lengthMm)}×${Math.round(o.shape.widthMm)}`;
        if (isReachable(o.world) === false) text += '  fuera de alcance';
      }
      drawTag(ctx, o.box.x, o.box.y, text, isReachable(o.world) === false ? INK.servo : ink);
    });
  }

  if (typeof drawAutoOverlay === 'function') drawAutoOverlay(ctx);

  // Medición en curso
  if (vis.measure) {
    const k = vis.measure.samples.length / vis.measure.need;
    ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fillRect(0, vis.h - 24, vis.w, 24);
    ctx.fillStyle = INK.blue; ctx.fillRect(0, vis.h - 4, vis.w * k, 4);
    ctx.fillStyle = INK.graphite; ctx.font = `12px ${UI_FONT}`; ctx.textAlign = 'left';
    ctx.fillText(`Midiendo: ${vis.measure.samples.length} de ${vis.measure.need} fotogramas`, 8, vis.h - 9);
  }

  // Calibración: puntos marcados y aviso
  if (state.calStep >= 0) {
    state.calPixels.forEach((p, idx) => {
      const q = fromNorm(p);
      ctx.fillStyle = INK.brass; ctx.beginPath(); ctx.arc(q.x, q.y, 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = INK.graphite; ctx.font = `600 12px ${UI_FONT}`; ctx.textAlign = 'left';
      ctx.fillText(`P${idx + 1}`, q.x + 8, q.y - 6);
    });
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(0, 0, vis.w, 28);
    ctx.fillStyle = INK.graphite; ctx.font = `600 13px ${UI_FONT}`; ctx.textAlign = 'left';
    ctx.fillText(`Haz clic en la esquina ${state.calStep + 1} de 4: ${CAL_WORLD_PTS[state.calStep].label}`, 10, 19);
  }
}

function drawCameraMessage(ctx, title, detail, veil) {
  if (veil) { ctx.fillStyle = 'rgba(246,247,248,0.78)'; ctx.fillRect(0, 0, vis.w, vis.h); }
  else { ctx.fillStyle = '#F6F7F8'; ctx.fillRect(0, 0, vis.w, vis.h); }
  ctx.textAlign = 'center';
  ctx.fillStyle = INK.graphite; ctx.font = `600 15px ${UI_FONT}`;
  ctx.fillText(title, vis.w / 2, vis.h / 2 - 6);
  if (detail) {
    ctx.fillStyle = INK.muted; ctx.font = `12px ${UI_FONT}`;
    ctx.fillText(detail.length > 90 ? detail.slice(0, 88) + '…' : detail, vis.w / 2, vis.h / 2 + 16);
  }
}

// Analiza la imagen actual: con cada fotograma del celular, o ~15 veces por segundo en las demás fuentes.
let lastVisualServoTime = 0;
function runDetection() {
  if (state.calStep >= 0) return;
  const src = currentSource();
  if (!src) return;
  fitCanvas(src.w, src.h);
  try { detectObjects(src.img); vis.readable = true; }
  catch (_) { vis.readable = false; vis.objects = []; state.detectedBlob = null; return; }

  // Seguir la pieza en vivo
  const sel = state.detectedBlob;
  const now = performance.now();
  if (state.visualServoActive && sel && sel.worldX !== null && now - lastVisualServoTime > 220) {
    lastVisualServoTime = now;
    const ik = ArmMath.inverseKinematics(sel.worldX, sel.worldY, numVal('stkZSafe', 80) + 15, -80, state.angles, 20);
    if (ik.ok) setAllAngles(ik.angles, 12);
  }
}
setInterval(() => { if (state.camMode === 'sim' || state.camMode === 'webcam') runDetection(); }, 66);
setInterval(() => updateVisionUI(performance.now()), 250);

// Dibujo en pantalla (solo cuando la página está a la vista)
function processVisionLoop() {
  const ctx = vis.ctx;
  const now = performance.now();
  const src = currentSource();
  if (src) {
    fitCanvas(src.w, src.h);
    ctx.drawImage(src.img, 0, 0, vis.w, vis.h);
    drawOverlays(ctx);
  } else {
    fitCanvas(16, 9);
  }

  // Avisos sobre la imagen
  if (state.camMode === 'none') {
    drawCameraMessage(ctx, 'Cámara apagada', 'Conecta DroidCam en la pestaña Cámara.');
  } else if (state.camMode === 'ip' && viaLocalServer()) {
    const cam = vis.cam;
    const age = now - cam.lastFrameAt;
    if (!cam.serverUp) drawCameraMessage(ctx, 'Se cerró servidor.py', 'Vuelve a abrir INICIAR_WEB.bat; la cámara se reconectará sola.', !!src);
    else if (!cam.gotAny) drawCameraMessage(ctx, `Conectando con el celular ${cam.ip}…`, cam.error || 'Abre la app DroidCam en el celular.', false);
    else if (age > STALE_MS) drawCameraMessage(ctx, `Sin imagen hace ${Math.round(age / 1000)} s, reconectando…`, cam.error, true);
  } else if (!src && state.camMode !== 'sim') {
    drawCameraMessage(ctx, 'Esperando imagen…', '');
  }

  requestAnimationFrame(processVisionLoop);
}

// ---------------------------------------------------------------- estado y lista de objetos
function cameraState(now) {
  const cam = vis.cam;
  switch (state.camMode) {
    case 'none': return ['off', 'Cámara apagada'];
    case 'sim': return ['live', 'Cámara simulada'];
    case 'webcam': return el.camVideo.readyState >= 2 ? ['live', 'En vivo, cámara del PC'] : ['wait', 'Abriendo cámara…'];
    default:
      if (!viaLocalServer()) return el.ipCamImg.naturalWidth > 0 ? ['wait', 'Solo vista: abre INICIAR_WEB.bat'] : ['wait', 'Conectando…'];
      if (!cam.serverUp) return ['error', 'Sin servidor local'];
      if (cam.gotAny && now - cam.lastFrameAt < STALE_MS) return ['live', `En vivo, ${Math.round(cam.fps)} fps`];
      return ['wait', cam.gotAny ? 'Reconectando…' : 'Conectando…'];
  }
}

function updateVisionUI(now) {
  // fps reales recibidos
  const dt = (now - vis.fpsAt) / 1000;
  if (dt >= 1) { vis.cam.fps = vis.cam.frames / dt; vis.cam.frames = 0; vis.fpsAt = now; }

  const [st, text] = cameraState(now);
  visEl.chip.dataset.state = st;
  visEl.chipText.textContent = text;

  if (state.camMode === 'ip' && viaLocalServer()) {
    const cam = vis.cam;
    if (!cam.serverUp) setDroidHint('No responde servidor.py. Ábrelo de nuevo con INICIAR_WEB.bat y no cierres su ventana.', true);
    else if (cam.gotAny && now - cam.lastFrameAt < STALE_MS) setDroidHint(`Cámara del celular conectada (${cam.ip}:${cam.port}). Si se corta, vuelve a conectar sola.`);
    else if (cam.error) setDroidHint(`Sin imagen: ${cam.error}. Se sigue intentando cada pocos segundos.`, false);
  }

  // Lectura de la pieza elegida
  if (!vis.measure && !vis.busy) {
    const t = targetById(vis.targetId);
    const sel = selectedObject();
    if (state.camMode === 'none') el.visionReadout.textContent = 'Enciende la cámara para que el brazo vea la mesa.';
    else if (!vis.readable) el.visionReadout.textContent = 'El navegador no deja analizar este vídeo. Abre la web con INICIAR_WEB.bat.';
    else if (!sel) el.visionReadout.textContent = `No se ve ninguna pieza ${t.adj}. Haz clic sobre una pieza en la imagen para enseñar su color.`;
    else if (!sel.world) el.visionReadout.textContent = `Pieza ${t.adj} detectada. Calibra la mesa para saber dónde está en milímetros.`;
    else {
      const reach = isReachable(sel.world);
      el.visionReadout.textContent = `Pieza ${t.adj} en X ${sel.world.x} mm, Y ${sel.world.y} mm` +
        (reach === false ? '. Está fuera del alcance del brazo.' : '. El brazo puede alcanzarla.');
    }
  }

  // Tabla de objetos vistos
  const rows = vis.objects.slice(0, 8).map(o => {
    const reach = isReachable(o.world);
    const pos = o.world ? `${o.world.x.toFixed(0)}, ${o.world.y.toFixed(0)}` : 'sin calibrar';
    const sel = o.targetId === vis.targetId && lastSelected && o.id === lastSelected.id;
    return `<button type="button" class="obj-row${sel ? ' is-selected' : ''}" data-target="${o.targetId}">
      <span class="obj-swatch" style="background:${cssRgb(o.rgb)}"></span>
      <span class="obj-name">${o.name}</span>
      <span class="obj-pos">${pos}${o.world ? ' mm' : ''}</span>
      <span class="obj-reach${reach === false ? ' is-out' : ''}">${reach === null ? '' : reach ? 'alcanzable' : 'fuera de alcance'}</span>
    </button>`;
  }).join('');
  const empty = state.camMode === 'none' ? '' : '<p class="obj-empty">No se ven piezas de colores sobre la mesa.</p>';
  const html = rows || empty;
  if (visEl.objectList.dataset.html !== html) { visEl.objectList.innerHTML = html; visEl.objectList.dataset.html = html; }
}

// ---------------------------------------------------------------- eventos
el.visionCanvas.addEventListener('click', e => {
  const rect = el.visionCanvas.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * vis.w;
  const y = ((e.clientY - rect.top) / rect.height) * vis.h;

  if (state.calStep >= 0) {
    state.calPixels.push(toNorm(x, y));
    state.calStep++;
    if (state.calStep === 4) {
      const H = ArmMath.computeHomography(state.calPixels, CAL_WORLD_PTS.map(p => ({ x: p.x, y: p.y })));
      if (H && invert3(H)) {
        setHomography(H, state.camMode !== 'sim');
        log('Mesa calibrada. La rejilla azul debe coincidir con la hoja de la mesa.', 'rx');
      } else {
        log('Los 4 puntos no forman un rectángulo válido. Vuelve a calibrar.', 'err');
      }
      state.calStep = -1;
      state.calPixels = [];
    }
    return;
  }

  // Cuentagotas: promedio de 3x3 píxeles de la imagen reducida.
  try {
    const f = vis.small.width / vis.w;
    const sx = Math.max(1, Math.min(vis.small.width - 2, Math.round(x * f))), sy = Math.max(1, Math.min(vis.small.height - 2, Math.round(y * f)));
    const d = vis.sctx.getImageData(sx - 1, sy - 1, 3, 3).data;
    const rgb = [0, 1, 2].map(c => { let s = 0; for (let i = 0; i < 9; i++) s += d[i * 4 + c]; return Math.round(s / 9); });
    const custom = targetById('muestra');
    if (custom) custom.rgb = rgb; else vis.targets.push({ id: 'muestra', name: 'Muestra', adj: 'del color aprendido', rgb });
    selectTarget('muestra');
    log(`Color de la pieza aprendido: RGB(${rgb.join(', ')}).`);
  } catch (_) {
    log('No se puede leer el color de este vídeo. Abre la web con INICIAR_WEB.bat.', 'err');
  }
});

document.querySelectorAll('.color-chip').forEach(ch => ch.addEventListener('click', () => selectTarget(ch.dataset.target)));
visEl.objectList.addEventListener('click', e => { const row = e.target.closest('.obj-row'); if (row) selectTarget(row.dataset.target); });

el.colorTolSlider.addEventListener('input', e => { state.colorTol = parseInt(e.target.value, 10); });
el.btnStartCam.addEventListener('click', startWebcam);
el.btnDroidCam.addEventListener('click', startDroidCam);
document.getElementById('btnDroidFind')?.addEventListener('click', () => droidSearch(true));

// La IP del celular puede cambiar (el router la reparte de nuevo al reiniciar el Wi-Fi o el celular).
// Si la cámara deja de responder un rato, se busca DroidCam en la red y se cambia a la IP nueva sola.
const droidFind = { busy: false, lastAt: 0, fails: 0 };
function droidMaybeSearch(cam) {
  const sinImagen = performance.now() - (cam.lastFrameAt || cam.startedAt || 0);
  const perdida = /no responde|no se llega|rechaza|timed out|unreachable/i.test(cam.error || '');
  const espera = Math.min(600000, 60000 * 2 ** droidFind.fails);
  if (perdida && sinImagen > 10000 && performance.now() - droidFind.lastAt > espera) droidSearch(false);
}
async function droidSearch(manual) {
  if (droidFind.busy || !viaLocalServer()) return;
  droidFind.busy = true; droidFind.lastAt = performance.now();
  const antes = el.droidIp.value.trim();
  const port = parseInt(el.droidPort.value, 10) || 4747;
  setDroidHint('Buscando el celular con DroidCam en la red Wi-Fi…');
  try {
    const r = await fetch(`/cam/buscar?port=${port}&antes=${encodeURIComponent(antes)}`, { cache: 'no-store' });
    const j = await r.json();
    const hit = (j.encontrados || [])[0];
    droidFind.fails = hit ? 0 : droidFind.fails + 1;
    if (!hit && performance.now() - (vis.cam.lastFrameAt || 0) < 4000) {
      droidFind.fails = 0;   // la cámara volvió mientras se buscaba: no hay nada que avisar
    } else if (!hit) {
      setDroidHint(`No encontré DroidCam en la red (${(j.redes || []).join(', ') || 'sin red'}). Abre la app en el celular, deja la pantalla encendida y comprueba que esté en la misma Wi-Fi que el PC.`, true);
    } else if (hit.ip === antes) {
      if (manual) setDroidHint(`El celular sigue en ${antes}. Si no se ve, cierra y abre la app DroidCam.`);
      if (manual) startDroidCam();
    } else {
      el.droidIp.value = hit.ip;
      log(`La IP del celular cambió de ${antes} a ${hit.ip}: reconectando la cámara.`, 'rx');
      startDroidCam();
      setDroidHint(`Encontré el celular en ${hit.ip} (antes ${antes}). Conectado de nuevo.`);
    }
  } catch (err) {
    setDroidHint('No se pudo buscar el celular: ' + err.message, true);
  } finally {
    droidFind.busy = false;
  }
}
el.btnSimCam.addEventListener('click', startSimCamera);
visEl.btnCamOff.addEventListener('click', () => { stopCamera(); setDroidHint('Cámara apagada. DroidCam queda libre para otros programas.'); });

el.btnCalHomography.addEventListener('click', () => {
  if (state.camMode === 'none') return log('Primero enciende una cámara o la cámara simulada.', 'err');
  state.calStep = 0;
  state.calPixels = [];
  log('Calibración: haz clic en las 4 esquinas de la hoja, en el orden que indica la imagen.');
});

el.btnVisualServo.addEventListener('click', () => {
  if (!state.homography) return log('Primero calibra la mesa (o usa la cámara simulada).', 'err');
  state.visualServoActive = !state.visualServoActive;
  el.btnVisualServo.textContent = state.visualServoActive ? 'Dejar de seguir' : 'Seguir pieza';
  if (state.visualServoActive && !state.connected && !state.simMode) { state.simMode = true; updateConnectionUI(); }
});

visEl.btnMeasure.addEventListener('click', () => runVisionTask(visEl.btnMeasure, observeAndMeasure));
visEl.btnGoAbove.addEventListener('click', () => runVisionTask(visEl.btnGoAbove, goAboveObject));
el.btnAutoPickStack.addEventListener('click', () => runVisionTask(el.btnAutoPickStack, autoPickAndStack));

// Al recargar la página no se suelta la cámara: el servidor la mantiene 15 s y la reutiliza al instante.

// ---------------------------------------------------------------- inicio
function initVision() {
  loadHomography();
  selectTarget(vis.targetId);
  populateCameras();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('robotarm_droidcam') || 'null'); } catch (_) {}
  if (saved) { el.droidIp.value = saved.ip; el.droidPort.value = saved.port; }
  // Los ojos del brazo se encienden solos al abrir la web con servidor.py.
  if (viaLocalServer()) startDroidCam();
  else setDroidHint('Abre la web con INICIAR_WEB.bat para ver y analizar la cámara del celular.', true);
  requestAnimationFrame(processVisionLoop);
}
initVision();
