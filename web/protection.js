// protection.js: cuida la parte física del brazo.
// - Par estático de los servos B, C y D por el peso de eslabones, servos, pinza y pieza.
// - Margen con los topes mecánicos de cada servo.
// - Ningún codo, muñeca o punta por debajo de la mesa.
// - Velocidad máxima limitada cuando lleva carga, y pausas de descanso en ciclos largos.
// Los pesos son estimaciones del kit; se pueden ajustar en la pestaña Automático.

const PROTECT_KEY = 'robotarm_protect_v1';
const PROTECT_DEFAULTS = {
  servoKgCm: 20,          // par de los servos de 25 kg·cm alimentados a 5–6 V (algo menos que el nominal)
  maxUsePct: 55,          // par sostenido máximo permitido, en % del par del servo
  massL1g: 70,            // brazo grande (placas de aluminio)
  massL2g: 150,           // antebrazo con los servos C y D
  massWristg: 170,        // servos E y F + pinza
  wristCgPct: 35,         // centro de masas de la pinza, en % de L3 desde la muñeca
  payloadG: 40,           // peso máximo de pieza que se espera levantar
  jointMarginDeg: 3,      // no acercarse más de esto a los topes de B, C y D
  minClearMm: 15,         // altura mínima del codo y la muñeca sobre la mesa
  carryMinMsPerDeg: 14,   // con pieza en la pinza, nunca más rápido que esto
  restEvery: 8,           // descanso cada N piezas
  restSec: 20             // duración del descanso
};

const protect = { cfg: loadProtectConfig(), carrying: false };

function loadProtectConfig() {
  try { return { ...PROTECT_DEFAULTS, ...(JSON.parse(localStorage.getItem(PROTECT_KEY) || 'null') || {}) }; }
  catch (_) { return { ...PROTECT_DEFAULTS }; }
}
const saveProtectConfig = () => localStorage.setItem(PROTECT_KEY, JSON.stringify(protect.cfg));

// Par por gravedad en B, C y D (kg·cm). Masas puntuales: brazo y antebrazo en su mitad,
// pinza en su centro de masas, pieza en la punta. Par = masa × distancia horizontal al eje.
function jointLoads(angles, payloadG = 0) {
  const c = protect.cfg;
  const j = ArmMath.forwardKinematics(angles).joints;       // [suelo, hombro, codo, muñeca, punta]
  const mid = (a, b, t = 0.5) => a.r + (b.r - a.r) * t;
  const masses = [
    { g: c.massL1g, r: mid(j[1], j[2]), from: 1 },
    { g: c.massL2g, r: mid(j[2], j[3]), from: 2 },
    { g: c.massWristg, r: mid(j[3], j[4], c.wristCgPct / 100), from: 3 },
    { g: payloadG, r: j[4].r, from: 3 }
  ];
  const torque = k => Math.abs(masses.filter(m => m.from >= k).reduce((s, m) => s + (m.g / 1000) * ((m.r - j[k].r) / 10), 0));
  const loads = { B: torque(1), C: torque(2), D: torque(3) };
  const allowed = c.servoKgCm * c.maxUsePct / 100;
  return {
    kgcm: loads,
    pct: { B: loads.B / c.servoKgCm * 100, C: loads.C / c.servoKgCm * 100, D: loads.D / c.servoKgCm * 100 },
    allowed
  };
}

// ¿Es segura esta postura para el brazo? Devuelve el primer motivo que lo impide.
function checkPose(angles, payloadG = 0) {
  const c = protect.cfg;
  const names = { 1: 'el hombro (B)', 2: 'el codo (C)', 3: 'la muñeca (D)' };
  for (const i of [1, 2, 3]) {
    const a = AXES[i];
    const cur = (typeof state !== 'undefined' && state.angles) ? state.angles[i] : angles[i];
    const tooLow = angles[i] < a.min + c.jointMarginDeg;
    const tooHigh = angles[i] > a.max - c.jointMarginDeg;
    // Permitir si el eje ya estaba en esa zona (ej. pose de montaje 0°) y no se acerca más al tope
    if (tooLow && angles[i] < cur - 0.1) {
      return { ok: false, reason: `${names[i]} quedaría a menos de ${c.jointMarginDeg}° de su tope` };
    }
    if (tooHigh && angles[i] > cur + 0.1) {
      return { ok: false, reason: `${names[i]} quedaría a menos de ${c.jointMarginDeg}° de su tope` };
    }
  }
  const j = ArmMath.forwardKinematics(angles).joints;
  if (j[2].z < c.minClearMm || j[3].z < c.minClearMm) return { ok: false, reason: 'el codo o la muñeca tocarían la mesa' };
  if (j[4].z < 2) return { ok: false, reason: 'la punta de la pinza chocaría con la mesa' };
  const L = jointLoads(angles, payloadG);
  for (const k of ['B', 'C', 'D']) {
    if (L.kgcm[k] > L.allowed) {
      return { ok: false, reason: `el servo ${k} haría ${L.kgcm[k].toFixed(1)} kg·cm, más del ${c.maxUsePct}% de su par (${L.allowed.toFixed(1)} kg·cm)` };
    }
  }
  return { ok: true, loads: L };
}

// ---------------------------------------------------------------- medidor de esfuerzo en vivo
const loadEl = document.getElementById('loadMeter');
function renderLoadMeter() {
  if (!loadEl || !state.visualAngles) return;
  const L = jointLoads(state.visualAngles, protect.carrying ? protect.cfg.payloadG : 0);
  const limitPct = protect.cfg.maxUsePct;
  loadEl.innerHTML = ['B', 'C', 'D'].map(k => {
    const p = L.pct[k];
    const level = p > limitPct ? 'is-over' : p > limitPct * 0.75 ? 'is-high' : '';
    return `<div class="load-row ${level}" title="${L.kgcm[k].toFixed(1)} kg·cm de ${protect.cfg.servoKgCm} kg·cm">
      <span class="axis-code">${k}</span>
      <span class="load-track"><span class="load-fill" style="width:${Math.min(100, p).toFixed(0)}%"></span><span class="load-limit" style="left:${limitPct}%"></span></span>
      <span class="load-val">${p.toFixed(0)}%</span>
    </div>`;
  }).join('');
}
setInterval(renderLoadMeter, 200);
