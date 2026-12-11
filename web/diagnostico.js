// diagnostico.js: averiguar por qué un motor "no responde".
//
// Los servos no dicen dónde están, pero sí delatan cuánta corriente piden: el Nano (firmware v2.4+)
// mide el voltaje de los 5 V en reposo (STATUS) y el mínimo de cada movimiento (DONE,mV).
// Se mueve el motor solo, un poco, despacio y luego rápido, y se compara:
//  - Casi no cae el voltaje            -> el servo no consume: no le llega señal o corriente (cable, pin) o está quemado.
//  - Cae igual despacio que rápido y
//    sigue cayendo en reposo           -> hace fuerza pero no gira: bloqueado, chocando o sin fuerza para el peso.
//  - Consumo normal                    -> el motor trabaja; si no se ve moverse, el brazo del servo patina (tornillo flojo).
// Al final se pregunta a la persona si lo vio moverse: su respuesta y la medida dan el diagnóstico.

const diag = { running: false, joint: -1, step: '', result: null, ask: null };
const DIAG_AMP = 12;          // grados de la prueba
const DIAG_SLOW = 30, DIAG_FAST = 12;   // ms por grado

async function diagIdle() {
  if (state.simMode && !state.connected) return 4950 - Math.round(Math.random() * 10);
  const vals = [];
  for (let k = 0; k < 2; k++) {
    salud.vIdle = null;
    sendCommand('STATUS');
    for (let t = 0; t < 15 && salud.vIdle === null; t++) await calSleep(100);
    if (salud.vIdle !== null) vals.push(salud.vIdle);
    await calSleep(150);
  }
  return vals.length ? Math.round(vals.reduce((a, b) => a + b) / vals.length) : null;
}

async function diagMove(target, ms, i) {
  salud.vLast = null;
  await moveAndWait(target, ms);
  if (state.connected && state.armed !== true) throw new Error('los motores se apagaron (posible reinicio por falta de corriente)');
  if (state.simMode && !state.connected) return simVmin(i, target, ms);
  for (let t = 0; t < 10 && salud.vLast === null; t++) await calSleep(50);
  return salud.vLast;
}

function diagTarget(i) {
  const m = [1, 2, 3].includes(i) ? protect.cfg.jointMarginDeg : 0;
  const now = [...state.motion.state.target];
  for (const dir of [1, -1]) {
    const t = [...now];
    t[i] = now[i] + dir * DIAG_AMP;
    if (t[i] < AXES[i].min + m || t[i] > AXES[i].max - m) continue;
    if ([1, 2, 3].includes(i) && typeof checkPose === 'function' && !checkPose(t, 0).ok &&
        poseBadness(t, 0) > poseBadness(now, 0) + 0.01) continue;
    return t;
  }
  return null;
}

async function diagnoseJoint(i) {
  if (diag.running) return;
  if (!(state.connected ? state.armed === true : state.simMode)) { mdSay('Primero enciende los motores.', 'warn'); return; }
  const name = SERVO_NAMES[i];
  const target = diagTarget(i);
  if (!target) { mdSay(`No hay espacio para mover ${name.toLowerCase()} con seguridad: llévalo un poco hacia el centro de su recorrido.`, 'warn'); return; }
  cancelAutomation();
  diag.running = true; diag.joint = i; diag.result = null; diag.ask = null;
  const back = [...state.motion.state.target];
  const say = s => { diag.step = s; render(true); };
  try {
    say(`Midiendo el voltaje en reposo…`);
    const v0 = await diagIdle();
    if (v0 === null) throw new Error('el Nano no informa el voltaje (hace falta el firmware v2.4 o superior)');
    say(`Moviendo ${name.toLowerCase()} ${DIAG_AMP}° despacio… mira si se mueve.`);
    const vSlow = await diagMove(target, DIAG_SLOW, i);
    await calSleep(700);
    const vHold = await diagIdle();
    say(`Volviendo más rápido…`);
    const vFast = await diagMove(back, DIAG_FAST, i);
    await calSleep(400);
    const v1 = await diagIdle();
    const sagSlow = vSlow != null ? v0 - vSlow : null;
    const sagFast = vFast != null ? v0 - vFast : null;
    const hold = vHold != null ? v0 - vHold : null;
    const maxSag = Math.max(sagSlow ?? 0, sagFast ?? 0);
    let medida;
    if (sagSlow === null && sagFast === null) medida = 'sin_dato';
    else if (maxSag < 20) medida = 'sin_consumo';
    else if ((hold ?? 0) > 150 || (sagSlow > 250 && sagSlow >= (sagFast ?? 0) - 40)) medida = 'forzado';
    else medida = 'normal';
    diag.result = { servo: i, v0, vSlow, vFast, vHold, v1, sagSlow, sagFast, hold, medida };
    diag.ask = i;              // falta lo que vio la persona
    say('');
  } catch (err) {
    diag.step = ''; mdSay(`Diagnóstico detenido: ${err.message}.`, 'error');
  } finally {
    diag.running = false; render(true);
  }
}

