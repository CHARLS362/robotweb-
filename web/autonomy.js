// autonomy.js: modo automático del brazo.
// Ciclo: observar → analizar la mesa → medir la pieza → planificar el agarre → aproximar → agarrar →
// trasladar → depositar → verificar con la cámara (y reintentar si la pieza sigue en su sitio).
// También contiene el modelo de la pinza (apertura en mm ↔ ángulo del servo F, giro con el servo E)
// y la física de agarre de la cámara simulada, para probar todo sin el brazo.

const AUTO_KEY = 'robotarm_auto_v1';
const AUTO_DEFAULTS = {
  mode: 'sort',                // 'sort' = clasificar por color · 'stack' = apilar en una torre
  continuous: false,           // seguir vigilando la mesa cuando ya no quedan piezas
  colors: { rojo: true, verde: true, azul: true, amarillo: true, muestra: false },
  bins: {
    rojo: { x: -150, y: 40 }, verde: { x: 150, y: 40 },
    azul: { x: -120, y: 110 }, amarillo: { x: 120, y: 110 }, muestra: { x: 0, y: -150 }
  },
  grip: {
    closedDeg: 20,     // ángulo del servo F con las mordazas tocándose
    openDeg: 120,      // ángulo del servo F con la pinza abierta al máximo
    maxMm: 55,         // separación de las mordazas con la pinza abierta al máximo
    squeezeMm: 3,      // cuánto se cierra por debajo del ancho de la pieza (presión de agarre)
    clearanceMm: 14,   // holgura total al bajar con la pinza abierta
    rollSign: 1,       // +1 si al subir E las mordazas giran en sentido antihorario visto desde arriba
    rollOffset: 0      // corrección del giro de la pinza (grados)
  },
  retries: 2
};

const PHASES = [
  ['observe', 'Observar', 'El brazo se levanta para no tapar la mesa.'],
  ['scan', 'Analizar la mesa', 'Se buscan piezas estables durante varios fotogramas.'],
  ['measure', 'Medir la pieza', 'Posición, tamaño y giro promediados en 12 fotogramas.'],
  ['plan', 'Planificar el agarre', 'Giro y apertura de la pinza, alcance y espacio libre alrededor.'],
  ['approach', 'Aproximar', 'Sobre la pieza a altura segura, con la pinza abierta y girada.'],
  ['grasp', 'Agarrar', 'Bajada lenta y cierre con la presión configurada.'],
  ['transfer', 'Trasladar', 'Subida y traslado a altura segura.'],
  ['place', 'Depositar', 'Bajada en un hueco libre del destino y apertura.'],
  ['verify', 'Verificar', 'La cámara comprueba que la pieza ya no está en su sitio.']
];

const auto = {
  cfg: loadAutoConfig(),
  token: 0, running: false, phase: 'idle', detail: '',
  plan: null, scene: [], skip: [], attempts: new Map(), towerLevel: 0, usedSlots: [],
  stats: { ok: 0, fail: 0, lastStd: null, lastCycleMs: null }
};

function loadAutoConfig() {
  const base = JSON.parse(JSON.stringify(AUTO_DEFAULTS));
  try {
    const s = JSON.parse(localStorage.getItem(AUTO_KEY) || 'null');
    if (s) {
      Object.assign(base, s);
      base.colors = { ...AUTO_DEFAULTS.colors, ...(s.colors || {}) };
      base.bins = { ...JSON.parse(JSON.stringify(AUTO_DEFAULTS.bins)), ...(s.bins || {}) };
      base.grip = { ...AUTO_DEFAULTS.grip, ...(s.grip || {}) };
    }
  } catch (_) {}
  return base;
}
const saveAutoConfig = () => localStorage.setItem(AUTO_KEY, JSON.stringify(auto.cfg));

// ---------------------------------------------------------------- modelo de la pinza
const r1a = v => Math.round(v * 10) / 10;
const wrapDelta = (d, period) => { d = ((d % period) + period) % period; return d > period / 2 ? d - period : d; };

function gripAngleFor(mm) {
  const g = auto.cfg.grip;
  const k = Math.max(0, Math.min(1, mm / g.maxMm));
  return r1a(g.closedDeg + (g.openDeg - g.closedDeg) * k);
}
function gripWidthAt(angle) {
  const g = auto.cfg.grip;
  const span = g.openDeg - g.closedDeg;
  return Math.abs(span) < 1e-6 ? 0 : Math.max(0, Math.min(g.maxMm, (angle - g.closedDeg) / span * g.maxMm));
}

// Dirección (en la mesa) en la que cierran las mordazas para unos ángulos de servo dados.
// Con E = 90° cierran perpendiculares al brazo; cada grado de E las gira un grado.
function jawCloseDir(angles) {
  const g = auto.cfg.grip;
  const radial = 180 - angles[0];             // hacia dónde mira la base (A=90° → +Y)
  return radial + 90 + g.rollSign * (angles[4] - 90) + g.rollOffset;
}

