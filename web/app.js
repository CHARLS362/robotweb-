// app.js - RobotArm Pro: Precisión Sub-Grado, IK/FK, Apilado y Visión por Cámara

// Límites por defecto = los del firmware v2 (se sincronizan con GETLIM al conectar).
// Pose de montaje del kit: todos los servos a 0° (brazo plegado en "C").
const AXES = [
  { id: 0, code: 'A', name: 'Base (Rotación)', pin: 4, min: 0, max: 180, home: 90, keys: ['q', 'a'] },
  { id: 1, code: 'B', name: 'Brazo Grande (Hombro)', pin: 5, min: 0, max: 180, home: 90, keys: ['w', 's'] },
  { id: 2, code: 'C', name: 'Codo (Antebrazo)', pin: 6, min: 0, max: 180, home: 90, keys: ['e', 'd'] },
  { id: 3, code: 'D', name: 'Muñeca (Cabeceo)', pin: 7, min: 0, max: 180, home: 90, keys: ['r', 'f'] },
  { id: 4, code: 'E', name: 'Muñeca (Giro pinza)', pin: 8, min: 0, max: 180, home: 90, keys: ['t', 'g'] },
  { id: 5, code: 'F', name: 'Pinza (Garra)', pin: 9, min: 10, max: 130, home: 45, keys: ['y', 'h'] }
];
const ASSEMBLY_POSE = [0, 0, 0, 0, 0, 10]; // pose de montaje (pinza limitada a su mínimo)

const PRESETS = {
  home: [{ name: 'Posición Home', angles: [90, 90, 90, 90, 90, 45], speed: 15, delay: 400 }],
  park: [
    { name: 'Home', angles: [90, 90, 90, 90, 90, 45], speed: 15, delay: 300 },
    { name: 'Plegar (pose de montaje)', angles: [90, 0, 0, 0, 90, 45], speed: 20, delay: 300 }
  ],
  pick_place: [
    { name: '1. Reposo Inicial', angles: [90, 90, 90, 90, 90, 110], speed: 15, delay: 400 },
    { name: '2. Girar hacia objeto', angles: [45, 90, 90, 90, 90, 110], speed: 14, delay: 300 },
    { name: '3. Bajar hacia objeto', angles: [45, 130, 55, 115, 90, 110], speed: 18, delay: 400 },
    { name: '4. Cerrar pinza', angles: [45, 130, 55, 115, 90, 30], speed: 12, delay: 500 },
    { name: '5. Levantar objeto', angles: [45, 85, 95, 90, 90, 30], speed: 16, delay: 300 },
    { name: '6. Trasladar al destino', angles: [135, 85, 95, 90, 90, 30], speed: 15, delay: 400 },
    { name: '7. Bajar en destino', angles: [135, 130, 55, 115, 90, 30], speed: 18, delay: 400 },
    { name: '8. Soltar objeto', angles: [135, 130, 55, 115, 90, 110], speed: 12, delay: 400 },
    { name: '9. Retorno a Home', angles: [90, 90, 90, 90, 90, 45], speed: 15, delay: 500 }
  ],
  wave: [
    { name: '1. Centro', angles: [90, 75, 110, 90, 90, 90], speed: 12, delay: 300 },
    { name: '2. Saludo Izquierda', angles: [90, 75, 110, 60, 45, 120], speed: 10, delay: 250 },
    { name: '3. Saludo Derecha', angles: [90, 75, 110, 120, 135, 40], speed: 10, delay: 250 },
    { name: '4. Volver a Home', angles: [90, 90, 90, 90, 90, 45], speed: 15, delay: 400 }
  ]
};

// Puntos de calibración homográfica de mesa en mm (rectángulo 160x100 mm frente al brazo)
const CAL_WORLD_PTS = [
  { x: -80, y: 110, label: 'Sup-Izq (-80, 110 mm)' },
  { x:  80, y: 110, label: 'Sup-Der (80, 110 mm)' },
  { x:  80, y: 210, label: 'Inf-Der (80, 210 mm)' },
  { x: -80, y: 210, label: 'Inf-Izq (-80, 210 mm)' }
];

const state = {
  angles: AXES.map(a => a.home),
  visualAngles: AXES.map(a => a.home),
  offsets: [0, 0, 0, 0, 0, 0],
  cartesian: { x: 0, y: 160, z: 120, pitch: -85 },
  speed: 22,
  antiPeak: localStorage.getItem('robotarm_antipeak') !== '0',
  connected: false,
  armed: null,          // null: desconocido · false: servos dormidos (firmware v2.3) · true: activos
  userClosed: false,    // el operador pulsó Desconectar: no reconectar solo
  connecting: false,
  linkKind: '',
  simMode: false,
  port: null,
  writer: null,
  reader: null,
  readLoopActive: false,
  steps: [],
  seqRunning: false,
  seqPaused: false,
  seqIndex: -1,
  seqTimer: null,
  seqToken: 0,
  // Firmware / telemetría
  fwVersion: null,
  telemetry: false,        // el firmware envía "P,..." (solo por USB)
  lastTelemetry: 0,
  doneWaiters: [],
  motion: null,            // simulador idéntico al firmware para el gemelo digital
  // Visión
  camMode: 'none', // 'none' | 'webcam' | 'ip' | 'sim'
  camStream: null,
  targetRGB: [220, 45, 45],
  colorTol: 42,
  homography: null,
  calStep: -1,
  calPixels: [],
  detectedBlob: null, // { u, v, worldX, worldY, count }
  visualServoActive: false,
  autoStackLevel: 0,
  simBlocks: [
    { x: -55, y: 150, rgb: [220, 45, 45], label: 'Rojo' },
    { x: 0, y: 175, rgb: [40, 175, 75], label: 'Verde' },
    { x: 55, y: 145, rgb: [45, 115, 230], label: 'Azul' }
  ]
};

