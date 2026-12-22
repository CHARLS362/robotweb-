// esquema.js — Guía interactiva basada en los esquemas reales de armado (fotos 02, 04, 06, 14, 16, 19 y 28)
// y control del Modo Anti-Pico para proteger el regulador LM2596S y evitar cortes de Bluetooth.

(() => {
  const host = document.getElementById('esquemaPanel');
  if (!host) return;

  const MANUAL_WIRING = [
    { idx: 0, code: 'A', name: 'Base (rotación)', pin: 'D4', foto: '06 / 11 / 28' },
    { idx: 1, code: 'B', name: 'Brazo grande (Hombro)', pin: 'D5', foto: '06 / 12 / 14 / 28' },
    { idx: 2, code: 'C', name: 'Brazo medio (Codo)', pin: 'D6', foto: '06 / 15 / 16 / 28' },
    { idx: 3, code: 'D', name: 'Antebrazo (Muñeca)', pin: 'D7', foto: '06 / 15 / 19 / 28' },
    { idx: 4, code: 'E', name: 'Giro de la pinza', pin: 'D8', foto: '06 / 17 / 24 / 28' },
    { idx: 5, code: 'F', name: 'Pinza (garra)', pin: 'D9', foto: '06 / 25 / 26 / 28' }
  ];

  async function testSingleAxis(idx) {
    if (!state.connected && !state.simMode) {
      state.simMode = true;
      updateConnectionUI();
      log('Modo Simulación activado para probar el eje.');
    }
    const base = state.angles[idx];
    const axis = AXES[idx];
    const delta = base + 8 <= axis.max ? 8 : -8;
    const testVal = Math.round((base + delta) * 10) / 10;
    log(`Probando eje ${axis.code} (${axis.name}): ${base}° → ${testVal}° → ${base}°`, 'info');
    setAxisAngle(idx, testVal);
    await new Promise(r => setTimeout(r, 650));
    setAxisAngle(idx, base);
  }

  function render() {
    host.innerHTML = `
      <div class="axis-card">
        <div class="axis-top">
          <span class="axis-name">Protección Anti-Pico (LM2596S 5 V)</span>
          <label class="loop-toggle" style="margin-left:0">
            <input type="checkbox" id="chkAntiPeak" ${state.antiPeak ? 'checked' : ''} />
            <strong>${state.antiPeak ? 'Activo' : 'Desactivado'}</strong>
          </label>
        </div>
        <p class="hint-text">
          Cuando está activo, los movimientos automáticos separan el <strong>Hombro (B)</strong> del resto de ejes para evitar picos de corriente, caídas por debajo de 4.5 V y cortes de Bluetooth.
        </p>
      </div>

      <h3 class="section-title">1. Cableado Oficial del Manual (Fotos 06 y 28)</h3>
      <p class="hint-text">
        Pulsa <em>Probar</em> en cada fila: ese eje se moverá solo <strong>±8°</strong> y volverá. Así confirmas que cada cable corresponde al servo correcto (colores: marrón/negro = <code>G</code>, rojo = <code>V</code>, naranja = <code>S</code>).
      </p>
      <div id="esquemaWiringList" class="cal-list"></div>

      <h3 class="section-title">2. Verificación de Pose de Montaje (Fotos 06, 14, 16 y 19)</h3>
      <p class="hint-text">
        El kit se arma con todos los servos a <strong>0°</strong> (plegado en forma de <strong>"C"</strong>). Al ponerlos en <strong>90°</strong> el brazo debe quedar <strong>recto y vertical</strong>. Si el hombro <strong>B</strong> queda inclinado o toca tope cerca de 0°, suelta el tornillo <code>M3×6</code> del disco metálico con el servo en 90° y regrésalo recto.
      </p>
      <div class="cal-actions-top">
        <button class="btn btn-secondary" id="btnEsqPose0">Ir a Pose Montaje (0° "C")</button>
        <button class="btn btn-warning" id="btnEsqPose90">Ir a Pose Vertical (90°)</button>
      </div>

      <h3 class="section-title">3. Reglas Críticas del Armado (Fotos 02, 04, 06 y 28)</h3>
      <div class="axis-card">
        <p class="hint-text">• <strong>Alimentación (Fotos 02 y 06):</strong> Entrada <code>6–12 V DC</code> al conector del chasis → módulo <strong>LM2596S (5.0 V)</strong> → pines <code>V</code> y <code>G</code>. <strong>NUNCA</strong> conectar al jack negro de la placa de expansión.</p>
        <p class="hint-text">• <strong>Bluetooth con BtUart.h (Foto 28):</strong> <code>TXD → D2</code>, <code>RXD → D3</code>, <code>VCC → V</code>, <code>GND → G</code>.</p>
        <p class="hint-text">• <strong>Grabación USB (Foto 28):</strong> Retirar siempre el Arduino Nano de la placa de expansión antes de conectar el USB al PC.</p>
        <p class="hint-text">• <strong>Estabilidad eléctrica recomendada:</strong> Fuente de <code>12 V / 3 A+</code> (o regulador <code>5–6 V / 8–10 A</code> dedicado a servos) + condensador <code>1000–2200 µF</code> entre <code>V</code> y <code>G</code>.</p>
      </div>
    `;

    const chk = document.getElementById('chkAntiPeak');
    chk.addEventListener('change', () => {
      state.antiPeak = chk.checked;
      localStorage.setItem('robotarm_antipeak', state.antiPeak ? '1' : '0');
      log(`Modo Anti-Pico (LM2596S): ${state.antiPeak ? 'ACTIVADO' : 'DESACTIVADO'}`, 'info');
      render();
    });

    const list = document.getElementById('esquemaWiringList');
    MANUAL_WIRING.forEach(item => {
      const row = document.createElement('div');
      row.className = 'axis-card';
      row.innerHTML = `
        <div class="axis-top">
          <div>
            <span class="axis-name">${item.code} · ${item.name}</span>
            <span class="axis-pin">Manual: <code>${item.pin}</code> (Foto ${item.foto})</span>
          </div>
          <button class="btn-mini" data-test-axis="${item.idx}">Probar ±8°</button>
        </div>
      `;
      row.querySelector('[data-test-axis]').addEventListener('click', () => testSingleAxis(item.idx));
      list.appendChild(row);
    });

    document.getElementById('btnEsqPose0').addEventListener('click', () => {
      if (typeof goPark === 'function') goPark();
      else moveAndWait([0, 0, 0, 0, 0, 20], Math.max(state.speed, 24));
    });

    document.getElementById('btnEsqPose90').addEventListener('click', () => {
      if (typeof goHome === 'function') goHome();
      else moveAndWait([90, 90, 90, 90, 90, 45], Math.max(state.speed, 24));
    });
  }

  render();
})();
