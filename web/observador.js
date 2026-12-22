// observador.js: la cámara como sentido del brazo. Mira la imagen en tiempo real y aprende:
//  1. La vista: luz, nitidez, si la cámara se mueve (en la mano) o se movió desde que se ubicó.
//  2. Cada movimiento: compara la imagen antes y después de cada orden. Si se ordenó mover un motor
//     y en la imagen no cambió nada (y otros movimientos sí se ven), ese motor no se movió de verdad.
//  3. Posiciones: con la cámara ubicada, comprueba si hubo cambio donde la cinemática dice que quedó la
//     pinza, y lleva la cuenta de cuántos mm se separan (precisión vista).
//  4. A pedido (o cada 10 min) le pide a la IA que describa la escena: si la cámara mira desde arriba,
//     si se ve el brazo, el fondo, obstáculos.
// Todo queda en el log del día, en eventos.jsonl (tipo "vista") y, cuando pasa algo, en una foto en
// registros/vistas/. Lo aprendido se guarda en el navegador y sobrevive a recargar la página.

const OBS_KEY = 'robotarm_observador_v1';
const OBS_W = 80;                 // miniatura en gris para comparar imágenes (80 × 45)
const OBS_MIN_DEG = 6;            // movimientos menores no se juzgan
const OBS_SEEN = 0.004;           // fracción de píxeles que deben cambiar para decir «se vio moverse»
const OBS_NAMES = ['Base', 'Hombro', 'Codo', 'Muñeca', 'Giro de la pinza', 'Pinza'];

const obs = {
  c: document.createElement('canvas'), ctx: null, h: 45,
  prev: null, cur: null, lastTick: 0,
  q: { luz: 0, contraste: 0, nitidez: 0, mov: 0, ref: null },   // última medida de la vista
  quietos: 0, movidos: 0, refLejos: 0,
  move: null,                     // movimiento en curso: { antes, desde, hasta, t }
  lastCmdAt: 0,
  avisos: {},                     // qué aviso está activo (para registrarlo una sola vez)
  iaBusy: false,
  data: loadObs()
};
obs.c.width = OBS_W; obs.c.height = obs.h;
obs.ctx = obs.c.getContext('2d', { willReadFrequently: true });

function loadObs() {
  const base = { motores: OBS_NAMES.map(() => ({ n: 0, vistos: 0, seguidosSinVer: 0, ganancia: 0 })),
    precision: { n: 0, mm: 0 }, notas: [], ia: null, iaAuto: false, ref: null, refHom: '' };
  try { return { ...base, ...JSON.parse(localStorage.getItem(OBS_KEY) || '{}') }; } catch (_) { return base; }
}
function saveObs() {
  try { localStorage.setItem(OBS_KEY, JSON.stringify(obs.data)); } catch (_) {}
}
function obsNote(texto, tipo = 'info', ev = null) {
  const hora = new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  obs.data.notas.unshift({ hora, texto });
  obs.data.notas = obs.data.notas.slice(0, 30);
  saveObs();
  log(`Cámara: ${texto}`, tipo);
  if (ev && typeof addEvent === 'function') addEvent({ tipo: 'vista', detalle: texto.slice(0, 200), ...ev });
}

// ---------------------------------------------------------------- miniatura y medidas de la vista
function obsThumb() {
  const src = vis.small;
  if (!src.width || !src.height) return null;
  const h = Math.max(1, Math.round(OBS_W * src.height / src.width));
  if (h !== obs.h) { obs.h = h; obs.c.height = h; obs.prev = null; }
  obs.ctx.drawImage(src, 0, 0, OBS_W, h);
  const d = obs.ctx.getImageData(0, 0, OBS_W, h).data;
  const g = new Uint8Array(OBS_W * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
  return g;
}
function obsDiff(a, b, thr = 28) {
  if (!a || !b || a.length !== b.length) return { frac: 0, pts: [] };
  let n = 0; const pts = [];
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > thr) { n++; if (pts.length < 1500) pts.push(i); }
  return { frac: n / a.length, pts };
}
function obsQuality(g) {
  let sum = 0, sq = 0, lap = 0, nl = 0;
  for (let i = 0; i < g.length; i++) { sum += g[i]; sq += g[i] * g[i]; }
  for (let y = 1; y < obs.h - 1; y++) for (let x = 1; x < OBS_W - 1; x++) {
    const i = y * OBS_W + x;
    lap += Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - OBS_W] - g[i + OBS_W]); nl++;
  }
  const mean = sum / g.length;
  return { luz: mean, contraste: Math.sqrt(Math.max(0, sq / g.length - mean * mean)), nitidez: nl ? lap / nl : 0 };
}
const obsB64 = g => btoa(String.fromCharCode(...g));
const obsFromB64 = s => { try { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); } catch (_) { return null; } };

