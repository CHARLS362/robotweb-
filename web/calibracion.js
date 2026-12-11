// calibracion.js: calibración inteligente de velocidad y fuerza.
//
// El brazo prueba cada motor con un movimiento corto a velocidades cada vez mayores y mide la
// energía que pide (el firmware v2.4 informa el voltaje mínimo de cada movimiento: cuanta más fuerza
// y velocidad, más cae). Se queda, para cada motor, con la velocidad más rápida que no hace caer el
// voltaje, y mide también cuánto cae al sostener el brazo estirado (fuerza contra el peso).
// Después la IA (Gemini) revisa las medidas, propone ajustes y lo explica con palabras sencillas.
// Las velocidades aprendidas se aplican solas: ningún motor se mueve más rápido que lo que aguantó.

const CAL_KEY = 'robotarm_calib_v1';
const CAL_SPEEDS = [30, 20, 14, 10, 7, 5];   // ms por grado, de lento a rápido
const CAL_AMP = 20;                          // grados de cada movimiento de prueba
const CAL_SAG_MAX = 300;                     // mV que puede caer el voltaje sin considerarlo forzado
const CAL_V_MIN = 4600;                      // mV por debajo de los cuales se para la prueba de ese motor

const cal = { data: null, running: false, abort: false, progress: '', ai: null, aiBusy: false };
try { cal.data = JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch (_) {}

function calMinMs(i) {
  const j = cal.data && cal.data.joints && cal.data.joints.find(x => x.servo === i);
  return j ? j.msFinal : 0;
}

// Cada motor no pasa de su velocidad segura. En un movimiento de varios ejes todos llegan a la vez,
// así que el eje que recorre más grados manda: se elige el ms/° que respeta el límite de cada uno.
const calBaseSetAll = setAllAngles;
setAllAngles = function (anglesArray, speed = state.speed) {
  if (cal.data && !cal.running && !(cal.data.simulado && state.connected)) {   // lo simulado no limita al brazo real
    const from = state.motion.state.target;
    const d = anglesArray.map((v, i) => Math.abs(Number(v) - from[i]));
    const dmax = Math.max(...d);
    if (dmax > 0.5) d.forEach((di, i) => { const m = calMinMs(i); if (m) speed = Math.max(speed, Math.ceil(m * di / dmax)); });
  }
  return calBaseSetAll.call(this, anglesArray, speed);
};

// ---------------------------------------------------------------- medidas
const calSleep = ms => new Promise(r => setTimeout(r, ms));
const hasVoltage = () => state.simMode && !state.connected ? true : salud.vIdle !== null || salud.vLast !== null;

// En simulación se inventa una caída de voltaje creíble: crece con la carga y con la velocidad.
function simVmin(i, pose, ms) {
  const load = poseLoads(pose)[i];
  const weight = [0.5, 1.6, 1.2, 0.7, 0.3, 0.4][i];
  return Math.round(5020 - load * 6 - weight * 2600 / ms - Math.random() * 25);
}

async function calMove(target, ms, i) {
  salud.vLast = null;
  await moveAndWait(target, ms);
  if (cal.abort) throw new Error('detenida');
  if (state.connected && state.armed !== true) throw new Error('los motores se apagaron (posible reinicio por falta de corriente)');
  if (state.simMode && !state.connected) return simVmin(i, target, ms);
  return salud.vLast;
}

async function readIdleVoltage() {
  if (state.simMode && !state.connected) return null;
  salud.vIdle = null;
  sendCommand('STATUS');
  for (let k = 0; k < 15 && salud.vIdle === null; k++) await calSleep(100);
  return salud.vIdle;
}

function testTarget(rest, i) {
  // Hacia el lado con recorrido libre y que el brazo pueda sostener con seguridad.
  for (const dir of [1, -1]) {
    const t = [...rest];
    t[i] = rest[i] + dir * CAL_AMP;
    if (t[i] < AXES[i].min || t[i] > AXES[i].max) continue;
    if (typeof checkPose === 'function' && !checkPose(t, 0).ok) continue;
    return t;
  }
  return null;
}

async function runCalibration() {
  if (cal.running) return;
  if (!(state.connected ? state.armed === true : state.simMode)) return calSay('Primero enciende los motores en el paso 1.');
  if (state.connected && !hasVoltage()) {
    await readIdleVoltage();
    if (salud.vIdle === null) return calSay('Para medir la fuerza hace falta el firmware v2.4 en el Nano (mide el voltaje). Con la v2.3 no se puede calibrar.');
  }
  if (!confirm('El brazo va a moverse solo unos 2 minutos, motor por motor. Deja libre el espacio a su alrededor. ¿Empezamos?')) return;
  cancelAutomation();
  cal.running = true; cal.abort = false; cal.ai = null;
  const wasProtect = salud.enabled;
  const result = { fecha: new Date().toISOString(), firmware: state.fwVersion || '?', simulado: state.simMode && !state.connected, joints: [] };
  try {
    const rest = [state.angles[0], 90, 90, 90, 90, Math.max(AXES[5].min + 20, state.angles[5])];
    calSay('Poniendo el brazo recto para empezar…');
    await moveAndWait(rest, 25);
    result.vReposo = await readIdleVoltage();
    for (const i of [1, 2, 3, 0, 4, 5]) {
      const target = testTarget(rest, i);
      if (!target) continue;
      const tests = [];
      let safe = CAL_SPEEDS[0] + 10;
      for (const ms of CAL_SPEEDS) {
        calSay(`Probando ${SERVO_NAMES[i].toLowerCase()} (${AXES[i].code}) a ${ms} ms por grado…`);
        const vOut = await calMove(target, ms, i);
        const vBack = await calMove(rest, ms, i);
        const vmin = [vOut, vBack].filter(v => v !== null && v !== undefined).reduce((a, b) => Math.min(a, b), Infinity);
        const base = result.vReposo || 5000;
        const t = { ms, vmin: Number.isFinite(vmin) ? vmin : null };
        tests.push(t);
        if (t.vmin === null) { safe = ms; continue; }          // sin medida: no se puede saber más
        if (t.vmin < CAL_V_MIN || base - t.vmin > CAL_SAG_MAX) break;
        safe = ms;
      }
      // Margen: un escalón más despacio que el último que aguantó sin forzarse.
      const k = CAL_SPEEDS.indexOf(safe);
      const msFinal = k > 0 ? CAL_SPEEDS[k - 1] : safe;
      result.joints.push({ servo: i, nombre: SERVO_NAMES[i], pruebas: tests, msSeguro: safe, msFinal });
    }
    // Fuerza contra el peso: brazo inclinado hacia delante, sostenido 2 s.
    const hold = [...rest]; hold[1] = 60; hold[2] = 100;
    if (typeof checkPose !== 'function' || checkPose(hold, 0).ok) {
      calSay('Midiendo la fuerza al sostener el brazo inclinado…');
      await moveAndWait(hold, 25);
      await calSleep(2000);
      result.vSosteniendo = state.simMode && !state.connected ? simVmin(1, hold, 30) + 40 : await readIdleVoltage();
      result.cargaEstimada = poseLoads(hold).map(v => Math.round(v));
      await moveAndWait(rest, 25);
    }
    cal.data = result;
    localStorage.setItem(CAL_KEY, JSON.stringify(result));
    addEvent({ tipo: 'calibracion', detalle: result.joints.map(j => `${AXES[j.servo].code} ${j.msFinal} ms/°`).join(', ') +
      (result.simulado ? ' (simulación)' : ''), vmin: result.simulado ? undefined : (v => (Number.isFinite(v) ? v : undefined))(Math.min(...result.joints.flatMap(j => j.pruebas.map(t => t.vmin)).filter(Number.isFinite))) });
    calSay('Calibración terminada. Pidiendo a la IA que revise las medidas…');
    await calAskAI();
  } catch (err) {
    calSay(`Calibración detenida: ${err.message}.`);
  } finally {
    cal.running = false;
    salud.enabled = wasProtect;
    render(true);
  }
}

async function calAskAI() {
  if (!cal.data) return;
  cal.aiBusy = true; render(true);
  const prompt = `Eres el técnico de un brazo robótico de 6 servos de 25 kg (kit 24G6) movido por un Arduino Nano.
Los servos comparten la alimentación de 5 V con el Nano; una caída del voltaje indica que piden mucha corriente (fuerza o velocidad).
Se hizo una calibración: cada motor se movió ${CAL_AMP}° y volvió, a varias velocidades (ms por grado: menor = más rápido),
y se midió el voltaje mínimo en cada prueba. También se midió el voltaje en reposo y al sostener el brazo inclinado.
Motores: A base, B hombro, C codo, D muñeca, E giro de la pinza, F pinza.
Datos (JSON): ${JSON.stringify(cal.data)}
Historial de problemas registrados (resumen): ${JSON.stringify(saludResumen())}

Responde SOLO con JSON con esta forma:
{"resumen": "2 a 4 frases para una persona sin conocimientos técnicos: cómo está el brazo y qué cambia",
 "ms_por_grado": {"A": n, "B": n, "C": n, "D": n, "E": n, "F": n},
 "avisos": ["consejos concretos, por ejemplo sobre la fuente de alimentación"]}
Reglas: nunca propongas un ms_por_grado menor que msFinal de ese motor (sería más rápido de lo que aguantó). Puedes proponerlo mayor si ves riesgo.`;
  try {
    const r = await fetch('/api/ia/analizar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, json: true }) });
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || r.status);
    const rec = j.json || {};
    cal.ai = { resumen: String(rec.resumen || j.text || '').slice(0, 800), avisos: (rec.avisos || []).map(String).slice(0, 5), modelo: j.model };
    // Se aplican las propuestas, pero nunca más rápido que lo medido.
    const codes = 'ABCDEF';
    for (const jt of cal.data.joints) {
      const v = Number(rec.ms_por_grado && rec.ms_por_grado[codes[jt.servo]]);
      if (Number.isFinite(v) && v >= jt.msFinal && v <= 60) { jt.msIA = v; jt.msFinal = Math.round(v); }
    }
    cal.data.ia = cal.ai;
    localStorage.setItem(CAL_KEY, JSON.stringify(cal.data));
    calSay('Listo. El brazo ya usa las velocidades aprendidas.');
  } catch (err) {
    cal.ai = { resumen: `No se pudo consultar a la IA (${err.message}). Se usan las velocidades medidas, que ya son seguras.`, avisos: [] };
  } finally {
    cal.aiBusy = false; render(true);
  }
}

function saludResumen() {
  const c = {};
  for (const e of salud.events) c[e.tipo] = (c[e.tipo] || 0) + 1;
  return c;
}

function calSay(msg) { cal.progress = msg; if (typeof render === 'function') render(true); }

// ---------------------------------------------------------------- panel
function calibPanel() {
  const d = cal.data;
  const rows = d ? d.joints.map(j => {
    const vm = j.pruebas.map(t => t.vmin).filter(v => v !== null);
    const speedWord = j.msFinal <= 7 ? 'rápido' : j.msFinal <= 14 ? 'normal' : j.msFinal <= 20 ? 'despacio' : 'muy despacio';
    return `<tr><td>${AXES[j.servo].code} ${esc(j.nombre)}</td><td>${speedWord} <small>(${j.msFinal} ms/°)</small></td>
      <td>${vm.length ? (Math.min(...vm) / 1000).toFixed(2).replace('.', ',') + ' V' : '—'}</td></tr>`;
  }).join('') : '';
  const ai = cal.ai || (d && d.ia);
  const aiHtml = cal.aiBusy ? '<p class="op-progress">La IA está revisando las medidas…</p>'
    : ai ? `<div class="cal-ai"><p><strong>Lo que dice la IA:</strong> ${esc(ai.resumen)}</p>
        ${ai.avisos && ai.avisos.length ? `<ul>${ai.avisos.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}</div>` : '';
  const can = (state.connected ? state.armed === true : state.simMode) && !cal.running;
  return `<details class="op-settings cal-box"${cal.running || cal.aiBusy ? ' open' : ''}><summary>Calibración inteligente${d ? ' · hecha' : ''}</summary>
    <p class="op-note">El brazo prueba cada motor a varias velocidades, mide cuánta energía pide y aprende la velocidad
      más rápida que aguanta sin forzarse. Después la IA revisa los datos y te lo explica.</p>
    ${cal.progress ? `<p class="op-msg op-msg-info">${esc(cal.progress)}</p>` : ''}
    ${d ? `<table class="cal-table"><thead><tr><th>Motor</th><th>Velocidad aprendida</th><th>Energía mínima</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="op-note">Medida el ${new Date(d.fecha).toLocaleString('es')}${d.simulado ? ' (simulación)' : ''}.</p>` : ''}
    ${aiHtml}
    <div class="op-actions">
      ${cal.running ? '<button class="btn btn-danger btn-small" data-act="calStop">Detener</button>'
        : `<button class="btn btn-primary btn-small" data-act="calGo" ${can ? '' : 'disabled'}>${d ? 'Volver a calibrar' : 'Empezar calibración'} <small>(≈2 min)</small></button>`}
      ${d && !cal.running ? '<button class="btn btn-secondary btn-small" data-act="calAI">Preguntar a la IA otra vez</button><button class="btn btn-secondary btn-small" data-act="calClear">Quitar calibración</button>' : ''}
    </div>
  </details>`;
}

opEl.body.addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'calGo') runCalibration();
  if (act === 'calStop') { cal.abort = true; emergencyStop(); }
  if (act === 'calAI') calAskAI();
  if (act === 'calClear') { cal.data = null; cal.ai = null; cal.progress = ''; localStorage.removeItem(CAL_KEY); render(true); }
});
