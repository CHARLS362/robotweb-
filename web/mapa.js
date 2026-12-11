// mapa.js: qué pieza del brazo está enchufada en cada pin del Nano.
//
// El firmware manda el motor A al pin D4, B al D5 … F al D9. Si los cables se conectaron en otro
// orden, el botón «Base» mueve otra pieza. Aquí se averigua el orden real (se mueve cada pin y la
// persona dice qué pieza se movió) y la web traduce todo: órdenes que salen y respuestas que llegan.
// Así no hace falta recablear ni volver a cargar el firmware.
//
// mapa.ch[j] = canal (0..5 → pin D4..D9) donde está la pieza j (A..F).
// Tiene que cargarse el último: su lector de respuestas debe ir antes que los demás.

const MAPA_KEY = 'robotarm_mapa';
const MAPA_LIM = [[0, 180], [0, 180], [0, 180], [0, 180], [0, 180], [10, 130]];
// Orden que describió la persona el 11/12/2026: A→pinza (D4), D→codo (D7), E→hombro (D8), F→base (D9);
// en D5 y D6 quedan la muñeca y el giro (por confirmar cuál es cuál; el de D6 no se movía).
const MAPA_DESCRITO = [5, 4, 3, 1, 2, 0];
const mapa = { ch: [0, 1, 2, 3, 4, 5], raw: null, wiz: null, msg: '', fecha: 0, confirmar: false, limFix: 0 };
try {
  const s = JSON.parse(localStorage.getItem(MAPA_KEY) || 'null');
  const ch = Array.isArray(s) ? s : s && s.ch;
  if (Array.isArray(ch) && ch.length === 6 && [...ch].sort().join() === '0,1,2,3,4,5') {
    mapa.ch = ch; mapa.fecha = (s && s.fecha) || 0; mapa.confirmar = !!(s && s.confirmar);
  }
} catch (_) {}
const mapaSyncPins = () => {
  AXES.forEach((a, j) => { a.pin = 4 + mapa.ch[j]; });
  document.querySelectorAll('.axis-pin').forEach((el, j) => { if (AXES[j]) el.textContent = `pin ${AXES[j].pin}`; });
};
mapaSyncPins();

const mapaOn = () => mapa.ch.some((c, j) => c !== j);
const mapaToCh = v => { const c = [...v]; mapa.ch.forEach((ch, j) => { c[ch] = v[j]; }); return c; };
const mapaFromCh = c => mapa.ch.map(ch => c[ch]);
const mapaPin = ch => `D${4 + ch}`;

// Órdenes que salen: ángulos y números de motor se pasan a canales.
const mapaBaseSend = sendCommand;
sendCommand = function (cmd) {
  if (mapaOn() && typeof cmd === 'string') {
    const p = cmd.split(','), t = p[0];
    if ((t === 'A' || t === 'POSE') && p.length >= 7) cmd = [t, ...mapaToCh(p.slice(1, 7)), ...p.slice(7)].join(',');
    else if ((t === 'M' || t === 'CAL' || t === 'LIM') && p.length >= 3 && mapa.ch[+p[1]] !== undefined) { p[1] = mapa.ch[+p[1]]; cmd = p.join(','); }
  }
  return mapaBaseSend.call(this, cmd);
};
const mapaRaw = cmd => mapaBaseSend(cmd);   // sin traducir (para el asistente)

// Respuestas que llegan: los canales se pasan a piezas.
const mapaBaseLine = handleDeviceLine;
handleDeviceLine = function (line) {
  const p = line.split(','), t = p[0];
  if ((t === 'OK' || t === 'P') && p.length >= 7) mapa.raw = p.slice(1, 7).map(Number);
  // Al conectar: el canal de la pinza debe tener sus límites (10–130°) y los demás, el recorrido completo.
  if (t === 'LIM' && p.length >= 13 && mapaOn() && state.connected && Date.now() - mapa.limFix > 5000) {
    const raw = [0, 1, 2, 3, 4, 5].map(k => [+p[1 + 2 * k], +p[2 + 2 * k]]);
    const g = raw[mapa.ch[5]];
    const malos = [];
    if (g[0] < 10 || g[1] > 130) malos.push(5);
    for (let j = 0; j < 5; j++) { const l = raw[mapa.ch[j]]; if (l[0] === 10 && l[1] === 130) malos.push(j); }
    if (malos.length) {
      mapa.limFix = Date.now();
      setTimeout(async () => { for (const j of malos) { await sendCommand(`LIM,${j},${MAPA_LIM[j][0]},${MAPA_LIM[j][1]}`); await sleep(150); } }, 300);
    }
  }
  if (mapaOn()) {
    if ((t === 'OK' || t === 'P' || t === 'CAL') && p.length >= 7) line = [t, ...mapaFromCh(p.slice(1, 7)), ...p.slice(7)].join(',');
    else if (t === 'LIM' && p.length >= 13) {
      const pairs = [0, 1, 2, 3, 4, 5].map(k => [p[1 + 2 * k], p[2 + 2 * k]]);
      line = ['LIM', ...mapaFromCh(pairs).flat()].join(',');
    }
  }
  return mapaBaseLine.call(this, line);
};