const el = {
  statusLed: document.getElementById('statusLed'),
  statusText: document.getElementById('statusText'),
  modeBadge: document.getElementById('modeBadge'),
  baudSelect: document.getElementById('baudSelect'),
  btnConnect: document.getElementById('btnConnect'),
  btnSimMode: document.getElementById('btnSimMode'),
  btnHome: document.getElementById('btnHome'),
  btnStop: document.getElementById('btnStop'),
  btnPark: document.getElementById('btnPark'),
  geoForm: document.getElementById('geoForm'),
  limList: document.getElementById('limList'),
  speedSlider: document.getElementById('speedSlider'),
  speedLabel: document.getElementById('speedLabel'),
  axesList: document.getElementById('axesList'),
  cartesianControls: document.getElementById('cartesianControls'),
  smoothPathCheck: document.getElementById('smoothPathCheck'),
  btnApplyIK: document.getElementById('btnApplyIK'),
  ikErrorMsg: document.getElementById('ikErrorMsg'),
  calList: document.getElementById('calList'),
  btnAutoCenterCal: document.getElementById('btnAutoCenterCal'),
  btnResetCal: document.getElementById('btnResetCal'),
  armCanvas: document.getElementById('armCanvas'),
  fkX: document.getElementById('fkX'),
  fkY: document.getElementById('fkY'),
  fkZ: document.getElementById('fkZ'),
  fkPitch: document.getElementById('fkPitch'),
  telemetryGrid: document.getElementById('telemetryGrid'),
  consoleLog: document.getElementById('consoleLog'),
  btnClearLog: document.getElementById('btnClearLog'),
  presetSelect: document.getElementById('presetSelect'),
  stepNameInput: document.getElementById('stepNameInput'),
  stepDelayInput: document.getElementById('stepDelayInput'),
  btnAddStep: document.getElementById('btnAddStep'),
  btnRunSeq: document.getElementById('btnRunSeq'),
  btnPauseSeq: document.getElementById('btnPauseSeq'),
  btnStopSeq: document.getElementById('btnStopSeq'),
  loopCheckbox: document.getElementById('loopCheckbox'),
  seqProgressBar: document.getElementById('seqProgressBar'),
  seqStatusText: document.getElementById('seqStatusText'),
  stepsList: document.getElementById('stepsList'),
  btnExportJson: document.getElementById('btnExportJson'),
  importJsonInput: document.getElementById('importJsonInput'),
  btnClearSeq: document.getElementById('btnClearSeq'),
  // Stack
  btnGenStack: document.getElementById('btnGenStack'),
  btnRunStack: document.getElementById('btnRunStack'),
  // Vision
  camSelect: document.getElementById('camSelect'),
  btnStartCam: document.getElementById('btnStartCam'),
  btnSimCam: document.getElementById('btnSimCam'),
  droidIp: document.getElementById('droidIp'),
  droidPort: document.getElementById('droidPort'),
  btnDroidCam: document.getElementById('btnDroidCam'),
  droidHint: document.getElementById('droidHint'),
  camVideo: document.getElementById('camVideo'),
  ipCamImg: document.getElementById('ipCamImg'),
  visionCanvas: document.getElementById('visionCanvas'),
  targetColorSwatch: document.getElementById('targetColorSwatch'),
  colorTolSlider: document.getElementById('colorTolSlider'),
  btnCalHomography: document.getElementById('btnCalHomography'),
  homographyStatus: document.getElementById('homographyStatus'),
  visionReadout: document.getElementById('visionReadout'),
  btnVisualServo: document.getElementById('btnVisualServo'),
  btnAutoPickStack: document.getElementById('btnAutoPickStack')
};

function log(msg, type = 'info') {
  const time = new Date().toLocaleTimeString('es-ES', { hour12: false });
  const line = document.createElement('div');
  line.className = 'log-' + type;
  line.textContent = `[${time}] ${msg}`;
  el.consoleLog.appendChild(line);
  el.consoleLog.scrollTop = el.consoleLog.scrollHeight;
}

// Manejo de pestañas
function setupTabs(containerId) {
  const container = document.getElementById(containerId);
  const parentPanel = container.closest('.panel');
  container.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      parentPanel.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.add('active');
    });
  });
}

function switchRightTab(tabId) {
  const container = document.getElementById('rightTabs');
  const parentPanel = container.closest('.panel');
  container.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  parentPanel.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === tabId));
}

// Construcción de UI Articular, Cartesiana y Calibración
function buildAxesUI() {
  el.axesList.innerHTML = '';
  el.telemetryGrid.innerHTML = '';
  el.calList.innerHTML = '';

  AXES.forEach(axis => {
    const card = document.createElement('div');
    card.className = 'axis-card';
    card.innerHTML = `
      <div class="axis-top">
        <div><span class="axis-code">${axis.code}</span><span class="axis-name">${axis.name}</span><span class="axis-pin">pin ${axis.pin}</span></div>
        <span class="axis-val" id="axisVal-${axis.id}">${state.angles[axis.id].toFixed(1)}°</span>
      </div>
      <div class="axis-controls">
        <div class="nudge-group">
          <button class="btn-mini" data-axis="${axis.id}" data-delta="-5">-5</button>
          <button class="btn-mini" data-axis="${axis.id}" data-delta="-0.5">-0.5</button>
        </div>
        <input type="range" id="axisSlider-${axis.id}" min="${axis.min}" max="${axis.max}" step="0.5" value="${state.angles[axis.id]}" />
        <div class="nudge-group">
          <button class="btn-mini" data-axis="${axis.id}" data-delta="0.5">+0.5</button>
          <button class="btn-mini" data-axis="${axis.id}" data-delta="5">+5</button>
        </div>
      </div>
    `;
    el.axesList.appendChild(card);

    card.querySelector(`#axisSlider-${axis.id}`).addEventListener('input', e => {
      setAxisAngle(axis.id, parseFloat(e.target.value));
    });
    card.querySelectorAll('.btn-mini').forEach(btn => {
      btn.addEventListener('click', () => setAxisAngle(axis.id, state.angles[axis.id] + parseFloat(btn.dataset.delta)));
    });

    const tele = document.createElement('div');
    tele.className = 'tele-item';
    tele.innerHTML = `<span>${axis.code}</span><strong id="teleVal-${axis.id}">${state.angles[axis.id].toFixed(1)}°</strong>`;
    el.telemetryGrid.appendChild(tele);

    // Calibración Offset
    const calCard = document.createElement('div');
    calCard.className = 'axis-card';
    calCard.innerHTML = `
      <div class="axis-top">
        <span><span class="axis-code">${axis.code}</span><span class="axis-name">Offset</span></span>
        <span class="axis-val" id="calVal-${axis.id}">${state.offsets[axis.id].toFixed(2)}°</span>
      </div>
      <div class="axis-controls">
        <input type="range" id="calSlider-${axis.id}" min="-20" max="20" step="0.25" value="${state.offsets[axis.id]}" />
        <button class="btn-mini" id="calSave-${axis.id}">Guardar EEPROM</button>
      </div>
    `;
    el.calList.appendChild(calCard);

    calCard.querySelector(`#calSlider-${axis.id}`).addEventListener('input', e => {
      state.offsets[axis.id] = parseFloat(e.target.value);
      document.getElementById(`calVal-${axis.id}`).textContent = `${state.offsets[axis.id].toFixed(2)}°`;
    });
    // Al soltar el deslizador se aplica en el brazo para ver el efecto en vivo.
    calCard.querySelector(`#calSlider-${axis.id}`).addEventListener('change', () => {
      sendCommand(`CAL,${axis.id},${state.offsets[axis.id].toFixed(2)}`);
    });
    calCard.querySelector(`#calSave-${axis.id}`).addEventListener('click', () => {
      localStorage.setItem('robotarm_offsets', JSON.stringify(state.offsets));
      sendCommand(`CAL,${axis.id},${state.offsets[axis.id].toFixed(2)}`);
      log(`Offset Eje ${axis.code} guardado: ${state.offsets[axis.id].toFixed(2)}°`, 'rx');
    });
  });

  // Controles Cartesianos XYZ
  const cartSpecs = [
    { key: 'x', label: 'X (Izq ↔ Der)', min: -180, max: 180, unit: 'mm' },
    { key: 'y', label: 'Y (Frente)', min: 60, max: 260, unit: 'mm' },
    { key: 'z', label: 'Z (Altura)', min: 0, max: 260, unit: 'mm' },
    { key: 'pitch', label: 'Pitch (Inclinación pinza)', min: -90, max: 30, unit: '°' }
  ];
  el.cartesianControls.innerHTML = '';
  cartSpecs.forEach(sp => {
    const card = document.createElement('div');
    card.className = 'axis-card';
    card.innerHTML = `
      <div class="axis-top">
        <span class="axis-name">${sp.label}</span>
        <span class="axis-val" id="cartVal-${sp.key}">${state.cartesian[sp.key]} ${sp.unit}</span>
      </div>
      <div class="axis-controls">
        <button class="btn-mini" data-ckey="${sp.key}" data-cdelta="-5">-5</button>
        <button class="btn-mini" data-ckey="${sp.key}" data-cdelta="-1">-1</button>
        <input type="range" id="cartSlider-${sp.key}" min="${sp.min}" max="${sp.max}" step="1" value="${state.cartesian[sp.key]}" />
        <button class="btn-mini" data-ckey="${sp.key}" data-cdelta="1">+1</button>
        <button class="btn-mini" data-ckey="${sp.key}" data-cdelta="5">+5</button>
      </div>
    `;
    el.cartesianControls.appendChild(card);

    card.querySelector(`#cartSlider-${sp.key}`).addEventListener('input', e => {
      state.cartesian[sp.key] = parseFloat(e.target.value);
      document.getElementById(`cartVal-${sp.key}`).textContent = `${state.cartesian[sp.key]} ${sp.unit}`;
    });
    card.querySelectorAll('.btn-mini').forEach(btn => {
      btn.addEventListener('click', () => {
        state.cartesian[sp.key] = Math.max(sp.min, Math.min(sp.max, state.cartesian[sp.key] + parseFloat(btn.dataset.cdelta)));
        document.getElementById(`cartSlider-${sp.key}`).value = state.cartesian[sp.key];
        document.getElementById(`cartVal-${sp.key}`).textContent = `${state.cartesian[sp.key]} ${sp.unit}`;
        applyCartesianTarget(false);
      });
    });
  });
}

