// salud.js: cuida el esfuerzo de los servos y aprende dónde falla el brazo.
//
// Los servos no dicen cuánta fuerza hacen, así que se estima y se mide lo que sí se puede:
//  - Esfuerzo: el par por el peso del brazo en cada postura (protection.js) y, para la pinza,
//    si está apretando. Un "cansancio" acumula ese esfuerzo con el tiempo (los servos se calientan
//    cuando sostienen carga mucho rato).
//  - Voltaje: el firmware v2.4 mide el mínimo de los 5 V en cada movimiento (DONE,mV). Si los
//    servos se sobreexigen, el voltaje cae; si cae mucho, el Nano se reinicia.
//  - Reinicios, cortes de Bluetooth, órdenes fuera de recorrido y piezas mal colocadas.
// Cada evento se guarda en el servidor (registros/eventos.jsonl), que escribe RETROALIMENTACION.md.
// Con esos datos se frena: más despacio, o no se mueve, cuando una orden lleva a un servo a donde
// ya falló, cuando está cansado o cuando la postura le exige demasiado.

const SALUD_KEY = 'robotarm_salud_v1';
const SERVO_NAMES = ['Base', 'Hombro', 'Codo', 'Muñeca', 'Giro de la pinza', 'Pinza'];
const SALUD = {
  tauS: 45,          // s: lo rápido que se "cansa" y se recupera un servo
  tiredPct: 35,      // cansancio a partir del cual va más despacio
  restPct: 50,       // cansancio a partir del cual no acepta más esfuerzo
  vLow: 4550,        // mV: caída de voltaje que se registra
  vBad: 4300,        // mV: caída grave (al borde del reinicio)
  zoneDeg: 12,       // dos posturas son "la misma zona" si B, C y D difieren menos que esto
  zoneSlow: 1,       // incidentes graves en la zona para ir despacio
  zoneBlock: 3       // ... y para no ir
};

const salud = {
  enabled: true,
  heat: [0, 0, 0, 0, 0, 0],
  load: [0, 0, 0, 0, 0, 0],
  level: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok'],
  events: [],          // historial completo (servidor + nuevos)
  queue: [],           // pendientes de enviar al servidor
  vLast: null, vIdle: null,
  lastBrake: '',
  expectSleep: false,
  lastTick: performance.now()
};
try { Object.assign(salud, { enabled: true }, JSON.parse(localStorage.getItem(SALUD_KEY) || '{}')); } catch (_) {}
const saveSaludPrefs = () => localStorage.setItem(SALUD_KEY, JSON.stringify({ enabled: salud.enabled }));

// ---------------------------------------------------------------- esfuerzo estimado
function poseLoads(angles) {
  const out = [4, 0, 0, 0, 4, 5];   // base y giro: casi sin carga en reposo
  if (typeof jointLoads === 'function') {
    const l = jointLoads(angles, protect.carrying ? protect.cfg.payloadG : 0).pct;
    out[1] = l.B; out[2] = l.C; out[3] = l.D;
  }
  const f = angles[5], fmin = AXES[5].min;
  if (f <= fmin + 6) out[5] = 45;              // pinza cerrada del todo: suele estar apretando contra algo
  else if (protect.carrying) out[5] = 35;      // sujetando una pieza
  return out.map(v => Math.min(100, Math.max(0, v)));
}

function levelOf(h) { return h >= SALUD.restPct ? 'rest' : h >= SALUD.tiredPct ? 'tired' : 'ok'; }

function saludTick() {
  const now = performance.now();
  const dt = Math.min(2, (now - salud.lastTick) / 1000);
  salud.lastTick = now;
  // Sin servos activos no hay esfuerzo: se recuperan.
  const active = state.connected ? state.armed === true : state.simMode;
  salud.load = active ? poseLoads(state.motion.state.pos) : [0, 0, 0, 0, 0, 0];
  const k = dt / (SALUD.tauS + dt);
  for (let i = 0; i < 6; i++) {
    salud.heat[i] += (salud.load[i] - salud.heat[i]) * k;
    const lv = levelOf(salud.heat[i]);
    if (lv === 'rest' && salud.level[i] !== 'rest') {
      addEvent({ tipo: 'calor', servo: i, valor: salud.heat[i], detalle: `${SERVO_NAMES[i]} sostenido con carga: necesita descanso` });
      log(`${SERVO_NAMES[i]} (${AXES[i].code}) lleva mucho rato forzado: no se aceptan más movimientos que lo esfuercen hasta que descanse.`, 'err');
    }
    salud.level[i] = lv;
  }
}
setInterval(saludTick, 500);