// Ángulo del servo E para que las mordazas cierren a lo ancho de la pieza.
function wristRollFor(x, y, longYawDeg, square) {
  const g = auto.cfg.grip;
  const radial = Math.atan2(y, x) * 180 / Math.PI;
  let d = wrapDelta(longYawDeg - radial - g.rollOffset, 180);   // la pinza es simétrica cada 180°
  if (square) d = wrapDelta(d, 90);                               // una pieza cuadrada vale cada 90°
  let E = 90 + g.rollSign * d;
  if (E < 0) E += 180;
  if (E > 180) E -= 180;
  return r1a(Math.max(0, Math.min(180, E)));
}

// ---------------------------------------------------------------- utilidades de movimiento
const autoAlive = token => token === auto.token && auto.running;
class AutoAbort extends Error {}

async function autoMoveTo(token, x, y, z, roll, grip, speed = state.speed) {
  if (!autoAlive(token)) throw new AutoAbort();
  // Protección mecánica: postura segura y, con pieza, velocidad limitada (menos inercia y menos pico de corriente).
  const payload = protect.carrying ? protect.cfg.payloadG : 0;
  const ik = safeIK(x, y, z, payload);
  if (!ik.ok) throw new Error(`Movimiento bloqueado en (${r1a(x)}, ${r1a(y)}, ${r1a(z)}) mm: ${ik.reason}.`);
  ik.angles[4] = roll;
  ik.angles[5] = grip;
  if (protect.carrying) speed = Math.max(speed, protect.cfg.carryMinMsPerDeg);
  await moveAndWait(ik.angles, speed);
  if (!autoAlive(token)) throw new AutoAbort();
}

async function autoGrip(token, angle, settleMs = 350) {
  if (!autoAlive(token)) throw new AutoAbort();
  const a = [...state.angles]; a[5] = angle;
  await moveAndWait(a);
  await sleep(settleMs);
  if (!autoAlive(token)) throw new AutoAbort();
}

async function autoObserve(token) {
  setPhase('observe');
  await moveAndWait([state.angles[0], 90, 90, 90, state.angles[4], state.angles[5]]);
  if (!autoAlive(token)) throw new AutoAbort();
  await sleep(state.camMode === 'ip' ? 500 : 150);   // fotogramas ya sin movimiento
}

// ---------------------------------------------------------------- análisis de la mesa
// Junta varios análisis y se queda con las piezas que aparecen en casi todos (descarta reflejos).
function scanTable(frames = 8, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    const snaps = [];
    const finish = () => {
      vis.listeners.delete(onFrame); clearTimeout(timer);
      const clusters = [];
      snaps.forEach(list => list.forEach(o => {
        let c = clusters.find(k => k.targetId === o.targetId && Math.hypot(k.x - o.x, k.y - o.y) < 12);
        if (!c) { c = { targetId: o.targetId, name: o.name, rgb: o.rgb, x: o.x, y: o.y, sx: 0, sy: 0, n: 0, shape: null }; clusters.push(c); }
        c.sx += o.x; c.sy += o.y; c.n++; c.x = c.sx / c.n; c.y = c.sy / c.n;
        if (o.shape && o.shape.widthMm !== null) c.shape = o.shape;
      }));
      const need = Math.ceil(snaps.length * 0.6);
      resolve(clusters.filter(c => c.n >= need).map(c => ({ ...c, x: r1a(c.x), y: r1a(c.y) })));
    };
    const onFrame = objs => {
      snaps.push(objs.filter(o => o.raw).map(o => ({ targetId: o.targetId, name: o.name, rgb: o.rgb, x: o.raw.x, y: o.raw.y, shape: o.shape })));
      if (snaps.length >= frames) finish();
    };
    const timer = setTimeout(() => {
      if (snaps.length >= 3) return finish();
      vis.listeners.delete(onFrame);
      reject(new Error('La cámara no está enviando imágenes. Revisa la conexión con el celular.'));
    }, timeoutMs);
    vis.listeners.add(onFrame);
  });
}

const zGraspFor = objH => Math.max(6, objH * 0.5);   // la pinza sujeta la pieza por la mitad

