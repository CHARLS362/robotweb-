// ai.js: asistente con IA. La web es el cerebro: el modelo (Gemini u otro, vía servidor.py) propone
// herramientas; aquí se validan con las mismas protecciones del modo automático y se ejecutan.
// El Arduino solo recibe las órdenes finales (A, M, STOP...). La clave de API vive en el servidor.

const ai = {
  messages: [],       // conversación en formato neutro (ver ia_backend.py)
  busy: false,
  abort: false,
  speak: localStorage.getItem('robotarm_ai_speak') === '1',
  MAX_ROUNDS: 10
};

// ---------------------------------------------------------------- herramientas
const JOINTS = ['base', 'hombro', 'codo', 'muneca', 'giro_pinza', 'pinza'];
const num = (d, extra = {}) => ({ type: 'number', description: d, ...extra });

const AI_TOOLS = [
  { name: 'ver_estado', description: 'Lee el estado actual: conexión, servos, ángulos, posición de la pinza, piezas que ve la cámara (color, x, y en mm, si están al alcance) y si el brazo está ocupado. Úsala antes de actuar y para comprobar el resultado.',
    parameters: { type: 'object', properties: {} } },
  { name: 'mover_a', description: 'Lleva la punta de la pinza a un punto (x, y, z) en mm con la pinza vertical. Se rechaza si no es alcanzable o es inseguro.',
    parameters: { type: 'object', properties: { x: num('mm, derecha (+) / izquierda (-) de la base'), y: num('mm, hacia delante de la base'), z: num('mm sobre la mesa (mínimo 5)'), giro: num('grados del giro de la pinza (0-180), opcional') }, required: ['x', 'y', 'z'] } },
  { name: 'mover_articulaciones', description: 'Mueve una o varias articulaciones a ángulos concretos (grados). Las que no se indican no se mueven.',
    parameters: { type: 'object', properties: { base: num('0-180'), hombro: num('0-180'), codo: num('0-180'), muneca: num('0-180'), giro_pinza: num('0-180'), pinza: num('10-130'), velocidad: num('milisegundos por grado, 5 (rápido) a 40 (lento)') } } },
  { name: 'pinza', description: 'Abre o cierra la pinza, o la deja a una separación en mm.',
    parameters: { type: 'object', properties: { accion: { type: 'string', enum: ['abrir', 'cerrar', 'separacion'] }, mm: num('separación entre mordazas si accion=separacion') }, required: ['accion'] } },
  { name: 'coger_y_dejar', description: 'Coge una pieza que ve la cámara y la deja en (destino_x, destino_y). Elige la pieza por color o por su posición. nivel=0 la deja en la mesa; nivel=1 encima de una pieza, etc.',
    parameters: { type: 'object', properties: { color: { type: 'string', enum: ['rojo', 'verde', 'azul', 'amarillo', 'muestra'] }, desde_x: num('mm, posición aproximada de la pieza'), desde_y: num('mm'), destino_x: num('mm'), destino_y: num('mm'), nivel: num('0 = mesa, 1 = sobre una pieza, ...') }, required: ['destino_x', 'destino_y'] } },
  { name: 'apilar', description: 'Apila en una torre en (x, y) todas las piezas visibles (o solo las de los colores indicados). Tarda unos segundos por pieza.',
    parameters: { type: 'object', properties: { x: num('mm'), y: num('mm'), colores: { type: 'array', items: { type: 'string', enum: ['rojo', 'verde', 'azul', 'amarillo', 'muestra'] } } }, required: ['x', 'y'] } },
  { name: 'desapilar', description: 'Desarma la torre que está en (torre_x, torre_y) de arriba abajo y deja las piezas separadas junto a (destino_x, destino_y). La cámara solo ve la pieza de arriba: indica cuántas tiene.',
    parameters: { type: 'object', properties: { torre_x: num('mm'), torre_y: num('mm'), piezas: num('cuántas piezas tiene la torre'), destino_x: num('mm'), destino_y: num('mm') }, required: ['torre_x', 'torre_y', 'piezas', 'destino_x', 'destino_y'] } },
  { name: 'clasificar_por_color', description: 'Lleva cada pieza a la zona de su color (zonas configuradas en Modo avanzado).',
    parameters: { type: 'object', properties: {} } },
  { name: 'postura', description: 'Posturas fijas: "recto" (vertical, B=C=D=90°), "plegado" (pose de montaje, para apagar) u "observar" (sin tapar la cámara).',
    parameters: { type: 'object', properties: { nombre: { type: 'string', enum: ['recto', 'plegado', 'observar'] } }, required: ['nombre'] } },
  { name: 'velocidad', description: 'Cambia la velocidad general (ms por grado: 5 rápido, 15 normal, 40 lento).',
    parameters: { type: 'object', properties: { ms_por_grado: num('5 a 40') }, required: ['ms_por_grado'] } },
  { name: 'mirar_camara', description: 'Manda la imagen actual de la cámara a la IA para entender el entorno: objetos que no son piezas de color, obstáculos cerca del brazo, si algo tapa la zona de trabajo, cómo están colocadas las piezas, si el brazo aparece en la imagen. Úsala cuando pregunten qué ves o antes de una tarea si dudas del entorno.',
    parameters: { type: 'object', properties: { pregunta: { type: 'string', description: 'Qué quieres saber de la imagen' } } } },
  { name: 'parar', description: 'Parada inmediata del brazo.', parameters: { type: 'object', properties: {} } },
  { name: 'soltar_servos', description: 'Deja los servos sin fuerza (el brazo se puede mover a mano). Úsalo solo si lo piden.', parameters: { type: 'object', properties: {} } }
];

