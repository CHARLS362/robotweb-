// ceros.js: calibración de ceros de los 6 servos, en orden, según el manual del kit 24G6.
//
// Fundamento: la cinemática (kinematics.js) supone que cada servo apunta exactamente a donde dice su
// ángulo. Como el brazo (cuerno) de cada servo encaja en estrías de ~14°, al montarlo siempre queda
// algo desviado. Esa desviación es el "offset" de cada articulación: si no se corrige, la punta de la
// pinza acaba a varios centímetros de donde la web calcula (el error crece con la longitud del brazo).
//
// Referencias del manual: el brazo se monta con todos los servos a 0° (paso 6, plegado en "C"); con
// B = C = D = 90° queda recto y vertical ("vela"). El asistente pone el brazo en vela y recorre los
// servos A→F: cada uno se lleva a su referencia y la persona lo corrige con botones finos hasta que
// quede como en el dibujo. El firmware guarda cada corrección en la EEPROM (CAL,i,grados) y la aplica
// a todos los movimientos. Al final, una prueba de precisión compara la cinemática con una regla.

const CZ_STEPS = [
  { i: 0, ref: 90, mira: 'La base gira hasta que el brazo mira justo hacia delante (hacia el frente de la placa, en línea con el borde de la base).' },
  { i: 1, ref: 90, mira: 'El hombro (brazo grande) queda vertical, apuntando al techo. Míralo de lado: ni hacia delante ni hacia atrás.' },
  { i: 2, ref: 90, mira: 'El codo queda recto: el antebrazo sigue la misma línea vertical que el brazo grande.' },
  { i: 3, ref: 90, mira: 'La muñeca queda recta: la pinza apunta al techo, en línea con el antebrazo.' },
  { i: 4, ref: 90, mira: 'El giro de la pinza: las dos garras quedan a izquierda y derecha, con la cara plana mirando hacia delante.' },
  { i: 5, ref: null, mira: 'La pinza se cierra al mínimo: las garras deben tocarse justo, sin apretar ni zumbar.' }
];
const CZ_VELA = [90, 90, 90, 90, 90, 45];
const CZ_LIMIT = 20;            // el firmware admite ±20°

const cz = { active: false, step: 0, busy: false, msg: '', test: null };

const czOffset = i => Number((state.offsets || [0, 0, 0, 0, 0, 0])[i]) || 0;
function czSetOffset(i, v) {
  v = Math.max(-CZ_LIMIT, Math.min(CZ_LIMIT, Math.round(v * 4) / 4));
  state.offsets[i] = v;
  localStorage.setItem('robotarm_offsets', JSON.stringify(state.offsets));
  sendCommand(`CAL,${i},${v.toFixed(2)}`);       // el Nano lo aplica al instante y lo guarda
  const s = document.getElementById(`calSlider-${i}`); if (s) s.value = v;
  const t = document.getElementById(`calVal-${i}`); if (t) t.textContent = `${v.toFixed(2)}°`;
}

async function czGoto(stepIdx) {
  const st = CZ_STEPS[stepIdx];
  cz.busy = true; cz.msg = ''; render(true);
  try {
    const target = [...CZ_VELA];
    if (st.i === 0) target[0] = 90; else target[0] = state.motion.state.target[0];
    if (st.i === 5) target[5] = AXES[5].min;
    await moveAndWait(target, 25);
  } finally { cz.busy = false; render(true); }
}

async function czStart() {
  if (!(state.connected ? state.armed === true : state.simMode)) { cz.msg = 'Primero enciende los motores (paso 1).'; render(true); return; }
  if (!confirm('El brazo se pondrá recto y vertical (como en el manual) y luego se calibrará cada motor en orden. Deja libre el espacio alrededor. ¿Empezamos?')) return;
  cancelAutomation();
  cz.active = true; cz.step = 0; cz.test = null;
  cz.before = [0, 1, 2, 3, 4, 5].map(czOffset);
  await czGoto(0);
}