async function mapaApply(ch, motivo, confirmar = false) {
  const changed = ch.some((c, j) => c !== mapa.ch[j]);
  mapa.ch = ch; mapa.confirmar = confirmar;
  if (changed) mapa.fecha = Date.now() / 1000;
  localStorage.setItem(MAPA_KEY, JSON.stringify({ ch, fecha: mapa.fecha, confirmar }));
  mapaSyncPins();
  if (!changed) return;
  log(`Orden de los motores: ${ch.map((c, j) => `${AXES[j].code}→${mapaPin(c)}`).join(', ')} (${motivo}).`, 'rx');
  if (typeof addEvent === 'function') addEvent({ tipo: 'calibracion', detalle: `orden de cables: ${ch.map((c, j) => `${SERVO_NAMES[j]} en ${mapaPin(c)}`).join(', ')}` });
  // Lo aprendido por el autoajuste era de otras piezas: se empieza de nuevo.
  if (typeof aj !== 'undefined' && aj.joints) {
    aj.joints.forEach((j, i) => { Object.assign(j, { ms: AJ.startMs[i], buenos: 0, lastBadSag: 0, stall: 0, sospecha: false }); });
    aj.historial.push({ t: Date.now() / 1000, servo: 0, de: 0, a: 0, motivo: 'nuevo orden de cables: aprendizaje reiniciado' });
    aj.dirty = true; ajSave();
  }
  if (state.connected) {
    // Cada pieza lleva sus límites (la pinza 10–130°) en el canal donde está de verdad.
    for (let j = 0; j < 6; j++) { await sendCommand(`LIM,${j},${MAPA_LIM[j][0]},${MAPA_LIM[j][1]}`); await sleep(120); }
    await sendCommand('GETCAL');
    await sendCommand('STATUS');
  }
}

// ---------------------------------------------------------------- asistente
async function mapaStart() {
  if (!state.connected || state.armed !== true) { mapa.msg = 'Conecta el brazo y enciende los motores primero.'; render(true); return; }
  cancelAutomation();
  mapa.wiz = { k: 0, ans: [null, null, null, null, null, null], busy: false };
  mapa.msg = '';
  await mapaWiggle();
}

async function mapaWiggle() {
  const w = mapa.wiz; if (!w) return;
  const k = w.k;
  w.busy = true; render(true);
  try {
    const r = Math.round(mapa.raw ? mapa.raw[k] : 90);
    const d = r > 100 ? -15 : 15;
    await mapaRaw(`M,${k},${r + d}`); await sleep(900);
    await mapaRaw(`M,${k},${r}`); await sleep(700);
  } finally { w.busy = false; render(true); }
}

function mapaAnswer(j) {
  const w = mapa.wiz; if (!w) return;
  w.ans[w.k] = j;                     // j = pieza (0..5) o -1 si no se movió nada
  if (w.k < 5) { w.k++; mapaWiggle(); return; }
  mapaFinish();
}

function mapaFinish() {
  const ans = mapa.wiz.ans;
  const ch = new Array(6).fill(null);
  ans.forEach((j, k) => { if (j >= 0 && ch[j] === null) ch[j] = k; });
  const freeCh = [0, 1, 2, 3, 4, 5].filter(k => !ch.includes(k));
  const quietos = [];
  ch.forEach((c, j) => { if (c === null) { ch[j] = freeCh.shift(); quietos.push(j); } });
  mapa.wiz = null;
  mapaApply(ch, 'asistente', false);
  const pins = ch.map((c, j) => `${SERVO_NAMES[j]} → ${mapaPin(c)}`).join(' · ');
  mapa.msg = `Listo: ${pins}. Ya puedes usar los botones normalmente.` +
    (quietos.length ? ` Ojo: ${quietos.map(j => SERVO_NAMES[j].toLowerCase()).join(' y ')} no se vio moverse; se le asignó ${quietos.map(j => mapaPin(ch[j])).join(' y ')}. Revisa ese cable (marrón GND, rojo 5 V, naranja señal) y que nada lo bloquee.` : '');
  render(true);
}