const r1 = v => Math.round(v * 10) / 10;

function armReady() {
  if (state.simMode && !state.connected) return null;
  if (!state.connected) return 'el brazo no está conectado';
  if (state.armed === false) return 'los servos están dormidos: hay que confirmar su postura en el paso "Brazo"';
  return null;
}

function aiState() {
  const fk = ArmMath.forwardKinematics(state.angles);
  const band = reachBand();
  const objH = numVal('stkObjH', 22);
  const pieces = vis.objects.filter(o => o.world).map(o => ({
    color: o.targetId, x: r1(o.world.x), y: r1(o.world.y),
    ancho_mm: o.shape && o.shape.widthMm ? r1(o.shape.widthMm) : null,
    largo_mm: o.shape && o.shape.lengthMm ? r1(o.shape.lengthMm) : null,
    alcanzable: canReach(o.world.x, o.world.y, objH)
  })).filter(p => Math.hypot(p.x, p.y) > 90);
  // Sin mesa ubicada la cámara ve las piezas pero no sabe dónde están en milímetros:
  // se informan igualmente para que la IA explique qué falta en vez de decir que no ve nada.
  const unlocated = state.homography ? [] : vis.objects.map(o => ({ color: o.targetId, en_imagen: `${Math.round(o.u / vis.w * 100)}% desde la izquierda, ${Math.round(o.v / vis.h * 100)}% desde arriba` }));
  const pasos = [];
  if (armReady()) pasos.push(`Brazo: ${armReady()}. El operador debe conectarlo y confirmar su postura en el paso 1 "Brazo".`);
  if (cameraState(performance.now())[0] !== 'live') pasos.push('Cámara: sin imagen. Abrir DroidCam en el celular.');
  if (!state.homography) pasos.push('Mesa sin ubicar: la cámara ve piezas pero no sabe su posición en mm. El operador debe pulsar "Ubicar el brazo" en el paso 3 (necesita el brazo conectado).');
  return {
    listo_para_mover: pasos.length === 0,
    falta: pasos,
    piezas_vistas_sin_ubicar: unlocated,
    conexion: state.connected ? (state.linkKind || 'cable') : state.simMode ? 'simulación' : 'desconectado',
    servos: state.simMode && !state.connected ? 'simulados' : state.armed ? 'activos' : state.armed === false ? 'dormidos' : 'desconocido',
    ocupado: auto.running,
    angulos: Object.fromEntries(JOINTS.map((j, i) => [j, state.angles[i]])),
    pinza_punta_mm: { x: fk.x, y: fk.y, z: fk.z },
    pinza_abierta_mm: r1(gripWidthAt(state.angles[5])),
    velocidad_ms_por_grado: state.speed,
    camara: cameraState(performance.now())[0] === 'live' ? 'en vivo' : 'sin imagen',
    mesa_ubicada: !!state.homography,
    alcance_radio_mm: band ? [band.min, band.max] : null,
    alto_piezas_mm: objH,
    piezas: pieces,
    ultima_torre: op.lastTower || null
  };
}