async function czNext() {
  const st = CZ_STEPS[cz.step];
  addEvent({ tipo: 'calibracion', servo: st.i, valor: czOffset(st.i), detalle: `cero de ${SERVO_NAMES[st.i]}: corrección ${czOffset(st.i).toFixed(2)}°` });
  if (cz.step < CZ_STEPS.length - 1) { cz.step++; await czGoto(cz.step); }
  else await czPrecision();
}

// Prueba de precisión: la cinemática dice dónde debería quedar la punta; la persona lo comprueba con una regla.
async function czPrecision() {
  cz.step = CZ_STEPS.length;
  // Se busca un punto alcanzable con todas las articulaciones lejos de sus topes (la protección no frena).
  let goal = null, ik = null;
  for (const g of [{ x: 0, y: 180, z: 100 }, { x: 0, y: 200, z: 80 }, { x: 0, y: 160, z: 120 }]) {
    const k = ArmMath.inverseKinematics(g.x, g.y, g.z, -90, CZ_VELA, 30);
    if (k.ok && (typeof checkPose !== 'function' || checkPose(k.angles, 0).ok)) { goal = g; ik = k; break; }
  }
  if (!ik) { cz.test = { ok: false }; render(true); return; }
  cz.busy = true; render(true);
  try {
    await moveAndWait([...ik.angles.slice(0, 5), AXES[5].min + 15], 25);
    cz.test = { ok: true, goal };
  } finally { cz.busy = false; render(true); }
}

function czFinish(result) {
  const after = [0, 1, 2, 3, 4, 5].map(czOffset);
  addEvent({ tipo: 'calibracion', detalle: `ceros: ${after.map((v, i) => `${AXES[i].code} ${v.toFixed(2)}°`).join(', ')}${result ? ` · precisión: ${result}` : ''}` });
  cz.active = false; cz.test = null;
  const big = after.map((v, i) => (Math.abs(v) >= CZ_LIMIT - 0.5 ? SERVO_NAMES[i] : null)).filter(Boolean);
  cz.msg = big.length
    ? `Listo, pero ${big.join(' y ')} necesitó la corrección máxima (±${CZ_LIMIT}°): su brazo está montado desviado un diente. Afloja el tornillo del cuerno, ponlo recto con el servo a 90° y vuelve a calibrar.`
    : 'Calibración de ceros guardada en el Nano. La cinemática ya coincide con el brazo real.';
  moveAndWait(CZ_VELA, 25);
  render(true);
}

function czCancel() {
  // Se deshacen las correcciones de esta sesión.
  if (cz.before) cz.before.forEach((v, i) => { if (v !== czOffset(i)) czSetOffset(i, v); });
  cz.active = false; cz.test = null; cz.msg = 'Calibración cancelada: se dejaron los ceros como estaban.';
  render(true);
}