// ---------------------------------------------------------------- base de datos de eventos
function addEvent(ev) {
  const full = { t: Date.now() / 1000, angulos: state.motion.state.pos.map(v => Math.round(v * 10) / 10), ...ev };
  salud.events.push(full);
  salud.queue.push(full);
  clearTimeout(salud.sendTimer);
  salud.sendTimer = setTimeout(flushEvents, 1500);
}

async function flushEvents() {
  if (!salud.queue.length || location.protocol === 'file:') return;
  const batch = salud.queue.splice(0, 200);
  try {
    const r = await fetch('/api/salud/eventos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventos: batch }) });
    if (!r.ok) throw new Error(r.status);
  } catch (_) {
    salud.queue.unshift(...batch);          // se reintenta más tarde
    salud.sendTimer = setTimeout(flushEvents, 10000);
  }
}

async function loadEvents() {
  if (location.protocol === 'file:') return;
  try {
    const r = await fetch('/api/salud/eventos');
    const j = await r.json();
    if (Array.isArray(j.eventos)) salud.events = j.eventos.concat(salud.events.filter(e => salud.queue.includes(e)));
  } catch (_) {}
}
loadEvents();

// Incidentes graves (reinicios y caídas de voltaje) registrados cerca de esta postura.
function zoneIncidents(angles) {
  const desde = typeof mapa !== 'undefined' && mapa.fecha ? mapa.fecha : 0;   // antes, cada botón movía otra pieza
  return salud.events.filter(e => (e.tipo === 'reinicio' || e.tipo === 'voltaje') && Array.isArray(e.angulos) && !(e.t < desde) &&
    [1, 2, 3].every(i => Math.abs(e.angulos[i] - angles[i]) < SALUD.zoneDeg)).length;
}

// ---------------------------------------------------------------- freno
// Cuánto incumple una postura las reglas de protection.js (0 = segura). Sirve para comparar dos posturas.
function poseBadness(angles, payloadG) {
  const c = protect.cfg;
  let bad = 0;
  for (const i of [1, 2, 3]) {
    const a = AXES[i];
    bad += Math.max(0, a.min + c.jointMarginDeg - angles[i]) + Math.max(0, angles[i] - (a.max - c.jointMarginDeg));
  }
  const j = ArmMath.forwardKinematics(angles).joints;
  bad += Math.max(0, c.minClearMm - j[2].z) + Math.max(0, c.minClearMm - j[3].z) + Math.max(0, 2 - j[4].z);
  const L = jointLoads(angles, payloadG);
  for (const k of ['B', 'C', 'D']) bad += Math.max(0, L.kgcm[k] - L.allowed) * 10;
  return bad;
}

// Decide si una orden se ejecuta. Devuelve { ok, slow, reason, servo }.
function judgeMove(target) {
  if (!salud.enabled) return { ok: true };
  const now = poseLoads(state.motion.state.pos), next = poseLoads(target);
  // 1) Servo cansado: solo se aceptan movimientos que le quiten esfuerzo.
  for (let i = 0; i < 6; i++) {
    if (salud.level[i] === 'rest' && next[i] > now[i] + 1)
      return { ok: false, servo: i, reason: `${SERVO_NAMES[i]} (${AXES[i].code}) necesita descansar. Pulsa «Dejar descansar» o espera un minuto.` };
  }
  // 2) Postura que exige más de lo permitido, o que choca con la mesa o los topes.
  if (typeof checkPose === 'function') {
    const pay = protect.carrying ? protect.cfg.payloadG : 0;
    const chk = checkPose(target, pay);
    // Si el brazo YA está en una postura delicada (por ejemplo, la muñeca en su tope al encender),
    // se permite todo lo que no la empeore: así siempre se puede salir de ahí.
    if (!chk.ok && poseBadness(target, pay) <= poseBadness(state.motion.state.pos, pay) + 0.01) return { ok: true, slow: true, reason: 'saliendo de una postura delicada' };
    if (!chk.ok) {
      const servo = /hombro/.test(chk.reason) ? 1 : /codo/.test(chk.reason) ? 2 : /muñeca/.test(chk.reason) ? 3 : undefined;
      return { ok: false, servo, reason: `Esa postura no es segura: ${chk.reason}.` };
    }
  }
  // 3) Zona donde ya falló antes.
  const n = zoneIncidents(target);
  if (n >= SALUD.zoneBlock) return { ok: false, servo: 1, reason: `En esa postura el brazo ya se quedó sin fuerza ${n} veces (se reinició o cayó el voltaje). Elige otra o mejora la fuente.` };
  const tired = salud.level.some(l => l !== 'ok');
  if (n >= SALUD.zoneSlow || tired) return { ok: true, slow: true, reason: n ? 'zona con fallos anteriores' : 'servos cansados' };
  return { ok: true };
}

function brake(j, target) {
  const msg = j.reason;
  if (msg !== salud.lastBrake || performance.now() - (salud.lastBrakeAt || 0) > 4000) {
    log(`Frenado: ${msg}`, 'err');
    addEvent({ tipo: 'freno', servo: j.servo, destino: target.map(v => Math.round(v * 10) / 10), valor: j.servo !== undefined ? poseLoads(target)[j.servo] : undefined, detalle: msg });
    salud.lastBrake = msg; salud.lastBrakeAt = performance.now();
  }
  if (j.servo !== undefined) usoAdd(`freno_${AXES[j.servo].code}`, 1);
  salud.brakeMsg = msg; salud.brakeAt = performance.now();
  if (typeof auto !== 'undefined' && auto.running) cancelAutomation();
  if (typeof render === 'function') render(true);
}

const saludBaseSetAll = setAllAngles;
setAllAngles = function (anglesArray, speed = state.speed) {
  const want = anglesArray.map(Number);
  AXES.forEach((a, i) => {
    if (want[i] < a.min - 0.5 || want[i] > a.max + 0.5)
      addEvent({ tipo: 'limite', servo: i, valor: want[i], detalle: `pedido ${Math.round(want[i])}°, recorrido ${a.min}–${a.max}°` });
  });
  const target = want.map((v, i) => Math.max(AXES[i].min, Math.min(AXES[i].max, v)));
  const j = judgeMove(target);
  if (!j.ok) { brake(j, target); return 0; }
  saludCountMove(target);
  if (j.slow) speed = Math.max(speed, Math.round(state.speed * 1.5), 22);   // ms por grado: más alto = más lento
  return saludBaseSetAll.call(this, anglesArray, speed);
};

const saludBaseSetAxis = setAxisAngle;
setAxisAngle = function (idx, rawAngle, silent = false) {
  if (!silent) {
    const target = [...state.motion.state.target];
    target[idx] = Math.max(AXES[idx].min, Math.min(AXES[idx].max, rawAngle));
    const j = judgeMove(target);
    if (!j.ok) { brake(j, target); updateAxisUI(idx); return; }
  }
  return saludBaseSetAxis.call(this, idx, rawAngle, silent);
};

// ---------------------------------------------------------------- lo que dice el Nano
const saludBaseSend = sendCommand;
sendCommand = function (cmd) {
  if (cmd === 'RELAX') salud.expectSleep = true;
  return saludBaseSend.apply(this, arguments);
};

const saludBaseLine = handleDeviceLine;
handleDeviceLine = function (line) {
  const parts = line.split(',');
  const tag = parts[0];
  const wasArmed = state.armed;
  if (tag === 'DONE' && parts[1]) {
    const mv = Number(parts[1]);
    if (mv > 1000 && mv < 7000) {
      salud.vLast = mv;
      if (mv < SALUD.vLow) {
        const grave = mv < SALUD.vBad;
        addEvent({ tipo: 'voltaje', vmin: mv, detalle: grave ? 'caída grave, casi se reinicia' : 'caída de voltaje al moverse' });
        log(`El voltaje bajó a ${(mv / 1000).toFixed(2)} V durante el movimiento: ${grave ? 'los servos piden más corriente de la que da la fuente.' : 'el brazo está haciendo mucha fuerza.'}`, 'err');
      }
    }
  } else if (tag === 'OK' && parts[9]) {
    const mv = Number(parts[9]);
    if (mv > 1000 && mv < 7000) salud.vIdle = mv;
  } else if (tag === 'INFO' && parts[1] === 'RST') {
    const bits = Number(parts[2]);
    if (bits & 4) addEvent({ tipo: 'reinicio', vmin: salud.vLast ?? undefined, detalle: 'el Nano se reinició por caída de voltaje' });
  } else if (tag === 'READY' && state.connected && wasArmed === true) {
    addEvent({ tipo: 'reinicio', vmin: salud.vLast ?? undefined, detalle: 'el Nano se reinició mientras trabajaba' });
  }
  const r = saludBaseLine.apply(this, arguments);
  // Firmware v2.3 por Bluetooth: no avisa del reinicio, pero aparece con los servos dormidos sin pedirlo.
  if (tag === 'OK' && wasArmed === true && state.armed === false && !salud.expectSleep && !/^READY/.test(line)) {
    addEvent({ tipo: 'reinicio', detalle: 'los servos se apagaron solos (probable reinicio por caída de voltaje)' });
    log('Los servos se apagaron solos: el Nano probablemente se reinició por falta de corriente. Revisa la fuente.', 'err');
  }
  if (tag === 'OK' && state.armed === true) salud.expectSleep = false;
  return r;
};

const saludBaseLost = lostConnection;
lostConnection = async function () {
  if (state.connected) addEvent({ tipo: 'conexion', detalle: state.linkKind ? `se cortó ${state.linkKind}` : 'se cortó la conexión' });
  return saludBaseLost.apply(this, arguments);
};

// Piezas que quedan lejos de donde se ordenó (lo mide la cámara después de soltarlas).
if (typeof learnFromPlacement === 'function') {
  const saludBaseLearn = learnFromPlacement;
  learnFromPlacement = function (targetId, target, scene) {
    const seen = scene.filter(o => o.targetId === targetId)
      .sort((a, b) => Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b.x - target.x, b.y - target.y))[0];
    if (seen) {
      const err = Math.hypot(seen.x - target.x, seen.y - target.y);
      if (err > 12 && err < 80) addEvent({ tipo: 'posicion', valor: err, detalle: `pieza ${targetId} a ${err.toFixed(0)} mm del destino` });
    }
    return saludBaseLearn.apply(this, arguments);
  };
}