// Ejecuta una acción con el mismo control que el modo automático: STOP la corta en seco.
async function aiRun(fn) {
  const why = armReady();
  if (why) throw new Error(why);
  if (auto.running) throw new Error('el brazo está ocupado con otra tarea');
  auto.running = true;
  const token = ++auto.token;
  updateAutoButtons();
  try { return await fn(token); }
  finally {
    if (token === auto.token) { auto.running = false; auto.plan = null; protect.carrying = false; updateAutoButtons(); }
  }
}

const waitAutoDone = async () => { while (auto.running) await sleep(300); };

async function aiPickPlace(token, a) {
  const objH = numVal('stkObjH', 22), zSafe = numVal('stkZSafe', 80);
  const slow = Math.min(50, Math.round(state.speed * 1.6));
  const dest = { x: Number(a.destino_x), y: Number(a.destino_y) };
  const level = Math.max(0, Math.round(Number(a.nivel) || 0));
  await autoObserve(token);
  const scene = await scanTable();
  let cands = scene.filter(o => Math.hypot(o.x - dest.x, o.y - dest.y) > 15);
  if (a.color) cands = cands.filter(o => o.targetId === a.color);
  if (Number.isFinite(Number(a.desde_x)) && Number.isFinite(Number(a.desde_y))) {
    const p = { x: Number(a.desde_x), y: Number(a.desde_y) };
    cands = cands.filter(o => Math.hypot(o.x - p.x, o.y - p.y) < 35).sort((o1, o2) => Math.hypot(o1.x - p.x, o1.y - p.y) - Math.hypot(o2.x - p.x, o2.y - p.y));
  } else {
    cands.sort((o1, o2) => Math.hypot(o1.x, o1.y - 150) - Math.hypot(o2.x, o2.y - 150));
  }
  const piece = cands[0];
  if (!piece) throw new Error(`no veo ninguna pieza${a.color ? ' ' + a.color : ''}${a.desde_x !== undefined ? ' en ese sitio' : ''}`);
  const occupied = scene.some(o => o !== piece && Math.hypot(o.x - dest.x, o.y - dest.y) < 18);
  if (level === 0 && occupied) throw new Error('el destino ya tiene una pieza; usa nivel 1 para dejarla encima o elige otro sitio');
  if (level > 0 && !occupied) throw new Error(`no hay ninguna pieza en el destino sobre la que apilar`);
  const zPlace = level * objH + zGraspFor(objH) + 2;
  if (!canReach(dest.x, dest.y, objH) || !safeColumn(dest.x, dest.y, zPlace, protect.cfg.payloadG)) throw new Error('el destino está fuera del alcance seguro del brazo');
  const m = await measureObject(piece.targetId, 12, 5000, piece);
  const grasp = planGrasp(m, scene);
  if (!grasp.ok) throw new Error(`no puedo agarrar esa pieza: ${grasp.reason}`);
  auto.plan = { ...grasp, slot: { ...dest, z: zPlace } };
  setPhase('approach', 'Asistente');
  await autoMoveTo(token, grasp.x, grasp.y, zSafe, grasp.roll, grasp.openDeg);
  await autoMoveTo(token, grasp.x, grasp.y, zGraspFor(objH) + 20, grasp.roll, grasp.openDeg);
  await autoMoveTo(token, grasp.x, grasp.y, zGraspFor(objH), grasp.roll, grasp.openDeg, slow);
  await autoGrip(token, grasp.holdDeg);
  protect.carrying = true;
  await autoMoveTo(token, grasp.x, grasp.y, zSafe, grasp.roll, grasp.holdDeg);
  await autoMoveTo(token, dest.x, dest.y, zSafe, grasp.roll, grasp.holdDeg);
  await autoMoveTo(token, dest.x, dest.y, zPlace + 20, grasp.roll, grasp.holdDeg);
  await autoMoveTo(token, dest.x, dest.y, zPlace, grasp.roll, grasp.holdDeg, slow);
  await autoGrip(token, grasp.openDeg, 250);
  protect.carrying = false;
  await autoMoveTo(token, dest.x, dest.y, zSafe, grasp.roll, grasp.openDeg);
  auto.plan = null;
  await autoObserve(token);
  const after = await scanTable(6);
  if (level === 0 && typeof learnFromPlacement === 'function') learnFromPlacement(piece.targetId, dest, after);
  const seen = after.filter(o => o.targetId === piece.targetId).sort((o1, o2) => Math.hypot(o1.x - dest.x, o1.y - dest.y) - Math.hypot(o2.x - dest.x, o2.y - dest.y))[0];
  const errMm = seen ? r1(Math.hypot(seen.x - dest.x, seen.y - dest.y)) : null;
  setPhase('done', 'Asistente');
  return { ok: true, pieza: piece.targetId, desde: { x: piece.x, y: piece.y }, dejada_en: dest, nivel: level,
    comprobacion: level > 0 ? 'en una torre la cámara solo ve la pieza de arriba' : seen && errMm < 15 ? `vista a ${errMm} mm del destino` : 'no la veo en el destino: revisa' };
}

