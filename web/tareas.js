// tareas.js: tareas programadas de apilar y desapilar, sin cámara.
//
// Como el botón SAVE de la app del kit, pero con cinemática: la persona lleva la pinza con el mando
// encima de cada pieza y pulsa «Guardar»; la web se queda con el punto (x, y) en mm. Luego:
//  - Apilar: recoge las piezas en ese orden y las pone una encima de otra en el punto de la torre.
//  - Desapilar: desarma la torre de arriba abajo y deja cada pieza en su punto.
// Cada movimiento pasa por la protección (posturas seguras, velocidad con pieza, freno por voltaje),
// el autoajuste y el orden de cables. El Nano solo ejecuta: «A,…» y responde «DONE,mV».
//
// También guarda secuencias de posturas para repetirlas (SAVE / RUN / PAUSE / RESET de la app del kit).

const TZ_KEY = 'robotarm_tareas';
const TZ_DEF = {
  alto: 22,                 // mm: alto de cada pieza
  ancho: 30,                // mm: ancho de la pieza (por donde la agarra la pinza)
  zSeg: 80,                 // mm: altura segura para moverse entre puntos
  vel: 20,                  // ms/°: velocidad de los traslados
  torre: { x: 0, y: 150 },          // puntos de ejemplo dentro de la zona segura (se cambian enseñándolos)
  piezas: [{ x: -90, y: 150 }, { x: 90, y: 150 }, { x: -90, y: 120 }],
  sec: [],                  // pasos grabados: postura { a: [6 ángulos], ms } o espera { w: ms }
  bucle: false,
  progs: {}                 // programas guardados con nombre: { nombre: { sec, bucle } }
};
const tz = { cfg: tzLoad(), running: false, abort: false, msg: '', kind: '', prog: '', paso: -1, rec: false };

function tzLoad() {
  try { const s = JSON.parse(localStorage.getItem(TZ_KEY) || 'null'); if (s) return { ...JSON.parse(JSON.stringify(TZ_DEF)), ...s }; } catch (_) {}
  return JSON.parse(JSON.stringify(TZ_DEF));
}
const tzSave = () => localStorage.setItem(TZ_KEY, JSON.stringify(tz.cfg));
const tzR = v => Math.round(v);
const tzSay = (msg, kind = '') => { tz.msg = msg; tz.kind = kind; render(true); };

// Punto de la punta de la pinza ahora mismo (lo que se guarda al "enseñar").
function tzTip() { const t = ArmMath.forwardKinematics(state.motion.state.target); return { x: tzR(t.x), y: tzR(t.y), z: tzR(t.z) }; }

// ---------------------------------------------------------------- comprobación previa
// Altura de traslado: la segura o, si la torre es más alta, por encima de ella.
// (con la pinza hacia abajo el brazo llega a unos 85 mm de altura a 15 cm de la base: torres de 3 piezas de 22 mm).
function tzZTop() { return Math.max(tz.cfg.zSeg, tzZPick(tz.cfg.piezas.length) + 22); }
function tzZPick(level) { return (level - 1) * tz.cfg.alto + zGraspFor(tz.cfg.alto); }   // level 1 = sobre la mesa
function tzCheck(tarea) {
  const c = tz.cfg, n = c.piezas.length, pay = protect.cfg.payloadG;
  if (!n) return 'Guarda al menos un punto de pieza.';
  if (!safeAt(c.torre.x, c.torre.y, tzZTop(), pay))
    return `Con ${n} piezas de ${c.alto} mm la torre queda demasiado alta para que el brazo pase por encima con la pinza hacia abajo (unos 85 mm). Usa menos piezas o piezas más bajas.`;
  for (const [k, p] of c.piezas.entries()) {
    if (Math.hypot(p.x - c.torre.x, p.y - c.torre.y) < 45) return `La pieza ${k + 1} está demasiado cerca de la torre (menos de 45 mm).`;
    if (!safeColumn(p.x, p.y, zGraspFor(c.alto), pay) || !safeAt(p.x, p.y, tzZTop(), pay)) return `La pieza ${k + 1} (${p.x}, ${p.y}) mm no se alcanza con seguridad: acércala a la base.`;
  }
  for (let lv = 1; lv <= n; lv++) {
    const z = tzZPick(lv) + (tarea === 'apilar' ? 2 : 0);
    if (!safeAt(c.torre.x, c.torre.y, z, pay) || !safeAt(c.torre.x, c.torre.y, tzZTop(), pay))
      return `La torre (${c.torre.x}, ${c.torre.y}) mm no admite ${n} pisos de ${c.alto} mm: baja el número de piezas o acércala a la base.`;
  }
  return null;
}

