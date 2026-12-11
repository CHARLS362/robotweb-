// autoajuste.js: el brazo se calibra solo con cada movimiento.
//
// El Nano (firmware v2.4+) responde a cada movimiento con DONE,<mV>: el voltaje mínimo de los 5 V
// mientras se movía. Los servos comparten esa alimentación, así que cuanto más fuerza y velocidad
// piden, más cae. Con esa respuesta la web ajusta, motor por motor, la velocidad máxima segura:
//  - Caída fuerte (o INFO,VBAJO, un reinicio, o un movimiento sin respuesta): los motores que más
//    trabajaron en ese movimiento pasan a ir más despacio enseguida.
//  - Varios movimientos seguidos limpios a su velocidad límite: ese motor recupera velocidad poco a poco.
// Nunca baja de la velocidad mínima medida en la Calibración inteligente ni de 5 ms/°.
// Lo aprendido se guarda en el servidor (registros/autoajuste.json) y aparece en el informe.
// De vez en cuando la IA (Gemini) revisa lo aprendido; sus propuestas solo pueden hacerlo más lento.

const AJ = {
  floor: 5,              // ms/° mínimos (lo más rápido que se permite nunca)
  ceil: 60,              // ms/° máximos (lo más lento)
  sagBad: 300,           // mV de caída que se considera forzar (como la calibración)
  sagOk: 150,            // mV de caída que se considera limpio
  vLow: 4550,            // mV absolutos: por debajo siempre es forzar
  goodToFaster: 6,       // movimientos limpios seguidos para acelerar un escalón
  slower: 1.3,           // factor al forzar
  slowerHard: 1.6,       // factor si hubo VBAJO, reinicio o sin respuesta
  faster: 0.9,           // factor al recuperar velocidad
  startMs: [8, 18, 14, 10, 7, 7],   // punto de partida prudente si nunca se calibró (A..F)
  mass: [0.5, 1.6, 1.2, 0.7, 0.3, 0.4] // cuánto peso mueve cada motor (reparte la culpa de una caída)
};

const aj = {
  enabled: localStorage.getItem('robotarm_aj_off') !== '1',
  joints: AJ.startMs.map(ms => ({ ms, buenos: 0, movs: 0, subidas: 0, bajadas: 0 })),
  vRef: null,            // voltaje en reposo (media de los STATUS)
  historial: [],
  ia: null,
  pending: null,         // último movimiento enviado, esperando su DONE
  loaded: false, dirty: false, saveTimer: 0, calFecha: null,
  sim: { joints: null }  // en simulación se aprende aparte, sin tocar lo del brazo real
};

const ajReal = () => state.connected;
const ajJoints = () => (ajReal() || !aj.sim.joints ? aj.joints : aj.sim.joints);

// ---------------------------------------------------------------- cargar y guardar en el backend
async function ajLoad() {
  try {
    const r = await fetch('/api/salud/ajuste');
    const j = await r.json();
    if (j.ajuste && Array.isArray(j.ajuste.joints) && j.ajuste.joints.length === 6) {
      aj.joints = j.ajuste.joints.map(x => ({ ms: x.ms, buenos: x.buenos || 0, movs: x.movs || 0, subidas: x.subidas || 0, bajadas: x.bajadas || 0 }));
      aj.vRef = j.ajuste.vRef || null;
      aj.historial = j.ajuste.historial || [];
      aj.ia = j.ajuste.ia || null;
    } else ajFromCalibration();
  } catch (_) { ajFromCalibration(); }
  aj.loaded = true;
  aj.calFecha = cal.data ? cal.data.fecha : null;
  aj.sim.joints = aj.joints.map(x => ({ ...x }));
}
function ajFromCalibration() {
  if (!cal.data || !cal.data.joints || cal.data.simulado) return;
  for (const c of cal.data.joints) aj.joints[c.servo].ms = c.msFinal;
}
function ajFloor(i) {
  const c = cal.data && !cal.data.simulado && cal.data.joints ? cal.data.joints.find(x => x.servo === i) : null;
  return Math.max(AJ.floor, c ? c.msSeguro || 0 : 0);
}
function ajSave() {
  if (!ajReal() && !aj.dirty) return;
  clearTimeout(aj.saveTimer);
  aj.saveTimer = setTimeout(async () => {
    if (location.protocol === 'file:') return;
    try {
      await fetch('/api/salud/ajuste', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ joints: aj.joints, vRef: aj.vRef, historial: aj.historial.slice(-200), ia: aj.ia }) });
      aj.dirty = false;
    } catch (_) { aj.saveTimer = setTimeout(ajSave, 15000); }
  }, 3000);
}