async function runTool(name, a = {}) {
  const objH = numVal('stkObjH', 22);
  switch (name) {
    case 'ver_estado': return aiState();
    case 'mover_a': return aiRun(async token => {
      const z = Math.max(5, Number(a.z));
      const roll = Number.isFinite(Number(a.giro)) ? Number(a.giro) : state.angles[4];
      await autoMoveTo(token, Number(a.x), Number(a.y), z, roll, state.angles[5]);
      return { ok: true, punta: ArmMath.forwardKinematics(state.angles) };
    });
    case 'mover_articulaciones': return aiRun(async () => {
      const target = state.angles.map((v, i) => {
        const w = Number(a[JOINTS[i]]);
        return Number.isFinite(w) ? Math.max(AXES[i].min, Math.min(AXES[i].max, w)) : v;
      });
      const fk = ArmMath.forwardKinematics(target);
      if (fk.z < 5) throw new Error(`esa postura llevaría la pinza a z=${fk.z} mm, contra la mesa`);
      const speed = Number.isFinite(Number(a.velocidad)) ? Math.max(5, Math.min(40, Number(a.velocidad))) : state.speed;
      await moveAndWait(target, speed);
      return { ok: true, angulos: Object.fromEntries(JOINTS.map((j, i) => [j, state.angles[i]])), punta: ArmMath.forwardKinematics(state.angles) };
    });
    case 'pinza': return aiRun(async token => {
      const g = auto.cfg.grip;
      const mm = a.accion === 'abrir' ? g.maxMm : a.accion === 'cerrar' ? 0 : Math.max(0, Math.min(g.maxMm, Number(a.mm) || 0));
      await autoGrip(token, gripAngleFor(mm), 200);
      return { ok: true, separacion_mm: r1(gripWidthAt(state.angles[5])) };
    });
    case 'coger_y_dejar': return aiRun(token => aiPickPlace(token, a));
    case 'apilar': {
      const why = armReady(); if (why) throw new Error(why);
      if (auto.running) throw new Error('el brazo está ocupado');
      if (!canReach(a.x, a.y, objH)) throw new Error('ese punto está fuera del alcance');
      op.dest = { x: Math.round(a.x), y: Math.round(a.y) };
      startStack();
      if (Array.isArray(a.colores) && a.colores.length) {
        auto.cfg.colors = Object.fromEntries(['rojo', 'verde', 'azul', 'amarillo', 'muestra'].map(c => [c, a.colores.includes(c)]));
      }
      await waitAutoDone();
      return { ok: auto.phase !== 'error', apiladas: auto.stats.ok, detalle: autoEl.phaseDetail.textContent };
    }
    case 'desapilar': {
      const why = armReady(); if (why) throw new Error(why);
      op.tower = { x: Number(a.torre_x), y: Number(a.torre_y) };
      op.towerN = Math.max(1, Math.min(8, Math.round(Number(a.piezas) || 2)));
      op.dest = { x: Math.round(a.destino_x), y: Math.round(a.destino_y) };
      op.total = op.towerN;
      const token = beginTask('unstack');
      if (!token) throw new Error('el brazo está ocupado');
      await unstackLoop(token);
      return { ok: op.messageKind !== 'error', desapiladas: auto.stats.ok, detalle: op.message };
    }
    case 'clasificar_por_color': {
      const why = armReady(); if (why) throw new Error(why);
      if (auto.running) throw new Error('el brazo está ocupado');
      auto.cfg.mode = 'sort'; auto.cfg.continuous = false;
      startAuto();
      await waitAutoDone();
      return { ok: auto.phase !== 'error', movidas: auto.stats.ok, detalle: autoEl.phaseDetail.textContent };
    }
    case 'postura': return aiRun(async token => {
      if (a.nombre === 'observar') { await autoObserve(token); }
      else if (a.nombre === 'plegado') { await moveAndWait(state.angles.map((v, i) => (i >= 1 && i <= 3 ? ASSEMBLY_POSE[i] : v))); }
      else { await moveAndWait(AXES.map(x => x.home)); }
      return { ok: true, angulos: Object.fromEntries(JOINTS.map((j, i) => [j, state.angles[i]])) };
    });
    case 'velocidad': setSpeed(Math.max(5, Math.min(40, Math.round(Number(a.ms_por_grado) || 15)))); return { ok: true, ms_por_grado: state.speed };
    case 'mirar_camara': return lookWithCamera(a.pregunta);
    case 'parar': cancelAutomation(); sendCommand('STOP'); return { ok: true };
    case 'soltar_servos': cancelAutomation(); sendCommand('RELAX'); return { ok: true, nota: 'los servos quedan sin fuerza; habrá que confirmar la postura para volver a activarlos' };
    default: throw new Error(`herramienta desconocida: ${name}`);
  }
}

