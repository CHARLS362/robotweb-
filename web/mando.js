// mando.js: panel «Mover el brazo» para cualquier usuario.
// Dibuja el brazo (de lado y desde arriba) con la postura real que va midiendo, deja elegir una pieza
// tocándola en el dibujo o con su botón, y la mueve sola con botones que dicen lo que hará
// ("Subir", "A la izquierda", "Abrir"...). Muestra en todo momento los grados de cada motor y dónde
// está la punta de la pinza en milímetros.

// `manual`: cómo llama a cada servo el manual de armado del kit (imagen 28: servo A en el pin 4 … F en el 9).
const MD_PARTS = [
  { i: 0, name: 'Base', what: 'gira todo el brazo', manual: 'servo A, base giratoria' },
  { i: 1, name: 'Hombro', what: 'inclina el brazo grande', manual: 'servo B, brazo grande' },
  { i: 2, name: 'Codo', what: 'dobla el antebrazo', manual: 'servo C, brazo medio' },
  { i: 3, name: 'Muñeca', what: 'inclina la pinza', manual: 'servo D, antebrazo' },
  { i: 4, name: 'Giro', what: 'gira la pinza sobre sí misma', manual: 'servo E, muñeca' },
  { i: 5, name: 'Pinza', what: 'abre y cierra', manual: 'servo F, pinza' }
];
const MD_STEPS = [[1, 'Poco', '1°'], [5, 'Medio', '5°'], [15, 'Mucho', '15°']];
const md = { sel: 1, step: 5, speed: 20, busy: false };

function mdActive() { return state.connected ? state.armed === true : state.simMode; }
function mdPose() { return state.motion.state.pos; }

// Qué hace el botón "−" y el "+" de cada pieza, deducido de la cinemática (así acierta aunque
// cambie la calibración de la geometría).
function mdLabels(i, pose) {
  if (i === 0) return ['◀ A la izquierda', 'A la derecha ▶'];
  if (i === 4) return ['↺ Girar', 'Girar ↻'];
  if (i === 5) {
    const g = (typeof auto !== 'undefined' && auto.cfg.grip) || { openDeg: 130, closedDeg: 10 };
    return g.openDeg > g.closedDeg ? ['Cerrar', 'Abrir'] : ['Abrir', 'Cerrar'];
  }
  const tipAt = d => { const a = [...pose]; a[i] = Math.max(AXES[i].min, Math.min(AXES[i].max, a[i] + d)); return ArmMath.forwardKinematics(a).joints[4]; };
  const lo = tipAt(-4), hi = tipAt(4);
  const dz = hi.z - lo.z, dr = hi.r - lo.r;
  if (Math.abs(dz) >= Math.abs(dr)) return dz > 0 ? ['▼ Bajar', 'Subir ▲'] : ['▲ Subir', 'Bajar ▼'];
  return dr > 0 ? ['◀ Hacia atrás', 'Hacia delante ▶'] : ['◀ Hacia delante', 'Hacia atrás ▶'];
}

