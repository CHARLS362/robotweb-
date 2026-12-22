// menu.js: menú fijo arriba del panel para ir directo a cada función.
// Cada botón dice qué hay en esa parte y un punto de color indica si ya está lista
// (verde = lista, ámbar = a medias, rojo = falta).

const MENU = [
  { part: 0, name: 'Conexión', desc: 'Conectar y encender', estado: () => state.connected ? (state.armed === true ? 'ok' : 'warn') : state.simMode ? 'warn' : 'bad' },
  { part: 1, name: 'Mover', desc: 'Motores y ceros', estado: () => (state.connected && state.armed === true) || state.simMode ? 'ok' : '' },
  { part: 2, name: 'Tareas', desc: 'Apilar y grabar', estado: () => (typeof tz !== 'undefined' && tz.running) ? 'warn' : '' },
  { part: 3, name: 'Cámara', desc: 'IP y puerto', estado: () => cameraState(performance.now())[0] === 'live' ? 'ok' : 'bad' },
  { part: 4, name: 'Ubicar', desc: 'Calibrar la vista', estado: () => state.homography ? 'ok' : 'bad' },
  { part: 5, name: 'Con cámara', desc: 'Apilar viendo', estado: () => auto.running ? 'warn' : '' },
  { part: 6, name: 'Salud', desc: 'Voltaje e informe', estado: () => (typeof salud !== 'undefined' && salud.level.some(l => l !== 'ok')) ? 'warn' : '' },
  { part: 9, name: 'Calibrar', desc: 'Velocidad y fuerza', estado: () => (typeof cal !== 'undefined' && cal.data) ? 'ok' : '' },
  { part: 10, name: 'Aprende', desc: 'Lo que ve la cámara', estado: () => (typeof obs !== 'undefined' && Object.keys(obs.avisos).length) ? 'warn' : '' },
  { id: 'aiBtnNew', name: 'Asistente', desc: 'Pedir con palabras', estado: () => '' }
];
const menuEl = document.getElementById('opNav');
let menuHere = 0, menuLast = '';

function menuTarget(m) {
  return m.id ? document.getElementById(m.id)?.closest('section') : opEl.body.children[m.part];
}

function menuRender() {
  if (!menuEl) return;
  const html = `<p class="op-nav-title">Ir a:</p><ul class="op-nav-list">${MENU.map((m, k) => {
    let st = ''; try { st = m.estado() || ''; } catch (_) {}
    return `<li><button type="button" class="op-nav-btn${k === menuHere ? ' is-here' : ''}" data-nav="${k}">
      <strong><span class="op-nav-dot ${st}" aria-hidden="true"></span>${esc(m.name)}</strong><small>${esc(m.desc)}</small></button></li>`;
  }).join('')}</ul>`;
  if (html !== menuLast) { menuEl.innerHTML = html; menuLast = html; }
}

// Qué parte se está viendo: la última cuyo borde de arriba ya pasó por debajo del menú.
function menuTrack() {
  const navBottom = menuEl.getBoundingClientRect().bottom + 8;
  let here = 0;
  MENU.forEach((m, k) => { const t = menuTarget(m); if (t && t.getBoundingClientRect().top <= navBottom + 30) here = k; });
  if (here !== menuHere) { menuHere = here; menuRender(); }
}

menuEl?.addEventListener('click', e => {
  const b = e.target.closest('[data-nav]');
  if (!b) return;
  const k = Number(b.dataset.nav), t = menuTarget(MENU[k]);
  if (!t) return;
  // Que el título quede justo debajo del menú (que está fijo arriba), no tapado por él.
  const y = t.getBoundingClientRect().top + window.scrollY - menuEl.getBoundingClientRect().height - 8;
  window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  menuHere = k; menuRender();
  const first = t.querySelector('button:not([disabled]), summary, input');
  setTimeout(() => first?.focus({ preventScroll: true }), 450);
});
window.addEventListener('scroll', menuTrack, { passive: true });
opEl.panel?.addEventListener('scroll', menuTrack, { passive: true });
setInterval(menuRender, 1000);
menuRender();