// ---------------------------------------------------------------- instrucciones para el modelo
function systemPrompt() {
  const band = reachBand();
  return `Eres el asistente que controla un brazo robótico de 6 servos (kit 24G6) desde una web.
La web es el cerebro: tú decides qué herramientas usar y la web las valida y las ejecuta; un Arduino Nano mueve los servos.
Hay una cámara (celular) colocada aparte, a cierta distancia del brazo, que ve la mesa desde arriba o en diagonal. La web detecta en ella piezas de colores (rojo, verde, azul, amarillo) y, si la mesa está ubicada, convierte su posición a milímetros. Con mirar_camara puedes ver la imagen tú mismo para entender lo demás (obstáculos, objetos sin color, el propio brazo).

Coordenadas en milímetros con origen en el centro de la base del brazo: x positivo a la derecha, y positivo hacia delante, z hacia arriba desde la mesa.
La pinza alcanza la mesa entre ${band ? band.min : '?'} y ${band ? band.max : '?'} mm de distancia a la base. Las piezas miden unos ${numVal('stkObjH', 22)} mm de alto y unos 20 mm de lado.

Reglas:
- Si ver_estado dice que falta algo (listo_para_mover = false), no intentes mover: di exactamente qué falta y en qué paso de la web se arregla. Si hay piezas_vistas_sin_ubicar, di que SÍ las ves pero que falta ubicar la mesa.
- Consulta ver_estado antes de actuar si no conoces la posición real de las piezas, y después para comprobar.
- Nunca inventes posiciones de piezas: usa las que da ver_estado.
- Prefiere las herramientas de alto nivel (coger_y_dejar, apilar, desapilar) a mover articulaciones a mano.
- Para "aquí", "a la izquierda", "delante", etc., elige puntos dentro del alcance, separados al menos 45 mm de otras piezas.
- Si una herramienta devuelve un error, explícalo con palabras sencillas y propone qué hacer; no repitas lo mismo a ciegas.
- Si la orden es peligrosa o ambigua (qué pieza, dónde), pregunta antes de mover.
- Si piden parar, usa parar de inmediato.
- Para describir el entorno usa mirar_camara; para posiciones exactas de piezas confía en ver_estado (mm medidos), no en tu estimación de la imagen.
- Responde en español, breve y claro (1 a 3 frases), diciendo lo que hiciste y el resultado.`;
}

