// operar.js: modo simple guiado por la cámara.
// 1) La cámara del celular en grande.  2) El brazo se ubica solo respecto a la cámara.
// 3) Cuenta las piezas que ve y pide una tarea: apilar o desapilar en el punto que se toque en la imagen.
// Reutiliza la visión (vision.js), el agarre y la protección (autonomy.js, protection.js).

const VIEW_KEY = 'robotarm_view';
const LOCATE_KEY = 'robotarm_locate_v1';

const op = {
  mode: 'idle',          // idle · handover · locating · pickStackDest · stackReady · pickTower · pickUnstackDest · unstackReady · running · finished
  task: null,            // 'stack' | 'unstack' | 'locate'
  dest: null,            // {x, y} mm: dónde va la torre o dónde dejar las piezas
  tower: null,           // {x, y} mm: torre a desarmar
  towerN: 2,
  pieceW: 20,            // ancho de la pieza que se usa para ubicar el brazo (mm)
  total: 0,              // piezas al empezar una tarea
  progress: '',
  message: '', messageKind: '',
  lastTower: null,       // última torre construida: {x, y, n}
  locate: null           // {rms, n, at}
};
try { op.locate = JSON.parse(localStorage.getItem(LOCATE_KEY) || 'null'); } catch (_) {}

const opEl = {
  panel: document.getElementById('opPanel'),
  body: document.getElementById('opBody'),
  toggle: document.getElementById('btnViewToggle'),
  wrap: document.querySelector('.vision-canvas-wrap')
};

// ---------------------------------------------------------------- vista simple / avanzada
function setView(view) {
  document.body.classList.toggle('simple', view === 'simple');
  opEl.toggle.textContent = view === 'simple' ? 'Modo avanzado' : 'Modo simple';
  localStorage.setItem(VIEW_KEY, view);
}
opEl.toggle.addEventListener('click', () => setView(document.body.classList.contains('simple') ? 'advanced' : 'simple'));
setView(localStorage.getItem(VIEW_KEY) || 'simple');

// ---------------------------------------------------------------- utilidades
const plural = (t, n) => {
  if (n === 1) return t.adj;
  if (t.id === 'muestra') return t.adj;
  return /[ae]$/.test(t.adj) ? t.adj + 's' : t.adj + 'es';
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const camLive = () => cameraState(performance.now())[0] === 'live';

// Piezas que cuentan: con la mesa ubicada se ignora lo que está pegado a la base (el propio brazo).
function visiblePieces() {
  return vis.objects.filter(o => !o.world || Math.hypot(o.world.x, o.world.y) > 90);
}

function countSummary(list) {
  const by = new Map();
  list.forEach(o => by.set(o.targetId, (by.get(o.targetId) || 0) + 1));
  return [...by.entries()].map(([id, n]) => {
    const t = targetById(id) || { id, adj: id, rgb: [150, 150, 150] };
    return { id, n, text: `${n} ${plural(t, n)}`, rgb: t.rgb };
  });
}

function canvasPoint(e) {
  const rect = el.visionCanvas.getBoundingClientRect();
  return { x: ((e.clientX - rect.left) / rect.width) * vis.w, y: ((e.clientY - rect.top) / rect.height) * vis.h };
}

function say(message, kind = '') { op.message = message; op.messageKind = kind; render(true); }

// ---------------------------------------------------------------- homografía por mínimos cuadrados
const mul3 = (A, B) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]));
function normalizer(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const d = pts.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / pts.length || 1;
  const k = Math.SQRT2 / d;
  return { T: [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1], Tinv: [1 / k, 0, cx, 0, 1 / k, cy, 0, 0, 1], k, cx, cy };
}
// N ≥ 4 pares píxel (0..1000) → mm de la mesa. Normalización de Hartley para que el sistema sea estable.
function fitHomography(src, dst) {
  const ns = normalizer(src), nd = normalizer(dst);
  const S = src.map(p => ({ x: ns.k * (p.x - ns.cx), y: ns.k * (p.y - ns.cy) }));
  const D = dst.map(p => ({ x: nd.k * (p.x - nd.cx), y: nd.k * (p.y - nd.cy) }));
  const M = Array.from({ length: 8 }, () => new Array(8).fill(0)), v = new Array(8).fill(0);
  const add = (row, rhs) => { for (let i = 0; i < 8; i++) { v[i] += row[i] * rhs; for (let j = 0; j < 8; j++) M[i][j] += row[i] * row[j]; } };
  S.forEach((s, i) => {
    const d = D[i];
    add([s.x, s.y, 1, 0, 0, 0, -s.x * d.x, -s.y * d.x], d.x);
    add([0, 0, 0, s.x, s.y, 1, -s.x * d.y, -s.y * d.y], d.y);
  });
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]]; [v[c], v[piv]] = [v[piv], v[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = c + 1; r < 8; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k < 8; k++) M[r][k] -= f * M[c][k]; v[r] -= f * v[c]; }
  }
  const h = new Array(8);
  for (let r = 7; r >= 0; r--) { let s = v[r]; for (let k = r + 1; k < 8; k++) s -= M[r][k] * h[k]; h[r] = s / M[r][r]; }
  const H = mul3(mul3(nd.Tinv, [...h, 1]), ns.T);
  return H.map(x => x / H[8]);
}

// ---------------------------------------------------------------- análisis en píxeles (antes de ubicar el brazo)
function scanPixels(frames = 6, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const snaps = [];
    const finish = () => {
      vis.listeners.delete(onFrame); clearTimeout(timer);
      const cl = [];
      snaps.forEach(list => list.forEach(o => {
        let c = cl.find(k => k.targetId === o.targetId && Math.hypot(k.u - o.u, k.v - o.v) < 10);
        if (!c) { c = { targetId: o.targetId, u: 0, v: 0, su: 0, sv: 0, area: 0, n: 0 }; cl.push(c); }
        c.su += o.u; c.sv += o.v; c.area += o.area; c.n++; c.u = c.su / c.n; c.v = c.sv / c.n;
      }));
      resolve(cl.filter(c => c.n >= Math.ceil(snaps.length * 0.6)).map(c => ({ ...c, area: c.area / c.n })));
    };
    const onFrame = objs => { snaps.push(objs.map(o => ({ targetId: o.targetId, u: o.u, v: o.v, area: o.area }))); if (snaps.length >= frames) finish(); };
    const timer = setTimeout(() => {
      if (snaps.length >= 3) return finish();
      vis.listeners.delete(onFrame);
      reject(new Error('La cámara no está enviando imágenes.'));
    }, timeoutMs);
    vis.listeners.add(onFrame);
  });
}