// ---------------------------------------------------------------- acciones
const REST_POSE = () => [state.angles[0], 90, 90, 90, state.angles[4], Math.max(AXES[5].min + 15, state.angles[5])];

function restArm() {
  if (state.connected && state.armed !== true) return;
  cancelAutomation();
  // Postura de reposo: brazo vertical, el peso cae sobre los ejes y casi no hace falta par.
  const was = salud.enabled; salud.enabled = false;
  saludBaseSetAll(REST_POSE(), Math.max(state.speed, 25));
  salud.enabled = was;
  log('Brazo en reposo (vertical): los servos casi no hacen fuerza y se recuperan.', 'info');
}

async function openReport() {
  const w = window.open('', '_blank');
  try {
    await flushEvents();
    const j = await (await fetch('/api/salud/informe')).json();
    if (!w) return;
    w.document.title = 'Retroalimentación de los servos';
    const pre = w.document.createElement('pre');
    pre.style.cssText = 'white-space:pre-wrap;font:14px/1.5 system-ui,sans-serif;max-width:820px;margin:24px auto;padding:0 16px';
    pre.textContent = j.md + `\n\nArchivo: ${j.archivo}`;
    w.document.body.appendChild(pre);
  } catch (e) {
    if (w) w.document.body.textContent = 'No se pudo generar el informe: abre la web con INICIAR_WEB.bat.';
  }
}