// ---------------------------------------------------------------- aplicar la velocidad aprendida
// En un movimiento de varios ejes todos llegan a la vez: el ms/° global es el que respeta a cada motor.
const ajBaseSetAll = setAllAngles;
setAllAngles = function (anglesArray, speed = state.speed) {
  if (!aj.enabled || cal.running || (typeof diag !== 'undefined' && diag.running)) return ajBaseSetAll.call(this, anglesArray, speed);
  const from = [...state.motion.state.target];
  const d = anglesArray.map((v, i) => Math.abs(Number(v) - from[i]));
  const dmax = Math.max(...d);
  const J = ajJoints();
  if (dmax > 0.5) d.forEach((di, i) => { speed = Math.max(speed, Math.ceil(J[i].ms * di / dmax)); });
  const est = ajBaseSetAll.call(this, anglesArray, speed);
  if (est > 0 && dmax >= 3) {
    aj.pending = { at: performance.now(), d, dmax, speed, target: anglesArray.map(Number), loads: poseLoads(anglesArray.map(Number)), real: ajReal() };
    // En simulación no hay Nano: se imita su respuesta para poder ver el aprendizaje.
    if (!ajReal() && state.simMode) {
      const p = aj.pending;
      setTimeout(() => { if (aj.pending === p) ajObserve(ajSimVmin(p), 'sim'); }, est + 50);
    }
  }
  return est;
};

function ajSimVmin(p) {
  // Caída creíble: crece con la carga y con la velocidad efectiva de cada motor (como calibracion.js).
  let sag = 0;
  p.d.forEach((di, i) => {
    if (di < 1) return;
    const effMs = p.speed * p.dmax / di;
    sag += AJ.mass[i] * 2600 / effMs * (di / p.dmax) + p.loads[i] * 2;
  });
  return Math.round((aj.vRef || 5000) - sag - Math.random() * 30);
}

// ---------------------------------------------------------------- aprender de la respuesta del Nano
function ajBlame(p) {
  // Peso de cada motor en el esfuerzo: cuánto se movió, cuánto peso mueve y cuánta carga tiene.
  const w = p.d.map((di, i) => (di / p.dmax) * AJ.mass[i] * (1 + p.loads[i] / 50));
  const top = Math.max(...w);
  return w.map((x, i) => (x >= top * 0.5 && p.d[i] >= 3 ? i : -1)).filter(i => i >= 0);
}

function ajChange(i, ms, motivo, J) {
  const j = J[i];
  const nuevo = Math.max(ajFloor(i), Math.min(AJ.ceil, Math.round(ms)));
  if (nuevo === j.ms) return false;
  const de = j.ms;
  j.ms = nuevo;
  if (nuevo > de) j.subidas++; else j.bajadas++;
  j.buenos = 0;
  if (J === aj.joints) {
    aj.historial.push({ t: Date.now() / 1000, servo: i, de, a: nuevo, motivo });
    if (aj.historial.length > 300) aj.historial.splice(0, aj.historial.length - 300);
    aj.dirty = true;
    addEvent({ tipo: 'ajuste', servo: i, valor: nuevo, detalle: `${SERVO_NAMES[i]}: ${de} → ${nuevo} ms/° (${motivo})` });
    aj.sinceIA = (aj.sinceIA || 0) + 1;
  }
  log(`Autoajuste: ${SERVO_NAMES[i]} (${AXES[i].code}) ${nuevo > de ? 'más despacio' : 'más rápido'}, ${de} → ${nuevo} ms/° (${motivo}).`, nuevo > de ? 'err' : 'info');
  return true;
}