function obsArmBusy() {
  return obs.move || performance.now() - obs.lastCmdAt < 1500 || (typeof auto !== 'undefined' && auto.running);
}

// Avisos de la vista: se registran al aparecer y al resolverse, no en cada fotograma.
function obsWarn(id, on, texto, resuelto, foto) {
  if (on && !obs.avisos[id]) {
    obs.avisos[id] = texto;
    obsNote(texto, 'err', {});
    if (foto) obsSnapshot(id);
  } else if (!on && obs.avisos[id]) {
    delete obs.avisos[id];
    if (resuelto) obsNote(resuelto, 'info');
  }
}

function obsTick() {
  const now = performance.now();
  if (now - obs.lastTick < 250 || state.camMode === 'none') return;
  obs.lastTick = now;
  const g = obsThumb();
  if (!g) return;
  const q = obsQuality(g);
  const mov = obsDiff(obs.cur, g).frac;
  obs.prev = obs.cur; obs.cur = g;
  Object.assign(obs.q, q, { mov });

  // Referencia: la vista del momento en que se ubicó el brazo. Si la cámara se mueve, la ubicación ya no vale.
  const homSig = state.homography ? JSON.stringify(state.homography).slice(0, 80) : '';
  if (homSig && homSig !== obs.data.refHom && !obsArmBusy()) {
    obs.data.ref = obsB64(g); obs.data.refHom = homSig; saveObs();
    obsNote('vista de referencia guardada (la de cuando se ubicó el brazo).');
  }
  const ref = obs.data.ref && homSig === obs.data.refHom ? obsFromB64(obs.data.ref) : null;
  obs.q.ref = ref && ref.length === g.length ? obsDiff(ref, g, 40).frac : null;

  if (state.camMode === 'sim') return;     // la cámara simulada no necesita vigilancia
  const idle = !obsArmBusy();
  obs.movidos = idle && mov > 0.03 ? obs.movidos + 1 : 0;
  obs.refLejos = idle && obs.q.ref != null && obs.q.ref > 0.18 ? obs.refLejos + 1 : Math.max(0, obs.refLejos - 1);
  obsWarn('oscura', q.luz < 45, 'la imagen está muy oscura: enciende una luz sobre la mesa.', 'la luz ya es suficiente.');
  obsWarn('clara', q.luz > 225, 'la imagen está quemada (demasiada luz o reflejo): baja la luz o gira el celular.', 'la luz ya es correcta.');
  obsWarn('borrosa', q.nitidez < 6 && q.contraste > 8, 'la imagen está borrosa: limpia la lente o toca la pantalla del celular para enfocar.', 'la imagen ya está nítida.');
  obsWarn('mano', obs.movidos >= 12, 'la cámara se está moviendo (¿en la mano?): fíjala en un soporte mirando hacia abajo.', 'la cámara ya está quieta.');
  obsWarn('movida', obs.refLejos >= 12, 'la vista cambió mucho desde que se ubicó el brazo (¿se movió el celular?): repite «Ubicar el brazo».',
    'la vista volvió a coincidir con la de la ubicación.', true);
}