// ---------------------------------------------------------------- ejecución
async function tzMove(token, x, y, z, grip, ms) {
  if (tz.abort) throw new AutoAbort();
  await autoMoveTo(token, x, y, z, 90, grip, ms);
}
async function tzPickPlace(token, from, zFrom, to, zTo) {
  const c = tz.cfg, slow = Math.max(30, c.vel);
  const open = gripAngleFor(Math.min(auto.cfg.grip.maxMm, c.ancho + 14));
  const hold = gripAngleFor(Math.max(0, c.ancho - 5));
  const zHigh = tzZTop();
  await tzMove(token, from.x, from.y, zHigh, open, c.vel);
  await tzMove(token, from.x, from.y, zFrom + 20, open, c.vel);
  await tzMove(token, from.x, from.y, zFrom, open, slow);
  await autoGrip(token, hold);
  protect.carrying = true;
  await tzMove(token, from.x, from.y, zHigh, hold, c.vel);
  await tzMove(token, to.x, to.y, zHigh, hold, c.vel);
  await tzMove(token, to.x, to.y, zTo + 20, hold, c.vel);
  await tzMove(token, to.x, to.y, zTo, hold, slow);
  await autoGrip(token, open, 250);
  protect.carrying = false;
  await tzMove(token, to.x, to.y, zHigh, open, c.vel);
}

async function tzRun(tarea) {
  if (tz.running || auto.running) return;
  if (!(state.connected ? state.armed === true : state.simMode)) return tzSay('Primero conecta el brazo y enciende los motores (o pulsa «Probar sin brazo»).', 'error');
  const err = tzCheck(tarea);
  if (err) return tzSay(err, 'error');
  const c = tz.cfg, n = c.piezas.length;
  tz.running = true; tz.abort = false; tz.msg = '';
  auto.running = true; const token = ++auto.token;
  log(`Tarea programada: ${tarea} ${n} pieza(s), torre en (${c.torre.x}, ${c.torre.y}) mm, piezas de ${c.alto} mm.`, 'rx');
  let hechas = 0;
  try {
    for (let k = 0; k < n; k++) {
      if (tarea === 'apilar') {
        tz.prog = `Pieza ${k + 1} de ${n}: de (${c.piezas[k].x}, ${c.piezas[k].y}) al piso ${k + 1}`; render(true);
        await tzPickPlace(token, c.piezas[k], zGraspFor(c.alto), c.torre, tzZPick(k + 1) + 2);
      } else {
        const lv = n - k;
        tz.prog = `Piso ${lv} de la torre a (${c.piezas[k].x}, ${c.piezas[k].y})`; render(true);
        await tzPickPlace(token, c.torre, tzZPick(lv), c.piezas[k], zGraspFor(c.alto) + 2);
      }
      hechas++;
    }
    await moveAndWait([state.angles[0], 90, 90, 90, 90, state.angles[5]], c.vel);
    tzSay(`Listo: ${hechas} pieza(s) ${tarea === 'apilar' ? 'apiladas' : 'desapiladas'}.`, 'ok');
    addEvent({ tipo: 'calibracion', detalle: `tarea ${tarea}: ${hechas} de ${n} piezas` });
  } catch (e) {
    protect.carrying = false;
    tzSay(e instanceof AutoAbort ? `Tarea detenida (${hechas} de ${n} hechas).` : `Tarea detenida: ${e.message}`, e instanceof AutoAbort ? 'warn' : 'error');
  } finally {
    tz.running = false; tz.prog = '';
    if (token === auto.token) auto.running = false;
    render(true);
  }
}