// ---------------------------------------------------------------- bucle del agente
async function aiPost(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({ error: `El servidor respondió ${r.status}` }));
  if (!r.ok || j.error) throw new Error(j.error || `El servidor respondió ${r.status}`);
  return j;
}

async function aiAsk(text) {
  if (ai.busy || !text.trim()) return;
  ai.busy = true; ai.abort = false;
  ai.messages.push({ role: 'user', text: text.trim() });
  addBubble('user', text.trim());
  const thinking = addBubble('status', 'Pensando…');
  setAiBusy(true);
  try {
    for (let round = 0; round < ai.MAX_ROUNDS; round++) {
      if (ai.abort) throw new Error('detenido por el operador');
      const res = await aiPost('/api/ia/chat', { system: systemPrompt(), messages: ai.messages, tools: AI_TOOLS });
      ai.messages.push({ role: 'assistant', text: res.text, calls: res.calls, raw: res.raw });
      if (res.text) addBubble('ai', res.text, res.calls.length === 0);
      if (!res.calls.length) break;
      const results = [];
      for (const c of res.calls) {
        if (ai.abort) { results.push({ id: c.id, name: c.name, result: { ok: false, error: 'detenido por el operador' } }); continue; }
        thinking.textContent = TOOL_LABEL[c.name] ? `${TOOL_LABEL[c.name]}…` : `${c.name}…`;
        let result;
        try { result = await runTool(c.name, c.args || {}); }
        catch (err) { result = { ok: false, error: err instanceof AutoAbort ? 'detenido' : err.message }; }
        log(`Asistente: ${c.name}(${JSON.stringify(c.args || {})}) → ${result && result.ok === false ? result.error : 'ok'}`, result && result.ok === false ? 'err' : 'rx');
        results.push({ id: c.id, name: c.name, result });
      }
      ai.messages.push({ role: 'tool', results });
      thinking.textContent = 'Pensando…';
      if (round === ai.MAX_ROUNDS - 1) addBubble('status', 'Paré: demasiados pasos seguidos. Dame una orden más concreta.');
    }
  } catch (err) {
    addBubble('error', err.message);
    // Una conversación que quedó a medias con herramientas sin respuesta confunde al modelo: se cierra.
    const last = ai.messages[ai.messages.length - 1];
    if (last && last.role === 'assistant' && last.calls && last.calls.length) ai.messages.pop();
    if (last && last.role === 'user') ai.messages.pop();
  } finally {
    thinking.remove();
    ai.busy = false;
    setAiBusy(false);
    if (ai.messages.length > 60) ai.messages = ai.messages.slice(-40);
  }
}

const TOOL_LABEL = {
  ver_estado: 'Mirando la mesa', mirar_camara: 'Mirando la cámara', mover_a: 'Moviendo la pinza', mover_articulaciones: 'Moviendo articulaciones',
  pinza: 'Moviendo la pinza', coger_y_dejar: 'Cogiendo y dejando la pieza', apilar: 'Apilando', desapilar: 'Desapilando',
  clasificar_por_color: 'Clasificando por color', postura: 'Cambiando de postura', velocidad: 'Cambiando la velocidad',
  parar: 'Parando', soltar_servos: 'Soltando los servos'
};

// STOP (botón, Espacio o el panel) también corta la conversación en curso.
const aiBaseCancel = cancelAutomation;
cancelAutomation = function () { ai.abort = true; return aiBaseCancel.apply(this, arguments); };

// ---------------------------------------------------------------- interfaz
const aiEl = {
  log: document.getElementById('aiLog'),
  form: document.getElementById('aiForm'),
  input: document.getElementById('aiInput'),
  send: document.getElementById('aiSend'),
  mic: document.getElementById('aiMic'),
  speak: document.getElementById('aiSpeak'),
  cfgForm: document.getElementById('aiCfgForm'),
  provider: document.getElementById('aiProvider'),
  model: document.getElementById('aiModel'),
  modelList: document.getElementById('aiModelList'),
  baseUrl: document.getElementById('aiBaseUrl'),
  baseRow: document.getElementById('aiBaseRow'),
  key: document.getElementById('aiKey'),
  cfgStatus: document.getElementById('aiCfgStatus'),
  btnModels: document.getElementById('aiBtnModels'),
  btnClearKey: document.getElementById('aiBtnClearKey'),
  btnNew: document.getElementById('aiBtnNew')
};