// ---------------------------------------------------------------- comprobar cada movimiento
function obsMoveStart(cmd) {
  obs.lastCmdAt = performance.now();
  if (!state.connected || !obs.cur || state.camMode === 'none') return;   // solo el brazo real, con cámara
  const p = cmd.split(',');
  if (p[0] !== 'A' || p.length < 7) return;
  const hasta = p.slice(1, 7).map(Number);
  if (hasta.some(v => !Number.isFinite(v))) return;
  const desde = state.motion.state.pos.slice();
  if (obs.move) { obs.move.hasta = hasta; return; }     // orden encadenada: se juzga al final
  obs.move = { antes: obs.cur, desde, hasta, t: performance.now() };
}

function obsMoveEnd() {
  const m = obs.move;
  if (!m) return;
  obs.move = null;
  setTimeout(() => obsJudge(m), 500);                  // dejar que la imagen se asiente
}

function obsJudge(m) {
  if (!obs.cur || state.camMode === 'none') return;
  const { frac, pts } = obsDiff(m.antes, obs.cur);
  const deltas = m.hasta.map((v, i) => Math.abs(v - m.desde[i]));
  const movidos = deltas.map((d, i) => d >= OBS_MIN_DEG ? i : -1).filter(i => i >= 0);
  if (!movidos.length) return;
  const visto = frac >= OBS_SEEN;
  const grados = movidos.reduce((s, i) => s + deltas[i], 0);
  movidos.forEach(i => {
    const M = obs.data.motores[i];
    M.n++;
    if (visto) {
      M.vistos++; M.seguidosSinVer = 0;
      M.ganancia = M.ganancia ? M.ganancia * 0.8 + 0.2 * (frac / grados) : frac / grados;
    } else if (movidos.length === 1) M.seguidosSinVer++;
  });
  const total = obs.data.motores.reduce((s, M) => s + M.vistos, 0);
  // Un motor queda en sospecha si otros movimientos sí se ven (la cámara ve el brazo) y él no, 3 veces seguidas.
  movidos.forEach(i => {
    const M = obs.data.motores[i];
    if (M.seguidosSinVer === 3 && total - M.vistos >= 2) {
      obsNote(`${OBS_NAMES[i]}: se le ordenó moverse 3 veces y la imagen no cambió. El motor no se mueve (trabado, sin fuerza o desconectado) o queda fuera de la vista.`,
        'err', { servo: i });
      obsSnapshot(`no_se_mueve_${OBS_NAMES[i]}`);
    }
  });
  if (visto && state.homography) obsCheckPosition(m, pts);
  saveObs();
}

// ¿Hubo cambio en la imagen cerca de donde la cinemática dice que quedó la pinza?
function obsCheckPosition(m, pts) {
  const tip = ArmMath.forwardKinematics(m.hasta);
  if (!tip || tip.z > 70) return;                       // la ubicación es del plano de la mesa
  const f = vis.w / OBS_W;
  let best = Infinity;
  for (const i of pts) {
    const x = i % OBS_W, y = (i - x) / OBS_W;
    const w = pixelToWorld((x + 0.5) * f, (y + 0.5) * f);
    if (w) best = Math.min(best, Math.hypot(w.x - tip.x, w.y - tip.y));
  }
  if (!Number.isFinite(best)) return;
  const P = obs.data.precision;
  P.n++; P.mm = P.n === 1 ? best : P.mm * 0.85 + best * 0.15;
  if (P.n >= 5 && P.mm > 45 && !obs.avisos.precision) {
    obs.avisos.precision = 1;
    obsNote(`la pinza aparece en la imagen a unos ${Math.round(P.mm)} mm de donde la calcula el brazo: vuelve a «Ubicar el brazo» o revisa los ceros.`,
      'err', { valor: Math.round(P.mm) });
  } else if (P.mm < 30) delete obs.avisos.precision;
}

// ---------------------------------------------------------------- fotos y análisis con IA
async function obsSnapshot(nota) {
  if (location.protocol === 'file:') return;
  let image;
  try { image = vis.canvas.toDataURL('image/jpeg', 0.7); } catch (_) { return; }
  try {
    const r = await fetch('/api/salud/vista', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, nota }) });
    const j = await r.json();
    if (j.archivo) log(`Cámara: foto guardada en ${j.archivo}`, 'info');
  } catch (_) {}
}