function mapaSwapWrist() {
  const ch = [...mapa.ch]; [ch[3], ch[4]] = [ch[4], ch[3]];
  mapa.msg = `Intercambiados: la muñeca ahora va por ${mapaPin(ch[3])} y el giro por ${mapaPin(ch[4])}.`;
  mapaApply(ch, 'muñeca y giro intercambiados', false); render(true);
}

function mapaPanel() {
  const w = mapa.wiz;
  const head = `<details class="op-settings cz-box"${w || mapa.msg ? ' open' : ''}><summary>¿Un botón mueve otra pieza? Ordenar los motores</summary>`;
  if (!w) {
    const now = mapaOn() ? `Orden actual: ${mapa.ch.map((c, j) => `${AXES[j].code} en ${mapaPin(c)}`).join(' · ')}.` : 'Ahora se usa el orden del manual (A en D4 … F en D9).';
    return `${head}<p class="op-note">Si los cables de los servos se conectaron en otro orden, cada botón mueve una pieza equivocada.
      El asistente mueve un poco cada pin del Nano y tú le dices qué pieza se movió; la web se reordena sola, sin recablear.</p>
      <p class="op-note">${now}</p>
      ${mapa.msg ? `<p class="op-msg op-msg-info" role="status">${esc(mapa.msg)}</p>` : ''}
      ${mapa.confirmar ? `<div class="md-gate"><p><strong>Apliqué el orden que me dijiste</strong> (base D9, hombro D8, codo D7, pinza D4). Falta confirmar muñeca y giro:
        elige «Muñeca» arriba y pulsa «Probar este motor». Si se mueve el giro de la pinza, pulsa «Intercambiar».</p>
        <div class="op-actions"><button class="btn btn-success btn-small" data-map="ok">Se movió la muñeca: está bien</button>
        <button class="btn btn-secondary btn-small" data-map="swap">Intercambiar muñeca y giro</button></div></div>` : ''}
      <div class="op-actions"><button class="btn btn-primary btn-small" data-map="start">Ordenar los motores</button>
      ${mapaOn() ? '<button class="btn btn-secondary btn-small" data-map="reset">Volver al orden del manual</button>' : ''}</div></details>`;
  }
  const used = new Set(w.ans.filter(j => j !== null && j >= 0));
  const btns = AXES.map(a => `<button class="btn btn-secondary btn-small" data-map-ans="${a.id}" ${w.busy || used.has(a.id) ? 'disabled' : ''}>${a.code} · ${esc(SERVO_NAMES[a.id])}</button>`).join('');
  return `${head}<p class="cz-count">Pin ${w.k + 1} de 6: <strong>${mapaPin(w.k)}</strong></p>
    <p>${w.busy ? 'Moviendo el motor de este pin… mira el brazo.' : '<strong>¿Qué pieza se movió?</strong>'}</p>
    <div class="op-actions">${btns}</div>
    <div class="op-actions"><button class="btn btn-secondary btn-small" data-map-ans="-1" ${w.busy ? 'disabled' : ''}>No se movió nada</button>
      <button class="btn btn-secondary btn-small" data-map="again" ${w.busy ? 'disabled' : ''}>Moverlo otra vez</button>
      <button class="btn btn-secondary btn-small" data-map="cancel">Cancelar</button></div></details>`;
}

const mapaBaseMando = mandoPanel;
mandoPanel = function () {
  const html = mapaBaseMando.apply(this, arguments);
  return html.replace(/<\/section>\s*$/, `${mapaPanel()}</section>`);
};

opEl.body.addEventListener('click', e => {
  const b = e.target.closest('[data-map],[data-map-ans]');
  if (!b) return;
  if (b.dataset.mapAns !== undefined) { mapaAnswer(Number(b.dataset.mapAns)); return; }
  const a = b.dataset.map;
  if (a === 'start') mapaStart();
  else if (a === 'again') mapaWiggle();
  else if (a === 'cancel') { mapa.wiz = null; render(true); }
  else if (a === 'swap') mapaSwapWrist();
  else if (a === 'ok') { mapa.msg = 'Orden confirmado.'; mapaApply(mapa.ch, 'confirmado', false); render(true); }
  else if (a === 'reset') { mapa.msg = 'Se volvió al orden del manual.'; mapaApply([0, 1, 2, 3, 4, 5], 'restablecido'); render(true); }
});

// La primera vez se aplica el orden que describió la persona (cuando el autoajuste ya cargó lo suyo,
// para que su reinicio no se pierda).
if (!localStorage.getItem(MAPA_KEY)) {
  const t = setInterval(() => {
    if (typeof aj !== 'undefined' && !aj.loaded) return;
    clearInterval(t);
    mapaApply(MAPA_DESCRITO, 'orden descrito por la persona', true);
    if (typeof render === 'function') render(true);
  }, 300);
}