// ---------------------------------------------------------------- tareas con el mecanismo del modo automático
function beginTask(kind) {
  if (auto.running) return null;
  if (!state.connected && !state.simMode) { state.simMode = true; updateConnectionUI(); }
  stopSequence();
  state.visualServoActive = false;
  Object.assign(auto, { running: true, skip: [], attempts: new Map(), usedSlots: [] });
  auto.stats = { ok: 0, fail: 0, lastStd: null, lastCycleMs: null };
  updateAutoButtons();
  op.task = kind; op.mode = kind === 'locate' ? 'locating' : 'running';
  op.message = ''; op.progress = '';
  render(true);
  return ++auto.token;
}
function endTask(token, message, kind) {
  if (token !== auto.token) return;
  auto.running = false; auto.plan = null; protect.carrying = false;
  updateAutoButtons();
  op.mode = 'finished'; op.progress = '';
  say(message, kind);
}

// Pinza abierta delante del brazo para que el operador ponga la pieza.
async function handoverPose() {
  const token = beginTask('locate');
  if (!token) return;
  op.mode = 'handover';
  try {
    const open = gripAngleFor(Math.min(auto.cfg.grip.maxMm, op.pieceW + auto.cfg.grip.clearanceMm));
    await autoMoveTo(token, 0, 150, 70, 90, open);
    render(true);
  } catch (err) {
    endTask(token, err instanceof AutoAbort ? 'Ubicación cancelada.' : `No se pudo preparar la pinza: ${err.message}`, 'error');
  }
}

// Ubicación automática: el brazo deja una pieza en 6 puntos conocidos y la cámara ve dónde quedó.
async function locateArm() {
  const token = auto.token;
  op.mode = 'locating';
  const objH = numVal('stkObjH', 22);
  const zSafe = numVal('stkZSafe', 80);
  const zg = zGraspFor(objH);
  const g = auto.cfg.grip;
  const openDeg = gripAngleFor(Math.min(g.maxMm, op.pieceW + g.clearanceMm));
  const holdDeg = gripAngleFor(Math.max(0, op.pieceW - Math.min(6, g.squeezeMm)));
  const slow = Math.min(50, Math.round(state.speed * 1.6));
  if (typeof learn !== 'undefined') learn.bypass = true;   // la ubicación usa el modelo sin correcciones
  try {
    // En la simulación se "pone" la pieza en la pinza.
    if (state.camMode === 'sim') {
      const fk = ArmMath.forwardKinematics(state.visualAngles);
      state.simBlocks.push({ x: fk.x, y: fk.y, z: Math.max(0, fk.z - objH / 2), w: op.pieceW, l: op.pieceW, h: objH,
        yaw: jawCloseDir(state.visualAngles) - 90, rgb: [220, 45, 45], label: 'Ubicación' });
    }
    await autoGrip(token, holdDeg, 500);
    protect.carrying = true;

    const band = reachBand();
    if (!band) throw new Error('el brazo no alcanza la mesa con la pinza vertical; revisa las medidas en Modo avanzado → Calibración');
    // Candidatos repartidos por toda la zona alcanzable, ordenados para que los primeros queden lo más
    // separados posible (mejor geometría para la homografía). Si uno está ocupado se pasa al siguiente.
    const cands = [];
    [0.2, 0.5, 0.8].forEach(f => [45, 68, 90, 112, 135].forEach(a => {
      const r = band.min + f * (band.max - band.min);
      const c = { x: r1a(r * Math.cos(a * Math.PI / 180)), y: r1a(r * Math.sin(a * Math.PI / 180)) };
      if (safeColumn(c.x, c.y, zg, protect.cfg.payloadG)) cands.push(c);
    }));
    const order = [];
    if (cands.length) order.push(cands.reduce((a, b) => (b.x < a.x ? b : a)));
    while (order.length < cands.length) {
      let best = null, bestD = -1;
      cands.forEach(c => { if (order.includes(c)) return; const d = Math.min(...order.map(t => dist(t, c))); if (d > bestD) { bestD = d; best = c; } });
      order.push(best);
    }
    const WANT = 6;
    const pairs = [];
    let skipped = 0;

    for (const t of order) {
      if (pairs.length >= WANT) break;
      const label = `Punto ${pairs.length + 1} de ${WANT}`;
      op.progress = `${label}: mirando si (${t.x}, ${t.y}) mm está libre`;
      render(true);
      await autoObserve(token);
      const before = await scanPixels();
      // Quieto encima del punto: la cámara ve la pieza que lleva y comprueba que no tape otra.
      await autoMoveTo(token, t.x, t.y, zSafe, 90, holdDeg);
      await sleep(state.camMode === 'ip' ? 500 : 150);
      const hover = await scanPixels(4);
      const held = hover.filter(b => !before.some(a => a.targetId === b.targetId && Math.hypot(a.u - b.u, a.v - b.v) < 18))
        .sort((a, b) => b.area - a.area)[0];
      if (!held) { skipped++; log(`Ubicar: la cámara no ve la pinza sobre (${t.x}, ${t.y}) mm; pruebo otro punto.`, 'err'); continue; }
      const side = Math.sqrt(held.area);
      if (before.some(a => Math.hypot(a.u - held.u, a.v - held.v) < side * 2.4)) { skipped++; continue; }

      op.progress = `${label}: dejando la pieza en (${t.x}, ${t.y}) mm`;
      render(true);
      await autoMoveTo(token, t.x, t.y, zg + 20, 90, holdDeg);
      await autoMoveTo(token, t.x, t.y, zg, 90, holdDeg, slow);
      await autoGrip(token, openDeg, 300);
      protect.carrying = false;
      await autoMoveTo(token, t.x, t.y, zSafe, 90, openDeg);
      await autoObserve(token);
      op.progress = `${label}: buscando la pieza en la imagen`;
      render(true);
      const after = await scanPixels();
      // La pieza es la mancha nueva más cercana a donde se vio la pinza.
      const fresh = after.filter(b => b.targetId === held.targetId && !before.some(a => a.targetId === b.targetId && Math.hypot(a.u - b.u, a.v - b.v) < 18))
        .sort((a, b) => Math.hypot(a.u - held.u, a.v - held.v) - Math.hypot(b.u - held.u, b.v - held.v))[0];
      if (!fresh || Math.hypot(fresh.u - held.u, fresh.v - held.v) > side * 3) {
        // Sin verla no se sabe dónde quedó: bajar a ciegas podría chocar.
        if (pairs.length >= 4) { log(`Ubicar: no vi la pieza en (${t.x}, ${t.y}) mm; termino con ${pairs.length} puntos.`, 'err'); break; }
        throw new Error(`no vi la pieza después de dejarla en (${t.x}, ${t.y}) mm. Recógela y vuelve a intentarlo`);
      }
      pairs.push({ px: toNorm(fresh.u, fresh.v), w: t });
      // Volver a cogerla para el siguiente punto.
      if (pairs.length < WANT && order.indexOf(t) < order.length - 1) {
        await autoMoveTo(token, t.x, t.y, zg + 20, 90, openDeg);
        await autoMoveTo(token, t.x, t.y, zg, 90, openDeg, slow);
        await autoGrip(token, holdDeg, 350);
        protect.carrying = true;
        await autoMoveTo(token, t.x, t.y, zSafe, 90, holdDeg);
      }
    }
    if (protect.carrying) {
      // Se acabaron los puntos con la pieza aún en la pinza: dejarla en el último punto bueno.
      const last = pairs.length ? pairs[pairs.length - 1].w : null;
      if (last) {
        await autoMoveTo(token, last.x, last.y, zSafe, 90, holdDeg);
        await autoMoveTo(token, last.x, last.y, zg, 90, holdDeg, slow);
        await autoGrip(token, openDeg, 300);
        protect.carrying = false;
        await autoMoveTo(token, last.x, last.y, zSafe, 90, openDeg);
      }
    }
    await autoObserve(token);
    if (skipped) log(`Ubicar: ${skipped} punto(s) ocupados o fuera de la imagen, se usaron otros.`);
    if (pairs.length < 4) throw new Error(`solo encontré ${pairs.length} sitios libres y visibles (hacen falta 4). Retira piezas de delante del brazo o aleja el celular para que se vea toda la zona`);
    const targets = order;
    const H = fitHomography(pairs.map(p => p.px), pairs.map(p => p.w));
    if (!H || !invert3(H)) throw new Error('los puntos vistos no son coherentes; vuelve a intentarlo con buena luz');
    const errs = pairs.map(p => { const w = ArmMath.applyHomography(H, p.px.x, p.px.y); return w ? dist(w, p.w) : 99; });
    // Con 4 puntos el ajuste es exacto y el error no dice nada; se informa solo con 5 o más.
    const rms = pairs.length > 4 ? Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length) : null;
    setHomography(H, state.camMode !== 'sim');
    // La cámara se recalculó: lo aprendido con la ubicación anterior ya no vale.
    if (typeof learn !== 'undefined' && learn.samples.length) forgetLearning();
    op.locate = { rms: rms === null ? null : Math.round(rms * 10) / 10, n: pairs.length, at: Date.now() };
    localStorage.setItem(LOCATE_KEY, JSON.stringify(op.locate));
    const errTxt = rms === null ? 'sin margen para estimar el error' : `error medio ${String(op.locate.rms).replace('.', ',')} mm`;
    log(`Brazo ubicado con ${pairs.length} puntos: ${errTxt}.`, 'rx');
    const weak = rms === null || rms > 6;
    endTask(token, weak
      ? `Brazo ubicado con ${pairs.length} puntos, ${errTxt}. Para más precisión, deja libre la zona delante del brazo y vuelve a ubicarlo.`
      : `Brazo ubicado con ${pairs.length} puntos, ${errTxt}. La pieza quedó sobre la mesa.`, weak ? 'warn' : 'ok');
  } catch (err) {
    endTask(token, err instanceof AutoAbort ? 'Ubicación detenida.' : `No se pudo ubicar el brazo: ${err.message}.`, err instanceof AutoAbort ? '' : 'error');
  } finally {
    if (typeof learn !== 'undefined') learn.bypass = false;
  }
}