async function obsAnalyzeIA(manual) {
  if (obs.iaBusy) return;
  if (cameraState(performance.now())[0] !== 'live') { if (manual) say('La cámara no está en vivo.', 'error'); return; }
  let image;
  try { image = vis.canvas.toDataURL('image/jpeg', 0.75); } catch (_) { if (manual) say('No se puede leer la imagen de la cámara.', 'error'); return; }
  obs.iaBusy = true; render(true);
  const tip = ArmMath.forwardKinematics(state.motion.state.pos);
  const prompt = `Imagen de la cámara de un brazo robótico pequeño (6 servos, pinza de ~6 cm) que debe apilar piezas de colores
(rojo, verde, azul, amarillo, de 2-3 cm). Para funcionar bien la cámara debe estar fija, mirando desde arriba la mesa,
con fondo claro y liso, y ver la base del brazo y la zona de piezas. Ángulos ordenados ahora: ${state.motion.state.pos.map(v => Math.round(v)).join(', ')}
(base, hombro, codo, muñeca, giro, pinza). Punta de la pinza calculada: x=${Math.round(tip.x)} y=${Math.round(tip.y)} z=${Math.round(tip.z)} mm.
Responde SOLO un JSON con estas claves:
{"desde_arriba": true/false, "se_ve_brazo": true/false, "se_ve_base": true/false, "fondo": "texto corto",
 "piezas": "qué piezas de colores ves y dónde", "postura_brazo": "cómo está el brazo (estirado, plegado, hacia dónde)",
 "estorbos": "objetos que estorban o tapan la zona", "problemas": ["..."], "consejo": "la corrección más importante, una frase"}
En español.`;
  try {
    const r = await fetch('/api/ia/analizar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, image, json: true }) });
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || `el servidor respondió ${r.status}`);
    const a = j.json || { consejo: j.text };
    obs.data.ia = { hora: new Date().toLocaleString('es'), ...a };
    const resumen = [a.desde_arriba === false ? 'la cámara no mira desde arriba' : '', a.se_ve_brazo === false ? 'no se ve el brazo' : '',
      a.postura_brazo ? `brazo: ${a.postura_brazo}` : '', a.consejo || ''].filter(Boolean).join('; ');
    obsNote(`IA: ${resumen || 'sin observaciones'}`, 'info', {});
    obsSnapshot('analisis_ia');
  } catch (err) {
    if (manual) say(`No se pudo analizar con la IA: ${err.message}`, 'error');
    log(`Cámara: análisis con IA falló: ${err.message}`, 'err');
  } finally {
    obs.iaBusy = false; render(true);
  }
}
setInterval(() => { if (obs.data.iaAuto && !obsArmBusy()) obsAnalyzeIA(false); }, 10 * 60000);

