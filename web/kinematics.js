// kinematics.js - Cinemática del brazo 24G6 (FK/IK), trayectorias, apilado, homografía y
// modelo de movimiento idéntico al firmware (para que la simulación coincida con el brazo real).
//
// GEOMETRÍA DEL KIT (manual, pasos 6, 14, 16, 19 y 28):
//   Se ensambla con todos los servos en 0°. En esa pose el brazo queda plegado en "C":
//   brazo grande horizontal hacia atrás, antebrazo hacia arriba y muñeca hacia delante.
//   Ángulos en el plano vertical del brazo (0° = horizontal hacia delante, +90° = arriba):
//     hombro  th1 = 180° - sB*(B - zB)
//     codo    th2 = th1 - 90° + sC*(C - zC)
//     muñeca  th3 = th2 - 90° + sD*(D - zD)
//   Con los valores de fábrica (z = 0, s = +1): B=C=D=90° → brazo recto y vertical.
//   Si al montar algún servo quedó girado, se corrige en Calibración → Geometría.

window.ArmMath = (() => {
  const DEFAULT_GEOMETRY = {
    L0: 100,  // mesa → eje del hombro (Servo B)
    L1: 105,  // eje B → eje C (brazo grande, placa con 2 discos)
    L2: 88,   // eje C → eje D (soporte con los servos C y D espalda con espalda)
    L3: 150,  // eje D → punta de la pinza cerrada
    zero: { B: 0, C: 0, D: 0 },   // ángulo de servo en la pose de montaje
    sign: { B: 1, C: 1, D: 1 }    // +1 si al subir el ángulo la articulación se despliega
  };

  const geo = JSON.parse(JSON.stringify(DEFAULT_GEOMETRY));
  try {
    const saved = JSON.parse(localStorage.getItem('robotarm_geometry') || 'null');
    if (saved) Object.assign(geo, saved, { zero: { ...geo.zero, ...saved.zero }, sign: { ...geo.sign, ...saved.sign } });
  } catch (_) {}

  let limits = [[0, 180], [0, 180], [0, 180], [0, 180], [0, 180], [10, 130]];

  const deg2rad = d => (d * Math.PI) / 180;
  const rad2deg = r => (r * 180) / Math.PI;
  const r1 = v => Math.round(v * 10) / 10;
  const wrap180 = a => ((a + 540) % 360) - 180;

  function setGeometry(g) {
    Object.assign(geo, g, { zero: { ...geo.zero, ...(g.zero || {}) }, sign: { ...geo.sign, ...(g.sign || {}) } });
    localStorage.setItem('robotarm_geometry', JSON.stringify(geo));
  }
  function resetGeometry() { setGeometry(JSON.parse(JSON.stringify(DEFAULT_GEOMETRY))); }
  function setLimits(l) { limits = l.map(x => [...x]); }

  // Ángulos de servo → ángulos absolutos de cada eslabón (grados)
  function servoToLinks(B, C, D) {
    const th1 = 180 - geo.sign.B * (B - geo.zero.B);
    const th2 = th1 - 90 + geo.sign.C * (C - geo.zero.C);
    const th3 = th2 - 90 + geo.sign.D * (D - geo.zero.D);
    return [th1, th2, th3];
  }
  function linksToServo(th1, th2, th3) {
    const B = geo.zero.B + (180 - th1) / geo.sign.B;
    const C = geo.zero.C + (th2 - th1 + 90) / geo.sign.C;
    const D = geo.zero.D + (th3 - th2 + 90) / geo.sign.D;
    return [B, C, D];
  }

  /**
   * Cinemática directa. Base: A=90° apunta a +Y (frente), A=0° a -X, A=180° a +X.
   * r es el alcance en el plano del brazo (negativo = por detrás de la base).
   */
  function forwardKinematics(angles) {
    const [a0, a1, a2, a3, a4, a5] = angles;
    const [t1, t2, t3] = servoToLinks(a1, a2, a3).map(deg2rad);
    const rA = geo.L1 * Math.cos(t1), zA = geo.L0 + geo.L1 * Math.sin(t1);
    const rB = rA + geo.L2 * Math.cos(t2), zB = zA + geo.L2 * Math.sin(t2);
    const rC = rB + geo.L3 * Math.cos(t3), zC = zB + geo.L3 * Math.sin(t3);
    const yaw = deg2rad(a0 - 90);
    return {
      x: r1(rC * Math.sin(yaw)),
      y: r1(rC * Math.cos(yaw)),
      z: r1(zC),
      r: r1(rC),
      pitch: r1(wrap180(rC >= 0 ? rad2deg(t3) : 180 - rad2deg(t3))), // respecto a "hacia fuera"
      joints: [{ r: 0, z: 0 }, { r: 0, z: geo.L0 }, { r: rA, z: zA }, { r: rB, z: zB }, { r: rC, z: zC }],
      wristRoll: a4,
      gripper: a5
    };
  }

  function withinLimits(res) {
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(res[i]) || res[i] < limits[i][0] - 0.01 || res[i] > limits[i][1] + 0.01) return i;
    }
    return -1;
  }

  /**
   * Cinemática inversa analítica (X, Y, Z en mm, pitch de la pinza en grados respecto a la
   * horizontal; -90 = mirando hacia abajo). Prueba codo arriba/abajo y alcance por delante o
   * por detrás (girando la base 180°) y devuelve la solución válida más cercana a la actual.
   */
  function inverseKinematics(x, y, z, pitchDeg = -85, currentAngles = [90, 90, 90, 90, 90, 45], pitchTolerance = 0) {
    const exact = solveIK(x, y, z, pitchDeg, currentAngles);
    if (exact.ok || pitchTolerance <= 0) return exact;
    // Busca la inclinación de pinza alcanzable más parecida a la pedida.
    for (let dp = 2.5; dp <= pitchTolerance + 0.01; dp += 2.5) {
      for (const p of [pitchDeg + dp, pitchDeg - dp]) {
        if (p < -90 || p > 90) continue;
        const sol = solveIK(x, y, z, p, currentAngles);
        if (sol.ok) return { ...sol, pitch: p, pitchAdjusted: true };
      }
    }
    return exact;
  }

  function solveIK(x, y, z, pitchDeg, currentAngles) {
    const reach = Math.hypot(x, y);
    if (reach < 5) return { ok: false, reason: 'Punto demasiado cercano al eje de la base.' };

    const yaw = rad2deg(Math.atan2(x, y)); // -180..180, 0 = frente
    const bases = [
      { a0: 90 + yaw, r: reach },
      { a0: 90 + yaw + (yaw < 0 ? 180 : -180), r: -reach }
    ];
    const pitchFwd = deg2rad(pitchDeg);
    let best = null, lastReason = null;
    const why = msg => { if (!lastReason) lastReason = msg; }; // conserva el motivo más relevante

    for (const b of bases) {
      if (b.a0 < limits[0][0] - 0.01 || b.a0 > limits[0][1] + 0.01) { why('La base no puede girar hasta ese ángulo.'); continue; }
      // En el plano del brazo, la pinza mira "hacia fuera": si alcanzamos por detrás se refleja.
      const th3 = b.r >= 0 ? pitchFwd : Math.PI - pitchFwd;
      const rw = b.r - geo.L3 * Math.cos(th3);
      const zw = z - geo.L0 - geo.L3 * Math.sin(th3);
      const d2 = rw * rw + zw * zw, d = Math.sqrt(d2);
      if (d > geo.L1 + geo.L2 - 0.5) { why('Objetivo fuera del alcance máximo.'); continue; }
      if (d < Math.abs(geo.L1 - geo.L2) + 0.5) { why('Objetivo demasiado cerca del hombro.'); continue; }
      const cosE = (d2 - geo.L1 * geo.L1 - geo.L2 * geo.L2) / (2 * geo.L1 * geo.L2);
      const elbow = Math.acos(Math.max(-1, Math.min(1, cosE)));
      const alpha = Math.atan2(zw, rw);
      const gamma = Math.acos(Math.max(-1, Math.min(1, (d2 + geo.L1 * geo.L1 - geo.L2 * geo.L2) / (2 * geo.L1 * d))));
      for (const sgn of [1, -1]) {
        const th1 = alpha + sgn * gamma;
        const th2 = th1 - sgn * elbow;
        const [B, C, D] = linksToServo(rad2deg(th1), rad2deg(th2), rad2deg(th3));
        const res = [b.a0, B, C, D];
        const bad = withinLimits(res);
        if (bad >= 0) { why(`Eje ${'ABCD'[bad]} fuera de límite (${Math.round(res[bad])}°).`); continue; }
        const cost = res.reduce((s, v, i) => s + Math.abs(v - currentAngles[i]) * (i === 0 ? 0.5 : 1), 0);
        if (!best || cost < best.cost) best = { cost, res };
      }
    }
    if (!best) return { ok: false, reason: lastReason || 'Objetivo fuera del alcance del brazo.' };
    return { ok: true, angles: [...best.res.map(r1), currentAngles[4], currentAngles[5]] };
  }

  /** Trayectoria cartesiana en línea recta con perfil S (suave al arrancar y al llegar). */
  function planCartesianPath(fromXYZ, toXYZ, numWaypoints = 8, currentAngles = [90, 90, 90, 90, 90, 45]) {
    const waypoints = [];
    let ref = currentAngles;
    for (let i = 1; i <= numWaypoints; i++) {
      const t = i / numWaypoints;
      const s = 3 * t * t - 2 * t * t * t;
      const lerp = k => fromXYZ[k] + (toXYZ[k] - fromXYZ[k]) * s;
      const ik = inverseKinematics(lerp('x'), lerp('y'), lerp('z'), lerp('pitch'), ref, 10);
      if (!ik.ok) return { ok: false, reason: `Trayectoria bloqueada en el tramo ${i}: ${ik.reason}` };
      waypoints.push(ik.angles);
      ref = ik.angles;
    }
    return { ok: true, waypoints };
  }

  /** Genera rutinas de apilado / desapilado por niveles. */
  function generateStackRoutine(cfg) {
    const { mode, srcX, srcY, dstX, dstY, zBase, objHeight, zSafe, count, pitch, gripOpen, gripClose, speed } = cfg;
    const steps = [];
    let ref = [90, 90, 90, 90, 90, gripOpen];
    const pushIK = (name, x, y, z, grip, delay = 250) => {
      const ik = inverseKinematics(x, y, z, pitch, ref, 15); // hasta ±15° de inclinación si hace falta
      if (!ik.ok) throw new Error(`No alcanzable en "${name}" (${x}, ${y}, ${z} mm): ${ik.reason}`);
      ik.angles[5] = grip;
      ref = ik.angles;
      steps.push({ name, angles: ik.angles, speed, delay });
    };
    for (let i = 0; i < count; i++) {
      const zPick = mode === 'stack' ? zBase : zBase + (count - 1 - i) * objHeight;
      const zPlace = mode === 'stack' ? zBase + i * objHeight : zBase;
      const label = `${mode === 'stack' ? 'Apilar' : 'Desapilar'} #${i + 1}`;
      pushIK(`${label}: Aproximar origen`, srcX, srcY, zSafe, gripOpen, 200);
      pushIK(`${label}: Bajar a pieza`, srcX, srcY, zPick, gripOpen, 300);
      pushIK(`${label}: Sujetar pieza`, srcX, srcY, zPick, gripClose, 350);
      pushIK(`${label}: Elevar pieza`, srcX, srcY, zSafe, gripClose, 200);
      pushIK(`${label}: Ir sobre destino`, dstX, dstY, zSafe, gripClose, 200);
      pushIK(`${label}: Depositar (Z=${zPlace}mm)`, dstX, dstY, zPlace, gripClose, 300);
      pushIK(`${label}: Soltar pieza`, dstX, dstY, zPlace, gripOpen, 300);
      pushIK(`${label}: Retirada segura`, dstX, dstY, zSafe, gripOpen, 200);
    }
    return steps;
  }

  /** Homografía 2D (4 pares píxel cámara → mm de la mesa). */
  function computeHomography(srcPts, dstPts) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const { x: u, y: v } = srcPts[i];
      const { x: X, y: Y } = dstPts[i];
      A.push([u, v, 1, 0, 0, 0, -u * X, -v * X]); b.push(X);
      A.push([0, 0, 0, u, v, 1, -u * Y, -v * Y]); b.push(Y);
    }
    const n = 8;
    for (let col = 0; col < n; col++) {
      let maxRow = col;
      for (let row = col + 1; row < n; row++) if (Math.abs(A[row][col]) > Math.abs(A[maxRow][col])) maxRow = row;
      [A[col], A[maxRow]] = [A[maxRow], A[col]];
      [b[col], b[maxRow]] = [b[maxRow], b[col]];
      if (Math.abs(A[col][col]) < 1e-9) return null;
      for (let row = col + 1; row < n; row++) {
        const f = A[row][col] / A[col][col];
        for (let k = col; k < n; k++) A[row][k] -= f * A[col][k];
        b[row] -= f * b[col];
      }
    }
    const h = new Array(n);
    for (let row = n - 1; row >= 0; row--) {
      let sum = b[row];
      for (let col = row + 1; col < n; col++) sum -= A[row][col] * h[col];
      h[row] = sum / A[row][row];
    }
    return [...h, 1];
  }

  function applyHomography(H, u, v) {
    if (!H) return null;
    const den = H[6] * u + H[7] * v + H[8];
    if (Math.abs(den) < 1e-9) return null;
    return { x: r1((H[0] * u + H[1] * v + H[2]) / den), y: r1((H[3] * u + H[4] * v + H[5]) / den) };
  }

  /**
   * Modelo de movimiento del firmware v2 (perfil trapezoidal sincronizado).
   * speedMs = milisegundos por grado. Devuelve la duración estimada en ms.
   */
  const ACCEL_FACTOR = 3;
  function estimateMoveMs(from, to, speedMs) {
    const dist = Math.max(...to.map((v, i) => Math.abs(v - from[i])));
    if (dist < 0.02) return 0;
    const vmax = 1000 / speedMs, acc = vmax * ACCEL_FACTOR;
    const dAcc = vmax * vmax / acc; // distancia de acelerar + frenar
    const t = dist >= dAcc ? dist / vmax + vmax / acc : 2 * Math.sqrt(dist / acc);
    return t * 1000;
  }

  /** Simulador del controlador del firmware: misma física para el gemelo digital. */
  function createMotionSim(initial) {
    const s = { pos: [...initial], vel: initial.map(() => 0), target: [...initial], vmax: initial.map(() => 66), acc: initial.map(() => 200) };
    return {
      state: s,
      moveTo(target, speedMs) {
        const maxD = Math.max(...target.map((v, i) => Math.abs(v - s.pos[i])));
        s.target = [...target];
        if (maxD < 0.01) return;
        const vmax = 1000 / speedMs;
        target.forEach((v, i) => {
          const f = Math.abs(v - s.pos[i]) / maxD;
          s.vmax[i] = Math.max(vmax * f, 1);
          s.acc[i] = Math.max(vmax * ACCEL_FACTOR * f, 5);
        });
      },
      stop() { s.target = [...s.pos]; s.vel = s.vel.map(() => 0); },
      snap(angles) { s.pos = [...angles]; s.target = [...angles]; s.vel = s.vel.map(() => 0); },
      tick(dt) {
        let moving = false;
        for (let i = 0; i < s.pos.length; i++) {
          const d = s.target[i] - s.pos[i];
          if (Math.abs(d) < 0.02 && Math.abs(s.vel[i]) < 1) { s.pos[i] = s.target[i]; s.vel[i] = 0; continue; }
          moving = true;
          const a = s.acc[i];
          let vdes = Math.min(s.vmax[i], Math.sqrt(2 * a * Math.abs(d)));
          if (d < 0) vdes = -vdes;
          s.vel[i] += Math.max(-a * dt, Math.min(a * dt, vdes - s.vel[i]));
          const step = s.vel[i] * dt;
          if ((d > 0 && step >= d) || (d < 0 && step <= d)) { s.pos[i] = s.target[i]; s.vel[i] = 0; }
          else s.pos[i] += step;
        }
        return moving;
      }
    };
  }

  return {
    get dims() { return geo; },
    DEFAULT_GEOMETRY,
    setGeometry,
    resetGeometry,
    setLimits,
    forwardKinematics,
    inverseKinematics,
    planCartesianPath,
    generateStackRoutine,
    computeHomography,
    applyHomography,
    estimateMoveMs,
    createMotionSim
  };
})();