// Apilar: el modo automático en modo torre, con el destino marcado en la imagen.
function startStack() {
  document.getElementById('stkDstX').value = op.dest.x;
  document.getElementById('stkDstY').value = op.dest.y;
  auto.cfg.mode = 'stack';
  auto.cfg.continuous = false;
  auto.cfg.colors = { rojo: true, verde: true, azul: true, amarillo: true, muestra: false };
  op.total = visiblePieces().filter(o => !o.world || dist(o.world, op.dest) > 45).length;
  op.task = 'stack'; op.mode = 'running'; op.message = '';
  startAuto();
  render(true);
}

// Desapilar: de arriba abajo, cada pieza a un hueco libre junto al punto marcado.
async function unstackLoop(token) {
  const objH = numVal('stkObjH', 22);
  const zSafe = numVal('stkZSafe', 80);
  const slow = Math.min(50, Math.round(state.speed * 1.6));
  const placed = [];
  const tower = { ...op.tower };
  try {
    for (let level = op.towerN; level >= 1; level--) {
      const k = op.towerN - level + 1;
      op.progress = `Pieza ${k} de ${op.towerN}`;
      await autoObserve(token);
      setPhase('scan', op.progress);
      const scene = await scanTable();
      if (placed.length && typeof learnFromPlacement === 'function') { const q = placed[placed.length - 1]; learnFromPlacement(q.targetId, q, scene); }
      const top = scene.filter(o => dist(o, tower) < 30).sort((a, b) => dist(a, tower) - dist(b, tower))[0];
      if (!top) {
        if (k === 1) throw new Error('no veo ninguna pieza donde marcaste la torre');
        log(`Desapilar: la torre tenía ${k - 1} pieza(s), no ${op.towerN}.`, 'rx');
        break;
      }
      setPhase('measure', `${top.name}, arriba de la torre`);
      const m = await measureObject(top.targetId, 12, 5000, top);
      tower.x = m.x; tower.y = m.y;   // la torre puede estar algo desplazada
      const grasp = planGrasp(m, scene);
      if (!grasp.ok) throw new Error(`no se puede agarrar la pieza de arriba: ${grasp.reason}`);
      const zPick = (level - 1) * objH + zGraspFor(objH);
      // Hueco libre junto al punto marcado.
      const step = 48;   // separación suficiente para que las mordazas quepan entre piezas
      const offs = [[0, 0], [step, 0], [-step, 0], [0, step], [0, -step], [step, step], [-step, step], [step, -step], [-step, -step], [2 * step, 0], [-2 * step, 0]];
      let slot = null;
      for (const [ox, oy] of offs) {
        const p = { x: op.dest.x + ox, y: op.dest.y + oy };
        if (scene.some(o => dist(o, p) < 42) || placed.some(q => dist(q, p) < 42) || dist(p, tower) < 42) continue;
        if (!safeColumn(p.x, p.y, zGraspFor(objH) + 2, protect.cfg.payloadG)) continue;
        slot = { ...p, z: zGraspFor(objH) + 2 }; break;
      }
      if (!slot) throw new Error('no queda sitio libre y alcanzable junto al punto marcado');
      auto.plan = { ...grasp, slot };
      setPhase('approach');
      await autoMoveTo(token, grasp.x, grasp.y, zSafe, grasp.roll, grasp.openDeg);
      setPhase('grasp', `Nivel ${level} de la torre`);
      await autoMoveTo(token, grasp.x, grasp.y, zPick + 20, grasp.roll, grasp.openDeg);
      await autoMoveTo(token, grasp.x, grasp.y, zPick, grasp.roll, grasp.openDeg, slow);
      await autoGrip(token, grasp.holdDeg);
      protect.carrying = true;
      setPhase('transfer');
      await autoMoveTo(token, grasp.x, grasp.y, zSafe, grasp.roll, grasp.holdDeg);
      await autoMoveTo(token, slot.x, slot.y, zSafe, grasp.roll, grasp.holdDeg);
      setPhase('place', `(${r1a(slot.x)}, ${r1a(slot.y)}) mm`);
      await autoMoveTo(token, slot.x, slot.y, slot.z + 20, grasp.roll, grasp.holdDeg);
      await autoMoveTo(token, slot.x, slot.y, slot.z, grasp.roll, grasp.holdDeg, slow);
      await autoGrip(token, grasp.openDeg, 250);
      protect.carrying = false;
      await autoMoveTo(token, slot.x, slot.y, zSafe, grasp.roll, grasp.openDeg);
      auto.plan = null;
      placed.push({ ...slot, targetId: top.targetId });
      auto.stats.ok++;
    }
    await autoObserve(token);
    setPhase('verify');
    const after = await scanTable(6);
    if (placed.length && typeof learnFromPlacement === 'function') { const q = placed[placed.length - 1]; learnFromPlacement(q.targetId, q, after); }
    const left = after.filter(o => dist(o, tower) < 20).length;
    op.lastTower = null;
    endTask(token, left
      ? `Desapilado: ${auto.stats.ok} pieza(s) movidas, pero aún veo algo donde estaba la torre.`
      : `Listo: ${auto.stats.ok} pieza(s) desapiladas junto al punto marcado.`, left ? 'warn' : 'ok');
    setPhase('done');
  } catch (err) {
    const msg = err instanceof AutoAbort ? 'Desapilado detenido.' : `Desapilado detenido: ${err.message}.`;
    if (!(err instanceof AutoAbort)) setPhase('error', err.message);
    endTask(token, msg, err instanceof AutoAbort ? '' : 'error');
  }
}