// kind: 'done' (DONE,mV) · 'vbajo' (el Nano frenó) · 'grave' (reinicio o sin respuesta) · 'sim'
function ajObserve(mv, kind) {
  const p = aj.pending;
  if (!aj.enabled || !p || cal.running || (typeof diag !== 'undefined' && diag.running)) return;
  if (performance.now() - p.at > 30000) { aj.pending = null; return; }
  aj.pending = null;
  const J = p.real ? aj.joints : (aj.sim.joints || aj.joints);
  const ref = aj.vRef || 5000;
  p.d.forEach((di, i) => { if (di >= 3) J[i].movs++; });
  const sag = mv ? ref - mv : null;
  const hard = kind === 'vbajo' || kind === 'grave';
  const bad = hard || (mv && (mv < AJ.vLow || sag > AJ.sagBad));
  if (bad) {
    const why = kind === 'grave' ? 'el Nano se reinició o dejó de responder'
      : kind === 'vbajo' ? `el Nano tuvo que frenar (${(mv / 1000).toFixed(2)} V)`
      : `el voltaje cayó ${Math.round(sag)} mV`;
    for (const i of ajBlame(p)) {
      const j = J[i];
      if (j.sospecha && !hard) continue;   // ya se sabe que no es la velocidad: no frenar más
      // Si ya se le bajó la velocidad y el voltaje cae igual, la velocidad no es el problema:
      // el motor está bloqueado, chocando o sin fuerza para el peso. No se sigue frenando.
      if (!hard && sag && j.lastBadSag && j.lastBadMs < j.ms && sag >= j.lastBadSag * 0.85) {
        j.stall = (j.stall || 0) + 1;
        if (j.stall >= 2 && !j.sospecha) {
          j.sospecha = true;
          ajUndoStall(i, 'el voltaje cae igual aunque vaya despacio', J);
          log(`${SERVO_NAMES[i]} (${AXES[i].code}): el voltaje cae lo mismo aunque vaya despacio. No es la velocidad: puede estar bloqueado, chocando o sin fuerza. Pulsa «¿No responde? Diagnosticar» en Mover el brazo.`, 'err');
          addEvent({ tipo: 'diagnostico', servo: i, valor: Math.round(sag), detalle: `${SERVO_NAMES[i]}: posible bloqueo (cae ${Math.round(sag)} mV a cualquier velocidad)` });
        }
        continue;
      }
      if (!j.lastBadSag) j.msAntes = j.ms;
      j.lastBadSag = sag || j.lastBadSag; j.lastBadMs = j.ms;
      ajChange(i, j.ms * (hard ? AJ.slowerHard : AJ.slower) + 1, why, J);
      j.lastBadMs = j.lastBadMs; // velocidad con la que se midió esta caída
    }
  } else if (mv && sag < AJ.sagOk) {
    // Solo cuenta como prueba para los motores que de verdad fueron a su velocidad límite.
    p.d.forEach((di, i) => {
      if (di < 3) return;
      const effMs = p.speed * p.dmax / di;
      if (effMs > J[i].ms * 1.15) return;
      J[i].lastBadSag = 0; J[i].stall = 0; J[i].sospecha = false;
      if (++J[i].buenos >= AJ.goodToFaster) ajChange(i, J[i].ms * AJ.faster, `${AJ.goodToFaster} movimientos seguidos sin forzarse`, J);
    });
  }
  if (p.real) { aj.dirty = true; ajSave(); ajMaybeAskAI(); }
  if (typeof render === 'function') render(false);
}

// Deshace los frenados de una racha de caídas que no eran por velocidad (bloqueo).
function ajUndoStall(i, motivo, J = aj.joints) {
  const j = J[i];
  const antes = j.msAntes || (AJ.startMs[i]);
  j.lastBadSag = 0; j.stall = 0;
  if (j.ms > antes) {
    const de = j.ms;
    j.ms = Math.max(ajFloor(i), antes);
    if (J === aj.joints) {
      aj.historial.push({ t: Date.now() / 1000, servo: i, de, a: j.ms, motivo });
      aj.dirty = true; ajSave();
    }
    log(`Autoajuste: ${SERVO_NAMES[i]} vuelve de ${de} a ${j.ms} ms/° (${motivo}).`, 'info');
  }
}