// Alcanzable Y seguro para los servos con la pieza en la pinza, abajo y a altura segura.
// Se comprueban todas las alturas por las que pasa la pinza (cada 5 mm), no solo las de los extremos.
// Cinemática inversa que respeta la protección: prueba la inclinación pedida y, si esa postura deja
// un servo pegado a su tope o con demasiado par, inclina la pinza de 2,5° en 2,5° (hasta ±15°).
function safeIK(x, y, z, payloadG, ref = state.angles) {
  const want = numVal('stkPitch', -85);
  let firstReason = null;
  for (let dp = 0; dp <= 15.01; dp += 2.5) {
    for (const p of dp ? [want + dp, want - dp] : [want]) {
      if (p < -90 || p > 0) continue;
      const ik = ArmMath.inverseKinematics(x, y, z, p, ref, 0);
      if (!ik.ok) { firstReason = firstReason || ik.reason; continue; }
      const chk = checkPose(ik.angles, payloadG);
      if (chk.ok) return { ok: true, angles: ik.angles, pitch: p };
      firstReason = firstReason || `${chk.reason} (para cuidar el brazo)`;
    }
  }
  return { ok: false, reason: firstReason || 'sin solución' };
}
function safeAt(x, y, z, payloadG) { return safeIK(x, y, z, payloadG).ok; }
function safeColumn(x, y, zLow, payloadG) {
  const zSafe = numVal('stkZSafe', 80);
  for (let z = zLow; z < zSafe; z += 5) if (!safeAt(x, y, z, payloadG)) return false;
  return safeAt(x, y, zSafe, payloadG);
}
function canReach(x, y, objH) {
  return safeColumn(x, y, zGraspFor(objH), protect.cfg.payloadG);
}

function destinationsFor(targetId) {
  if (auto.cfg.mode === 'stack') return [{ x: numVal('stkDstX', 80), y: numVal('stkDstY', 150) }];
  return [auto.cfg.bins[targetId] || auto.cfg.bins.muestra];
}

function inDropZone(p) {
  const zones = auto.cfg.mode === 'stack'
    ? [{ x: numVal('stkDstX', 80), y: numVal('stkDstY', 150) }]
    : Object.values(auto.cfg.bins);
  return zones.some(z => Math.hypot(p.x - z.x, p.y - z.y) < 45) || auto.usedSlots.some(z => Math.hypot(p.x - z.x, p.y - z.y) < 20);
}

// Elige la siguiente pieza: color activo, fuera de los destinos, alcanzable, que quepa en la pinza.
function choosePiece(scene) {
  const objH = numVal('stkObjH', 22);
  const g = auto.cfg.grip;
  const tip = ArmMath.forwardKinematics(state.angles);
  const rejected = [];
  const cands = scene.filter(p => {
    if (!auto.cfg.colors[p.targetId]) return false;
    if (inDropZone(p)) return false;
    if (auto.skip.some(s => Math.hypot(s.x - p.x, s.y - p.y) < 15)) return false;
    if (!canReach(p.x, p.y, objH)) { rejected.push(`${p.name} en (${p.x}, ${p.y}) fuera de alcance`); return false; }
    if (p.shape && p.shape.widthMm + g.clearanceMm > g.maxMm) { rejected.push(`${p.name} de ${p.shape.widthMm.toFixed(0)} mm no cabe en la pinza`); return false; }
    return true;
  });
  cands.sort((a, b) => Math.hypot(a.x - tip.x, a.y - tip.y) - Math.hypot(b.x - tip.x, b.y - tip.y));
  return { list: cands, rejected };
}

// Rectángulos orientados (en la mesa) y prueba de solape por ejes separadores.
function rectPoly(cx, cy, yawDeg, len, wid) {
  const t = yawDeg * Math.PI / 180, ax = Math.cos(t), ay = Math.sin(t), bx = -ay, by = ax;
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => ({ x: cx + i * len / 2 * ax + j * wid / 2 * bx, y: cy + i * len / 2 * ay + j * wid / 2 * by }));
}
function polysOverlap(P, Q) {
  for (const poly of [P, Q]) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const nx = -(b.y - a.y), ny = b.x - a.x;
      const proj = pts => pts.map(p => p.x * nx + p.y * ny);
      const p1 = proj(P), p2 = proj(Q);
      if (Math.max(...p1) < Math.min(...p2) || Math.max(...p2) < Math.min(...p1)) return false;
    }
  }
  return true;
}
const JAW = { thick: 8, depth: 18, margin: 3 };   // mordaza: grosor, ancho y margen de seguridad (mm)

