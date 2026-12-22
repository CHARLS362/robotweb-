// consola.js: consola de control debajo de la cámara (modo simple).
// Reúne en una sola vista lo que antes estaba repartido:
//  - estado: conexión, servos, modo, voltaje, cámara y etapa de la tarea; aviso de parada de emergencia;
//  - posición del brazo: alcance r, altura z y giro de base, y una barra por articulación con su
//    pin y su recorrido; velocidad; grabar y reproducir posiciones (la misma secuencia de «Tareas»);
//  - piezas: las que ve la cámara ahora por color, apiladas, fallos y tiempo del último ciclo;
//  - monitor serie: lo que la web envía (TX) y el Nano responde (RX), con un campo para enviar a mano;
//  - protocolo: los comandos que entiende el firmware v2.5.

const consEl = document.getElementById('consola');
const cons = { lines: [], stopAt: 0, last: {}, dragging: -1 };
const CONS_NAMES = ['Base', 'Hombro', 'Codo', 'Muñeca', 'Giro pinza', 'Pinza'];
const CONS_PHASE = { idle: 'En espera', done: 'Terminada', error: 'Detenida por un error' };
const CONS_DOT = { rojo: '#d33', verde: '#2a9d55', azul: '#2f6fd6', amarillo: '#e0b21b' };

// ---------------------------------------------------------------- monitor serie (se alimenta del log)
{
  const _logCons = log;
  log = function (msg, type = 'info') {
    _logCons(msg, type);
    const m = String(msg);
    if (/PARADA DE EMERGENCIA/.test(m)) cons.stopAt = Date.now();
    if (/^(TX|SIM) → (A|M|HOME|PARK)\b/.test(m)) cons.stopAt = 0;     // el brazo volvió a recibir movimientos
    if (type === 'tx' || type === 'rx' || type === 'err') {
      cons.lines.push({ t: new Date().toLocaleTimeString('es', { hour12: false }), m, type });
      if (cons.lines.length > 80) cons.lines.splice(0, cons.lines.length - 80);
    }
  };
}

// ---------------------------------------------------------------- bloques
function consStatus() {
  const conn = state.connected ? `Conectado por ${state.linkKind || 'cable'}` : state.simMode ? 'Simulación' : 'Desconectado';
  const servos = state.connected ? (state.armed === true ? 'Activos' : state.armed === false ? 'Dormidos, sin fuerza' : 'Leyendo…') : state.simMode ? 'Simulados' : '—';
  const modo = typeof tz !== 'undefined' && tz.rec ? 'Grabando posiciones'
    : typeof tz !== 'undefined' && tz.running ? (tz.prog || 'Tarea programada')
    : auto.running ? 'Tarea con cámara' : 'Manual';
  const mv = typeof salud !== 'undefined' ? (salud.vLast ?? salud.vIdle) : null;
  const [camSt, camTxt] = cameraState(performance.now());
  const fase = PHASES.find(p => p[0] === auto.phase);
  const etapa = fase ? fase[1] : CONS_PHASE[auto.phase] || 'En espera';
  const cell = (k, v, cls = '') => `<div class="cs-cell ${cls}"><span>${k}</span><strong>${esc(v)}</strong></div>`;
  const vCls = mv == null ? '' : mv < 4500 ? 'bad' : mv < 4750 ? 'warn' : 'ok';
  return `<div class="cs-status">
      ${cell('Conexión', conn, state.connected ? 'ok' : state.simMode ? 'warn' : 'bad')}
      ${cell('Servos', servos, state.armed === true || state.simMode ? 'ok' : state.connected ? 'warn' : '')}
      ${cell('Modo', modo, modo === 'Manual' ? '' : 'warn')}
      ${cell('Voltaje', mv == null ? '—' : `${(mv / 1000).toFixed(2)} V`, vCls)}
      ${cell('Cámara', camTxt, camSt === 'live' ? 'ok' : camSt === 'off' ? '' : 'bad')}
      ${cell('Etapa', etapa, auto.running ? 'warn' : '')}
    </div>
    ${cons.stopAt ? `<div class="cs-stop" role="alert"><strong>Parada de emergencia activa.</strong> Los servos se quedaron quietos donde estaban y se cancelaron las tareas. Mueve una pieza o inicia una tarea para seguir.</div>` : ''}`;
}