// ---------------------------------------------------------------- clics en la imagen
opEl.wrap.addEventListener('click', e => {
  if (!['pickStackDest', 'pickTower', 'pickUnstackDest'].includes(op.mode)) return;
  e.stopPropagation(); e.preventDefault();
  const p = canvasPoint(e);
  const w = pixelToWorld(p.x, p.y);
  if (!w) return say('Primero hay que ubicar el brazo (paso 2).', 'error');
  const objH = numVal('stkObjH', 22);
  if (op.mode === 'pickTower') {
    // Se engancha a la pieza vista más cercana al toque.
    const near = vis.objects.filter(o => o.world && dist(o.world, w) < 35).sort((a, b) => dist(a.world, w) - dist(b.world, w))[0];
    op.tower = near ? { x: near.world.x, y: near.world.y } : w;
    if (!near) return say('Ahí no veo ninguna pieza. Toca encima de la torre.', 'error');
    if (!canReach(op.tower.x, op.tower.y, objH)) return say('Esa torre está fuera del alcance del brazo (anillo verde).', 'error');
    op.towerN = op.lastTower && dist(op.lastTower, op.tower) < 30 ? op.lastTower.n : Math.max(2, op.towerN);
    op.mode = 'pickUnstackDest'; op.message = '';
    return render(true);
  }
  if (!canReach(w.x, w.y, objH)) return say('Ese punto está fuera del alcance del brazo: toca dentro del anillo verde.', 'error');
  op.dest = { x: Math.round(w.x), y: Math.round(w.y) };
  op.mode = op.mode === 'pickStackDest' ? 'stackReady' : 'unstackReady';
  op.message = '';
  render(true);
}, true);

// ---------------------------------------------------------------- acciones del panel
opEl.body.addEventListener('click', e => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'connect') connectSerial();
  if (act === 'forget') forgetLearning();
  if (act === 'jstep') {
    const i = Number(btn.dataset.axis), d = Number(btn.dataset.d);
    jointRun(() => jointMove(i, state.angles[i] + d));
  }
  if (act === 'jwiggle') { const i = Number(btn.dataset.axis); jointRun(() => jointWiggle(i)); }
  if (act === 'jall') jointRun(async () => { for (let i = 0; i < AXES.length && !jt.abort; i++) await jointWiggle(i); });
  if (act === 'sim' && !state.simMode) toggleSimMode();
  if (act === 'realArm') { if (state.simMode) toggleSimMode(); connectSerial(); }
  if (act === 'relax') { cancelAutomation(); sendCommand('RELAX'); }
  if (act === 'poseLast') armAt(state.angles);
  if (act === 'poseAssembly') armAt(OP_ASSEMBLY_POSE);
  if (act === 'poseManual') armAt([...opEl.body.querySelectorAll('[data-pose]')].map(i => i.value));
  if (act === 'camSet') { camApply(); return; }
  if (act === 'camFind') { droidSearch(true).then(() => { op.camIp = el.droidIp.value; op.camPort = el.droidPort.value; render(true); }); return; }
  if (act === 'simcam') { startSimCamera(); if (!state.connected && !state.simMode) toggleSimMode(); }
  if (act === 'locate') {
    if (!camLive()) return say('La cámara tiene que estar en vivo para ubicar el brazo.', 'error');
    handoverPose();
  }
  if (act === 'locateGo') { locateArm(); }
  if (act === 'stack') { op.task = 'stack'; op.mode = 'pickStackDest'; op.dest = null; op.message = ''; }
  if (act === 'unstack') { op.task = 'unstack'; op.mode = 'pickTower'; op.tower = null; op.dest = null; op.message = ''; }
  if (act === 'start') {
    if (op.mode === 'stackReady') { op.lastTower = { ...op.dest, n: 0 }; startStack(); }
    else if (op.mode === 'unstackReady') {
      op.total = op.towerN;
      const token = beginTask('unstack');
      if (token) unstackLoop(token);
    }
  }
  if (act === 'nMinus') op.towerN = Math.max(1, op.towerN - 1);
  if (act === 'nPlus') op.towerN = Math.min(8, op.towerN + 1);
  if (act === 'stop') { cancelAutomation(); sendCommand('STOP'); }
  if (act === 'cancel') {
    if (auto.running) stopAuto('Cancelado.');
    op.mode = 'idle'; op.task = null; op.dest = null; op.tower = null; op.message = '';
  }
  render(true);
});
opEl.body.addEventListener('change', e => {
  if (e.target.dataset.pose !== undefined && op.pose) op.pose[+e.target.dataset.pose] = Math.round(parseFloat(e.target.value) || 0);
  if (e.target.id === 'opLearnOn') { learn.enabled = e.target.checked; saveLearn(); }
  if (e.target.id === 'opPieceW') { const v = parseFloat(e.target.value); if (v > 5 && v < 60) op.pieceW = v; }
  if (e.target.id === 'opObjH') { const v = parseFloat(e.target.value); if (v > 5 && v < 80) { document.getElementById('stkObjH').value = v; reachCacheKey = ''; } }
});

// Cuando termina el modo automático (apilar), el panel lo refleja.
setInterval(() => {
  if (op.mode === 'running' && op.task === 'stack' && !auto.running) {
    const ok = auto.stats.ok;
    if (ok) op.lastTower = { ...op.dest, n: ok };
    op.mode = 'finished';
    const detail = document.getElementById('autoPhaseDetail').textContent;
    const skipped = detail.includes('Sin mover:') ? ' ' + detail.slice(detail.indexOf('Sin mover:')) : '';
    say(auto.phase === 'error' ? `Apilado detenido: ${detail}` : ok ? `Torre de ${ok} pieza(s).${skipped}` : detail || 'Apilado detenido.',
      auto.phase === 'error' ? 'error' : skipped ? 'warn' : ok ? 'ok' : '');
  }
  render(false);
}, 300);