// Respuestas del Nano.
const ajBaseLine = handleDeviceLine;
handleDeviceLine = function (line) {
  const parts = String(line).trim().split(',');
  if (parts[0] === 'DONE' && parts[1]) {
    const mv = Number(parts[1]);
    if (mv > 1000 && mv < 7000) ajObserve(mv, aj.vbajo ? 'vbajo' : 'done');
    aj.vbajo = false;
  } else if (parts[0] === 'INFO' && parts[1] === 'VBAJO') {
    aj.vbajo = true;                      // se aplica al DONE de este movimiento
  } else if (parts[0] === 'OK' && parts[9] && state.armed !== false) {
    const mv = Number(parts[9]);
    // Voltaje en reposo: media lenta, para que una lectura suelta no lo mueva.
    if (mv > 4000 && mv < 6000) { aj.vRef = aj.vRef ? Math.round(aj.vRef * 0.8 + mv * 0.2) : mv; }
  }
  return ajBaseLine.apply(this, arguments);
};

// Reinicios y movimientos sin respuesta: lo más grave.
const ajBaseAddEvent = addEvent;
addEvent = function (ev) {
  if (ev && (ev.tipo === 'reinicio' || ev.tipo === 'sin_respuesta') && aj.pending) ajObserve(null, 'grave');
  return ajBaseAddEvent.apply(this, arguments);
};

// Una calibración nueva sustituye a lo aprendido (es una medida más completa).
setInterval(() => {
  if (!aj.loaded || !cal.data || cal.running || cal.data.fecha === aj.calFecha) return;
  aj.calFecha = cal.data.fecha;
  if (cal.data.simulado) { for (const c of cal.data.joints) aj.sim.joints[c.servo].ms = c.msFinal; return; }
  for (const c of cal.data.joints) {
    const j = aj.joints[c.servo];
    if (j.ms !== c.msFinal) aj.historial.push({ t: Date.now() / 1000, servo: c.servo, de: j.ms, a: c.msFinal, motivo: 'calibración inteligente' });
    j.ms = c.msFinal; j.buenos = 0;
  }
  aj.dirty = true; ajSave();
}, 2000);

// ---------------------------------------------------------------- la IA revisa lo aprendido
async function ajAskAI(force) {
  if (aj.iaBusy) return;
  aj.iaBusy = true; if (typeof render === 'function') render(true);
  const prompt = `Eres el técnico de un brazo robótico de 6 servos de 25 kg (kit 24G6) con un Arduino Nano que comparte los 5 V con los servos.
El software se calibra solo: tras cada movimiento el Nano informa el voltaje mínimo; si cae mucho, el motor que más trabajó pasa a ir más
despacio (más ms por grado); si varios movimientos salen limpios, recupera velocidad.
Motores: A base, B hombro, C codo, D muñeca, E giro de la pinza, F pinza.
Estado aprendido (ms/°, movimientos, veces más despacio, veces más rápido): ${JSON.stringify(aj.joints)}
Voltaje en reposo: ${aj.vRef || 'desconocido'} mV. Últimos ajustes: ${JSON.stringify(aj.historial.slice(-25))}
Responde SOLO con JSON: {"resumen": "2 a 4 frases para alguien sin conocimientos técnicos: cómo va el aprendizaje y qué conviene hacer",
"ms_por_grado": {"A": n, "B": n, "C": n, "D": n, "E": n, "F": n}}
Regla: nunca propongas un valor menor que el actual de ese motor (sería más rápido de lo que el software comprobó). Puedes proponerlo mayor si ves que oscila o que hay riesgo.`;
  try {
    const r = await fetch('/api/ia/analizar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, json: true }) });
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || r.status);
    const rec = j.json || {};
    aj.ia = { resumen: String(rec.resumen || j.text || '').slice(0, 800), t: Date.now() / 1000 };
    'ABCDEF'.split('').forEach((c, i) => {
      const v = Number(rec.ms_por_grado && rec.ms_por_grado[c]);
      if (Number.isFinite(v) && v > aj.joints[i].ms && v <= AJ.ceil) ajChange(i, v, 'propuesta de la IA', aj.joints);
    });
    aj.sinceIA = 0; aj.iaAt = Date.now();
    aj.dirty = true; ajSave();
  } catch (err) {
    if (force) aj.ia = { resumen: `No se pudo consultar a la IA (${err.message}). El autoajuste sigue funcionando sin ella.`, t: Date.now() / 1000 };
  } finally {
    aj.iaBusy = false; if (typeof render === 'function') render(true);
  }
}
function ajMaybeAskAI() {
  // Como mucho una vez por hora y solo si hubo bastantes cambios: así no se gasta la API sin motivo.
  if ((aj.sinceIA || 0) >= 10 && Date.now() - (aj.iaAt || 0) > 3600000) ajAskAI(false);
}