function updateAxisUI(idx) {
  const val = state.angles[idx];
  const slider = document.getElementById(`axisSlider-${idx}`);
  const valEl = document.getElementById(`axisVal-${idx}`);
  const teleEl = document.getElementById(`teleVal-${idx}`);
  if (slider) slider.value = val;
  if (valEl) valEl.textContent = `${val.toFixed(1)}°`;
  if (teleEl) teleEl.textContent = `${val.toFixed(1)}°`;
  updateFKDisplay();
}

function updateFKDisplay() {
  const fk = ArmMath.forwardKinematics(state.angles);
  el.fkX.textContent = fk.x;
  el.fkY.textContent = fk.y;
  el.fkZ.textContent = fk.z;
  el.fkPitch.textContent = fk.pitch;
}

// Serial Web API
// Órdenes que mueven el brazo. Con los servos dormidos no se envían: el Nano los activaría solo,
// sin saber la postura real (el brazo saltaría), y mientras los activa (~1 s) el Bluetooth solo
// guarda 32 caracteres, así que las órdenes siguientes llegarían cortadas.
const MOTION_CMD = /^(A|M|HOME|PARK)(,|$)/;
let sleepWarnAt = 0;

async function sendCommand(cmd) {
  if (state.connected && state.armed === false && MOTION_CMD.test(cmd)) {
    if (performance.now() - sleepWarnAt > 3000) {
      sleepWarnAt = performance.now();
      log('Los servos están dormidos: confirma la postura del brazo en el paso "Brazo" (Modo simple) para activarlos.', 'err');
    }
    return;
  }
  if (state.connected && state.writer) {
    try {
      await state.writer.write(new TextEncoder().encode(cmd + '\n'));
      log(`TX → ${cmd}`, 'tx');
    } catch (err) {
      log(`Error TX: ${err.message}`, 'err');
      await lostConnection();
    }
  } else if (state.simMode) {
    log(`SIM → ${cmd}`, 'tx');
  }
}

async function connectSerial() {
  if (!('serial' in navigator)) {
    alert('Usa Google Chrome o Microsoft Edge en PC para Web Serial API.');
    return;
  }
  try {
    const port = await navigator.serial.requestPort();
    await openPort(port);
  } catch (err) {
    if (err.name !== 'NotFoundError') log(`Error conexión: ${state.connError || err.message}`, 'err');
  }
}

// Explica con palabras sencillas por qué no se pudo abrir el puerto.
function explainConnError(err, port) {
  const bt = port && port.getInfo && !port.getInfo().usbVendorId;
  const msg = String(err && (err.message || err)) || '';
  if (err && err.name === 'InvalidStateError' || /already open/i.test(msg))
    return 'El puerto ya está abierto en otro sitio: cierra otras pestañas de esta web, el Monitor serie de Arduino IDE o cualquier programa que lo use.';
  if (bt) return 'El Bluetooth del brazo no responde. Comprueba que la fuente del brazo esté encendida (el LED del módulo HC-06 parpadea) y que el celular no esté conectado al brazo con la app Android. La web lo reintenta sola.';
  return `No se pudo abrir el puerto USB (${msg}). Revisa el cable y que el Nano esté conectado.`;
}

async function openPort(port, auto = false) {
  if (state.connecting || state.connected) return;
  state.connecting = true;
  try {
    const baudRate = parseInt(el.baudSelect.value, 10);
    state.connTries = (state.connTries || 0) + 1;
    try { await port.open({ baudRate }); }
    catch (err) { state.connError = explainConnError(err, port); if (typeof render === 'function') render(true); throw err; }
    state.connError = ''; state.connTries = 0;
    // Si el puerto abre pero el Nano no contesta en unos segundos, se avisa.
    setTimeout(() => {
      if (state.connected && state.port === port && state.armed === null && !state.fwVersion) {
        state.connError = 'Conectado al puerto, pero el Nano no contesta. Revisa que el brazo tenga corriente y que el firmware esté grabado; prueba a desconectar y conectar.';
        if (typeof render === 'function') render(true);
      }
    }, 6000);
    state.port = port;
    state.writer = port.writable.getWriter();
    state.connected = true;
    state.userClosed = false;
    state.simMode = false;
    state.fwVersion = null;
    state.armed = null;
    localStorage.setItem('robotarm_baud', String(baudRate));
    // Telemetría continua solo por USB: por Bluetooth el envío ocupa demasiado al Nano.
    const info = port.getInfo ? port.getInfo() : {};
    state.telemetry = !!info.usbVendorId;
    state.linkKind = state.telemetry ? 'USB' : 'Bluetooth';
    updateConnectionUI();
    log(`${auto ? 'Reconectado' : 'Conectado'} a ${baudRate} bps (${state.telemetry ? 'USB' : 'Bluetooth / COM'})`, 'rx');
    readSerialLoop();
    // El Nano se reinicia al abrir el puerto USB: esperar al arranque antes de sincronizar.
    setTimeout(syncWithDevice, state.telemetry ? 2200 : 400);
  } finally {
    state.connecting = false;
  }
}

// Conexión persistente: vuelve a abrir solo un puerto que ya se autorizó (primero USB, luego Bluetooth).
async function tryAutoConnect() {
  if (!('serial' in navigator) || state.connected || state.connecting || state.userClosed || state.simMode) return;
  let ports = [];
  try { ports = await navigator.serial.getPorts(); } catch (_) { return; }
  ports.sort((a, b) => (b.getInfo().usbVendorId ? 1 : 0) - (a.getInfo().usbVendorId ? 1 : 0));
  for (const port of ports) {
    if (state.connected) return;
    try { await openPort(port, true); return; } catch (_) { try { await port.close(); } catch (__) {} }
  }
}