// Secuencia de posturas grabadas (como RUN de la app del kit).
async function tzPlay() {
  const c = tz.cfg;
  if (tz.running || auto.running || !c.sec.length) return;
  if (!(state.connected ? state.armed === true : state.simMode)) return tzSay('Primero conecta el brazo y enciende los motores.', 'error');
  tz.running = true; tz.abort = false; tz.msg = '';
  auto.running = true; const token = ++auto.token;
  try {
    do {
      for (const [k, p] of c.sec.entries()) {
        if (tz.abort || token !== auto.token) throw new AutoAbort();
        tz.paso = k; tz.prog = `Paso ${k + 1} de ${c.sec.length}`; render(true);
        if (p.w) { await sleep(p.w); continue; }
        await moveAndWait(p.a, Math.max(p.ms || c.vel, 10));
        await sleep(250);
      }
    } while (c.bucle && !tz.abort);
    tzSay('Secuencia terminada.', 'ok');
  } catch (e) {
    tzSay(e instanceof AutoAbort ? 'Secuencia en pausa.' : `Secuencia detenida: ${e.message}`, e instanceof AutoAbort ? 'warn' : 'error');
  } finally {
    tz.running = false; tz.prog = ''; tz.paso = -1;
    if (token === auto.token) auto.running = false;
    render(true);
  }
}

function tzStop() {
  if (!tz.running) return;
  tz.abort = true; auto.token++;
  if (state.connected) sendCommand('STOP');
}
// Parada de emergencia, «Parar» y cualquier otra automatización también paran la tarea.
const tzBaseCancel = cancelAutomation;
cancelAutomation = function () { tzStop(); return tzBaseCancel.apply(this, arguments); };