// ---------------------------------------------------------------- panel para cualquier usuario
const LEVEL_TEXT = { ok: 'Bien', tired: 'Se esfuerza', rest: 'Necesita descanso' };

function saludPanel() {
  const active = state.connected ? state.armed === true : state.simMode;
  const worst = salud.level.includes('rest') ? 'rest' : salud.level.includes('tired') ? 'tired' : 'ok';
  const who = salud.level.map((l, i) => (l === worst ? SERVO_NAMES[i].toLowerCase() : null)).filter(Boolean);
  const head = !active ? 'Activa el brazo para ver cómo se esfuerza cada motor.'
    : worst === 'ok' ? 'Todo bien: ningún motor está forzado.'
    : worst === 'tired' ? `Se está esforzando: ${who.join(', ')}. El brazo irá más despacio.`
    : `Necesita descanso: ${who.join(', ')}. Pulsa «Dejar descansar».`;
  const rows = AXES.map((a, i) => {
    const pct = Math.round(salud.heat[i]);
    return `<li class="sl-row sl-${salud.level[i]}">
      <span class="sl-dot" aria-hidden="true"></span>
      <span class="sl-name">${esc(SERVO_NAMES[i])} <small>(${a.code})</small></span>
      <span class="sl-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Esfuerzo de ${esc(SERVO_NAMES[i])}"><span style="width:${Math.min(100, pct * 2)}%"></span></span>
      <span class="sl-word">${LEVEL_TEXT[salud.level[i]]}</span>
    </li>`;
  }).join('');
  const v = salud.vLast ?? salud.vIdle;
  const volt = v ? `<p class="sl-volt ${v < SALUD.vBad ? 'sl-rest' : v < SALUD.vLow ? 'sl-tired' : 'sl-ok'}">Energía: <strong>${(v / 1000).toFixed(2).replace('.', ',')} V</strong>
      ${v < SALUD.vBad ? '— muy baja, la fuente no da abasto' : v < SALUD.vLow ? '— baja al hacer fuerza' : '— buena'}</p>`
    : `<p class="op-note">Para medir la energía hace falta el firmware v2.4 en el Nano.</p>`;
  const recent = salud.brakeMsg && performance.now() - salud.brakeAt < 15000
    ? `<p class="op-msg op-msg-error">Frenado: ${esc(salud.brakeMsg)}</p>` : '';
  const problems = salud.events.filter(e => e.tipo !== 'freno').length;
  return `<section class="op-step sl-box" aria-label="Salud del brazo">
    <h3><span class="op-num">♥</span>Salud del brazo</h3>
    <p class="sl-head sl-${active ? worst : 'ok'}">${esc(head)}</p>
    ${recent}
    <ul class="sl-list">${rows}</ul>
    ${volt}
    <div class="op-actions">
      <button class="btn btn-secondary btn-small" data-act="slRest" ${active ? '' : 'disabled'}>Dejar descansar</button>
      <button class="btn btn-secondary btn-small" data-act="slReport">Ver informe</button>
    </div>
    <details class="op-settings sl-more"><summary>Más opciones</summary>
      <label class="op-field"><input type="checkbox" id="slOn" ${salud.enabled ? 'checked' : ''} /> Frenar el brazo cuando un motor se fuerza demasiado (recomendado)</label>
      <p class="op-note">${problems ? `Ha aprendido de ${problems} problemas guardados.` : 'Aún no ha registrado problemas.'}
        Se guardan en <code>web/registros/</code> y el resumen en <code>RETROALIMENTACION.md</code>.</p>
      <button class="btn btn-secondary btn-small" data-act="slClear">Empezar de cero</button>
    </details>
  </section>`;
}