// ---------------------------------------------------------------- panel
function obsPanel() {
  const live = cameraState(performance.now())[0] === 'live';
  const q = obs.q;
  const nivel = (v, malo, bien) => v < malo ? 'op-msg-error' : v < bien ? 'op-warn' : 'op-ok';
  const filas = obs.data.motores.map((M, i) => {
    const pct = M.n ? Math.round(M.vistos / M.n * 100) : null;
    const est = !M.n ? 'sin datos' : M.seguidosSinVer >= 3 ? '<strong class="md-warn">no se ve moverse</strong>' : pct >= 60 ? 'se ve bien' : 'se ve poco';
    return `<tr><td>${AXES[i].code} ${OBS_NAMES[i]}</td><td>${M.n}</td><td>${pct == null ? '—' : pct + ' %'}</td><td>${est}</td></tr>`;
  }).join('');
  const avisos = Object.values(obs.avisos).filter(v => typeof v === 'string');
  const ia = obs.data.ia;
  const P = obs.data.precision;
  return `<section class="op-step obs-box" aria-label="Lo que aprende la cámara">
    <h3><span class="op-num" aria-hidden="true">👁</span>Lo que aprende la cámara</h3>
    ${!live ? '<p class="op-note">Enciende la cámara (paso «Cámara») para que el brazo aprenda de lo que ve.</p>' : `
    <p class="op-note">Mira la imagen en tiempo real, comprueba que cada motor se mueva de verdad y registra todo en el log del día.</p>
    <div class="obs-q">
      <span class="${nivel(q.luz, 45, 70)}">Luz ${Math.round(q.luz)}</span>
      <span class="${nivel(q.nitidez, 6, 10)}">Nitidez ${q.nitidez.toFixed(1)}</span>
      <span class="${q.mov > 0.03 && !obsArmBusy() ? 'op-msg-error' : 'op-ok'}">${q.mov > 0.03 ? 'Hay movimiento' : 'Imagen quieta'}</span>
      <span class="${q.ref == null ? '' : q.ref > 0.18 ? 'op-msg-error' : 'op-ok'}">${q.ref == null ? 'Sin ubicar' : q.ref > 0.18 ? 'Cámara movida' : 'Cámara en su sitio'}</span>
    </div>
    ${avisos.map(a => `<p class="op-msg op-msg-error">${esc(a)}</p>`).join('')}`}
    <table class="obs-tab"><thead><tr><th>Motor</th><th>Órdenes</th><th>Vistas</th><th>Estado</th></tr></thead><tbody>${filas}</tbody></table>
    ${P.n ? `<p class="op-note">Precisión vista de la pinza: ${Math.round(P.mm)} mm (${P.n} medidas).</p>` : ''}
    ${ia ? `<div class="obs-ia"><strong>Última revisión con IA (${esc(ia.hora)})</strong>
      <ul>${[ia.desde_arriba != null ? `Mira desde arriba: ${ia.desde_arriba ? 'sí' : 'no'}` : '', ia.se_ve_brazo != null ? `Se ve el brazo: ${ia.se_ve_brazo ? 'sí' : 'no'}` : '',
        ia.fondo ? `Fondo: ${ia.fondo}` : '', ia.piezas ? `Piezas: ${ia.piezas}` : '', ia.postura_brazo ? `Brazo: ${ia.postura_brazo}` : '',
        ia.estorbos ? `Estorbos: ${ia.estorbos}` : '', ...(Array.isArray(ia.problemas) ? ia.problemas : []), ia.consejo ? `Consejo: ${ia.consejo}` : '']
        .filter(Boolean).map(t => `<li>${esc(String(t))}</li>`).join('')}</ul></div>` : ''}
    <div class="op-actions">
      <button class="btn btn-secondary btn-small" data-obs="ia" ${obs.iaBusy || !live ? 'disabled' : ''}>${obs.iaBusy ? 'Analizando…' : 'Analizar la escena con IA'}</button>
      <button class="btn btn-secondary btn-small" data-obs="foto" ${live ? '' : 'disabled'}>Guardar foto</button>
    </div>
    <label class="op-check"><input type="checkbox" data-obs="auto" ${obs.data.iaAuto ? 'checked' : ''}/> Revisar con IA cada 10 minutos</label>
    ${obs.data.notas.length ? `<details class="op-settings"><summary>Últimas observaciones (${obs.data.notas.length})</summary>
      <ul class="obs-notas">${obs.data.notas.slice(0, 12).map(n => `<li><time>${esc(n.hora)}</time> ${esc(n.texto)}</li>`).join('')}</ul></details>` : ''}
    <button class="btn-link" data-obs="borrar">Borrar lo aprendido por la cámara</button>
  </section>`;
}

opEl.body.addEventListener('click', e => {
  const b = e.target.closest('[data-obs]');
  if (!b || b.type === 'checkbox') return;
  const a = b.dataset.obs;
  if (a === 'ia') obsAnalyzeIA(true);
  if (a === 'foto') { obsSnapshot('manual'); say('Foto guardada en registros/vistas.', 'ok'); }
  if (a === 'borrar' && confirm('¿Borrar lo que aprendió la cámara (estadísticas por motor, precisión y notas)?')) {
    obs.data = { ...loadObs(), motores: OBS_NAMES.map(() => ({ n: 0, vistos: 0, seguidosSinVer: 0, ganancia: 0 })), precision: { n: 0, mm: 0 }, notas: [], ia: null };
    saveObs(); render(true);
  }
});
opEl.body.addEventListener('change', e => {
  if (e.target.matches('[data-obs="auto"]')) { obs.data.iaAuto = e.target.checked; saveObs(); }
});