// ---------------------------------------------------------------- panel
function tareasPanel() {
  const c = tz.cfg, busy = tz.running, dis = busy ? 'disabled' : '';
  const num = (id, v, min, max, step = 1) => `<input type="number" data-tz="${id}" value="${v}" min="${min}" max="${max}" step="${step}" ${dis} />`;
  const fila = (p, k) => `<tr><td>${k + 1}</td><td>${num(`p${k}x`, p.x, -300, 300)}</td><td>${num(`p${k}y`, p.y, -100, 320)}</td>
      <td><button class="btn-mini" data-tza="aqui" data-k="${k}" ${dis} title="Guardar aquí el punto donde está ahora la pinza">Pinza aquí</button>
      <button class="btn-mini" data-tza="del" data-k="${k}" ${dis} title="Quitar">✕</button></td></tr>`;
  const sec = c.sec.map((p, k) => `<li${tz.paso === k ? ' class="is-now"' : ''}>${p.w ? `esperar ${p.w / 1000} s` : `${p.a.map(v => Math.round(v)).join('°, ')}°`} <button class="btn-mini" data-tza="secdel" data-k="${k}" ${dis}>✕</button></li>`).join('');
  const msg = tz.msg ? `<p class="op-msg op-msg-${tz.kind === 'ok' ? 'ok' : tz.kind || 'info'}" role="status">${esc(tz.msg)}</p>` : '';
  return `<section class="op-step tz-box" aria-label="Tareas programadas">
    <h3><span class="op-num">≡</span>Tareas programadas (sin cámara)</h3>
    <p class="op-note">Lleva la pinza con «Mover el brazo» encima de cada pieza y pulsa «Pinza aquí» para guardar su punto. Luego el brazo apila o desapila solo, siempre por posturas seguras.</p>
    ${busy ? `<p class="op-progress" role="status">${esc(tz.prog || 'Trabajando…')}</p><div class="op-actions"><button class="btn btn-danger" data-tza="stop">Parar</button></div>` : ''}
    ${msg}
    <div class="op-actions">
      <button class="btn btn-success" data-tza="apilar" ${dis}>Apilar ${c.piezas.length} pieza(s)</button>
      <button class="btn btn-primary" data-tza="desapilar" ${dis}>Desapilar la torre</button>
    </div>
    <details class="op-settings"${busy ? '' : ' open'}><summary>Puntos de la tarea (mm desde el centro de la base)</summary>
      <table class="tz-tab"><thead><tr><th>#</th><th>x (izq − / der +)</th><th>y (delante)</th><th></th></tr></thead>
        <tbody>${c.piezas.map(fila).join('')}
        <tr class="tz-torre"><td>Torre</td><td>${num('tx', c.torre.x, -300, 300)}</td><td>${num('ty', c.torre.y, -100, 320)}</td>
          <td><button class="btn-mini" data-tza="torre" ${dis}>Pinza aquí</button></td></tr></tbody></table>
      <div class="op-actions"><button class="btn btn-secondary btn-small" data-tza="add" ${dis || (c.piezas.length >= 6 ? 'disabled' : '')}>Añadir punto con la pinza aquí</button></div>
      <div class="tz-grid">
        <label>Alto de pieza ${num('alto', c.alto, 5, 60)} mm</label>
        <label>Ancho de pieza ${num('ancho', c.ancho, 5, 55)} mm</label>
        <label>Altura segura ${num('zSeg', c.zSeg, 40, 200)} mm</label>
        <label>Velocidad ${num('vel', c.vel, 10, 50)} ms/°</label>
      </div>
      <p class="op-note">La pinza baja a la mitad del alto de la pieza para agarrarla, con la mordaza abierta 14 mm más que su ancho. Apilar: el piso <i>n</i> queda a (n−1)×alto.</p>
    </details>
    <details class="op-settings"${tz.rec ? ' open' : ''}><summary>Grabar movimientos y acciones (${c.sec.length} pasos) · como SAVE / RUN de la app del kit</summary>
      <p class="op-note">Pulsa «Empezar a grabar» y mueve el brazo con «Mover el brazo» (abre y cierra la pinza también): cada postura en la que se detiene queda grabada. Luego «Reproducir» lo repite.</p>
      ${tz.rec ? '<p class="op-msg op-msg-warn" role="status"><strong>● Grabando.</strong> Mueve el brazo; cada parada se guarda como un paso.</p>' : ''}
      <ol class="tz-sec">${sec || '<li class="op-note">Todavía no hay posturas: coloca el brazo y pulsa «Guardar postura».</li>'}</ol>
      <div class="op-actions">
        <button class="btn ${tz.rec ? 'btn-danger' : 'btn-primary'} btn-small" data-tza="rec" ${dis}>${tz.rec ? 'Terminar de grabar' : 'Empezar a grabar'}</button>
        <button class="btn btn-secondary btn-small" data-tza="secadd" ${dis}>Guardar postura</button>
        <button class="btn btn-secondary btn-small" data-tza="wait" ${dis}>Añadir espera de 1 s</button>
        <button class="btn btn-success btn-small" data-tza="secplay" ${dis || (c.sec.length ? '' : 'disabled')}>Reproducir</button>
        <label class="op-check"><input type="checkbox" data-tz="bucle" ${c.bucle ? 'checked' : ''} ${dis}/> En bucle</label>
        <button class="btn btn-secondary btn-small" data-tza="secclear" ${dis || (c.sec.length ? '' : 'disabled')}>Borrar todo</button>
      </div>
      <div class="op-actions">
        <button class="btn btn-secondary btn-small" data-tza="psave" ${dis || (c.sec.length ? '' : 'disabled')}>Guardar como programa…</button>
        ${Object.keys(c.progs).map(n => `<span class="tz-prog"><button class="btn-mini" data-tza="pload" data-n="${esc(n)}" ${dis}>Cargar «${esc(n)}»</button><button class="btn-mini" data-tza="pdel" data-n="${esc(n)}" ${dis} title="Borrar programa">✕</button></span>`).join('')}
      </div>
      <div class="op-actions">
        <button class="btn btn-secondary btn-small" data-tza="export">Exportar a un archivo</button>
        <label class="btn btn-secondary btn-small tz-imp">Importar archivo<input type="file" accept=".json,application/json" data-tz="import" hidden /></label>
      </div>
    </details>
  </section>`;
}