// Planifica el agarre: giro de muñeca, apertura, presión y espacio libre para las mordazas.
function planGrasp(m, scene) {
  const g = { ...auto.cfg.grip, squeezeMm: Math.min(6, Math.max(0, auto.cfg.grip.squeezeMm)) };   // presión acotada: el servo F no se queda bloqueado a tope
  const width = m.widthMm || 20, length = m.lengthMm || width;
  const square = length / width < 1.15;
  const options = [{ yaw: m.longYawDeg || 0, across: width, along: length }];
  if (!square && length + g.clearanceMm <= g.maxMm) options.push({ yaw: (m.longYawDeg || 0) + 90, across: length, along: width });

  for (const opt of options) {
    const open = Math.min(g.maxMm, opt.across + g.clearanceMm);
    const roll = wristRollFor(m.x, m.y, opt.yaw, square);
    // Comprobar que ninguna otra pieza queda donde bajan las mordazas abiertas.
    const closeYaw = opt.yaw + 90, c = closeYaw * Math.PI / 180;
    const off = open / 2 + JAW.thick / 2;
    const fingers = [-1, 1].map(sg => rectPoly(m.x + sg * off * Math.cos(c), m.y + sg * off * Math.sin(c), closeYaw,
      JAW.thick + 2 * JAW.margin, JAW.depth + 2 * JAW.margin));
    const blocker = scene.find(o => {
      if (Math.hypot(o.x - m.x, o.y - m.y) < 8) return false;          // es la propia pieza
      const sh = o.shape && o.shape.widthMm ? o.shape : { lengthMm: 20, widthMm: 20, longYawDeg: 0 };
      const body = rectPoly(o.x, o.y, sh.longYawDeg, sh.lengthMm, sh.widthMm);
      return fingers.some(f => polysOverlap(f, body));
    });
    if (blocker) { if (opt === options[options.length - 1]) return { ok: false, reason: `hay una pieza ${targetById(blocker.targetId).adj} pegada que estorba a las mordazas` }; continue; }
    return {
      ok: true, x: m.x, y: m.y, roll, closeYaw: opt.yaw + 90,
      openMm: open, openDeg: gripAngleFor(open),
      holdMm: Math.max(0, opt.across - g.squeezeMm), holdDeg: gripAngleFor(Math.max(0, opt.across - g.squeezeMm)),
      across: opt.across
    };
  }
  return { ok: false, reason: 'no hay forma de colocar la pinza' };
}

// Hueco libre en el destino (clasificar) o siguiente nivel de la torre (apilar).
function chooseSlot(targetId, scene, objH) {
  const pitch = numVal('stkPitch', -85);
  const zSafe = numVal('stkZSafe', 80);
  const [d] = destinationsFor(targetId);
  if (auto.cfg.mode === 'stack') {
    const z = auto.towerLevel * objH + zGraspFor(objH) + 2;
    if (z > zSafe - 15) throw new Error('La torre ya llega a la altura segura: súbela o retira piezas.');
    if (!safeColumn(d.x, d.y, z, protect.cfg.payloadG)) throw new Error('El destino de la torre no es seguro para el brazo: muévelo dentro de la zona verde de alcance.');
    return { x: d.x, y: d.y, z, stack: true };
  }
  const step = 32;
  const offsets = [[0, 0], [0, step], [step, 0], [0, -step], [-step, 0], [step, step], [-step, step], [step, -step], [-step, -step]];
  for (const [ox, oy] of offsets) {
    const p = { x: d.x + ox, y: d.y + oy };
    const busy = scene.some(o => Math.hypot(o.x - p.x, o.y - p.y) < 24) || auto.usedSlots.some(u => Math.hypot(u.x - p.x, u.y - p.y) < 24);
    if (busy) continue;
    if (!safeColumn(p.x, p.y, zGraspFor(objH) + 2, protect.cfg.payloadG)) continue;
    return { ...p, z: zGraspFor(objH) + 2, stack: false };
  }
  throw new Error(`El destino de las piezas ${targetById(targetId).adj}s está lleno o fuera de alcance. Cambia su posición en la pestaña Automático.`);
}