// La persona dice si lo vio moverse: se combina con la medida eléctrica.
function diagVerdict(seen) {
  const r = diag.result;
  if (!r) return;
  const i = r.servo, name = SERVO_NAMES[i], pin = `D${4 + i}`;
  const mv = x => (x == null ? '—' : `${Math.round(x)} mV`);
  let titulo, consejo, kind = 'warn';
  if (seen) {
    if (r.medida === 'forzado') { titulo = `${name} se mueve, pero hace mucha fuerza.`; consejo = 'Va justo de fuerza o roza con algo. Evita posturas con el brazo estirado y revisa que nada lo frene.'; }
    else if (r.medida === 'sin_consumo') { titulo = `${name} se mueve y casi no consume.`; consejo = 'Está bien: es un motor con poca carga.'; kind = 'ok'; }
    else { titulo = `${name} funciona bien.`; consejo = 'Si antes no respondía, quizá estaba en su tope o la protección lo frenó: mira el aviso debajo de los botones.'; kind = 'ok'; }
  } else if (r.medida === 'sin_consumo') {
    titulo = `${name} no recibe la orden o no tiene corriente.`; kind = 'error';
    consejo = `Revisa el cable de ese servo en el pin ${pin} de la placa: marrón a GND (−), rojo a 5 V (+) y naranja a la señal (S), bien metido y en ese orden. Si está bien, conecta el servo en otro pin libre para saber si es el cable, el pin o el servo.`;
  } else if (r.medida === 'forzado') {
    titulo = `${name} hace fuerza pero no gira: está bloqueado.`; kind = 'error';
    consejo = 'Apaga la fuente y muévelo con la mano con suavidad: si choca con otra pieza o está muy duro, afloja los tornillos de esa articulación. Si el brazo del servo quedó montado girado, colócalo con el servo a 90° (botón «Poner recto»). También puede faltarle fuerza para el peso: prueba con el brazo en vertical.';
  } else if (r.medida === 'normal') {
    titulo = `${name} consume como si girara, pero no se ve moverse: el brazo del servo patina.`; kind = 'error';
    consejo = 'Aprieta el tornillo central que une el brazo (cuerno) al eje del servo. Si las estrías están gastadas, cambia el cuerno.';
  } else {
    titulo = `No se pudo medir el consumo de ${name.toLowerCase()}.`;
    consejo = 'Comprueba que el Nano tenga el firmware v2.5 y vuelve a probar.';
  }
  diag.ask = null;
  diag.final = { servo: i, titulo, consejo, kind, datos: `reposo ${mv(r.v0)} · caída despacio ${mv(r.sagSlow)} · caída rápido ${mv(r.sagFast)} · en reposo tras moverse ${mv(r.hold)}` };
  addEvent({ tipo: 'diagnostico', servo: i, valor: Math.round(Math.max(r.sagSlow ?? 0, r.sagFast ?? 0)), vmin: r.vSlow ?? undefined,
    datos: { caida_despacio: r.sagSlow ?? -1, caida_rapido: r.sagFast ?? -1, caida_reposo: r.hold ?? -1, visto: seen ? 1 : 0 },
    detalle: `${titulo} (${r.medida}${seen ? ', se vio moverse' : ', no se vio moverse'})` });
  // Si el autoajuste frenó este motor por un bloqueo, la velocidad no era el problema: se deshace.
  if (!seen && r.medida !== 'sin_dato' && typeof ajUndoStall === 'function') ajUndoStall(i, 'diagnóstico: no era la velocidad');
  render(true);
}

function diagPanel() {
  const busy = diag.running ? `<p class="op-progress" role="status">Diagnóstico: ${esc(diag.step)}</p>` : '';
  const ask = diag.ask !== null && diag.result ? `<div class="md-gate"><p><strong>¿Viste moverse ${esc(SERVO_NAMES[diag.ask].toLowerCase())}?</strong></p>
      <div class="op-actions"><button class="btn btn-success btn-small" data-diag-seen="1">Sí, se movió</button>
      <button class="btn btn-danger btn-small" data-diag-seen="0">No se movió</button></div></div>` : '';
  const f = diag.final;
  const res = f && diag.ask === null && !diag.running ? `<div class="op-msg op-msg-${f.kind === 'ok' ? 'ok' : f.kind}" role="status">
      <p><strong>${esc(f.titulo)}</strong></p><p>${esc(f.consejo)}</p><p class="op-note">${esc(f.datos)}</p></div>` : '';
  return busy + ask + res;
}

opEl.body.addEventListener('click', e => {
  const t = e.target.closest('[data-diag-seen],[data-diag-run]');
  if (!t) return;
  if (t.hasAttribute('data-diag-run')) { diag.final = null; diagnoseJoint(md.sel); }
  else diagVerdict(t.dataset.diagSeen === '1');
});