opEl.body.addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'slRest') restArm();
  if (act === 'slReport') openReport();
  if (act === 'slClear' && confirm('¿Empezar de cero? El historial actual se archiva (no se borra) y el brazo olvida dónde falló.')) {
    fetch('/api/salud/borrar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    salud.events = []; salud.queue = [];
    render(true);
  }
});
opEl.body.addEventListener('change', e => {
  if (e.target.id === 'slOn') { salud.enabled = e.target.checked; saveSaludPrefs(); }
});

// ---------------------------------------------------------------- registro para mejorar
// 1) Todo lo que la web escribe en su registro se guarda en registros/logs/AAAA-MM-DD.log.
// 2) Se cuenta el uso de cada motor (movimientos, grados, frenados, topes) y cada 5 minutos,
//    y al cerrar la página, se guarda un resumen de sesión en la base de datos de eventos.
// 3) Si el Nano no confirma un movimiento (DONE), queda registrado.
const uso = { datos: {}, desde: Date.now(), logQ: [], logTimer: 0 };
function usoAdd(k, v) { uso.datos[k] = (uso.datos[k] || 0) + v; }
function saludCountMove(target) {
  const from = state.motion.state.target;
  target.forEach((v, i) => {
    const d = Math.abs(v - from[i]);
    if (d >= 0.5) { usoAdd(`mov_${AXES[i].code}`, 1); usoAdd(`grados_${AXES[i].code}`, d); }
  });
}
function saludSessionEvent() {
  if (!Object.keys(uso.datos).length) return null;
  const datos = { ...uso.datos, minutos: (Date.now() - uso.desde) / 60000 };
  for (const k in datos) datos[k] = Math.round(datos[k] * 10) / 10;
  uso.datos = {}; uso.desde = Date.now();
  return { t: Date.now() / 1000, tipo: 'sesion', datos, angulos: state.motion.state.pos.map(v => Math.round(v * 10) / 10),
    detalle: state.connected ? `brazo real (${state.linkKind || 'serie'})` : state.simMode ? 'simulación' : 'sin brazo' };
}
setInterval(() => { const e = saludSessionEvent(); if (e) { salud.events.push(e); salud.queue.push(e); flushEvents(); } }, 5 * 60000);