// ---------------------------------------------------------------- ciclo automático
async function autoLoop(token) {
  const objH = numVal('stkObjH', 22);
  const zSafe = numVal('stkZSafe', 80);
  const slow = Math.min(50, Math.round(state.speed * 1.6));   // bajadas finales más lentas: más precisión
  try {
    while (autoAlive(token)) {
      const t0 = performance.now();
      await autoObserve(token);

      setPhase('scan');
      const scene = await scanTable();
      if (!autoAlive(token)) break;
      auto.scene = scene;
      const { list, rejected } = choosePiece(scene);
      // Se prueba el agarre con los datos del análisis; una pieza tapada espera a que se retire la vecina.
      let piece = null;
      for (const p of list) {
        const pre = planGrasp({ x: p.x, y: p.y, widthMm: p.shape && p.shape.widthMm, lengthMm: p.shape && p.shape.lengthMm, longYawDeg: p.shape ? p.shape.longYawDeg : 0 }, scene);
        if (pre.ok) { piece = p; break; }
        rejected.push(`${p.name} en (${p.x}, ${p.y}): ${pre.reason}`);
      }
      if (!piece) {
        const note = rejected.length ? ` Sin mover: ${rejected.join('; ')}.` : '';
        if (auto.cfg.continuous) { setPhase('scan', `Mesa en orden. Vigilando…${note}`); await sleep(2500); continue; }
        log(`Automático: no quedan piezas por mover.${note}`, 'rx');
        setPhase('done', `Mesa en orden: ${auto.stats.ok} pieza(s) movidas.${note}`);
        break;
      }

      setPhase('measure', `${piece.name} cerca de (${piece.x}, ${piece.y}) mm`);
      let m;
      try { m = await measureObject(piece.targetId, 12, 5000, piece); }
      catch (err) {
        if (err instanceof AutoAbort || !autoAlive(token)) throw new AutoAbort();
        auto.skip.push(piece); log(`Automático: ${err.message} Se salta esta pieza.`, 'err'); continue;
      }
      if (!autoAlive(token)) break;
      auto.stats.lastStd = m.std;
      if (m.std > 4) { auto.skip.push(piece); log(`Automático: la medida de la pieza varía ±${m.std.toFixed(1)} mm; se salta.`, 'err'); continue; }

      setPhase('plan');
      const grasp = planGrasp(m, scene);
      if (!grasp.ok) { log(`Automático: la pieza en (${m.x}, ${m.y}) no se agarra ahora: ${grasp.reason}.`, 'err'); auto.skip.push(m); continue; }
      const slot = chooseSlot(piece.targetId, scene, objH);
      auto.plan = { ...grasp, slot, targetId: piece.targetId };
      setPhase('plan', `Pinza girada a E = ${grasp.roll}°, abre ${grasp.openMm.toFixed(0)} mm y aprieta a ${grasp.holdMm.toFixed(0)} mm (F = ${grasp.holdDeg}°)`);

      setPhase('approach');
      await autoMoveTo(token, grasp.x, grasp.y, zSafe, grasp.roll, grasp.openDeg);
      setPhase('grasp');
      await autoMoveTo(token, grasp.x, grasp.y, zGraspFor(objH) + 25, grasp.roll, grasp.openDeg);
      await autoMoveTo(token, grasp.x, grasp.y, zGraspFor(objH), grasp.roll, grasp.openDeg, slow);
      await autoGrip(token, grasp.holdDeg);
      protect.carrying = true;

      setPhase('transfer');
      await autoMoveTo(token, grasp.x, grasp.y, zSafe, grasp.roll, grasp.holdDeg);
      await autoMoveTo(token, slot.x, slot.y, zSafe, grasp.roll, grasp.holdDeg);

      setPhase('place', slot.stack ? `Torre, nivel ${auto.towerLevel + 1}` : `Destino (${r1a(slot.x)}, ${r1a(slot.y)}) mm`);
      await autoMoveTo(token, slot.x, slot.y, slot.z + 20, grasp.roll, grasp.holdDeg);
      await autoMoveTo(token, slot.x, slot.y, slot.z, grasp.roll, grasp.holdDeg, slow);
      await autoGrip(token, grasp.openDeg, 250);
      protect.carrying = false;
      await autoMoveTo(token, slot.x, slot.y, zSafe, grasp.roll, grasp.openDeg);

      // Verificación con la cámara
      await autoObserve(token);
      setPhase('verify');
      const after = await scanTable(6);
      const stillThere = after.some(o => o.targetId === piece.targetId && Math.hypot(o.x - m.x, o.y - m.y) < 15);
      auto.plan = null;
      if (stillThere) {
        const key = `${Math.round(m.x / 10)},${Math.round(m.y / 10)}`;
        const n = (auto.attempts.get(key) || 0) + 1;
        auto.attempts.set(key, n);
        auto.stats.fail++;
        if (n > auto.cfg.retries) { auto.skip.push(m); log(`Automático: la pieza en (${m.x}, ${m.y}) no se pudo agarrar tras ${n} intentos. Revisa la apertura de la pinza.`, 'err'); }
        else log(`Automático: la pieza sigue en su sitio; se vuelve a medir y a intentar (${n}/${auto.cfg.retries}).`, 'err');
      } else {
        auto.stats.ok++;
        if (slot.stack) auto.towerLevel++; else auto.usedSlots.push({ x: slot.x, y: slot.y });
        // Solo se aprende de piezas apoyadas en la mesa (la torre se mide peor desde arriba).
        if (typeof learnFromPlacement === 'function' && slot.z <= zGraspFor(objH) + 3) learnFromPlacement(piece.targetId, slot, after);
        auto.stats.lastCycleMs = performance.now() - t0;
        log(`Automático: pieza ${targetById(piece.targetId).adj} colocada (${(auto.stats.lastCycleMs / 1000).toFixed(1)} s, ±${m.std.toFixed(1)} mm).`, 'rx');
        // Descanso: brazo vertical (par mínimo) para que los servos y el regulador se enfríen.
        const every = Math.round(protect.cfg.restEvery);
        if (every > 0 && auto.stats.ok % every === 0) {
          setPhase('rest', `${auto.stats.ok} piezas seguidas: ${protect.cfg.restSec} s con el brazo vertical, que es la postura de menor esfuerzo.`);
          await sleep(protect.cfg.restSec * 1000);
        }
      }
      renderAutoStats();
    }
  } catch (err) {
    if (!(err instanceof AutoAbort)) {
      log(`Automático detenido: ${err.message}`, 'err');
      setPhase('error', err.message);
    }
  } finally {
    if (token === auto.token) {
      auto.running = false; auto.plan = null; protect.carrying = false;
      if (auto.phase !== 'error' && auto.phase !== 'done') setPhase('idle');
      updateAutoButtons();
    }
  }
}