function consArm() {
  const pos = state.motion.state.pos;
  const tip = ArmMath.forwardKinematics(pos);
  const r = Math.hypot(tip.x, tip.y);
  const theta = Math.round(pos[0] - 90);
  const active = typeof mdActive === 'function' ? mdActive() : false;
  const rows = AXES.map((a, i) => {
    const v = i === cons.dragging ? cons.dragVal : Math.round(pos[i]);
    const fijo = i === 4 && typeof giroFijo !== 'undefined' && giroFijo != null;
    return `<label class="cs-joint">
      <span class="cs-jname"><b>${a.code}</b> ${CONS_NAMES[i]} <small>D${a.pin} · ${a.min}…${a.max}°${fijo ? ' · fijo' : ''}</small></span>
      <input type="range" min="${a.min}" max="${a.max}" step="1" value="${v}" data-cs-j="${i}" ${active && !fijo ? '' : 'disabled'} aria-label="${CONS_NAMES[i]} en grados" />
      <output>${v}°</output></label>`;
  }).join('');
  const sec = typeof tz !== 'undefined' ? tz.cfg.sec : [];
  const busy = (typeof tz !== 'undefined' && tz.running) || auto.running;
  return `<h3 class="cs-h">Posición del brazo <small>${active ? (state.connected ? 'brazo real' : 'simulación') : 'conecta o simula para mover'}</small></h3>
    <div class="cs-big">
      <div><span>Alcance r</span><strong>${Math.round(r)} <small>mm</small></strong></div>
      <div><span>Altura z</span><strong>${Math.round(tip.z)} <small>mm</small></strong></div>
      <div><span>Giro de base θ</span><strong>${theta > 0 ? '+' : ''}${theta}°</strong></div>
    </div>
    <div class="cs-joints">${rows}</div>
    <label class="cs-joint cs-speed"><span class="cs-jname"><b>V</b> Velocidad <small>menos = más rápido</small></span>
      <input type="range" min="5" max="50" step="1" value="${state.speed}" data-cs-speed aria-label="Velocidad en milisegundos por grado" />
      <output>${state.speed} ms/° · ${Math.round(1000 / state.speed)}°/s</output></label>
    <div class="cs-seq">
      <p>${sec.length ? `Secuencia con <strong>${sec.length}</strong> paso(s).${typeof tz !== 'undefined' && tz.running && tz.prog ? ` ${esc(tz.prog)}.` : ''}` : 'Secuencia vacía. Ajusta las articulaciones y pulsa «Grabar posición».'}</p>
      <div class="op-actions">
        <button class="btn btn-primary btn-small" data-cs="grabar" ${active && !busy ? '' : 'disabled'}>Grabar posición</button>
        <button class="btn btn-success btn-small" data-cs="play" ${active && !busy && sec.length ? '' : 'disabled'}>Reproducir</button>
        <button class="btn btn-secondary btn-small" data-cs="home" ${active && !busy ? '' : 'disabled'}>Posición inicial</button>
        <button class="btn btn-secondary btn-small" data-cs="borrar" ${sec.length && !busy ? '' : 'disabled'}>Borrar secuencia</button>
      </div>
    </div>`;
}

function consPieces() {
  const vistas = {};
  (vis.objects || []).forEach(o => { vistas[o.targetId] = (vistas[o.targetId] || 0) + 1; });
  const total = (vis.objects || []).length;
  const colores = COLOR_TARGETS.map(t => `<div class="cs-color"><i style="background:${CONS_DOT[t.id] || '#888'}"></i>${t.name}<strong>${vistas[t.id] || 0}</strong></div>`).join('');
  const s = auto.stats;
  const ciclo = s.lastCycleMs ? `${(s.lastCycleMs / 1000).toFixed(1)} s` : '—';
  const prec = typeof obs !== 'undefined' && obs.data.precision.n ? `${Math.round(obs.data.precision.mm)} mm` : '—';
  return `<h3 class="cs-h">Piezas <small>${state.camMode === 'none' ? 'cámara apagada' : `${total} a la vista`}</small></h3>
    <div class="cs-colors">${colores}</div>
    <div class="cs-big cs-big-sm">
      <div><span>Apiladas</span><strong>${s.ok}</strong></div>
      <div><span>Fallos</span><strong>${s.fail}</strong></div>
      <div><span>Último ciclo</span><strong>${ciclo}</strong></div>
      <div><span>Precisión vista</span><strong>${prec}</strong></div>
    </div>`;
}