// ---------------------------------------------------------------- panel (se añade a la calibración)
function ajPanel() {
  const J = ajJoints();
  const word = ms => (ms <= 7 ? 'rápido' : ms <= 14 ? 'normal' : ms <= 25 ? 'despacio' : 'muy despacio');
  const movs = J.reduce((a, j) => a + j.movs, 0);
  const rows = J.map((j, i) => `<tr><td>${AXES[i].code} ${esc(SERVO_NAMES[i])}</td><td>${word(j.ms)} <small>(${j.ms} ms/°)</small></td>
      <td>${j.movs}</td><td>${[j.subidas ? `<span class="aj-slow">${j.subidas}× más lento</span>` : '', j.bajadas ? `<span class="aj-fast">${j.bajadas}× más rápido</span>` : ''].filter(Boolean).join(' · ') || '—'}</td></tr>`).join('');
  const last = aj.historial.slice(-3).reverse().map(h =>
    `<li>${new Date(h.t * 1000).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })} · ${esc(SERVO_NAMES[h.servo])}: ${h.de} → ${h.a} ms/° <small>(${esc(h.motivo)})</small></li>`).join('');
  const needV = state.connected && salud.vLast === null && salud.vIdle === null;
  return `<details class="op-settings aj-box"><summary>Se calibra solo · ${aj.enabled ? `aprendiendo (${movs} movimientos)` : 'pausado'}</summary>
    <p class="op-note">Con cada movimiento el Nano dice cuánto bajó el voltaje. Si un motor se forzó, la web lo hace ir más despacio;
      si varios movimientos seguidos salen bien, le devuelve velocidad poco a poco. No tienes que hacer nada.</p>
    ${needV ? '<p class="op-msg op-msg-warn">Esperando la primera medida del Nano (necesita el firmware v2.4 o superior).</p>' : ''}
    ${!state.connected && state.simMode ? '<p class="op-note">En simulación se aprende aparte: no cambia lo aprendido con el brazo real.</p>' : ''}
    <table class="cal-table"><thead><tr><th>Motor</th><th>Velocidad segura</th><th>Movimientos</th><th>Ajustes</th></tr></thead><tbody>${rows}</tbody></table>
    ${aj.vRef ? `<p class="op-note">Voltaje en reposo: ${(aj.vRef / 1000).toFixed(2).replace('.', ',')} V.</p>` : ''}
    ${last ? `<p class="op-note"><strong>Últimos ajustes:</strong></p><ul class="aj-hist">${last}</ul>` : ''}
    ${aj.iaBusy ? '<p class="op-progress">La IA está revisando lo aprendido…</p>' : aj.ia ? `<div class="cal-ai"><p><strong>Lo que dice la IA:</strong> ${esc(aj.ia.resumen)}</p></div>` : ''}
    <div class="op-actions">
      <label class="op-check"><input type="checkbox" id="ajOn" ${aj.enabled ? 'checked' : ''}/> Aprender solo</label>
      <button class="btn btn-secondary btn-small" data-act="ajAI" ${aj.iaBusy ? 'disabled' : ''}>Pedir opinión a la IA</button>
    </div>
  </details>`;
}

const ajBasePanel = calibPanel;
calibPanel = function () { return ajBasePanel.apply(this, arguments) + ajPanel(); };

opEl.body.addEventListener('click', e => {
  if (e.target.closest('[data-act]')?.dataset.act === 'ajAI') ajAskAI(true);
});
opEl.body.addEventListener('change', e => {
  if (e.target.id === 'ajOn') { aj.enabled = e.target.checked; localStorage.setItem('robotarm_aj_off', aj.enabled ? '0' : '1'); render(true); }
});

ajLoad().then(() => typeof render === 'function' && render(true));