function startAuto() {
  if (auto.running) return;
  if (state.camMode === 'none') return setPhase('error', 'Enciende la cámara: el modo automático necesita ver la mesa.');
  if (!state.homography) return setPhase('error', 'Calibra la mesa en la pestaña Cámara antes de empezar.');
  if (!Object.values(auto.cfg.colors).some(Boolean)) return setPhase('error', 'Elige al menos un color de pieza.');
  if (!state.connected && !state.simMode) { state.simMode = true; updateConnectionUI(); }
  stopSequence();
  state.visualServoActive = false;
  Object.assign(auto, { running: true, skip: [], attempts: new Map(), usedSlots: [], towerLevel: 0 });
  auto.stats = { ok: 0, fail: 0, lastStd: null, lastCycleMs: null };
  renderAutoStats();
  updateAutoButtons();
  log(`Modo automático: ${auto.cfg.mode === 'stack' ? 'apilar en una torre' : 'clasificar por color'}.`, 'rx');
  autoLoop(++auto.token);
}

function stopAuto(reason) {
  if (!auto.running) return;
  auto.token++;
  auto.running = false;
  auto.plan = null;
  protect.carrying = false;
  if (vis.measure) { vis.measure.reject(new AutoAbort()); vis.measure = null; }
  setPhase('idle', reason || 'Detenido.');
  updateAutoButtons();
}

// STOP, Home y Plegar también detienen el modo automático.
const baseCancelAutomation = cancelAutomation;
cancelAutomation = function () { stopAuto('Detenido por el operador.'); baseCancelAutomation(); };

// ---------------------------------------------------------------- zona de trabajo
// Anillo de la mesa donde la pinza puede bajar casi vertical (depende de las medidas del brazo).
let reachCacheKey = '', reachBandMm = null;
function reachBand() {
  const objH = numVal('stkObjH', 22);
  const key = JSON.stringify([ArmMath.dims, objH, numVal('stkZSafe', 80), numVal('stkPitch', -85), state.angles[0] > -1]);
  if (key === reachCacheKey) return reachBandMm;
  reachCacheKey = key;
  let lo = null, hi = null;
  for (let r = 40; r <= 400; r += 2) {
    if (canReach(0, r, objH)) { if (lo === null) lo = r; hi = r; }
  }
  reachBandMm = lo === null ? null : { min: lo, max: hi };
  return reachBandMm;
}

function drawReachBand(ctx) {
  const band = reachBand();
  if (!band) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(47,125,58,0.75)'; ctx.lineWidth = 1.5; ctx.setLineDash([2, 4]);
  [band.min, band.max].forEach(r => {
    let prev = null;
    for (let a = 0; a <= 360; a += 3) {
      const p = worldToPixel(r * Math.cos(a * Math.PI / 180), r * Math.sin(a * Math.PI / 180));
      const inView = p && p.x > -50 && p.x < vis.w + 50 && p.y > -50 && p.y < vis.h + 50;
      if (inView && prev) { ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(p.x, p.y); ctx.stroke(); }
      prev = inView ? p : null;
    }
  });
  ctx.setLineDash([]);
  const lbl = worldToPixel(band.max * Math.cos(Math.PI * 0.3), band.max * Math.sin(Math.PI * 0.3));
  if (lbl && lbl.x > 0 && lbl.x < vis.w && lbl.y > 0 && lbl.y < vis.h) drawTag(ctx, lbl.x + 6, lbl.y, `alcance ${band.min / 10}–${band.max / 10} cm`, INK.graphite);
  ctx.restore();
}

// ---------------------------------------------------------------- dibujo del agarre planificado
function drawAutoOverlay(ctx) {
  if (vis.homInv && state.calStep < 0) drawReachBand(ctx);
  const p = auto.plan;
  if (!p || !vis.homInv) return;
  const c = p.closeYaw * Math.PI / 180;
  const half = p.openMm / 2, jaw = 9;
  const ax = Math.cos(c), ay = Math.sin(c), bx = -ay, by = ax;
  const W = (dx, dy) => worldToPixel(p.x + dx, p.y + dy);
  ctx.save();
  ctx.strokeStyle = INK.blue; ctx.lineWidth = 3;
  [-1, 1].forEach(sgn => {
    const a = W(sgn * half * ax - jaw * bx, sgn * half * ay - jaw * by), b = W(sgn * half * ax + jaw * bx, sgn * half * ay + jaw * by);
    if (a && b) drawPolyline(ctx, [a, b]);
  });
  ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
  const l1 = W(-half * ax, -half * ay), l2 = W(half * ax, half * ay);
  if (l1 && l2) drawPolyline(ctx, [l1, l2]);
  ctx.setLineDash([]);
  if (p.slot) {
    const s = worldToPixel(p.slot.x, p.slot.y);
    if (s) { ctx.strokeStyle = INK.blue; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(s.x, s.y, 10, 0, Math.PI * 2); ctx.stroke(); drawTag(ctx, s.x + 12, s.y, 'destino', INK.blue); }
  }
  ctx.restore();
}