// ---------------------------------------------------------------- enganches
vis.listeners.add(() => obsTick());
{
  const _sendObs = sendCommand;
  sendCommand = async function (cmd) {
    cmd = giroFix(cmd);
    if (cmd == null) return;
    if (/^(A|M|HOME|PARK)(,|$)/.test(cmd)) obsMoveStart(cmd);
    return _sendObs(cmd);
  };
  const _hdlObs = handleDeviceLine;
  handleDeviceLine = function (line) {
    _hdlObs(line);
    const l = String(line).trim();
    if (/^DONE/.test(l) || /^INFO,STOP/.test(l)) obsMoveEnd();
    if (/^INFO,RST/.test(l)) obs.move = null;
  };
}
setInterval(() => { if (obs.move && performance.now() - obs.move.t > 15000) obs.move = null; }, 2000);

// ---------------------------------------------------------------- motor E (giro de la pinza) fijo
// Si el motor E está trabado o roto, cada orden de girarlo lo hace forzar (el voltaje cae ~400 mV y
// el Nano puede reiniciarse). Con el giro fijo, todas las órdenes dejan E en el mismo ángulo: el
// resto del brazo y las tareas siguen funcionando (el giro solo orienta la pinza).
const GIRO_KEY = 'robotarm_giro_fijo';
let giroFijo = (() => { try { return JSON.parse(localStorage.getItem(GIRO_KEY) || 'null'); } catch (_) { return null; } })();

function giroFix(cmd) {
  if (giroFijo == null) return cmd;
  const p = cmd.split(',');
  if (p[0] === 'A' && p.length >= 7) { p[5] = String(giroFijo); return p.join(','); }
  if (p[0] === 'M' && Number(p[1]) === 4) return null;            // mover solo E: se ignora
  return cmd;
}
function giroSet(on) {
  giroFijo = on ? Math.round(state.motion.state.pos[4]) : null;
  if (on) localStorage.setItem(GIRO_KEY, JSON.stringify(giroFijo)); else localStorage.removeItem(GIRO_KEY);
  const txt = on ? `motor E (giro) fijo en ${giroFijo}°: ninguna orden lo moverá hasta que lo liberes.` : 'motor E (giro) liberado: vuelve a recibir órdenes.';
  obsNote(txt, 'info', { servo: 4 });
  render(true);
}
function giroPanel() {
  const M = obs.data.motores[4];
  return `<div class="giro-box">
    <strong>Motor E (giro de la pinza)</strong>
    ${giroFijo != null
      ? `<p class="op-msg op-msg-error">Fijo en ${giroFijo}°: no recibe órdenes de girar. El resto del brazo y las tareas funcionan igual.</p>
         <button type="button" class="btn btn-secondary btn-small" data-giro="off">Liberar el motor E (ya está reparado)</button>`
      : `<p class="op-note">Si E no mueve su eslabón y hace caer el voltaje${M.seguidosSinVer >= 3 ? ' (la cámara tampoco lo ve moverse)' : ''}, fíjalo mientras lo reparas.</p>
         <button type="button" class="btn btn-secondary btn-small" data-giro="on">Fijar el giro (E) en su ángulo actual</button>`}
  </div>`;
}
{
  const _mandoObs = mandoPanel;
  mandoPanel = function () {
    return _mandoObs.apply(this, arguments).replace(/<\/section>\s*$/, `${giroPanel()}</section>`);
  };
}
opEl.body.addEventListener('click', e => {
  const b = e.target.closest('[data-giro]');
  if (b) giroSet(b.dataset.giro === 'on');
});