// Registro de topes (lo llama el panel «Mover el brazo»).
function saludTope(i, target) {
  const k = `${i}${target[i] < 90 ? 'lo' : 'hi'}`;
  const now = performance.now();
  uso.topeAt = uso.topeAt || {};
  usoAdd(`tope_${AXES[i].code}`, 1);
  if (now - (uso.topeAt[k] || 0) < 5000) return;      // no repetir el mismo tope seguido
  uso.topeAt[k] = now;
  addEvent({ tipo: 'tope', servo: i, destino: target.map(v => Math.round(v * 10) / 10), valor: Math.round(target[i]),
    detalle: `${SERVO_NAMES[i]} en su tope (${Math.round(target[i])}°)` });
}

// Movimientos que el Nano no confirmó.
const saludBaseWait = waitForArrival;
waitForArrival = function (estimateMs) {
  if (!state.connected) return saludBaseWait(estimateMs);
  let done = false;
  state.doneWaiters.push(() => { done = true; });
  const target = [...state.motion.state.target];
  return saludBaseWait(estimateMs).then(() => {
    if (!done && state.connected && estimateMs > 0)
      addEvent({ tipo: 'sin_respuesta', destino: target.map(v => Math.round(v * 10) / 10), valor: Math.round(estimateMs),
        detalle: `sin DONE tras ${Math.round(estimateMs * 2 + 3000)} ms (${state.linkKind || 'serie'})` });
  });
};

// Copia del registro de la web en archivos diarios.
const saludBaseLog = log;
log = function (msg, type = 'info') {
  saludBaseLog.apply(this, arguments);
  uso.logQ.push({ t: Date.now() / 1000, tipo: type, msg: String(msg) });
  if (uso.logQ.length > 3000) uso.logQ.splice(0, uso.logQ.length - 3000);
  clearTimeout(uso.logTimer);
  uso.logTimer = setTimeout(flushLog, 3000);
};
async function flushLog() {
  if (!uso.logQ.length || location.protocol === 'file:') return;
  const lineas = uso.logQ.splice(0, 1000);
  try {
    const r = await fetch('/api/salud/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lineas }) });
    if (!r.ok) throw new Error(r.status);
  } catch (_) { uso.logQ.unshift(...lineas); uso.logTimer = setTimeout(flushLog, 15000); }
}

// Al cerrar o recargar la página: guardar lo pendiente sin esperar respuesta.
window.addEventListener('pagehide', () => {
  if (location.protocol === 'file:') return;
  const e = saludSessionEvent();
  if (e) salud.queue.push(e);
  const beacon = (url, obj) => navigator.sendBeacon(url, new Blob([JSON.stringify(obj)], { type: 'application/json' }));
  if (salud.queue.length) beacon('/api/salud/eventos', { eventos: salud.queue.splice(0, 200) });
  if (uso.logQ.length) beacon('/api/salud/log', { lineas: uso.logQ.splice(0, 1000) });
});

// Firmware v2.5: el Nano frena solo si los 5 V caen durante un movimiento y lo avisa.
const saludBaseLine2 = handleDeviceLine;
handleDeviceLine = function (line) {
  const t = String(line).trim();
  if (t.startsWith('INFO,VBAJO,')) {
    const mv = parseInt(t.split(',')[2], 10);
    if (Number.isFinite(mv)) {
      log(`El Nano frenó: los 5 V bajaron a ${(mv / 1000).toFixed(2)} V durante el movimiento (los servos piden más corriente de la que da la fuente).`, 'err');
      addEvent({ tipo: 'voltaje', vmin: mv, detalle: 'el Nano redujo la velocidad para no reiniciarse (v2.5)' });
    }
  }
  return saludBaseLine2.apply(this, arguments);
};