function cerosPanel() {
  const head = `<details class="op-settings cz-box"${cz.active ? ' open' : ''}><summary>Calibrar los ceros de los motores (paso a paso)</summary>`;
  if (!cz.active) {
    const offs = [0, 1, 2, 3, 4, 5].map(i => `${AXES[i].code} ${czOffset(i) >= 0 ? '+' : ''}${czOffset(i).toFixed(2)}°`).join(' · ');
    return `${head}
      <p class="op-note">Cada servo encaja en estrías y siempre queda un poco desviado. Aquí se corrige motor por motor, en orden
        (A base → F pinza), con el brazo recto y vertical como dice el manual. Así la web sabe con exactitud dónde está la pinza.</p>
      <p class="op-note">Correcciones actuales: ${offs}</p>
      ${cz.msg ? `<p class="op-msg op-msg-info">${esc(cz.msg)}</p>` : ''}
      <div class="op-actions"><button class="btn btn-primary btn-small" data-cz="start">Empezar calibración de ceros</button></div></details>`;
  }
  if (cz.step >= CZ_STEPS.length) {
    const t = cz.test;
    return `${head}<p class="cz-count">Último paso: prueba de precisión</p>
      ${cz.busy ? '<p class="op-progress">Llevando la pinza al punto de prueba…</p>'
        : t && t.ok ? `<p><strong>La punta de la pinza debería quedar ${t.goal.y / 10} cm delante del centro de la base, centrada, y a ${t.goal.z / 10} cm de la mesa.</strong> Compruébalo con una regla.</p>
          <div class="op-actions"><button class="btn btn-success btn-small" data-cz="fin-ok">Coincide (±1 cm)</button>
          <button class="btn btn-secondary btn-small" data-cz="fin-mal">No coincide</button></div>
          <p class="op-note">Si no coincide, revisa sobre todo el hombro (B) y el codo (C): un grado de error allí mueve la punta casi 1 cm.</p>`
        : `<p>No se pudo calcular el punto de prueba.</p><div class="op-actions"><button class="btn btn-success btn-small" data-cz="fin-ok">Terminar</button></div>`}
      </details>`;
  }
  const st = CZ_STEPS[cz.step], i = st.i, o = czOffset(i);
  const dots = CZ_STEPS.map((s, k) => `<span class="cz-dot${k < cz.step ? ' is-done' : k === cz.step ? ' is-now' : ''}">${AXES[s.i].code}</span>`).join('');
  return `${head}
    <div class="cz-dots" aria-label="Progreso">${dots}</div>
    <p class="cz-count">Motor ${cz.step + 1} de 6: <strong>${AXES[i].code} · ${esc(SERVO_NAMES[i])}</strong></p>
    <p>${esc(st.mira)}</p>
    ${cz.busy ? '<p class="op-progress">Moviendo a la posición de referencia…</p>' : ''}
    <p class="op-note">Si no queda así, corrígelo con estos botones (se aplica al momento). Corrección: <strong>${o >= 0 ? '+' : ''}${o.toFixed(2)}°</strong></p>
    <div class="cz-adj" role="group" aria-label="Corregir ${esc(SERVO_NAMES[i])}">
      <button class="btn btn-secondary" data-cz-adj="-1" ${cz.busy ? 'disabled' : ''}>−1°</button>
      <button class="btn btn-secondary" data-cz-adj="-0.25" ${cz.busy ? 'disabled' : ''}>−¼°</button>
      <button class="btn btn-secondary" data-cz-adj="0.25" ${cz.busy ? 'disabled' : ''}>+¼°</button>
      <button class="btn btn-secondary" data-cz-adj="1" ${cz.busy ? 'disabled' : ''}>+1°</button>
    </div>
    ${Math.abs(o) >= CZ_LIMIT - 0.5 ? `<p class="op-msg op-msg-warn">Llegó a la corrección máxima: el cuerno de este servo está montado desviado un diente. Recolócalo con el servo a 90°.</p>` : ''}
    <div class="op-actions">
      <button class="btn btn-success btn-small" data-cz="next" ${cz.busy ? 'disabled' : ''}>Ya está como en el dibujo · ${cz.step < 5 ? 'siguiente motor' : 'prueba final'}</button>
      <button class="btn btn-secondary btn-small" data-cz="cancel">Cancelar</button>
    </div>
  </details>`;
}

// Se añade debajo del panel «Mover el brazo».
const czBaseMando = mandoPanel;
mandoPanel = function () {
  const html = czBaseMando.apply(this, arguments);
  return html.replace(/<\/section>\s*$/, `${cerosPanel()}</section>`);
};

opEl.body.addEventListener('click', e => {
  const b = e.target.closest('[data-cz],[data-cz-adj]');
  if (!b) return;
  if (b.dataset.czAdj) { const i = CZ_STEPS[cz.step].i; czSetOffset(i, czOffset(i) + Number(b.dataset.czAdj)); render(true); return; }
  const a = b.dataset.cz;
  if (a === 'start') czStart();
  else if (a === 'next') czNext();
  else if (a === 'cancel') czCancel();
  else if (a === 'fin-ok') czFinish('coincide');
  else if (a === 'fin-mal') czFinish('no coincide');
});