opEl.body.addEventListener('click', e => {
  const b = e.target.closest('[data-tza]');
  if (!b) return;
  const a = b.dataset.tza, k = Number(b.dataset.k), c = tz.cfg;
  if (a === 'apilar' || a === 'desapilar') { tzRun(a); return; }
  if (a === 'stop') { tzStop(); return; }
  if (a === 'secplay') { tz.rec = false; tzPlay(); return; }
  if (a === 'rec') { tz.rec = !tz.rec; tz.recLast = null; tz.msg = tz.rec ? '' : `Grabación terminada: ${c.sec.length} pasos.`; tz.kind = 'ok'; render(true); return; }
  if (a === 'export') {
    const blob = new Blob([JSON.stringify({ tipo: 'brazo24g6_programas', puntos: { torre: c.torre, piezas: c.piezas, alto: c.alto, ancho: c.ancho }, actual: { sec: c.sec, bucle: c.bucle }, programas: c.progs }, null, 1)], { type: 'application/json' });
    const u = URL.createObjectURL(blob), l = document.createElement('a');
    l.href = u; l.download = 'brazo24g6_programas.json'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000);
    return;
  }
  if (a === 'aqui') { const t = tzTip(); c.piezas[k] = { x: t.x, y: t.y }; tz.msg = `Pieza ${k + 1} guardada en (${t.x}, ${t.y}) mm.`; tz.kind = 'ok'; }
  else if (a === 'torre') { const t = tzTip(); c.torre = { x: t.x, y: t.y }; tz.msg = `Torre guardada en (${t.x}, ${t.y}) mm.`; tz.kind = 'ok'; }
  else if (a === 'add') { const t = tzTip(); c.piezas.push({ x: t.x, y: t.y }); tz.msg = `Punto ${c.piezas.length} guardado en (${t.x}, ${t.y}) mm.`; tz.kind = 'ok'; }
  else if (a === 'del') c.piezas.splice(k, 1);
  else if (a === 'secadd') { c.sec.push({ a: [...state.motion.state.target].map(v => Math.round(v * 10) / 10), ms: c.vel }); tz.msg = `Postura ${c.sec.length} guardada.`; tz.kind = 'ok'; }
  else if (a === 'secdel') c.sec.splice(k, 1);
  else if (a === 'wait') { c.sec.push({ w: 1000 }); tz.msg = 'Espera de 1 s añadida.'; tz.kind = 'ok'; }
  else if (a === 'psave') {
    const n = (prompt('Nombre del programa (por ejemplo «saludo» o «llevar a la caja»):') || '').trim().slice(0, 30);
    if (!n) return;
    c.progs[n] = { sec: JSON.parse(JSON.stringify(c.sec)), bucle: c.bucle }; tz.msg = `Programa «${n}» guardado.`; tz.kind = 'ok';
  }
  else if (a === 'pload') { const p = c.progs[b.dataset.n]; if (p) { c.sec = JSON.parse(JSON.stringify(p.sec)); c.bucle = !!p.bucle; tz.msg = `Programa «${b.dataset.n}» cargado: ${c.sec.length} pasos.`; tz.kind = 'ok'; } }
  else if (a === 'pdel') { if (confirm(`¿Borrar el programa «${b.dataset.n}»?`)) delete c.progs[b.dataset.n]; }
  else if (a === 'secclear') c.sec = [];
  tzSave(); render(true);
});
opEl.body.addEventListener('change', e => {
  const id = e.target.dataset && e.target.dataset.tz;
  if (!id) return;
  const c = tz.cfg;
  if (id === 'bucle') { c.bucle = e.target.checked; tzSave(); return; }
  if (id === 'import') {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    f.text().then(t => {
      const j = JSON.parse(t);
      if (j.tipo !== 'brazo24g6_programas') throw new Error('no es un archivo de programas del brazo');
      if (j.puntos) Object.assign(c, j.puntos);
      if (j.actual) { c.sec = j.actual.sec || []; c.bucle = !!j.actual.bucle; }
      c.progs = { ...c.progs, ...(j.programas || {}) };
      tzSave(); tzSay(`Importado: ${c.sec.length} pasos y ${Object.keys(j.programas || {}).length} programa(s).`, 'ok');
    }).catch(err => tzSay(`No se pudo importar: ${err.message}`, 'error'));
    return;
  }
  const v = Number(e.target.value);
  if (!Number.isFinite(v)) return;
  let m;
  if ((m = id.match(/^p(\d)([xy])$/))) c.piezas[+m[1]][m[2]] = Math.round(v);
  else if (id === 'tx') c.torre.x = Math.round(v);
  else if (id === 'ty') c.torre.y = Math.round(v);
  else c[id] = v;
  tzSave(); render(true);
});

// Grabación: cada vez que el brazo se detiene en una postura nueva (con el mando, los botones o
// la pinza), se guarda como un paso.
setInterval(() => {
  if (!tz.rec || tz.running || auto.running) return;
  const m = state.motion.state, tgt = m.target, pos = m.pos;
  if (tgt.some((v, i) => Math.abs(v - pos[i]) > 0.5) || (typeof md !== 'undefined' && md.hold)) return;   // aún se mueve
  const c = tz.cfg, last = [...c.sec].reverse().find(p => p.a);
  if (last && tgt.every((v, i) => Math.abs(v - last.a[i]) <= 1)) return;
  c.sec.push({ a: tgt.map(v => Math.round(v * 10) / 10), ms: c.vel });
  tzSave(); render(true);
}, 400);