function consSerial() {
  const baud = state.linkKind === 'USB' ? 'USB' : 'Bluetooth';
  const lines = cons.lines.slice(-14).map(l =>
    `<div class="cs-line cs-${l.type}"><time>${l.t}</time> ${esc(l.m.replace(/^(TX|SIM) → /, 'TX → ').replace(/^RX ← /, 'RX ← '))}</div>`).join('');
  return `<h3 class="cs-h">Monitor serie <small>${baud} · 9600 baudios</small></h3>
    <div class="cs-serial" aria-live="off">${lines || '<div class="cs-line">Aún no hay mensajes. Conecta el brazo o pulsa «Probar sin brazo».</div>'}</div>
    <form class="cs-send" data-cs-form>
      <input type="text" placeholder="Comando, por ejemplo STATUS o M,0,90" maxlength="60" autocomplete="off" aria-label="Comando para el Nano" />
      <button class="btn btn-secondary btn-small" type="submit">Enviar</button>
    </form>
    <details class="op-settings"><summary>Protocolo de comandos (firmware v2.5)</summary>
      <table class="cs-proto"><tbody>
        <tr><td>A,a0..a5,v</td><td>Mueve las seis articulaciones a esos grados; v = ms por grado.</td></tr>
        <tr><td>M,i,ang</td><td>Mueve solo la articulación i a ese ángulo.</td></tr>
        <tr><td>SPD,ms · HOME · PARK</td><td>Velocidad (ms por grado) · posición inicial · plegado.</td></tr>
        <tr><td>POSE,a0..a5</td><td>Declara dónde está el brazo con los servos dormidos (no mueve).</td></tr>
        <tr><td>ARM · RELAX</td><td>Activa los servos uno por uno · los suelta (sin fuerza).</td></tr>
        <tr><td>STOP</td><td>Parada: cada servo se queda donde está y se vacía la cola.</td></tr>
        <tr><td>STATUS</td><td>Responde OK,ángulos,velocidad,activos,mV.</td></tr>
        <tr><td>LIM,i,min,max · CAL,i,v</td><td>Límites y corrección del cero de una articulación.</td></tr>
        <tr><td>VER · GETLIM · GETCAL</td><td>Versión, límites y correcciones guardadas.</td></tr>
        <tr><td>DONE,mV</td><td>El Nano terminó el movimiento (con el voltaje más bajo).</td></tr>
        <tr><td>INFO,VBAJO · INFO,RST,4</td><td>Voltaje bajo · se reinició por caída de voltaje.</td></tr>
        <tr><td>ERR,…</td><td>Comando rechazado (mal escrito o llegó cortado).</td></tr>
      </tbody></table>
      <p class="op-note">Los comandos que escribes usan el orden del brazo (0 = A base … 5 = F pinza). El monitor muestra lo que llega al Nano, ya traducido al orden de los pines donde está enchufado cada servo.</p>
    </details>`;
}