// ---------------------------------------------------------------- dibujo sobre la imagen
function drawMarker(ctx, w, label, color, square) {
  const p = worldToPixel(w.x, w.y);
  if (!p) return;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = 2.5;
  ctx.beginPath();
  if (square) ctx.rect(p.x - 13, p.y - 13, 26, 26); else ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(p.x - 20, p.y); ctx.lineTo(p.x + 20, p.y); ctx.moveTo(p.x, p.y - 20); ctx.lineTo(p.x, p.y + 20); ctx.stroke();
  ctx.restore();
  drawTag(ctx, p.x + 16, p.y - 6, label, color);
}
const PICK_PROMPTS = {
  pickStackDest: 'Toca en la imagen dónde quieres la torre',
  pickTower: 'Toca la torre que quieres desarmar',
  pickUnstackDest: 'Toca dónde dejar las piezas'
};
const baseDrawAutoOverlay = drawAutoOverlay;
drawAutoOverlay = function (ctx) {
  baseDrawAutoOverlay(ctx);
  if (!document.body.classList.contains('simple')) return;
  if (op.tower && ['pickUnstackDest', 'unstackReady', 'running'].includes(op.mode) && op.task === 'unstack') drawMarker(ctx, op.tower, `torre de ${op.towerN}`, INK.servo, true);
  if (op.dest && ['stackReady', 'unstackReady', 'running'].includes(op.mode)) drawMarker(ctx, op.dest, op.task === 'stack' ? 'torre aquí' : 'dejar aquí', INK.blue, false);
  const prompt = PICK_PROMPTS[op.mode];
  if (prompt) {
    ctx.fillStyle = 'rgba(29,90,166,0.92)'; ctx.fillRect(0, 0, vis.w, 30);
    ctx.fillStyle = '#FFFFFF'; ctx.font = `600 14px ${UI_FONT}`; ctx.textAlign = 'center';
    ctx.fillText(prompt, vis.w / 2, 20);
    ctx.textAlign = 'left';
  }
};

// ---------------------------------------------------------------- panel guiado
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Paso 1: el brazo. Con el firmware v2.3 los servos arrancan dormidos y aquí se dice en qué
// postura está el brazo antes de activarlos, así no salta nada.
const OP_ASSEMBLY_POSE = [0, 0, 0, 0, 0, 10];
function stepArm() {
  if (state.simMode && !state.connected) {
    return { done: true, body: `<p class="op-ok">Simulación, sin brazo real.</p>
      <button class="btn btn-secondary btn-small" data-act="realArm">Usar el brazo real</button>` };
  }
  if (!state.connected) {
    const why = state.connError ? `<p class="op-msg op-msg-error">${esc(state.connError)}${state.connTries > 1 ? ` <small>(intento ${state.connTries})</small>` : ''}</p>` : '';
    return { active: true, body: `<p>Enciende la fuente del brazo y pulsa <strong>Conectar</strong>. Elige el puerto del Bluetooth (en este PC, <strong>COM19</strong>) o el USB del Nano. Un puerto que ya elegiste antes se conecta solo.</p>${why}
      <div class="op-actions"><button class="btn btn-primary" data-act="connect">Conectar</button>
      <button class="btn btn-secondary" data-act="sim">Probar sin brazo</button></div>` };
  }
  if (state.armed === null) return { active: true, body: `<p class="op-progress">Conectado. Leyendo el estado del brazo…</p>${state.connError ? `<p class="op-msg op-msg-error">${esc(state.connError)}</p>` : ''}` };
  if (op.arming) return { active: true, body: `<p class="op-progress">Activando los servos uno por uno… espera un segundo y no pulses otra vez.</p>` };
  if (state.armed === false) {
    if (!op.pose) op.pose = state.angles.map(v => Math.round(v));
    const inputs = op.pose.map((v, i) => `<label class="op-angle">${['Base', 'Hombro', 'Codo', 'Muñeca', 'Giro pinza', 'Pinza'][i]}
      <input type="number" data-pose="${i}" value="${v}" min="${AXES[i].min}" max="${AXES[i].max}" step="1" /></label>`).join('');
    const last = state.angles.map(v => Math.round(v)).join('°, ') + '°';
    return { active: true, body: `${op.armFail ? `<p class="op-msg op-msg-error">${esc(op.armFail)}</p>` : ''}<p>Los servos están dormidos y sin fuerza. <strong>¿En qué postura está el brazo ahora?</strong> Así se activan sin saltar.</p>
      <div class="op-actions op-actions-col">
        <button class="btn btn-secondary" data-act="poseLast">Como lo dejó la última vez <small>${esc(last)}</small></button>
        <button class="btn btn-secondary" data-act="poseAssembly">Plegado en la pose de montaje <small>todos a 0°: solo si está plegado en «C» de verdad</small></button>
      </div>
      <details class="op-pose"><summary>Otra postura: indicar los ángulos</summary>
        <div class="op-angles">${inputs}</div>
        <button class="btn btn-success" data-act="poseManual">Activar con estos ángulos</button>
      </details>` };
  }
  return { done: true, body: `<p class="op-ok">Conectado por ${esc(state.linkKind || 'cable')}, servos activos.</p>
    <button class="btn btn-secondary btn-small" data-act="relax">Soltar servos</button>` };
}

// Activar: se declara la postura, se espera la respuesta y luego ARM (enviados juntos llegaban
// cortados: "ERR,CMD,AR"). Mientras el Nano activa los servos (≈1 s) no se repite la orden.
async function armAt(angles) {
  const a = angles.map((v, i) => Math.max(AXES[i].min, Math.min(AXES[i].max, Math.round(Number(v)))));
  if (a.some(v => !Number.isFinite(v))) return say('Revisa los ángulos: hay alguno vacío.', 'error');
  if (op.arming && performance.now() - op.arming.t < 6000) return;
  op.arming = { t: performance.now(), a };
  op.armFail = null;
  render(true);
  await sendCommand(`POSE,${a.join(',')}`);
  await sleep(300);
  await sendCommand('ARM');
  op.pose = null;
  log(`Activando servos en ${a.join('°, ')}°…`, 'rx');
  setTimeout(() => {
    if (!op.arming || performance.now() - op.arming.t < 5900) return;
    op.arming = null;
    if (state.connected && state.armed !== true) op.armFail = 'El brazo no confirmó que los servos estén activos. Revisa que la fuente esté encendida y vuelve a intentarlo una vez.';
    render(true);
  }, 6000);
}