// ---------------------------------------------------------------- cámara simulada: física de agarre
let simHeld = null, simPrevGrip = null, simWarned = 0;
const SIM_BLOCKS = [
  { x: -55, y: 150, w: 20, l: 20, h: 22, yaw: 10, z: 0, rgb: [220, 45, 45], label: 'Rojo' },
  { x: 10, y: 165, w: 20, l: 40, h: 22, yaw: 35, z: 0, rgb: [40, 175, 75], label: 'Verde' },
  { x: 55, y: 140, w: 20, l: 20, h: 22, yaw: -20, z: 0, rgb: [45, 115, 230], label: 'Azul' },
  { x: -25, y: 170, w: 22, l: 30, h: 22, yaw: 100, z: 0, rgb: [230, 190, 40], label: 'Amarillo' }
];
function resetSimBlocks() { state.simBlocks = JSON.parse(JSON.stringify(SIM_BLOCKS)); simHeld = null; }
resetSimBlocks();

setInterval(() => {
  if (state.camMode !== 'sim') { simHeld = null; simPrevGrip = null; return; }
  const a = state.visualAngles;
  const fk = ArmMath.forwardKinematics(a);
  const open = gripWidthAt(a[5]);
  if (simHeld) {
    if (open > (simHeld.heldAcross || simHeld.w) + 2) {
      // Soltar: la pieza cae sobre la mesa o sobre la pieza de debajo.
      const below = state.simBlocks.filter(b => b !== simHeld && Math.hypot(b.x - fk.x, b.y - fk.y) < 15);
      // simBias: error mecánico fingido para probar el aprendizaje (desde la consola).
      simHeld.x = fk.x + (state.simBias ? state.simBias.x : 0); simHeld.y = fk.y + (state.simBias ? state.simBias.y : 0);
      simHeld.z = below.reduce((mx, b) => Math.max(mx, b.z + b.h), 0);
      simHeld = null;
    } else {
      simHeld.x = fk.x; simHeld.y = fk.y; simHeld.z = Math.max(0, fk.z - simHeld.h / 2);
      simHeld.yaw = jawCloseDir(a) - (simHeld.heldAcross === simHeld.w ? 90 : 0);
    }
  } else if (simPrevGrip !== null && a[5] < simPrevGrip - 0.01) {
    const top = b => !state.simBlocks.some(o => o !== b && o.z > b.z && Math.hypot(o.x - b.x, o.y - b.y) < 15);
    const cand = state.simBlocks.find(b => top(b) && Math.hypot(b.x - fk.x, b.y - fk.y) < 9 && fk.z >= b.z - 2 && fk.z <= b.z + b.h + 4);
    if (cand) {
      // ¿Las mordazas cierran a lo ancho o a lo largo de la pieza?
      const dir = jawCloseDir(a);
      const missW = Math.abs(wrapDelta(dir - (cand.yaw + 90), 180)), missL = Math.abs(wrapDelta(dir - cand.yaw, 180));
      const across = missW <= missL ? cand.w : cand.l, miss = Math.min(missW, missL);
      if (open <= across + 1) {
        if (miss <= 20) { simHeld = cand; simHeld.heldAcross = across; }
        else if (performance.now() - simWarned > 3000) { simWarned = performance.now(); log(`Simulación: la pinza cerró torcida ${miss.toFixed(0)}° respecto a la pieza y no la sujetó.`, 'err'); }
      }
    }
  }
  simPrevGrip = a[5];
}, 30);

// ---------------------------------------------------------------- interfaz
const autoEl = {
  phaseBox: document.getElementById('autoPhase'),
  phaseTitle: document.getElementById('autoPhaseTitle'),
  phaseDetail: document.getElementById('autoPhaseDetail'),
  steps: document.getElementById('autoSteps'),
  stats: document.getElementById('autoStats'),
  btnStart: document.getElementById('btnAutoStart'),
  btnStop: document.getElementById('btnAutoStop'),
  form: document.getElementById('autoForm'),
  binTable: document.getElementById('autoBins'),
  gripForm: document.getElementById('gripForm'),
  gripTestMm: document.getElementById('gripTestMm'),
  btnGripTest: document.getElementById('btnGripTest'),
  btnSimReset: document.getElementById('btnSimReset')
};

function setPhase(phase, detail) {
  auto.phase = phase;
  const info = PHASES.find(p => p[0] === phase);
  const titles = { idle: 'En espera', done: 'Terminado', error: 'Detenido', rest: 'Descanso de los servos' };
  autoEl.phaseTitle.textContent = info ? info[1] : titles[phase] || phase;
  autoEl.phaseDetail.textContent = detail || (info ? info[2] : phase === 'idle' ? 'Pulsa Iniciar para que el brazo ordene la mesa.' : '');
  autoEl.phaseBox.dataset.state = phase;
  const idx = PHASES.findIndex(p => p[0] === phase);
  autoEl.steps.querySelectorAll('li').forEach((li, i) => {
    li.classList.toggle('is-active', i === idx);
    li.classList.toggle('is-done', idx >= 0 && i < idx);
  });
}