// Se perdió el enlace sin que lo pidiera el operador (cable, Bluetooth fuera de alcance, Nano reiniciado).
async function lostConnection() {
  if (!state.connected) return;
  state.readLoopActive = false;
  state.connected = false;
  state.armed = null;
  try {
    if (state.reader) { await state.reader.cancel().catch(() => {}); state.reader = null; }
    if (state.writer) { state.writer.releaseLock(); state.writer = null; }
    if (state.port) { await state.port.close().catch(() => {}); state.port = null; }
  } catch (_) {}
  const waiters = state.doneWaiters; state.doneWaiters = [];
  waiters.forEach(fn => fn());
  updateConnectionUI();
  log('Se perdió la conexión con el brazo. Reintentando sola...', 'err');
}

if ('serial' in navigator) {
  const savedBaud = localStorage.getItem('robotarm_baud');
  if (savedBaud && [...el.baudSelect.options].some(o => o.value === savedBaud)) el.baudSelect.value = savedBaud;
  navigator.serial.addEventListener('connect', () => setTimeout(tryAutoConnect, 600));
  navigator.serial.addEventListener('disconnect', e => { if (e.target === state.port) lostConnection(); });
  setInterval(tryAutoConnect, 4000);
  setTimeout(tryAutoConnect, 500);
}

async function readSerialLoop() {
  if (!state.port || !state.port.readable) return;
  state.readLoopActive = true;
  const decoder = new TextDecoderStream();
  const inputDone = state.port.readable.pipeTo(decoder.writable);
  const reader = decoder.readable.getReader();
  state.reader = reader;
  let buffer = '';
  try {
    while (state.readLoopActive) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        buffer += value;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        lines.forEach(l => { if (l.trim()) handleDeviceLine(l.trim()); });
      }
    }
  } catch (_) {} finally {
    try { reader.releaseLock(); } catch (_) {}
    await inputDone.catch(() => {});
    // Si el bucle terminó sin que se pidiera, el enlace se cayó.
    if (state.readLoopActive) lostConnection();
  }
}

async function syncWithDevice() {
  if (!state.connected) return;
  // Por Bluetooth (9600 bps) las órdenes seguidas llegaban mezcladas (ERR,CMD,Q1%5GETCAL): se espacian.
  for (const c of ['VER', 'STATUS', 'GETLIM', 'GETCAL']) { await sendCommand(c); await sleep(180); }
  if (state.telemetry) await sendCommand('REPORT,1');
}

const parseNums = parts => parts.map(Number).filter(n => Number.isFinite(n));

// Interpreta las respuestas del firmware v2 (y tolera el v1, que solo envía OK/INFO).
function handleDeviceLine(line) {
  const parts = line.split(',');
  const tag = parts[0];
  if (tag === 'P') {
    const a = parseNums(parts.slice(1));
    if (a.length === 6) { state.motion.snap(a); state.lastTelemetry = performance.now(); }
    return; // telemetría frecuente: no se escribe en la consola
  }
  log(`RX ← ${line}`, 'rx');
  if (tag === 'DONE') {
    const waiters = state.doneWaiters; state.doneWaiters = [];
    waiters.forEach(fn => fn());
  } else if (tag === 'READY') {
    log('El Arduino se reinició: sincronizando postura...', 'info');
    setTimeout(syncWithDevice, 300);
  } else if (tag === 'VER') {
    state.fwVersion = parts[1];
  } else if (tag === 'OK') {
    const a = parseNums(parts.slice(1, 7));
    if (a.length === 6) {
      a.forEach((v, i) => { state.angles[i] = v; updateAxisUI(i); });
      state.motion.snap(a);
    }
    if (parts[7]) { state.speed = Math.round(Number(parts[7])); el.speedSlider.value = state.speed; el.speedLabel.textContent = `${state.speed} ms/°`; }
    // v2.3 añade si los servos están activos; las versiones anteriores siempre los activan al arrancar.
    state.armed = parts.length > 8 ? parts[8] === '1' : true;
  } else if (tag === 'INFO' && parts[1] === 'SLEEP') {
    state.armed = false;
  } else if (tag === 'INFO' && parts[1] === 'RELAX') {
    state.armed = false;
  } else if (tag === 'CAL') {
    const o = parseNums(parts.slice(1));
    if (o.length === 6) {
      state.offsets = o;
      localStorage.setItem('robotarm_offsets', JSON.stringify(o));
      o.forEach((v, i) => {
        const s = document.getElementById(`calSlider-${i}`); if (s) s.value = v;
        const t = document.getElementById(`calVal-${i}`); if (t) t.textContent = `${v.toFixed(2)}°`;
      });
    }
  } else if (tag === 'LIM') {
    const l = parseNums(parts.slice(1));
    if (l.length === 12) {
      AXES.forEach((a, i) => { a.min = l[i * 2]; a.max = l[i * 2 + 1]; });
      applyLimits();
    }
  } else if (tag === 'ERR') {
    log(`El firmware rechazó un comando: ${line}`, 'err');
  }
}