// Vigila la respuesta del Nano mientras se activan los servos.
function opArmWatch(line) {
  if (!op.arming) return;
  if (/^OK,/.test(line) && line.split(',')[8] === '1') {
    log(`Servos activos en ${op.arming.a.join('°, ')}°.`, 'rx');
    op.arming = null; op.armFail = null; render(true);
  } else if (/INFO,RST/.test(line)) {
    op.arming = null;
    op.armFail = 'El Nano se reinició al activar los servos: el voltaje se cayó (la fuente no dio corriente suficiente). '
      + 'Pasa cuando el brazo NO estaba en la postura elegida y todos los servos saltan a la vez, o cuando la fuente es débil. '
      + 'Elige «Como lo dejó la última vez» o escribe los ángulos reales, y usa una fuente de 5–6 V y al menos 3 A solo para los servos. '
      + 'No pulses varias veces: cada intento vuelve a hacer saltar el brazo.';
    log('El Nano se reinició al activar los servos (caída de voltaje).', 'err');
    render(true);
  }
}
{
  const _hdlOp = handleDeviceLine;
  handleDeviceLine = function (line) { _hdlOp(line); try { opArmWatch(String(line).trim()); } catch (_) {} };
}

function stepCamera() {
  const [st, text] = cameraState(performance.now());
  const live = st === 'live';
  let body;
  if (live) {
    body = `<p class="op-ok">${esc(text)}</p>`;
    if (vis.bigColor) body += `<p class="op-msg op-msg-error">Se ve una zona ${esc(vis.bigColor)} muy grande (¿la mesa o la pared?). Se ignora, pero una pieza de ese color sobre ella no se distinguiría: pon una hoja blanca o cartulina clara debajo de las piezas.</p>`;
    body += `<details class="op-settings"><summary>Cómo colocar el celular para el modo automático</summary>
      <ol class="op-list">
        <li><strong>Desde arriba, mirando hacia abajo</strong>, a unos 40–50 cm de la mesa, en horizontal y fijo (soporte o trípode). De lado o en la mano no sirve: la posición de las piezas sale mal.</li>
        <li>Que se vean <strong>la base del brazo y toda la zona de piezas</strong> (unos 30 × 25 cm delante del brazo).</li>
        <li><strong>Fondo claro y liso</strong>: una hoja blanca A3 o cartulina. La mesa roja se confunde con las piezas rojas.</li>
        <li>Luz pareja, sin sombras fuertes ni reflejos. Piezas rojas, verdes, azules o amarillas de 2–3 cm.</li>
        <li>No muevas el celular después de «Ubicar el brazo»: si se mueve, hay que ubicarlo otra vez.</li>
      </ol></details>`;
  }
  else {
    const err = vis.cam.error ? `<p class="op-note">${esc(vis.cam.error)}</p>` : '';
    body = `<p>${esc(text)}. Abre DroidCam en el celular y deja la pantalla encendida; se conecta sola.</p>${err}
      <button class="btn btn-secondary btn-small" data-act="simcam">Probar sin celular (simulación)</button>`;
  }
  // IP y puerto de DroidCam (los que muestra la app en el celular). Lo escrito se guarda en op para
  // que no se borre si el panel se vuelve a dibujar mientras se escribe.
  if (op.camIp === undefined) { op.camIp = el.droidIp.value.trim(); op.camPort = el.droidPort.value.trim() || '4747'; }
  body += `<details class="op-settings"${live ? '' : ' open'}><summary>IP y puerto de DroidCam${vis.cam.ip ? ` (ahora ${esc(vis.cam.ip)}:${vis.cam.port})` : ''}</summary>
      <p class="op-note">Escríbelos tal como los muestra la app DroidCam en el celular («WiFi IP» y «DroidCam Port»).</p>
      <div class="op-cam-row">
        <label class="op-field">IP <input type="text" id="opCamIp" inputmode="decimal" placeholder="192.168.1.50" value="${esc(op.camIp)}" /></label>
        <label class="op-field">Puerto <input type="number" id="opCamPort" min="1" max="65535" value="${esc(op.camPort)}" /></label>
      </div>
      <div class="op-actions"><button class="btn btn-primary btn-small" data-act="camSet">Conectar a esta cámara</button>
        <button class="btn btn-secondary btn-small" data-act="camFind">Buscar el celular en la red</button></div>
    </details>`;
  return { done: live, body };
}

function camApply() {
  const ip = String(op.camIp || '').trim(), port = parseInt(op.camPort, 10);
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip.split('.').some(n => +n > 255)) return say('La IP no es válida: escríbela como 192.168.1.50.', 'error');
  if (!(port >= 1 && port <= 65535)) return say('El puerto debe ser un número entre 1 y 65535 (DroidCam usa 4747).', 'error');
  el.droidIp.value = ip; el.droidPort.value = port;
  startDroidCam();                       // guarda la IP y el puerto y reconecta
  log(`Cámara: conectando a ${ip}:${port}.`, 'rx');
  render(true);
}

function stepLocate(camOk) {
  const located = !!state.homography;
  if (op.mode === 'handover') {
    return { done: false, active: true, body: `
      <p>Pon una pieza entre las pinzas abiertas y pulsa <strong>Listo</strong>. El brazo la dejará en 6 puntos de la mesa y la cámara verá dónde cae.</p>
      <p class="op-note">Deja libre la zona delante del brazo: si la pieza cae sobre otra, ese punto no sirve.</p>
      <label class="op-field">Ancho de la pieza <input type="number" id="opPieceW" value="${op.pieceW}" min="6" max="55" step="1" /> mm</label>
      <div class="op-actions"><button class="btn btn-success" data-act="locateGo">Listo, ya está en la pinza</button>
      <button class="btn btn-secondary" data-act="cancel">Cancelar</button></div>` };
  }
  if (op.mode === 'locating') {
    return { done: false, active: true, body: `<p class="op-progress">${esc(op.progress || 'Ubicando el brazo…')}</p>
      <div class="op-actions"><button class="btn btn-danger" data-act="stop">Parar</button></div>` };
  }
  if (located) {
    const q = !op.locate ? (state.camMode === 'sim' ? 'Ubicado (simulación).' : 'Ubicado con las 4 esquinas.')
      : op.locate.rms === null ? `Ubicado con ${op.locate.n} puntos.` : `Ubicado: error medio ${String(op.locate.rms).replace('.', ',')} mm.`;
    return { done: true, body: `<p class="op-ok">${q}</p>
      <button class="btn btn-secondary btn-small" data-act="locate" ${camOk && !auto.running ? '' : 'disabled'}>Volver a ubicar</button>` };
  }
  return { done: false, active: camOk, body: `<p>El brazo aprende dónde está respecto a la cámara moviendo una pieza por la mesa. Tarda un minuto y medio.</p>
    <button class="btn btn-success" data-act="locate" ${camOk ? '' : 'disabled'}>Ubicar el brazo</button>` };
}