function renderAutoStats() {
  const s = auto.stats;
  autoEl.stats.innerHTML = `
    <div><span>Colocadas</span><strong>${s.ok}</strong></div>
    <div><span>Reintentos</span><strong>${s.fail}</strong></div>
    <div><span>Repetibilidad</span><strong>${s.lastStd === null ? '–' : '±' + s.lastStd.toFixed(1) + ' mm'}</strong></div>
    <div><span>Último ciclo</span><strong>${s.lastCycleMs === null ? '–' : (s.lastCycleMs / 1000).toFixed(1) + ' s'}</strong></div>`;
}

function updateAutoButtons() {
  autoEl.btnStart.disabled = auto.running;
  autoEl.btnStop.disabled = !auto.running;
}

function buildAutoUI() {
  autoEl.steps.innerHTML = PHASES.map(p => `<li>${p[1]}</li>`).join('');
  // Tarea
  autoEl.form.querySelector(`input[name="autoMode"][value="${auto.cfg.mode}"]`).checked = true;
  document.getElementById('autoContinuous').checked = auto.cfg.continuous;
  autoEl.form.addEventListener('change', e => {
    if (e.target.name === 'autoMode') auto.cfg.mode = e.target.value;
    if (e.target.id === 'autoContinuous') auto.cfg.continuous = e.target.checked;
    saveAutoConfig();
  });
  // Colores y destinos
  const ids = ['rojo', 'verde', 'azul', 'amarillo', 'muestra'];
  autoEl.binTable.innerHTML = ids.map(id => {
    const t = targetById(id) || { name: 'Muestra', rgb: [150, 150, 150] };
    const b = auto.cfg.bins[id];
    return `<label class="bin-row">
      <input type="checkbox" data-color="${id}" ${auto.cfg.colors[id] ? 'checked' : ''} />
      <span class="obj-swatch" style="background:${cssRgb(t.rgb)}"></span>
      <span class="bin-name">${id === 'muestra' ? 'Color aprendido' : t.name}</span>
      <input type="number" data-bin="${id}" data-axis="x" value="${b.x}" step="5" aria-label="Destino X de ${t.name} (mm)" />
      <input type="number" data-bin="${id}" data-axis="y" value="${b.y}" step="5" aria-label="Destino Y de ${t.name} (mm)" />
    </label>`;
  }).join('');
  autoEl.binTable.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.color) auto.cfg.colors[t.dataset.color] = t.checked;
    if (t.dataset.bin) {
      const v = parseFloat(t.value);
      if (Number.isFinite(v)) auto.cfg.bins[t.dataset.bin][t.dataset.axis] = v;
      const b = auto.cfg.bins[t.dataset.bin];
      const ok = canReach(b.x, b.y, numVal('stkObjH', 22));
      t.closest('.bin-row').classList.toggle('is-out', !ok);
      if (!ok) log(`El destino (${b.x}, ${b.y}) mm queda fuera del alcance del brazo.`, 'err');
    }
    saveAutoConfig();
  });
  // Pinza
  autoEl.gripForm.querySelectorAll('[data-grip]').forEach(inp => {
    inp.value = auto.cfg.grip[inp.dataset.grip];
    inp.addEventListener('change', () => {
      const v = parseFloat(inp.value);
      if (Number.isFinite(v)) { auto.cfg.grip[inp.dataset.grip] = v; saveAutoConfig(); }
    });
  });
  autoEl.btnGripTest.addEventListener('click', () => {
    const mm = Math.max(0, parseFloat(autoEl.gripTestMm.value) || 0);
    const a = [...state.angles]; a[5] = gripAngleFor(mm);
    setAllAngles(a);
    log(`Pinza a ${mm} mm (F = ${a[5]}°). Mide la separación entre mordazas con una regla; si no coincide, ajusta la pinza.`);
  });
  document.querySelectorAll('[data-protect]').forEach(inp => {
    inp.value = protect.cfg[inp.dataset.protect];
    inp.addEventListener('change', () => {
      const v = parseFloat(inp.value);
      if (Number.isFinite(v) && v >= 0) { protect.cfg[inp.dataset.protect] = v; saveProtectConfig(); reachCacheKey = ''; }
    });
  });
  autoEl.btnSimReset.addEventListener('click', () => { resetSimBlocks(); log('Piezas de la cámara simulada recolocadas.'); });
  autoEl.btnStart.addEventListener('click', startAuto);
  autoEl.btnStop.addEventListener('click', () => { stopAuto('Detenido por el operador.'); stopSequence(); });
  setPhase('idle');
  renderAutoStats();
  updateAutoButtons();
}
buildAutoUI();