function addBubble(kind, text, speakIt = false) {
  const div = document.createElement('div');
  div.className = `ai-msg ai-${kind}`;
  div.textContent = text;
  aiEl.log.appendChild(div);
  while (aiEl.log.children.length > 30) aiEl.log.firstChild.remove();
  aiEl.log.scrollTop = aiEl.log.scrollHeight;
  if (speakIt && ai.speak && 'speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'es-ES';
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  return div;
}

function setAiBusy(b) {
  aiEl.send.disabled = b;
  aiEl.input.disabled = b;
  if (!b) aiEl.input.focus();
}

aiEl.form.addEventListener('submit', e => {
  e.preventDefault();
  const t = aiEl.input.value;
  aiEl.input.value = '';
  aiAsk(t);
});
aiEl.btnNew.addEventListener('click', () => { ai.messages = []; aiEl.log.innerHTML = ''; addBubble('status', 'Conversación nueva.'); });
aiEl.speak.checked = ai.speak;
aiEl.speak.addEventListener('change', () => { ai.speak = aiEl.speak.checked; localStorage.setItem('robotarm_ai_speak', ai.speak ? '1' : '0'); });

// Voz: reconocimiento del navegador (Chrome/Edge). Se pulsa, se habla y se envía solo.
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SpeechRec) aiEl.mic.hidden = true;
else {
  let rec = null;
  aiEl.mic.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SpeechRec();
    rec.lang = 'es-ES'; rec.interimResults = true; rec.maxAlternatives = 1;
    aiEl.mic.classList.add('is-listening'); aiEl.mic.setAttribute('aria-pressed', 'true');
    let finalText = '';
    rec.onresult = ev => {
      let interim = '';
      for (const r of ev.results) { if (r.isFinal) finalText = r[0].transcript; else interim += r[0].transcript; }
      aiEl.input.value = finalText || interim;
    };
    rec.onerror = ev => { if (ev.error !== 'no-speech' && ev.error !== 'aborted') addBubble('error', `Micrófono: ${ev.error === 'not-allowed' ? 'permiso denegado' : ev.error}`); };
    rec.onend = () => {
      aiEl.mic.classList.remove('is-listening'); aiEl.mic.setAttribute('aria-pressed', 'false');
      rec = null;
      if (finalText.trim()) { aiEl.input.value = ''; aiAsk(finalText); }
    };
    rec.start();
  });
}