function stepTask(ready) {
  if (!ready) return { done: false, body: '<p class="op-muted">Disponible cuando la cámara esté en vivo y el brazo ubicado.</p>' };
  const pieces = visiblePieces();
  const outside = pieces.filter(o => o.world && !canReach(o.world.x, o.world.y, numVal('stkObjH', 22))).length;
  const chips = countSummary(pieces).map(c => `<span class="op-chip"><span class="obj-swatch" style="background:${cssRgb(c.rgb)}"></span>${esc(c.text)}</span>`).join('');
  const count = `<div class="op-count"><strong>${pieces.length}</strong><span>${pieces.length === 1 ? 'pieza a la vista' : 'piezas a la vista'}</span></div>
    ${chips ? `<div class="op-chips">${chips}</div>` : ''}
    ${outside ? `<p class="op-note">${outside} fuera del alcance del brazo.</p>` : ''}`;
  const msg = op.message && op.task !== 'locate' ? `<p class="op-msg op-msg-${op.messageKind || 'info'}">${esc(op.message)}</p>` : '';

  switch (op.mode) {
    case 'pickStackDest':
      return { active: true, body: `${count}<p class="op-ask">Toca en la imagen dónde quieres la torre.</p>${msg}
        <div class="op-actions"><button class="btn btn-secondary" data-act="cancel">Cancelar</button></div>` };
    case 'stackReady': {
      const n = pieces.filter(o => !o.world || dist(o.world, op.dest) > 45).length;
      return { active: true, body: `${count}<p class="op-ask">Apilar ${n} pieza(s) en (${op.dest.x}, ${op.dest.y}) mm.</p>${msg}
        <div class="op-actions"><button class="btn btn-success" data-act="start">Empezar a apilar</button>
        <button class="btn btn-secondary" data-act="stack">Cambiar el punto</button>
        <button class="btn btn-secondary" data-act="cancel">Cancelar</button></div>` };
    }
    case 'pickTower':
      return { active: true, body: `${count}<p class="op-ask">Toca la torre que quieres desarmar.</p>${msg}
        <div class="op-actions"><button class="btn btn-secondary" data-act="cancel">Cancelar</button></div>` };
    case 'pickUnstackDest':
    case 'unstackReady': {
      const stepper = `<div class="op-stepper"><span>Piezas en la torre</span>
        <button class="btn btn-secondary btn-small" data-act="nMinus" aria-label="Una menos">−</button>
        <strong>${op.towerN}</strong>
        <button class="btn btn-secondary btn-small" data-act="nPlus" aria-label="Una más">+</button></div>
        <p class="op-note">Desde arriba la cámara solo ve la pieza de encima: indica cuántas hay.</p>`;
      if (op.mode === 'pickUnstackDest') return { active: true, body: `${stepper}<p class="op-ask">Toca dónde dejar las piezas.</p>${msg}
        <div class="op-actions"><button class="btn btn-secondary" data-act="cancel">Cancelar</button></div>` };
      return { active: true, body: `${stepper}<p class="op-ask">Desapilar ${op.towerN} pieza(s) y dejarlas junto a (${op.dest.x}, ${op.dest.y}) mm.</p>${msg}
        <div class="op-actions"><button class="btn btn-success" data-act="start">Empezar a desapilar</button>
        <button class="btn btn-secondary" data-act="cancel">Cancelar</button></div>` };
    }
    case 'running': {
      const title = autoEl.phaseTitle.textContent, detail = autoEl.phaseDetail.textContent;
      const total = op.total || '?';
      return { active: true, body: `<div class="op-count"><strong>${auto.stats.ok}<small> de ${total}</small></strong><span>${op.task === 'stack' ? 'apiladas' : 'desapiladas'}</span></div>
        <p class="op-progress"><strong>${esc(title)}</strong> ${esc(detail)}</p>
        <div class="op-actions"><button class="btn btn-danger" data-act="stop">Parar</button></div>` };
    }
    default:
      return { active: true, body: `${count}${msg}<p class="op-ask">¿Qué hago con ellas?</p>
        <div class="op-actions op-actions-big">
          <button class="btn btn-success" data-act="stack" ${pieces.length ? '' : 'disabled'}>Apilar</button>
          <button class="btn btn-primary" data-act="unstack" ${pieces.length ? '' : 'disabled'}>Desapilar</button>
        </div>` };
  }
}

// Aprendizaje (learn.js): lo que el brazo ha corregido con la cámara.
function learnPanel() {
  if (typeof learn === 'undefined') return '';
  const s = learnSummary();
  const fmt = v => v.toFixed(1).replace('.', ',');
  const body = !s ? '<p class="op-note">Aún sin medidas. Cada pieza que deja sobre la mesa le enseña cuánto se desvía en esa zona.</p>'
    : `<p>${s.count} colocaciones medidas.${s.first !== null ? ` Error medio: <strong>${fmt(s.first)} mm</strong> al principio, <strong>${fmt(s.recent)} mm</strong> ahora.` : ` Error medio ${fmt(s.recent)} mm.`}</p>`;
  return `<details class="op-settings op-learn"><summary>Precisión aprendida${s ? ` · ${s.count}` : ''}</summary>
    ${body}
    <label class="op-field"><input type="checkbox" id="opLearnOn" ${learn.enabled ? 'checked' : ''} /> Corregir los movimientos con lo aprendido</label>
    ${s ? '<button class="btn btn-secondary btn-small" data-act="forget">Olvidar lo aprendido</button>' : ''}
  </details>`;
}

// ---- Probar cada articulación ----
// Mueve un eje cada vez, despacio, para comprobar que cada servo responde y gira hacia el lado esperado.
const JOINT_HINTS = ['gira a la izquierda / derecha', 'baja / sube el brazo grande', 'dobla / estira el codo',
  'cabecea la muñeca abajo / arriba', 'gira la pinza', 'cierra / abre la pinza'];
const jt = { busy: false, abort: false, axis: -1, speed: 25 };
const jtBaseCancel = cancelAutomation;
cancelAutomation = function () { jt.abort = true; return jtBaseCancel.apply(this, arguments); };

function jointsReady() {
  if (jt.busy) return false;
  if (typeof auto !== 'undefined' && auto.running) return false;
  if (state.connected) return state.armed === true;
  return state.simMode;
}