// Cada bloque se redibuja solo si cambió, y nunca mientras se arrastra una barra o se escribe.
function consRender() {
  if (!consEl || !document.body.classList.contains('simple')) return;
  if (!consEl.firstElementChild) {
    consEl.innerHTML = '<div class="cs-row" data-b="status"></div><div class="cs-grid"><div class="cs-card" data-b="arm"></div><div class="cs-col"><div class="cs-card" data-b="pieces"></div><div class="cs-card" data-b="serial"></div></div></div>';
  }
  const typing = consEl.contains(document.activeElement) && document.activeElement.type === 'text';
  const blocks = { status: consStatus(), arm: consArm(), pieces: consPieces(), serial: consSerial() };
  for (const [k, html] of Object.entries(blocks)) {
    if (cons.last[k] === html) continue;
    if (k === 'arm' && cons.dragging >= 0) continue;
    if (k === 'serial' && typing) {   // solo el texto del monitor
      const box = consEl.querySelector('.cs-serial');
      const tmp = document.createElement('div'); tmp.innerHTML = html;
      const nb = tmp.querySelector('.cs-serial');
      if (box && nb) { box.innerHTML = nb.innerHTML; box.scrollTop = box.scrollHeight; }
      continue;
    }
    const box = consEl.querySelector(`[data-b="${k}"]`);
    const open = [...box.querySelectorAll('details')].map(d => d.open);
    box.innerHTML = html;
    box.querySelectorAll('details').forEach((d, n) => { if (open[n]) d.open = true; });
    if (k === 'serial') { const s = box.querySelector('.cs-serial'); if (s) s.scrollTop = s.scrollHeight; }
    cons.last[k] = html;
  }
}
setInterval(consRender, 300);

// ---------------------------------------------------------------- acciones
async function consMoveJoint(i, v) {
  if (!(typeof mdActive === 'function' && mdActive()) || auto.running) return;
  const target = [...state.motion.state.target];
  const m = [1, 2, 3].includes(i) && typeof protect !== 'undefined' ? protect.cfg.jointMarginDeg : 0;
  target[i] = Math.max(AXES[i].min + m, Math.min(AXES[i].max - m, v));
  if (target[i] !== v) log(`${CONS_NAMES[i]}: se movió hasta ${Math.round(target[i])}° (margen de seguridad de su tope).`, 'info');
  try { await moveAndWait(target, state.speed); } catch (_) {}
}

if (consEl) {
  consEl.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.csJ !== undefined) { cons.dragging = Number(t.dataset.csJ); cons.dragVal = Number(t.value); t.nextElementSibling.textContent = `${t.value}°`; }
    if (t.hasAttribute('data-cs-speed')) t.nextElementSibling.textContent = `${t.value} ms/° · ${Math.round(1000 / t.value)}°/s`;
  });
  consEl.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.csJ !== undefined) { const i = Number(t.dataset.csJ); cons.dragging = -1; consMoveJoint(i, Number(t.value)); }
    if (t.hasAttribute('data-cs-speed')) {
      state.speed = Number(t.value);
      el.speedSlider.value = state.speed; el.speedLabel.textContent = `${state.speed} ms/°`;
      sendCommand(`SPD,${state.speed}`);
    }
  });
  consEl.addEventListener('click', e => {
    const b = e.target.closest('[data-cs]');
    if (!b || typeof tz === 'undefined') return;
    const a = b.dataset.cs;
    if (a === 'grabar') { tz.cfg.sec.push({ a: [...state.motion.state.target].map(v => Math.round(v * 10) / 10), ms: state.speed }); tzSave(); log(`Posición ${tz.cfg.sec.length} grabada: ${tz.cfg.sec.at(-1).a.map(Math.round).join('°, ')}°.`, 'info'); }
    if (a === 'play') tzPlay();
    if (a === 'borrar' && confirm(`¿Borrar la secuencia de ${tz.cfg.sec.length} paso(s)?`)) { tz.cfg.sec = []; tzSave(); }
    if (a === 'home') moveAndWait(AXES.map(x => x.home), state.speed).catch(() => {});
    render(true); consRender();
  });
  consEl.addEventListener('submit', e => {
    if (!e.target.matches('[data-cs-form]')) return;
    e.preventDefault();
    const inp = e.target.querySelector('input');
    const cmd = inp.value.trim().toUpperCase();
    if (!/^[A-Z]{1,8}(,[-\d.]+){0,8}$/.test(cmd)) { log(`Comando no válido: «${inp.value}». Ejemplo: STATUS o M,0,90`, 'err'); return; }
    if (!state.connected && !state.simMode) { log('Conecta el brazo (o pulsa «Probar sin brazo») para enviar comandos.', 'err'); return; }
    sendCommand(cmd);
    inp.value = '';
  });
}