// Configuración del proveedor (la clave se guarda en el servidor, nunca en el navegador).
function showCfg(c) {
  aiEl.provider.value = c.provider;
  aiEl.model.value = c.model || '';
  aiEl.model.placeholder = c.provider === 'gemini' ? 'automático (el flash más nuevo)' : 'p. ej. gpt-4o-mini, llama3.1';
  aiEl.baseUrl.value = c.baseUrl || '';
  aiEl.baseRow.hidden = c.provider !== 'openai';
  aiEl.key.value = '';
  aiEl.key.placeholder = c.hasKey ? `guardada (${c.keyHint})` : 'pega aquí tu clave';
  aiEl.btnClearKey.hidden = !c.hasKey;
  aiEl.cfgStatus.textContent = c.hasKey || c.provider === 'openai' ? '' : 'Sin clave: el asistente no funcionará hasta que la pongas.';
  document.getElementById('aiConfig').open = !c.hasKey && c.provider === 'gemini';
}
async function loadCfg() {
  try { showCfg(await aiPost('/api/ia/config')); }
  catch (err) { aiEl.cfgStatus.textContent = `El servidor no responde: abre la web con INICIAR_WEB.bat (${err.message}).`; }
}
aiEl.provider.addEventListener('change', () => { aiEl.baseRow.hidden = aiEl.provider.value !== 'openai'; aiEl.model.value = ''; });
aiEl.cfgForm.addEventListener('submit', async e => {
  e.preventDefault();
  aiEl.cfgStatus.textContent = 'Guardando…';
  try {
    const c = await aiPost('/api/ia/config', { provider: aiEl.provider.value, model: aiEl.model.value.trim(), baseUrl: aiEl.baseUrl.value.trim(), apiKey: aiEl.key.value.trim() });
    showCfg(c);
    aiEl.cfgStatus.textContent = 'Guardado. Probando la clave…';
    const m = await aiPost('/api/ia/models');
    aiEl.modelList.innerHTML = m.models.map(x => `<option value="${x.replace(/"/g, '')}"></option>`).join('');
    aiEl.cfgStatus.textContent = `Funciona: ${m.models.length} modelos disponibles.`;
  } catch (err) { aiEl.cfgStatus.textContent = err.message; }
});
aiEl.btnModels.addEventListener('click', async () => {
  aiEl.cfgStatus.textContent = 'Consultando modelos…';
  try {
    const m = await aiPost('/api/ia/models');
    aiEl.modelList.innerHTML = m.models.map(x => `<option value="${x.replace(/"/g, '')}"></option>`).join('');
    aiEl.cfgStatus.textContent = `${m.models.length} modelos disponibles: escribe o elige uno en el campo Modelo.`;
  } catch (err) { aiEl.cfgStatus.textContent = err.message; }
});
aiEl.btnClearKey.addEventListener('click', async () => {
  try { showCfg(await aiPost('/api/ia/config', { clearKey: true })); aiEl.cfgStatus.textContent = 'Clave borrada de este PC.'; }
  catch (err) { aiEl.cfgStatus.textContent = err.message; }
});

addBubble('status', 'Dime qué hacer, por ejemplo: «¿cuántas piezas ves?», «apila las rojas y azules delante» o «desarma la torre y deja las piezas a la derecha».');
loadCfg();

// ---------------------------------------------------------------- la IA mira la cámara
// La cámara está separada del brazo: la detección por color y la homografía dan posiciones exactas
// de las piezas; la IA aporta lo que esos algoritmos no ven (obstáculos, objetos, contexto).
async function lookWithCamera(question) {
  if (typeof camLive === 'function' && !camLive()) return { ok: false, error: 'la cámara no está en vivo: abre DroidCam o usa la cámara simulada' };
  let image;
  try { image = vis.canvas.toDataURL('image/jpeg', 0.75); }
  catch (_) { return { ok: false, error: 'no se puede leer la imagen de la cámara (abre la web con INICIAR_WEB.bat)' }; }
  const tip = ArmMath.forwardKinematics(state.motion.state.pos);
  const pieces = (vis.objects || []).map(o => ({ color: o.targetId, ...(state.homography ? { x_mm: Math.round(o.x), y_mm: Math.round(o.y) } : {}),
    en_imagen: `${Math.round(o.u / vis.w * 100)}% desde la izquierda, ${Math.round(o.v / vis.h * 100)}% desde arriba` }));
  const prompt = `Imagen de la cámara que vigila la mesa de trabajo de un brazo robótico pequeño (6 servos, pinza de unos 6 cm).
La cámara está separada del brazo, a cierta distancia. Los recuadros de colores con etiqueta son las piezas que ya detectó el algoritmo.
Piezas detectadas: ${JSON.stringify(pieces)}. Mesa ${state.homography ? 'ubicada (hay posiciones en mm)' : 'sin ubicar'}.
Punta de la pinza ahora en x=${Math.round(tip.x)} y=${Math.round(tip.y)} z=${Math.round(tip.z)} mm (origen en la base del brazo).
${question ? `Pregunta: ${question}` : 'Describe lo que ves.'}
Responde en español, en 2 a 5 frases concretas: qué objetos hay, si algo estorba al brazo o tapa la zona de trabajo,
si alguna detección parece falsa (por ejemplo vetas de madera o reflejos tomados por piezas) y cualquier riesgo.`;
  try {
    const r = await fetch('/api/ia/analizar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, image }) });
    const j = await r.json();
    if (!r.ok || j.error) return { ok: false, error: j.error || `el servidor respondió ${r.status}` };
    return { ok: true, descripcion: j.text };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