function jointPanel() {
  const ready = jointsReady();
  const why = !state.connected && !state.simMode ? 'Conecta el brazo (paso 1) para usarlo.'
    : state.connected && state.armed !== true ? 'Primero activa los servos en el paso 1 "Brazo".'
    : jt.busy ? `Probando ${AXES[jt.axis]?.code || ''}… pulsa Parar (Espacio) para detener.` : '';
  const dis = ready ? '' : 'disabled';
  const rows = AXES.map((a, i) => {
    const v = state.angles[i];
    return `<div class="op-joint${jt.axis === i ? ' is-moving' : ''}">
      <div class="op-joint-name"><strong>${a.code}</strong> ${esc(a.name)} <small>pin ${a.pin} · ${esc(JOINT_HINTS[i])}</small></div>
      <div class="op-joint-ctl">
        <button class="btn btn-secondary btn-small" data-act="jstep" data-axis="${i}" data-d="-10" ${dis} aria-label="${a.code} menos 10 grados">−10</button>
        <button class="btn btn-secondary btn-small" data-act="jstep" data-axis="${i}" data-d="-2" ${dis} aria-label="${a.code} menos 2 grados">−2</button>
        <output class="op-joint-val">${Number(v).toFixed(1).replace('.', ',')}°</output>
        <button class="btn btn-secondary btn-small" data-act="jstep" data-axis="${i}" data-d="2" ${dis} aria-label="${a.code} más 2 grados">+2</button>
        <button class="btn btn-secondary btn-small" data-act="jstep" data-axis="${i}" data-d="10" ${dis} aria-label="${a.code} más 10 grados">+10</button>
        <button class="btn btn-secondary btn-small" data-act="jwiggle" data-axis="${i}" ${dis}>Probar</button>
      </div>
      <small class="op-note">Límites ${a.min}°–${a.max}°</small>
    </div>`;
  }).join('');
  return `<details class="op-settings op-joints"><summary>Probar cada articulación</summary>
    <p class="op-note">Cada botón mueve un solo servo y despacio. «Probar» lo lleva 15° hacia un lado y lo devuelve.
    Si un eje gira al revés de lo que indica, o no se mueve, revisa su cable en el pin indicado.</p>
    ${why ? `<p class="op-msg op-msg-info">${esc(why)}</p>` : ''}
    <label class="op-field">Velocidad de prueba
      <select id="opJointSpeed">${[[40, 'Muy lenta'], [25, 'Lenta'], [15, 'Normal']].map(([ms, t]) =>
        `<option value="${ms}" ${jt.speed === ms ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    ${rows}
    <div class="op-actions">
      <button class="btn btn-primary btn-small" data-act="jall" ${dis}>Probar todas, una por una</button>
      <button class="btn btn-danger btn-small" data-act="stop">Parar</button>
    </div>
  </details>`;
}

async function jointMove(i, angle) {
  const a = AXES[i];
  const target = [...state.angles];
  target[i] = Math.max(a.min, Math.min(a.max, angle));
  jt.axis = i; render(true);
  await moveAndWait(target, jt.speed);
}

async function jointRun(fn) {
  if (!jointsReady()) return;
  jt.busy = true; jt.abort = false; render(true);
  try { await fn(); }
  finally { jt.busy = false; jt.axis = -1; render(true); }
}

function jointWiggleSteps(i) {
  const a = AXES[i], v = state.angles[i];
  const margin = ([1, 2, 3].includes(i) && typeof protect !== 'undefined') ? (protect.cfg.jointMarginDeg || 3) : 0;
  const safeMin = a.min + margin;
  const safeMax = a.max - margin;
  const d = v + 15 <= safeMax ? 15 : -15;   // hacia el lado con espacio libre
  const target = Math.max(safeMin, Math.min(safeMax, v + d));
  const back = Math.max(safeMin, Math.min(safeMax, v));
  return [target, back];
}

async function jointWiggle(i) {
  for (const ang of jointWiggleSteps(i)) {
    if (jt.abort) return;
    await jointMove(i, ang);
  }
  if (!jt.abort) log(`Articulación ${AXES[i].code} probada: se movió y volvió a ${state.angles[i]}°.`, 'info');
}

let lastParts = [];
function render(force) {
  if (!opEl.body) return;
  if (!document.body.classList.contains('simple') && !force) return;
  // Mientras se escribe en un campo no se redibuja (no perder el foco).
  if (!force && opEl.body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  const s0 = stepArm();
  const s1 = stepCamera();
  const s2 = stepLocate(s1.done && s0.done);
  const s3 = stepTask(s0.done && s1.done && s2.done && op.mode !== 'handover' && op.mode !== 'locating');
  const locMsg = (op.task === 'locate' && op.mode === 'finished' && op.message)
    ? `<p class="op-msg op-msg-${op.messageKind || 'info'}">${esc(op.message)}</p>` : '';
  const card = (n, title, s, extra = '') => `
    <section class="op-step${s.done ? ' is-done' : ''}${s.active ? ' is-active' : ''}">
      <h3><span class="op-num">${s.done ? '✓' : n}</span>${title}</h3>
      ${s.body}${extra}
    </section>`;
  const objH = numVal('stkObjH', 22);
  // Cada bloque se redibuja por separado y solo si cambió: así el dibujo del brazo
  // no se borra cada vez que cambia otra cosa (por ejemplo, las barras de salud).
  const parts = [card(1, 'Brazo', s0), typeof mandoPanel === 'function' ? mandoPanel() : '', typeof tareasPanel === 'function' ? tareasPanel() : '', card(2, 'Cámara', s1),
    card(3, 'Ubicar el brazo', s2, locMsg), card(4, 'Tarea', s3), typeof saludPanel === 'function' ? saludPanel() : '',
    `<details class="op-settings"><summary>Medidas de las piezas</summary>
      <label class="op-field">Alto de las piezas <input type="number" id="opObjH" value="${objH}" min="6" max="80" step="1" /> mm</label>
      <p class="op-note">El brazo baja a media altura de la pieza para agarrarla y apila sumando este alto.</p>
    </details>`, learnPanel(), typeof calibPanel === 'function' ? calibPanel() : '', typeof obsPanel === 'function' ? obsPanel() : ''];
  if (opEl.body.children.length !== parts.length || !opEl.body.firstElementChild?.hasAttribute('data-part')) {
    opEl.body.innerHTML = parts.map((_, k) => `<div data-part="${k}" class="op-part"></div>`).join('');
    lastParts = [];
  }
  let mandoChanged = false;
  parts.forEach((html, k) => {
    if (lastParts[k] === html) return;
    const box = opEl.body.children[k];
    // Mantener abiertos los desplegables que el usuario abrió y el foco del botón pulsado.
    const opened = [...box.querySelectorAll('details')].map(d => d.open);
    const focusSel = box.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    box.innerHTML = html;
    box.querySelectorAll('details').forEach((d, n) => { if (opened[n]) d.open = true; });
    if (focusSel) box.querySelector(focusSel)?.focus({ preventScroll: true });
    lastParts[k] = html;
    if (k === 1) mandoChanged = true;
  });
  if (mandoChanged && typeof mandoTick === 'function') mandoTick();   // redibujar el brazo antes de que se vea vacío
}
function focusKey(el) {
  if (el.id) return '#' + CSS.escape(el.id);
  for (const a of el.getAttributeNames()) if (a.startsWith('data-')) {
    const v = el.getAttribute(a);
    return v ? `[${a}="${CSS.escape(v)}"]` : `[${a}]`;
  }
  return null;
}
render(true);

opEl.body.addEventListener('change', e => {
  if (e.target.id === 'opJointSpeed') jt.speed = Number(e.target.value) || 25;
});

// Lo que se escribe en la IP y el puerto de la cámara se recuerda aunque el panel se redibuje.
opEl.body.addEventListener('input', e => {
  if (e.target.id === 'opCamIp') op.camIp = e.target.value;
  else if (e.target.id === 'opCamPort') op.camPort = e.target.value;
});
opEl.body.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.target.id === 'opCamIp' || e.target.id === 'opCamPort')) { e.preventDefault(); camApply(); }
});