function mandoPanel() {
  const active = mdActive();
  const p = MD_PARTS[md.sel], a = AXES[md.sel];
  const [lMinus, lPlus] = mdLabels(md.sel, mdPose());
  const dis = active && !md.busy ? '' : 'disabled';
  const asleep = state.connected && state.armed === false;
  // Qué falta para poder mover, dicho justo encima de los botones y con el botón que lo arregla.
  const pose = state.angles.map(v => Math.round(v));
  const gate = !state.connected && !state.simMode
    ? `<div class="md-gate"><p><strong>Los botones se activan al conectar el brazo.</strong> Enciende la fuente del brazo y pulsa Conectar (elige COM19 para el Bluetooth).</p>
        ${state.connError ? `<p class="op-msg op-msg-error">${esc(state.connError)}</p>` : ''}
        <div class="op-actions"><button class="btn btn-primary" data-act="connect">Conectar</button><button class="btn btn-secondary btn-small" data-act="sim">Probar sin brazo</button></div></div>`
    : asleep ? `<div class="md-gate"><p><strong>Los motores están sin fuerza.</strong> El dibujo muestra la última postura que recuerda el brazo
        (${pose.join('°, ')}°). ¿Está así ahora?</p>
        <div class="op-actions"><button class="btn btn-success" data-md-arm>Sí, encender los motores</button>
        <button class="btn btn-secondary btn-small" data-md-fix>No, está distinto</button></div>
        <p class="op-note">Si no coincide, al encenderse saltaría de golpe a la postura del dibujo.</p></div>`
    : state.connected && state.armed !== true ? `<div class="md-gate"><p class="op-progress">Conectado. Leyendo el estado del brazo…</p>
        ${state.connError ? `<p class="op-msg op-msg-error">${esc(state.connError)}</p>` : ''}</div>`
    : md.busy ? '<p class="md-status">Moviendo…</p>' : '';
  const status = '';
  const chips = MD_PARTS.map(q => `<button type="button" class="md-chip${q.i === md.sel ? ' is-sel' : ''}" data-md-sel="${q.i}" aria-pressed="${q.i === md.sel}" aria-label="${AXES[q.i].code} ${esc(q.name)}, pin D${AXES[q.i].pin}">
      <span class="md-chip-code">${AXES[q.i].code}</span><span class="md-chip-name">${esc(q.name)}</span><small class="md-chip-pin" title="Pin del Nano donde está enchufado">pin D${AXES[q.i].pin}</small><output id="mdChip${q.i}">–</output></button>`).join('');
  const steps = MD_STEPS.map(([v, t, s]) => `<button type="button" class="md-step${md.step === v ? ' is-sel' : ''}" data-md-step="${v}" aria-pressed="${md.step === v}">${t} <small>${s}</small></button>`).join('');
  return `<section class="op-step md-box" aria-label="Mover el brazo">
    <h3><span class="op-num">✥</span>Mover el brazo</h3>
    ${status}
    <div class="md-draw">
      <svg id="mdSide" viewBox="-340 -175 710 505" role="img" aria-label="Dibujo del brazo visto de lado"></svg>
      <svg id="mdTop" viewBox="-200 -60 400 280" role="img" aria-label="Dibujo del brazo visto desde arriba"></svg>
    </div>
    <p class="md-where" id="mdWhere" aria-live="polite"></p>
    <p class="op-note">Toca una pieza en el dibujo o elígela aquí:</p>
    <div class="md-chips" role="group" aria-label="Pieza a mover">${chips}</div>
    <div class="md-ctl">
      <p class="md-sel"><strong>${a.code} · ${esc(p.name)}</strong> ${esc(p.what)} · pin D${a.pin} · ahora en <output id="mdAngle" class="md-angle">–</output>
        <small>(puede ir de ${a.min}° a ${a.max}°) · en el manual: ${esc(p.manual)}${a.pin !== 4 + md.sel ? ` (el manual lo pone en D${4 + md.sel})` : ''}</small></p>
      <p class="op-note md-hold-hint">${md.hold ? '<strong>Moviendo… suelta el botón para parar.</strong>' : 'Toca un botón para mover un paso, o mantenlo pulsado para moverlo seguido (como la app del kit).'}</p>
      ${gate}
      <div class="md-move">
        <button type="button" class="btn btn-primary md-big" data-md-move="-1" ${dis}>${esc(lMinus)}</button>
        <button type="button" class="btn btn-primary md-big" data-md-move="1" ${dis}>${esc(lPlus)}</button>
      </div>
      ${md.msg && performance.now() - md.msgAt < 12000 ? `<p class="op-msg op-msg-${md.msgKind}" role="status">${esc(md.msg)}</p>` : ''}
      ${typeof diagPanel === 'function' ? diagPanel() : ''}
      <div class="md-steps" role="group" aria-label="Cuánto mover">${steps}</div>
      <div class="op-actions">
        <button type="button" class="btn btn-secondary btn-small" data-md-wiggle ${dis}>Probar este motor</button>
        <button type="button" class="btn btn-secondary btn-small" data-act="jall" ${dis}>Probar todos en orden (A→F)</button>
        <button type="button" class="btn btn-secondary btn-small" data-diag-run ${dis || (typeof diag !== 'undefined' && diag.running ? 'disabled' : '')}>¿No responde? Diagnosticar</button>
        <button type="button" class="btn btn-secondary btn-small" data-md-home ${dis}>Poner recto</button>
        <button type="button" class="btn btn-danger btn-small" data-act="stop">Parar</button>
      </div>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- dibujo (se actualiza solo)
function mdColor(i) {
  const lv = typeof salud !== 'undefined' ? salud.level[i] : 'ok';
  return lv === 'rest' ? '#c53030' : lv === 'tired' ? '#b7791f' : '#2e7d4f';
}

function mdDrawSide(svg, pose) {
  const fk = ArmMath.forwardKinematics(pose);
  const j = fk.joints;                          // suelo, hombro (B), codo (C), muñeca (D), punta
  const P = q => `${q.r.toFixed(1)},${(-q.z + 300).toFixed(1)}`;   // z hacia arriba en pantalla
  const X = q => q.r, Y = q => -q.z + 300;
  const gw = typeof gripWidthAt === 'function' ? gripWidthAt(pose[5]) : 20;
  // Pinza: dos mordazas a los lados de la punta, perpendiculares al último eslabón.
  const ux = (j[4].r - j[3].r), uz = (j[4].z - j[3].z), L = Math.hypot(ux, uz) || 1;
  const nx = -uz / L, nz = ux / L, half = 4 + gw / 2;
  const jaw = s => `${(j[4].r + nx * half * s).toFixed(1)},${(-(j[4].z + nz * half * s) + 300).toFixed(1)} ${(j[4].r + nx * half * s - ux / L * 26).toFixed(1)},${(-(j[4].z + nz * half * s - uz / L * 26) + 300).toFixed(1)}`;
  const joint = (q, i) => `<g class="md-j${md.sel === i ? ' is-sel' : ''}" data-md-sel="${i}" tabindex="0" role="button" aria-label="${AXES[i].code} ${MD_PARTS[i].name}">
      <circle cx="${X(q)}" cy="${Y(q)}" r="${md.sel === i ? 17 : 14}" fill="#fff" stroke="${mdColor(i)}" stroke-width="${md.sel === i ? 5 : 3}"/>
      <text x="${X(q)}" y="${Y(q) + 5}" text-anchor="middle">${AXES[i].code}</text></g>`;
  const mid = { r: (j[3].r + j[4].r) / 2, z: (j[3].z + j[4].z) / 2 };
  svg.innerHTML = `
    <line x1="-340" y1="300" x2="370" y2="300" class="md-table"/>
    <text x="362" y="320" text-anchor="end" class="md-small">mesa</text>
    <text x="-332" y="320" class="md-small">atrás</text><text x="250" y="-158" class="md-small">delante ▶</text>
    <rect x="-34" y="${Y(j[1])}" width="68" height="${300 - Y(j[1])}" rx="6" class="md-base"/>
    <g class="md-j${md.sel === 0 ? ' is-sel' : ''}" data-md-sel="0" tabindex="0" role="button" aria-label="A Base">
      <circle cx="0" cy="282" r="${md.sel === 0 ? 15 : 12}" fill="#fff" stroke="${mdColor(0)}" stroke-width="${md.sel === 0 ? 5 : 3}"/>
      <text x="0" y="287" text-anchor="middle">A</text></g>
    <polyline points="${P(j[1])} ${P(j[2])} ${P(j[3])} ${P(j[4])}" class="md-link"/>
    <polyline points="${jaw(1)}" class="md-jaw${md.sel === 5 ? ' is-sel' : ''}" data-md-sel="5"/>
    <polyline points="${jaw(-1)}" class="md-jaw${md.sel === 5 ? ' is-sel' : ''}" data-md-sel="5"/>
    ${joint(j[1], 1)}${joint(j[2], 2)}${joint(j[3], 3)}
    <g class="md-j md-j-small${md.sel === 4 ? ' is-sel' : ''}" data-md-sel="4" tabindex="0" role="button" aria-label="E Giro">
      <circle cx="${X(mid)}" cy="${Y(mid)}" r="${md.sel === 4 ? 13 : 10}" fill="#fff" stroke="${mdColor(4)}" stroke-width="${md.sel === 4 ? 4 : 2.5}"/>
      <text x="${X(mid)}" y="${Y(mid) + 4}" text-anchor="middle" class="md-small">E</text></g>
    <g data-md-sel="5" class="md-j${md.sel === 5 ? ' is-sel' : ''}" tabindex="0" role="button" aria-label="F Pinza">
      <circle cx="${X(j[4]) + nx * (half + 18)}" cy="${Y(j[4]) - nz * (half + 18)}" r="${md.sel === 5 ? 13 : 10}" fill="#fff" stroke="${mdColor(5)}" stroke-width="${md.sel === 5 ? 4 : 2.5}"/>
      <text x="${X(j[4]) + nx * (half + 18)}" y="${Y(j[4]) - nz * (half + 18) + 4}" text-anchor="middle" class="md-small">F</text></g>
    <circle cx="${X(j[4])}" cy="${Y(j[4])}" r="4" class="md-tip"/>
    <text x="-332" y="-155" class="md-small">De lado</text>`;
  return fk;
}

function mdDrawTop(svg, pose, fk) {
  const yaw = (pose[0] - 90) * Math.PI / 180;
  const r = Math.max(30, Math.abs(fk.joints[4].r)) * Math.sign(fk.joints[4].r || 1);
  const scale = 0.55;
  const tx = r * Math.sin(yaw) * scale, ty = -r * Math.cos(yaw) * scale;   // delante = arriba
  const sel = md.sel === 0;
  svg.innerHTML = `
    <text x="-190" y="-40" class="md-small">Desde arriba</text>
    <text x="0" y="-44" text-anchor="middle" class="md-small">delante</text>
    <text x="-190" y="150" class="md-small">izquierda</text><text x="190" y="150" text-anchor="end" class="md-small">derecha</text>
    <path d="M -180 130 A 180 180 0 0 1 180 130" class="md-arc"/>
    <line x1="0" y1="150" x2="${tx.toFixed(1)}" y2="${(150 + ty).toFixed(1)}" class="md-link md-link-top"/>
    <circle cx="${tx.toFixed(1)}" cy="${(150 + ty).toFixed(1)}" r="6" class="md-tip"/>
    <g class="md-j${sel ? ' is-sel' : ''}" data-md-sel="0" tabindex="0" role="button" aria-label="A Base">
      <circle cx="0" cy="150" r="${sel ? 20 : 16}" fill="#fff" stroke="${mdColor(0)}" stroke-width="${sel ? 5 : 3}"/>
      <text x="0" y="156" text-anchor="middle">A</text></g>`;
}

function mandoTick() {
  const side = document.getElementById('mdSide');
  if (!side) return;
  const pose = mdPose();
  // Solo se rehace el dibujo si cambió: si no, un clic sobre una articulación podría perderse.
  const key = pose.map(v => v.toFixed(1)).join() + md.sel + (typeof salud !== 'undefined' ? salud.level.join() : '');
  if (side.dataset.key !== key || !side.firstElementChild) {
    const fk = mdDrawSide(side, pose);
    mdDrawTop(document.getElementById('mdTop'), pose, fk);
    side.dataset.key = key;
  }
  for (let i = 0; i < 6; i++) {
    const o = document.getElementById('mdChip' + i);
    if (o) o.textContent = `${Math.round(pose[i])}°`;
  }
  const ang = document.getElementById('mdAngle');
  if (ang) ang.textContent = `${pose[md.sel].toFixed(1).replace('.', ',')}°`;
  const where = document.getElementById('mdWhere');
  if (where) {
    const t = ArmMath.forwardKinematics(pose);
    const side = t.x < -5 ? `${Math.round(-t.x)} mm a la izquierda` : t.x > 5 ? `${Math.round(t.x)} mm a la derecha` : 'centrada';
    const gw = typeof gripWidthAt === 'function' ? ` · pinza abierta ${Math.round(gripWidthAt(pose[5]))} mm` : '';
    where.innerHTML = `Punta de la pinza: <strong>${Math.round(t.y)} mm delante</strong>, ${side}, <strong>${Math.round(t.z)} mm de altura</strong>${gw}.`;
  }
}
setInterval(mandoTick, 120);

// ---------------------------------------------------------------- órdenes
async function mdMove(dir) {
  if (!mdActive() || md.busy) return;
  const i = md.sel;
  const target = [...state.motion.state.target];
  // Hombro, codo y muñeca no pueden llegar a su tope: se mueven hasta el margen permitido en vez de no moverse.
  const m = [1, 2, 3].includes(i) && typeof protect !== 'undefined' ? protect.cfg.jointMarginDeg : 0;
  const lo = AXES[i].min + m, hi = AXES[i].max - m;
  const want = target[i] + dir * md.step;
  target[i] = Math.max(lo, Math.min(hi, want));
  const name = `${MD_PARTS[i].name.toLowerCase()} (${AXES[i].code})`;
  if (Math.abs(target[i] - state.motion.state.target[i]) < 0.05) {
    if (typeof saludTope === 'function') saludTope(i, target);
    mdSay(`El ${name} ya está en su tope por ese lado (${Math.round(target[i])}°). Muévelo hacia el otro lado.`, 'warn');
    return;
  }
  const braked = typeof salud !== 'undefined' ? salud.brakeAt || 0 : 0;
  md.busy = true; md.msg = ''; render(true);
  try { await moveAndWait(target, md.speed); }
  finally {
    md.busy = false;
    if (typeof salud !== 'undefined' && (salud.brakeAt || 0) !== braked) mdSay(`No se movió: ${salud.brakeMsg}`, 'error');
    else if (want !== target[i]) { if (typeof saludTope === 'function') saludTope(i, target); }
    if (want !== target[i] && !(typeof salud !== 'undefined' && (salud.brakeAt || 0) !== braked)) mdSay(`El ${name} llegó a su tope (${Math.round(target[i])}°).`, 'warn');
    render(true);
  }
}
function mdSay(msg, kind) { md.msg = msg; md.msgKind = kind; md.msgAt = performance.now(); render(true); }

opEl.body.addEventListener('click', e => {
  const t = e.target.closest('[data-md-sel],[data-md-step],[data-md-move],[data-md-wiggle],[data-md-home],[data-md-arm],[data-md-fix]');
  if (!t) return;
  if (t.dataset.mdSel !== undefined) { md.sel = Number(t.dataset.mdSel); md.msg = ''; render(true); mandoTick(); }
  else if (t.dataset.mdStep !== undefined) { md.step = Number(t.dataset.mdStep); render(true); }
  else if (t.dataset.mdMove !== undefined) mdMove(Number(t.dataset.mdMove));
  else if (t.hasAttribute('data-md-wiggle')) { if (typeof jointRun === 'function') jointRun(() => jointWiggle(md.sel)); }
  else if (t.hasAttribute('data-md-arm')) { if (typeof armAt === 'function') armAt(state.angles); }
  else if (t.hasAttribute('data-md-fix')) {
    const d = opEl.body.querySelector('details.op-pose') || opEl.body.querySelector('.op-step');
    if (d) { if (d.tagName === 'DETAILS') d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }
  else if (t.hasAttribute('data-md-home')) {
    if (!mdActive()) return;
    md.busy = true; render(true);
    moveAndWait([state.angles[0], 90, 90, 90, 90, state.angles[5]], 25).finally(() => { md.busy = false; render(true); });
  }
});
opEl.body.addEventListener('keydown', e => {
  const g = e.target.closest && e.target.closest('g[data-md-sel]');
  if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); md.sel = Number(g.dataset.mdSel); render(true); }
});

// ---------------------------------------------------------------- mantener pulsado
// La app del kit mueve la pieza mientras se mantiene el botón y la para al soltarlo. Aquí igual:
// se calcula hasta dónde puede ir sin salirse de la protección, se manda despacio y al soltar
// se envía STOP (el Nano se queda donde esté el servo) y se lee la postura real.
const MD_HOLD_MS = 280, MD_HOLD_SPEED = 30;
const mdH = { timer: null, justHeld: false };

function mdHoldEnd(i, dir) {
  const now = [...state.motion.state.target];
  const m = [1, 2, 3].includes(i) && typeof protect !== 'undefined' ? protect.cfg.jointMarginDeg : 0;
  const lo = AXES[i].min + m, hi = AXES[i].max - m;
  let ok = now[i];
  for (let v = now[i] + dir; dir > 0 ? v <= hi : v >= lo; v += dir) {
    const t = [...now]; t[i] = v;
    if ([1, 2, 3].includes(i) && typeof checkPose === 'function' && !checkPose(t, 0).ok &&
        typeof poseBadness === 'function' && poseBadness(t, 0) > poseBadness(now, 0) + 0.01) break;
    ok = v;
  }
  return ok;
}

function mdHoldStart(dir) {
  mdH.timer = null;
  if (!mdActive() || md.busy) return;
  const i = md.sel, end = mdHoldEnd(i, dir);
  mdH.justHeld = true;
  if (Math.abs(end - state.motion.state.target[i]) < 0.5) {
    if (typeof saludTope === 'function') saludTope(i, state.motion.state.target);
    mdSay(`El ${MD_PARTS[i].name.toLowerCase()} (${AXES[i].code}) ya está en su tope por ese lado. Muévelo hacia el otro lado.`, 'warn');
    return;
  }
  const t = [...state.motion.state.target]; t[i] = end;
  md.hold = { i, dir }; md.msg = '';
  setAllAngles(t, MD_HOLD_SPEED);
  render(true);
}

async function mdHoldStop() {
  if (!md.hold) return;
  md.hold = null;
  if (typeof aj !== 'undefined') aj.pending = null;   // el movimiento se cortó: no sirve para el autoajuste
  if (state.connected) {
    await sendCommand('STOP');                          // el Nano se queda donde está y responde con la postura
  } else {
    const p = [...state.motion.state.pos];
    state.motion.snap(p);
    p.forEach((v, k) => { state.angles[k] = Math.round(v * 10) / 10; updateAxisUI(k); });
  }
  render(true);
}

opEl.body.addEventListener('pointerdown', e => {
  const b = e.target.closest('[data-md-move]');
  if (!b || b.disabled || e.button > 0) return;
  clearTimeout(mdH.timer);
  mdH.justHeld = false;
  const dir = Number(b.dataset.mdMove);
  mdH.timer = setTimeout(() => mdHoldStart(dir), MD_HOLD_MS);
});
const mdRelease = () => { if (mdH.timer) { clearTimeout(mdH.timer); mdH.timer = null; } if (md.hold) mdHoldStop(); };
['pointerup', 'pointercancel'].forEach(ev => window.addEventListener(ev, mdRelease));
window.addEventListener('blur', mdRelease);
// Si fue una pulsación larga, el "click" del final no debe sumar además un paso.
opEl.body.addEventListener('click', e => {
  if (mdH.justHeld && e.target.closest('[data-md-move]')) { mdH.justHeld = false; e.stopImmediatePropagation(); }
}, true);
