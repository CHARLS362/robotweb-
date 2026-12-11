// learn.js: el brazo aprende su propio error de posición con la cámara.
// Cada vez que deja una pieza sobre la mesa, la cámara mide dónde quedó de verdad. Con esas medidas
// se ajusta un modelo (regresión por núcleo gaussiano) del error en cada zona de la mesa, y los
// movimientos siguientes se corrigen al revés. Los errores típicos que corrige: medidas de los
// eslabones algo distintas, holguras y servos que no llegan exactos al ángulo pedido.

const LEARN_KEY = 'robotarm_learn_v1';
const learn = {
  enabled: true,
  samples: [],           // { x, y, dx, dy, res, corrected, at }: x,y = punto enviado; dx,dy = error medido
  last: null,            // último movimiento: { tx, ty, cx, cy }
  SIGMA: 45,             // mm: alcance de cada medida en el modelo
  SHRINK: 0.7,           // prudencia: con pocas medidas solo se corrige una parte
  MAX_ERR: 25,           // mm: un error mayor es un fallo (pieza caída o mal medida), no se aprende
  MAX_SAMPLES: 120
};
try {
  const saved = JSON.parse(localStorage.getItem(LEARN_KEY) || 'null');
  if (saved) { learn.enabled = saved.enabled !== false; learn.samples = saved.samples || []; }
} catch (_) {}
const saveLearn = () => localStorage.setItem(LEARN_KEY, JSON.stringify({ enabled: learn.enabled, samples: learn.samples }));

// Error previsto en (x, y) mm.
function predictError(x, y) {
  let sw = 0, sx = 0, sy = 0;
  const k = 1 / (2 * learn.SIGMA * learn.SIGMA);
  learn.samples.forEach(s => {
    const w = Math.exp(-((s.x - x) ** 2 + (s.y - y) ** 2) * k);
    sw += w; sx += w * s.dx; sy += w * s.dy;
  });
  const d = sw + learn.SHRINK;
  return { dx: sx / d, dy: sy / d, confidence: sw / d };
}

// Todos los movimientos del modo automático pasan por aquí: se pide el punto corregido.
const baseAutoMoveTo = autoMoveTo;
autoMoveTo = function (token, x, y, z, roll, grip, speed) {
  let cx = x, cy = y;
  if (learn.enabled && !learn.bypass && learn.samples.length) {
    const e = predictError(x, y);
    cx = x - e.dx; cy = y - e.dy;
  }
  learn.last = { tx: x, ty: y, cx, cy };
  return baseAutoMoveTo(token, cx, cy, z, roll, grip, speed);
};

// Se llama después de dejar una pieza en 'target' (mm) sobre la mesa, con el análisis posterior.
function learnFromPlacement(targetId, target, scene) {
  const last = learn.last;
  if (!last || Math.hypot(last.tx - target.x, last.ty - target.y) > 1) return;
  const seen = scene.filter(o => o.targetId === targetId)
    .sort((a, b) => Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b.x - target.x, b.y - target.y))[0];
  if (!seen) return;
  // Una pieza en el borde de la imagen se ve cortada y su centro sale desplazado: no se aprende de ella.
  const px = worldToPixel(seen.x, seen.y), margin = 30;
  if (!px || px.x < margin || px.y < margin || px.x > vis.w - margin || px.y > vis.h - margin) return;
  const res = Math.hypot(seen.x - target.x, seen.y - target.y);   // lo lejos que quedó de donde se quería
  const dx = seen.x - last.cx, dy = seen.y - last.cy;            // error del brazo en el punto enviado
  if (Math.hypot(dx, dy) > learn.MAX_ERR) return;
  learn.samples.push({ x: last.cx, y: last.cy, dx: +dx.toFixed(1), dy: +dy.toFixed(1), res: +res.toFixed(1),
    corrected: last.cx !== last.tx || last.cy !== last.ty, at: Date.now() });
  if (learn.samples.length > learn.MAX_SAMPLES) learn.samples.shift();
  saveLearn();
  log(`Aprendizaje: la pieza quedó a ${res.toFixed(1)} mm del destino; el brazo ajusta esa zona (${learn.samples.length} medidas).`, 'rx');
}

// Resumen para la interfaz: error medio de las primeras y de las últimas colocaciones.
function learnSummary() {
  const s = learn.samples;
  if (!s.length) return null;
  const mean = list => list.reduce((a, b) => a + b.res, 0) / list.length;
  const n = Math.min(8, Math.floor(s.length / 2));
  return {
    count: s.length,
    first: n ? mean(s.slice(0, n)) : null,
    recent: n ? mean(s.slice(-n)) : mean(s)
  };
}

function forgetLearning() { learn.samples = []; saveLearn(); log('Aprendizaje borrado: el brazo vuelve a su modelo sin correcciones.'); }