// Espera el "DONE" del firmware (o el tiempo simulado sin hardware). Se cancela con STOP.
function waitForArrival(estimateMs) {
  return new Promise(resolve => {
    let finished = false;
    const finish = () => { if (!finished) { finished = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finish, state.connected ? estimateMs * 2 + 3000 : estimateMs + 60);
    if (!state.connected) return;
    // Un DONE que llega casi al instante puede ser del movimiento anterior: se ignora.
    const t0 = performance.now();
    const onDone = () => {
      if (estimateMs > 250 && performance.now() - t0 < 150) state.doneWaiters.push(onDone);
      else finish();
    };
    state.doneWaiters.push(onDone);
  });
}

async function disconnectSerial() {
  state.userClosed = true;
  state.armed = null;
  state.readLoopActive = false;
  state.connected = false;
  try {
    if (state.reader) { await state.reader.cancel(); state.reader = null; }
    if (state.writer) { state.writer.releaseLock(); state.writer = null; }
    if (state.port) { await state.port.close(); state.port = null; }
  } catch (_) {}
  updateConnectionUI();
  log('Desconectado.');
}

function toggleSimMode() {
  if (state.connected) disconnectSerial();
  state.simMode = !state.simMode;
  updateConnectionUI();
  log(state.simMode ? 'Modo Simulación activado.' : 'Modo Simulación desactivado.');
}

function updateConnectionUI() {
  el.statusLed.className = 'status-led';
  if (state.connected) {
    el.statusLed.classList.add('online');
    el.statusText.textContent = `Conectado por ${state.linkKind || 'cable'}`;
    el.modeBadge.textContent = 'En línea';
    el.btnConnect.textContent = 'Desconectar';
    el.btnConnect.className = 'btn btn-outline-danger';
  } else if (state.simMode) {
    el.statusLed.classList.add('sim');
    el.statusText.textContent = 'Simulando';
    el.modeBadge.textContent = 'Simulación';
    el.btnConnect.textContent = 'Conectar';
    el.btnConnect.className = 'btn btn-primary';
  } else {
    el.statusText.textContent = 'Desconectado';
    el.modeBadge.textContent = 'Sin conexión';
    el.btnConnect.textContent = 'Conectar';
    el.btnConnect.className = 'btn btn-primary';
  }
}

// Control de Ejes y Cinemática Inversa
let sendTimers = {};
function setAxisAngle(idx, rawAngle, silent = false) {
  const axis = AXES[idx];
  const clamped = Math.max(axis.min, Math.min(axis.max, Math.round(rawAngle * 2) / 2));
  state.angles[idx] = clamped;
  updateAxisUI(idx);
  if (!silent) {
    clearTimeout(sendTimers[idx]);
    sendTimers[idx] = setTimeout(() => {
      sendCommand(`M,${idx},${clamped.toFixed(1)}`);
      state.motion.moveTo(state.motion.state.target.map((v, i) => (i === idx ? clamped : v)), state.speed);
    }, 25);
  }
}

// Envía los 6 ángulos y la velocidad en una sola línea; devuelve la duración estimada (ms).
function setAllAngles(anglesArray, speed = state.speed) {
  const from = [...state.motion.state.pos];
  const clamped = anglesArray.map((ang, i) => {
    const a = AXES[i];
    const v = Math.max(a.min, Math.min(a.max, Math.round(ang * 10) / 10));
    state.angles[i] = v;
    updateAxisUI(i);
    return v;
  });
  if (speed !== state.speed) {
    state.speed = Math.max(3, Math.min(50, Math.round(speed)));
    el.speedSlider.value = state.speed;
    el.speedLabel.textContent = `${state.speed} ms/°`;
  }
  sendCommand(`A,${clamped.join(',')},${state.speed}`);
  state.motion.moveTo(clamped, state.speed);
  return ArmMath.estimateMoveMs(from, clamped, state.speed);
}

async function moveAndWait(angles, speed = state.speed) {
  const cur = [...state.motion.state.pos];
  const target = angles.map((v, i) => Math.max(AXES[i].min, Math.min(AXES[i].max, Math.round(v * 10) / 10)));

  // Modo Anti-Pico (LM2596S): si se mueven varios ejes pesados a la vez, escalona el hombro (B)
  // por separado para reducir el pico de corriente y evitar caídas de voltaje / cortes BT.
  if (state.antiPeak) {
    const moving = target.map((v, i) => Math.abs(v - cur[i]) > 6);
    const heavyCount = (moving[0] ? 1 : 0) + (moving[1] ? 1 : 0) + (moving[2] ? 1 : 0) + (moving[3] ? 1 : 0);
    if (heavyCount >= 2 && moving[1]) {
      const token = state.seqToken;
      let stepPos = [...cur];

      // Fase 1: Base (A), Giro (E) y Pinza (F) primero (menor par)
      if (moving[0] || moving[4] || moving[5]) {
        stepPos[0] = target[0];
        stepPos[4] = target[4];
        stepPos[5] = target[5];
        const est1 = setAllAngles(stepPos, speed);
        await waitForArrival(est1);
        if (token !== state.seqToken) return;
      }

      // Fase 2: Hombro (B) solo y suave (es el eje que carga todo el peso del brazo)
      stepPos[1] = target[1];
      const est2 = setAllAngles(stepPos, Math.max(speed, 26));
      await waitForArrival(est2);
      if (token !== state.seqToken) return;

      // Fase 3: Codo (C) y Muñeca (D) hasta la postura final
      const est3 = setAllAngles(target, speed);
      await waitForArrival(est3);
      return;
    }
  }

  const est = setAllAngles(target, speed);
  await waitForArrival(est);
}

async function applyCartesianTarget(useSmooth = el.smoothPathCheck.checked) {
  el.ikErrorMsg.textContent = '';
  const target = state.cartesian;
  if (!useSmooth) {
    const ik = ArmMath.inverseKinematics(target.x, target.y, target.z, target.pitch, state.angles, 10);
    if (ik.ok && ik.pitchAdjusted) el.ikErrorMsg.textContent = `Inclinación ajustada a ${ik.pitch}° para poder alcanzar el punto.`;
    if (!ik.ok) {
      el.ikErrorMsg.textContent = ik.reason;
      return;
    }
    setAllAngles(ik.angles);
    return;
  }

  const fkNow = ArmMath.forwardKinematics(state.angles);
  const plan = ArmMath.planCartesianPath(
    { x: fkNow.x, y: fkNow.y, z: fkNow.z, pitch: fkNow.pitch },
    target,
    6,
    state.angles
  );
  if (!plan.ok) {
    el.ikErrorMsg.textContent = plan.reason;
    return;
  }
  // Cada tramo se envía al 80% de su duración: el firmware cambia de objetivo sin detenerse,
  // así la pinza recorre la recta de forma continua.
  const token = ++state.seqToken;
  for (const wp of plan.waypoints) {
    if (token !== state.seqToken) return;
    const est = setAllAngles(wp);
    await new Promise(r => setTimeout(r, Math.max(60, est * 0.8)));
  }
}

function setSpeed(ms) {
  state.speed = Math.max(3, Math.min(50, ms));
  el.speedSlider.value = state.speed;
  el.speedLabel.textContent = `${state.speed} ms/°`;
  sendCommand(`SPD,${state.speed}`);
}

function cancelAutomation() {
  stopSequence();
  state.visualServoActive = false;
  el.btnVisualServo.textContent = 'Seguir pieza';
}

function goHome() {
  cancelAutomation();
  setAllAngles(AXES.map(a => a.home));
}

// Pliega el brazo en la pose de montaje (B, C y D a 0°) para guardarlo o apagarlo.
function parkArm() {
  cancelAutomation();
  const p = state.angles.map((v, i) => (i >= 1 && i <= 3 ? ASSEMBLY_POSE[i] : v));
  setAllAngles(p, Math.max(state.speed, 20));
  log('Plegando el brazo en la pose de montaje. Espera a que termine antes de cortar la alimentación.', 'info');
}

function emergencyStop() {
  cancelAutomation();
  sendCommand('STOP');
  state.motion.stop();
  state.angles = [...state.motion.state.pos].map(v => Math.round(v * 10) / 10);
  AXES.forEach((_, i) => updateAxisUI(i));
  state.doneWaiters = [];
  log('PARADA DE EMERGENCIA ACTIVADA', 'err');
}

// Secuencias
function saveStepsToStorage() { localStorage.setItem('robotarm_pro_steps', JSON.stringify(state.steps)); }
function loadStepsFromStorage() {
  try { const raw = localStorage.getItem('robotarm_pro_steps'); if (raw) state.steps = JSON.parse(raw); } catch (_) { state.steps = []; }
}

function renderSteps() {
  el.stepsList.innerHTML = '';
  el.seqStatusText.textContent = state.seqRunning
    ? `Ejecutando paso ${state.seqIndex + 1} de ${state.steps.length}${state.seqPaused ? ' (Pausa)' : ''}`
    : `${state.steps.length} paso(s) en la rutina`;
  el.seqProgressBar.style.width = (state.steps.length > 0 && state.seqIndex >= 0)
    ? `${Math.round(((state.seqIndex + 1) / state.steps.length) * 100)}%` : '0%';

  state.steps.forEach((step, idx) => {
    const item = document.createElement('div');
    item.className = 'step-item' + (idx === state.seqIndex ? ' active' : '');
    item.innerHTML = `
      <div class="step-item-top"><strong>${idx + 1}. ${step.name}</strong><span>${step.speed} ms/°, pausa ${step.delay} ms</span></div>
      <div class="step-item-angles">[${step.angles.map(v => Math.round(v) + '°').join(' ')}]</div>
      <div class="step-item-actions">
        <button class="btn-mini" data-act="test">Probar</button>
        <button class="btn-mini" data-act="update">Actualizar</button>
        <button class="btn-mini" data-act="up">↑</button>
        <button class="btn-mini" data-act="down">↓</button>
        <button class="btn-mini btn-mini-danger" data-act="del">Eliminar</button>
      </div>
    `;
    item.querySelector('[data-act="test"]').onclick = () => setAllAngles(step.angles, step.speed);
    item.querySelector('[data-act="update"]').onclick = () => {
      step.angles = [...state.angles]; step.speed = state.speed; saveStepsToStorage(); renderSteps();
    };
    item.querySelector('[data-act="up"]').onclick = () => {
      if (idx > 0) { [state.steps[idx - 1], state.steps[idx]] = [state.steps[idx], state.steps[idx - 1]]; saveStepsToStorage(); renderSteps(); }
    };
    item.querySelector('[data-act="down"]').onclick = () => {
      if (idx < state.steps.length - 1) { [state.steps[idx + 1], state.steps[idx]] = [state.steps[idx], state.steps[idx + 1]]; saveStepsToStorage(); renderSteps(); }
    };
    item.querySelector('[data-act="del"]').onclick = () => { state.steps.splice(idx, 1); saveStepsToStorage(); renderSteps(); };
    el.stepsList.appendChild(item);
  });
}

function addCurrentStep() {
  const name = el.stepNameInput.value.trim() || `Paso ${state.steps.length + 1}`;
  const delay = Math.max(0, parseInt(el.stepDelayInput.value, 10) || 400);
  state.steps.push({ name, angles: [...state.angles], speed: state.speed, delay });
  el.stepNameInput.value = '';
  saveStepsToStorage(); renderSteps();
}

function runSequence() {
  if (state.steps.length === 0) return alert('Agrega pasos o genera una rutina primero.');
  if (!state.connected && !state.simMode) { state.simMode = true; updateConnectionUI(); }
  if (state.seqRunning && !state.seqPaused) return;
  state.seqRunning = true; state.seqPaused = false;
  if (state.seqIndex < 0 || state.seqIndex >= state.steps.length) state.seqIndex = 0;
  updateSeqButtons();
  sequenceLoop(++state.seqToken);
}

// Bucle de la rutina: mueve, espera la llegada real (DONE) y luego la pausa del paso.
async function sequenceLoop(token) {
  const alive = () => token === state.seqToken && state.seqRunning && !state.seqPaused;
  while (alive()) {
    if (state.seqIndex >= state.steps.length) {
      if (el.loopCheckbox.checked) state.seqIndex = 0;
      else { stopSequence(); log('Rutina completada.', 'rx'); return; }
    }
    const step = state.steps[state.seqIndex];
    renderSteps();
    await moveAndWait(step.angles, step.speed || state.speed);
    if (!alive()) return;
    await new Promise(r => { state.seqTimer = setTimeout(r, step.delay || 0); });
    if (!alive()) return;
    state.seqIndex++;
  }
}

function pauseSequence() {
  if (!state.seqRunning) return;
  state.seqPaused = !state.seqPaused;
  clearTimeout(state.seqTimer);
  state.seqToken++;
  updateSeqButtons(); renderSteps();
  if (!state.seqPaused) sequenceLoop(++state.seqToken);
}

function stopSequence() {
  state.seqRunning = false; state.seqPaused = false; state.seqIndex = -1;
  state.seqToken++;
  clearTimeout(state.seqTimer);
  updateSeqButtons(); renderSteps();
}

function updateSeqButtons() {
  el.btnRunSeq.disabled = state.seqRunning && !state.seqPaused;
  el.btnPauseSeq.disabled = !state.seqRunning;
  el.btnPauseSeq.textContent = state.seqPaused ? 'Reanudar' : 'Pausar';
  el.btnStopSeq.disabled = !state.seqRunning;
}

// Apilar / Desapilar
function handleGenerateStack(autoRun) {
  try {
    const cfg = {
      mode: document.getElementById('stkMode').value,
      count: parseInt(document.getElementById('stkCount').value, 10),
      srcX: parseFloat(document.getElementById('stkSrcX').value),
      srcY: parseFloat(document.getElementById('stkSrcY').value),
      dstX: parseFloat(document.getElementById('stkDstX').value),
      dstY: parseFloat(document.getElementById('stkDstY').value),
      zBase: parseFloat(document.getElementById('stkZBase').value),
      objHeight: parseFloat(document.getElementById('stkObjH').value),
      zSafe: parseFloat(document.getElementById('stkZSafe').value),
      pitch: parseFloat(document.getElementById('stkPitch').value),
      gripOpen: parseFloat(document.getElementById('stkGripOpen').value),
      gripClose: parseFloat(document.getElementById('stkGripClose').value),
      speed: state.speed
    };
    const steps = ArmMath.generateStackRoutine(cfg);
    state.steps = steps;
    saveStepsToStorage();
    renderSteps();
    switchRightTab('tab-seq');
    log(`Rutina de ${cfg.mode === 'stack' ? 'Apilado' : 'Desapilado'} generada (${steps.length} pasos).`, 'rx');
    if (autoRun) runSequence();
  } catch (err) {
    alert(err.message);
    log(err.message, 'err');
  }
}

// La cámara y la visión están en vision.js.

// Gemelo Digital Dual (Perfil R-Z + Planta X-Y)
// Colores tomados del propio kit: placas de aluminio, servos rojos, placa Nano azul.
const INK = { paper: '#FFFFFF', gridMinor: '#EEF1F4', gridMajor: '#DCE2E8', graphite: '#2A2F35', muted: '#626B74',
  alu: '#C3C9CF', aluEdge: '#7B848D', servo: '#B0141F', brass: '#C9A24A', blue: '#1D5AA6', rule: '#C5CBD1' };
const UI_FONT = 'Bahnschrift, "DIN Alternate", "Arial Narrow", sans-serif';

// Reloj del gemelo digital: avanza con el tiempo real (no con los repintados de pantalla), así la
// simulación lleva el mismo ritmo que el brazo aunque la ventana esté en segundo plano.
let lastMotionTick = performance.now();
setInterval(() => {
  const now = performance.now();
  let dt = Math.min(0.5, (now - lastMotionTick) / 1000);
  lastMotionTick = now;
  // Con telemetría USB reciente se usa la postura real; si no, el simulador del firmware.
  if (!(state.telemetry && state.connected && now - state.lastTelemetry < 300)) {
    while (dt > 1e-4) { const h = Math.min(0.02, dt); state.motion.tick(h); dt -= h; }
  }
  state.visualAngles = [...state.motion.state.pos];
}, 20);

function drawArmLoop() {

  // Dibujo nítido: el lienzo se ajusta al ancho real y a la densidad de píxeles de la pantalla.
  const canvas = el.armCanvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || 560, h = Math.round(w * 0.72);
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = INK.paper; ctx.fillRect(0, 0, w, h);

  const fk = ArmMath.forwardKinematics(state.visualAngles);
  const fkTarget = ArmMath.forwardKinematics(state.angles);
  const g = ArmMath.dims;

  // ---- Vista lateral, sobre papel milimetrado (cuadro fino = 10 mm, grueso = 50 mm)
  const sideW = Math.round(w * 0.64);
  const scale = Math.min((h - 46) / (g.L0 + g.L1 + g.L2 + g.L3), (sideW - 24) / (2 * (g.L1 + g.L2 + g.L3)));
  const ox = sideW / 2, oy = h - 24;
  for (let mm = -400; mm <= 600; mm += 10) {
    const major = mm % 50 === 0;
    ctx.strokeStyle = major ? INK.gridMajor : INK.gridMinor; ctx.lineWidth = 1;
    const x = Math.round(ox + mm * scale) + 0.5, y = Math.round(oy - mm * scale) + 0.5;
    if (x > 0 && x < sideW) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, oy); ctx.stroke(); }
    if (y > 0 && y <= oy) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(sideW, y); ctx.stroke(); }
  }
  // Mesa con rayado de "suelo" de plano técnico
  ctx.strokeStyle = INK.graphite; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(8, oy); ctx.lineTo(sideW - 8, oy); ctx.stroke();
  ctx.lineWidth = 1; ctx.strokeStyle = INK.muted;
  for (let x = 12; x < sideW - 8; x += 9) { ctx.beginPath(); ctx.moveTo(x, oy + 1); ctx.lineTo(x - 6, oy + 8); ctx.stroke(); }
  // Columna de la base
  const baseW = 46;
  ctx.fillStyle = INK.alu; ctx.strokeStyle = INK.aluEdge;
  ctx.fillRect(ox - baseW / 2, oy - g.L0 * scale, baseW, g.L0 * scale);
  ctx.strokeRect(ox - baseW / 2 + 0.5, oy - g.L0 * scale + 0.5, baseW - 1, g.L0 * scale - 1);

  const toPx = j => ({ x: ox + j.r * scale, y: oy - j.z * scale });
  // Postura objetivo (a dónde va el brazo): línea azul discontinua
  const tPts = fkTarget.joints.slice(1).map(toPx);
  ctx.strokeStyle = INK.blue; ctx.globalAlpha = 0.6; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
  ctx.beginPath(); tPts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.stroke();
  ctx.setLineDash([]); ctx.globalAlpha = 1;

  // Eslabones de aluminio
  const pts = fk.joints.map(toPx);
  const widths = [0, 13, 11, 7];
  for (let i = 1; i < pts.length - 1; i++) {
    ctx.lineCap = 'round';
    ctx.strokeStyle = INK.aluEdge; ctx.lineWidth = widths[i] + 2;
    ctx.beginPath(); ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[i + 1].x, pts[i + 1].y); ctx.stroke();
    ctx.strokeStyle = INK.alu; ctx.lineWidth = widths[i];
    ctx.beginPath(); ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[i + 1].x, pts[i + 1].y); ctx.stroke();
    // Cota del eslabón
    const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.fillStyle = INK.muted; ctx.font = `11px ${UI_FONT}`; ctx.textAlign = 'left';
    ctx.fillText(`L${i} ${[g.L1, g.L2, g.L3][i - 1]}`, mx + 9, my - 6);
  }
  // Servos rojos con eje de latón en hombro (B), codo (C) y muñeca (D)
  ['B', 'C', 'D'].forEach((label, k) => {
    const p = pts[k + 1];
    ctx.fillStyle = INK.servo; ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = INK.brass; ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = INK.graphite; ctx.font = `600 12px ${UI_FONT}`; ctx.textAlign = 'right';
    ctx.fillText(label, p.x - 11, p.y - 9);
  });
  // Punta de la pinza
  const tip = pts[pts.length - 1];
  ctx.strokeStyle = INK.graphite; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(tip.x, tip.y, 4, 0, Math.PI * 2); ctx.stroke();

  ctx.fillStyle = INK.graphite; ctx.font = `600 12px ${UI_FONT}`; ctx.textAlign = 'left';
  ctx.fillText('Lateral', 10, 18);
  ctx.fillStyle = INK.muted; ctx.font = `11px ${UI_FONT}`;
  ctx.fillText('cuadro 10 mm', 10, 32);

  // ---- Vista en planta
  ctx.strokeStyle = INK.rule; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(sideW + 0.5, 0); ctx.lineTo(sideW + 0.5, h); ctx.stroke();
  const topCx = sideW + (w - sideW) / 2, topCy = h / 2 + 20;
  const reachMax = g.L1 + g.L2 + g.L3;
  const topScale = Math.min((w - sideW - 30) / 2, h / 2 - 10) / reachMax;
  ctx.setLineDash([3, 4]); ctx.strokeStyle = INK.rule;
  [reachMax, reachMax / 2].forEach(r => { ctx.beginPath(); ctx.arc(topCx, topCy, r * topScale, 0, Math.PI * 2); ctx.stroke(); });
  ctx.setLineDash([]);
  ctx.strokeStyle = INK.gridMajor; ctx.beginPath();
  ctx.moveTo(sideW + 12, topCy + 0.5); ctx.lineTo(w - 12, topCy + 0.5);
  ctx.moveTo(topCx + 0.5, 40); ctx.lineTo(topCx + 0.5, h - 8); ctx.stroke();
  ctx.fillStyle = INK.muted; ctx.font = `11px ${UI_FONT}`; ctx.textAlign = 'center';
  ctx.fillText('frente', topCx, 34);

  const px = topCx + fk.x * topScale, py = topCy - fk.y * topScale;
  ctx.lineCap = 'round';
  ctx.strokeStyle = INK.aluEdge; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(topCx, topCy); ctx.lineTo(px, py); ctx.stroke();
  ctx.strokeStyle = INK.alu; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(topCx, topCy); ctx.lineTo(px, py); ctx.stroke();
  ctx.fillStyle = INK.servo; ctx.beginPath(); ctx.arc(topCx, topCy, 8, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = INK.brass; ctx.beginPath(); ctx.arc(topCx, topCy, 3, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = INK.graphite; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.stroke();

  // Piezas que ve la cámara, en su posición real sobre la mesa
  if (typeof vis !== 'undefined') {
    vis.objects.forEach(o => {
      if (!o.world) return;
      const bx = topCx + o.world.x * topScale, by = topCy - o.world.y * topScale;
      ctx.fillStyle = `rgb(${o.rgb.join(',')})`; ctx.fillRect(bx - 5, by - 5, 10, 10);
      const sel = o.targetId === vis.targetId && lastSelected && o.id === lastSelected.id;
      ctx.strokeStyle = INK.graphite; ctx.lineWidth = sel ? 2 : 1; ctx.strokeRect(bx - 5.5, by - 5.5, 11, 11);
    });
  }
  ctx.fillStyle = INK.graphite; ctx.font = `600 12px ${UI_FONT}`; ctx.textAlign = 'left';
  ctx.fillText('Planta', sideW + 10, 18);

  requestAnimationFrame(drawArmLoop);
}

// Eventos Generales
el.btnConnect.addEventListener('click', () => state.connected ? disconnectSerial() : connectSerial());
el.btnSimMode.addEventListener('click', toggleSimMode);
el.btnHome.addEventListener('click', goHome);
el.btnStop.addEventListener('click', emergencyStop);
el.btnPark.addEventListener('click', parkArm);

// Límites por eje (sincronizados con la EEPROM del firmware)
function applyLimits() {
  ArmMath.setLimits(AXES.map(a => [a.min, a.max]));
  AXES.forEach(a => {
    const s = document.getElementById(`axisSlider-${a.id}`);
    if (s) { s.min = a.min; s.max = a.max; }
    const lo = document.getElementById(`limMin-${a.id}`), hi = document.getElementById(`limMax-${a.id}`);
    if (lo) lo.value = a.min;
    if (hi) hi.value = a.max;
  });
}

function buildLimitsUI() {
  el.limList.innerHTML = '';
  AXES.forEach(a => {
    const row = document.createElement('div');
    row.className = 'lim-row';
    row.innerHTML = `
      <span><span class="axis-code">${a.code}</span><span class="axis-name">${a.name}</span></span>
      <label>mín <input type="number" id="limMin-${a.id}" min="0" max="180" value="${a.min}" /></label>
      <label>máx <input type="number" id="limMax-${a.id}" min="0" max="180" value="${a.max}" /></label>
      <button class="btn-mini" id="limSave-${a.id}">Aplicar</button>`;
    el.limList.appendChild(row);
    row.querySelector(`#limSave-${a.id}`).addEventListener('click', () => {
      const lo = Math.round(Number(document.getElementById(`limMin-${a.id}`).value));
      const hi = Math.round(Number(document.getElementById(`limMax-${a.id}`).value));
      if (!(lo >= 0 && hi <= 180 && lo < hi)) return alert('Rango inválido: 0 ≤ mín < máx ≤ 180.');
      a.min = lo; a.max = hi;
      applyLimits();
      sendCommand(`LIM,${a.id},${lo},${hi}`);
      log(`Límites del eje ${a.code}: ${lo}°–${hi}°`, 'rx');
    });
  });
}

// Geometría del brazo (medidas reales y sentido de giro de cada articulación)
function buildGeometryUI() {
  const g = ArmMath.dims;
  const lengths = [
    ['L0', 'Mesa → eje del hombro (B)'],
    ['L1', 'Eje B → eje C (brazo grande)'],
    ['L2', 'Eje C → eje D (soporte de C y D)'],
    ['L3', 'Eje D → punta de la pinza']
  ];
  el.geoForm.innerHTML = `
    <div class="form-grid-2">
      ${lengths.map(([k, label]) => `<label>${label} (mm)<input type="number" data-geo="${k}" value="${g[k]}" min="10" max="400" /></label>`).join('')}
      ${['B', 'C', 'D'].map(j => `
        <label>Servo ${j}: ángulo en la pose de montaje<input type="number" data-zero="${j}" value="${g.zero[j]}" min="0" max="180" /></label>
        <label>Servo ${j}: al subir el ángulo…
          <select data-sign="${j}">
            <option value="1" ${g.sign[j] === 1 ? 'selected' : ''}>se despliega (normal)</option>
            <option value="-1" ${g.sign[j] === -1 ? 'selected' : ''}>se pliega (invertido)</option>
          </select>
        </label>`).join('')}
    </div>
    <div class="cal-actions-top">
      <button class="btn btn-primary" id="btnGeoSave">Guardar geometría</button>
      <button class="btn btn-secondary" id="btnGeoReset">Valores del kit</button>
      <button class="btn btn-secondary" id="btnGeoTestVertical">Probar: brazo vertical</button>
    </div>`;
  el.geoForm.querySelector('#btnGeoSave').addEventListener('click', () => {
    const ng = { zero: {}, sign: {} };
    el.geoForm.querySelectorAll('[data-geo]').forEach(i => { ng[i.dataset.geo] = Number(i.value); });
    el.geoForm.querySelectorAll('[data-zero]').forEach(i => { ng.zero[i.dataset.zero] = Number(i.value); });
    el.geoForm.querySelectorAll('[data-sign]').forEach(i => { ng.sign[i.dataset.sign] = Number(i.value); });
    ArmMath.setGeometry(ng);
    updateFKDisplay();
    log('Geometría guardada. El gemelo digital y la cinemática inversa usan las nuevas medidas.', 'rx');
  });
  el.geoForm.querySelector('#btnGeoReset').addEventListener('click', () => { ArmMath.resetGeometry(); buildGeometryUI(); updateFKDisplay(); });
  // Con la geometría correcta, este comando deja el brazo real recto hacia arriba.
  el.geoForm.querySelector('#btnGeoTestVertical').addEventListener('click', () => {
    const zero = ArmMath.dims.zero, sign = ArmMath.dims.sign;
    const B = zero.B + 90 / sign.B, C = zero.C + 90 / sign.C, D = zero.D + 90 / sign.D;
    setAllAngles([state.angles[0], B, C, D, state.angles[4], state.angles[5]]);
    log(`Prueba de geometría: B=${B}°, C=${C}°, D=${D}°. El brazo real debe quedar recto y vertical.`, 'info');
  });
}
el.btnClearLog.addEventListener('click', () => { el.consoleLog.innerHTML = ''; });
el.speedSlider.addEventListener('input', e => { el.speedLabel.textContent = `${e.target.value} ms/°`; });
el.speedSlider.addEventListener('change', e => setSpeed(parseInt(e.target.value, 10)));
el.btnApplyIK.addEventListener('click', () => applyCartesianTarget());

el.btnAutoCenterCal.addEventListener('click', () => {
  setAllAngles([90, 90, 90, 90, 90, 90], 15);
  log('Todos los ejes movidos a 90° para calibración visual de escuadra.');
});
el.btnResetCal.addEventListener('click', () => {
  state.offsets = [0, 0, 0, 0, 0, 0];
  localStorage.setItem('robotarm_offsets', JSON.stringify(state.offsets));
  AXES.forEach(a => {
    document.getElementById(`calSlider-${a.id}`).value = 0;
    document.getElementById(`calVal-${a.id}`).textContent = '0.00°';
    sendCommand(`CAL,${a.id},0`);
  });
  log('Offsets reseteados a 0°.');
});

el.btnAddStep.addEventListener('click', addCurrentStep);
el.btnRunSeq.addEventListener('click', runSequence);
el.btnPauseSeq.addEventListener('click', pauseSequence);
el.btnStopSeq.addEventListener('click', stopSequence);
el.btnGenStack.addEventListener('click', () => handleGenerateStack(false));
el.btnRunStack.addEventListener('click', () => handleGenerateStack(true));

el.presetSelect.addEventListener('change', e => {
  if (e.target.value && PRESETS[e.target.value]) {
    state.steps = JSON.parse(JSON.stringify(PRESETS[e.target.value]));
    saveStepsToStorage(); renderSteps();
  }
  e.target.value = '';
});
el.btnClearSeq.addEventListener('click', () => { stopSequence(); state.steps = []; saveStepsToStorage(); renderSteps(); });
el.btnExportJson.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.steps, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'rutina_brazo.json'; a.click();
});
el.importJsonInput.addEventListener('change', e => {
  const file = e.target.files[0]; if (!file) return;
  const r = new FileReader();
  r.onload = ev => { try { const p = JSON.parse(ev.target.result); if (Array.isArray(p)) { state.steps = p; saveStepsToStorage(); renderSteps(); } } catch (_) { alert('JSON inválido.'); } };
  r.readAsText(file); e.target.value = '';
});

window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); emergencyStop(); return; }
  AXES.forEach(a => {
    if (k === a.keys[0]) setAxisAngle(a.id, state.angles[a.id] + 2);
    if (k === a.keys[1]) setAxisAngle(a.id, state.angles[a.id] - 2);
  });
});

// Init
setupTabs('leftTabs');
setupTabs('rightTabs');
try { const off = localStorage.getItem('robotarm_offsets'); if (off) state.offsets = JSON.parse(off); } catch (_) {}
state.motion = ArmMath.createMotionSim(state.angles);
buildAxesUI();
buildLimitsUI();
buildGeometryUI();
applyLimits();
loadStepsFromStorage();
renderSteps();
updateConnectionUI();
updateSeqButtons();
updateFKDisplay();
el.speedLabel.textContent = `${state.speed} ms/°`;
log('RobotArm Pro listo. Recomendado el firmware RobotArm24G6_v2.5 (mínimo v2.3) para esperar llegadas reales y sincronizar la postura.');
requestAnimationFrame(drawArmLoop);
