'use strict';
/* ===========================================================================
   POCKET TOUR · physics.js
   3D ball flight (drag, magnus lift from backspin, sidespin curve, wind),
   bounce + spin check, roll with slope, cup capture, hazards.
   World units: yards. x = right, y = down the hole, z = up.
   =========================================================================== */
const SURF = { OOB: 0, ROUGH: 1, FAIRWAY: 2, FRINGE: 3, GREEN: 4, SAND: 5, WATER: 6, TEE: 7, DEEP: 8, DIRT: 9, VOID: 10, BEACH: 11 };

const Physics = (() => {
  const P = DATA.PHYSICS;
  const DEG = Math.PI / 180;

  // A flat "course" used for calibration and when no course exists.
  const FLAT = {
    heightAt: () => 0,
    gradAt: () => ZERO2,
    surfaceAt: () => SURF.FAIRWAY,
    pin: null, trees: [],
  };
  const ZERO2 = { x: 0, y: 0 };
  const FLAT_GREEN = Object.assign({}, FLAT, { surfaceAt: () => SURF.GREEN });

  function newBall(x, y, z) {
    return {
      x, y, z, vx: 0, vy: 0, vz: 0, back: 0, side: 0,
      phase: 'rest', t: 0, sx: x, sy: y, sz: z,
      carry: 0, landed: false, landX: x, landY: y, bounces: 0, maxZ: 0,
      lastDryX: x, lastDryY: y, rollT: 0, events: [], treeHit: null, holed: false,
    };
  }

  // backspin for a swing that carries `carry` yards (full-swing spin scaled down for shorter swings)
  function spinFor(club, carry) {
    const S = DATA.SPIN_POWER;
    return club.spin * Math.max(S.min, Math.pow(Math.min(1, carry / club.carry), club.spinExp || S.exp));
  }
  function launch(ball, shot, course) {
    const la = shot.launch * DEG, h = shot.dir;
    const vh = shot.speed * Math.cos(la);
    ball.vx = Math.sin(h) * vh;
    ball.vy = Math.cos(h) * vh;
    ball.vz = shot.speed * Math.sin(la);
    ball.back = shot.back; ball.side = shot.side;
    ball.check = shot.check || 0;   // player-chosen landing spin (rpm): + = backspin check, - = topspin release
    ball.sx = ball.x; ball.sy = ball.y; ball.sz = ball.z;
    ball.groundStart = (course || FLAT).heightAt(ball.x, ball.y);
    ball.phase = 'flight'; ball.t = 0; ball.carry = 0; ball.landed = false;
    ball.bounces = 0; ball.maxZ = 0; ball.rollT = 0; ball.events = [];
    ball.lastDryX = ball.x; ball.lastDryY = ball.y; ball.treeHit = null; ball.holed = false;
    ball.putt = false;
  }

  function launchPutt(ball, speed, dir, course) {
    ball.vx = Math.sin(dir) * speed; ball.vy = Math.cos(dir) * speed; ball.vz = 0;
    ball.back = 0; ball.side = 0; ball.check = 0;
    ball.sx = ball.x; ball.sy = ball.y; ball.sz = ball.z;
    ball.phase = 'roll'; ball.t = 0; ball.carry = 0; ball.landed = true; ball.landX = ball.x; ball.landY = ball.y;
    ball.bounces = 1; ball.rollT = 0; ball.events = []; ball.putt = true; ball.holed = false;
    ball.lastDryX = ball.x; ball.lastDryY = ball.y;
  }

  // ---------------------------------------------------------------- flight
  function flightStep(ball, dt, env) {
    const course = env.course || FLAT;
    const wind = env.wind || ZERO2;
    const gS = ball.groundStart || 0;
    const hgt = Math.max(0, ball.z - gS);
    const wf = (P.windMinFactor + (1 - P.windMinFactor) * Math.min(1, hgt / P.windHeightRef)) * (env.windMul || 1);
    const rvx = ball.vx - wind.x * wf, rvy = ball.vy - wind.y * wf, rvz = ball.vz;
    const sp = Math.sqrt(rvx * rvx + rvy * rvy + rvz * rvz) || 1e-6;
    let ax = -P.drag * sp * rvx + wind.x * wf * P.windPush, ay = -P.drag * sp * rvy + wind.y * wf * P.windPush, az = -P.drag * sp * rvz - P.gravity;
    // magnus: spin vector = back * right(heading) - side * up
    const hv = Math.hypot(ball.vx, ball.vy) || 1e-6;
    const rX = ball.vy / hv, rY = -ball.vx / hv;
    const wx = ball.back * rX, wy = ball.back * rY, wz = -ball.side;
    const cx = wy * rvz - wz * rvy, cy = wz * rvx - wx * rvz, cz = wx * rvy - wy * rvx;
    const cm = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (cm > 1e-6) {
      const spin = Math.hypot(ball.back, ball.side);
      const lift = P.lift * sp * sp * spin / (spin + P.spinSat);
      ax += cx / cm * lift; ay += cy / cm * lift; az += cz / cm * lift;
    }
    const px = ball.x, py = ball.y, pz = ball.z;
    ball.vx += ax * dt; ball.vy += ay * dt; ball.vz += az * dt;
    ball.x += ball.vx * dt; ball.y += ball.vy * dt; ball.z += ball.vz * dt;
    const decay = Math.exp(-P.spinDecay * dt);
    ball.back *= decay; ball.side *= decay;
    ball.t += dt;

    const gh = course.heightAt(ball.x, ball.y);
    if (ball.z - gh > ball.maxZ) ball.maxZ = ball.z - gh;

    // remember the last dry spot under the ball (for hazard drops)
    if (env.full) {
      const s = course.surfaceAt(ball.x, ball.y);
      if (s !== SURF.WATER && s !== SURF.VOID && s !== SURF.OOB) { ball.lastDryX = ball.x; ball.lastDryY = ball.y; }
      if (env.trees && env.trees.length) treeCheck(ball, course, env.trees, gh);
    }

    if (ball.z <= gh && ball.vz < 0) {
      // interpolate to the exact contact point
      const pgh = course.heightAt(px, py);
      const d0 = pz - pgh, d1 = ball.z - gh;
      const f = d0 - d1 > 1e-6 ? Math.max(0, Math.min(1, d0 / (d0 - d1))) : 1;
      ball.x = px + (ball.x - px) * f; ball.y = py + (ball.y - py) * f;
      ball.z = course.heightAt(ball.x, ball.y);
      return true; // contact
    }
    return false;
  }

  function treeCheck(ball, course, trees, gh) {
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      const dx = ball.x - t.x, dy = ball.y - t.y;
      if (dx > 4 || dx < -4 || dy > 4 || dy < -4) continue;
      const rel = ball.z - gh;
      if (rel > t.h) continue;
      const r = rel < t.h * 0.3 ? t.trunk : t.r;
      if (dx * dx + dy * dy > r * r) { if (ball.treeHit === t) ball.treeHit = null; continue; }
      if (ball.treeHit === t) continue;
      ball.treeHit = t;
      // deflect: bounce off in a semi-random direction, lose most speed
      const sp = Math.hypot(ball.vx, ball.vy) * P.treeDamp;
      const n = Math.atan2(dx, dy) + (hashf(ball.x * 13.1 + ball.y * 7.7) - 0.5) * 1.4;
      ball.vx = Math.sin(n) * sp; ball.vy = Math.cos(n) * sp;
      ball.vz = Math.min(ball.vz, 0) * 0.4;
      ball.back *= 0.3; ball.side *= 0.3;
      ball.events.push({ type: 'tree', x: ball.x, y: ball.y, z: ball.z });
    }
  }

  function hashf(v) { const s = Math.sin(v * 12.9898) * 43758.5453; return s - Math.floor(s); }

  // ---------------------------------------------------------------- bounce
  function bounce(ball, course, env) {
    const s = course.surfaceAt(ball.x, ball.y);
    const sp = DATA.SURFACES[s];
    const pin = course.pin;
    if (!ball.landed) {
      ball.landed = true;
      ball.carry = Math.hypot(ball.x - ball.sx, ball.y - ball.sy);
      ball.landX = ball.x; ball.landY = ball.y;
      ball.events.push({ type: 'land', x: ball.x, y: ball.y, surf: s });
      if (pin && Math.hypot(ball.x - pin.x, ball.y - pin.y) < P.dunkRadius) {
        ball.phase = 'holed'; ball.holed = true; ball.vx = ball.vy = ball.vz = 0; return;
      }
    } else {
      ball.events.push({ type: 'bounce', x: ball.x, y: ball.y, surf: s, vz: ball.vz });
    }
    if (sp.hazard) { ball.phase = 'water'; ball.hazardSurf = s; ball.vx = ball.vy = ball.vz = 0; return; }
    if (sp.oob) { ball.phase = 'oob'; ball.vx = ball.vy = ball.vz = 0; return; }

    const vzIn = Math.max(0, -ball.vz);   // landing vertical speed: steep landings grip harder
    ball.vz = -ball.vz * sp.rest;
    {   // horizontal speed lost on the bounce: (1 - keep) of it for a normal landing; a slow, soft landing
        // (chip, bump-and-run) skids instead of digging in, so it keeps more speed and rolls out
      const h0 = Math.hypot(ball.vx, ball.vy);
      if (h0 > 1e-6) {
        if (ball.bounces === 0) {   // set by the landing, kept for its little hops
          const steep = (Math.atan2(vzIn, h0) / DEG - P.softAngle[0]) / (P.softAngle[1] - P.softAngle[0]);
          ball.soft = Math.max(Math.min(1, vzIn / P.softLanding), Math.min(1, Math.max(0, steep)));   // hard OR steep landings dig in
        }
        const soft = ball.soft === undefined ? 1 : ball.soft;   // steep or hard landings dig in, shallow soft ones skid
        const k = 1 - (1 - sp.keep) * (P.softLandingMin + (1 - P.softLandingMin) * soft);
        ball.vx *= k; ball.vy *= k;
      }
    }
    if (ball.bounces === 0) {
      const hv = Math.hypot(ball.vx, ball.vy);
      if (hv > 1e-4) {
        // spin check (+ backspin slows, - topspin releases), limited by friction from how hard it lands
        const lim = P.checkFriction * sp.grip * (1 + sp.rest) * vzIn;
        let red = P.spinCheck * sp.grip * (ball.back + (ball.check || 0)) / 1000;
        if (red > lim) red = lim; else if (red < -lim) red = -lim;
        let nv = hv - red;
        if (nv < -hv * P.spinBackMax) nv = -hv * P.spinBackMax;
        if (nv > hv * (1 + P.topspinMax)) nv = hv * (1 + P.topspinMax);   // topspin: releases forward, capped
        const k = nv / hv;
        const rX = ball.vy / hv, rY = -ball.vx / hv;
        ball.vx *= k; ball.vy *= k;
        const kick = ball.side / 1000 * P.sideKick * sp.grip;
        ball.vx += rX * kick; ball.vy += rY * kick;
      }
      ball.back *= 0.25; ball.side *= 0.25;
    }
    ball.bounces++;
    if (ball.vz < P.bounceMinVz) { ball.vz = 0; ball.phase = 'roll'; }
  }

  // ------------------------------------------------------------------ roll
  function rollStep(ball, dt, course, env) {
    const s = course.surfaceAt(ball.x, ball.y);
    const sp = DATA.SURFACES[s];
    if (sp.hazard) { ball.phase = 'water'; ball.hazardSurf = s; ball.vx = ball.vy = 0; return; }
    if (sp.oob) { ball.phase = 'oob'; ball.vx = ball.vy = 0; return; }
    if (env.full && s !== SURF.OOB) { ball.lastDryX = ball.x; ball.lastDryY = ball.y; }
    const g = course.gradAt(ball.x, ball.y);
    const sx = -P.gravity * P.slopeGravity * g.x, sy = -P.gravity * P.slopeGravity * g.y;
    let v = Math.hypot(ball.vx, ball.vy);
    const decel = sp.roll0 + sp.roll2 * v * v;
    if (v < 1e-4) {
      // at rest: only moves if the slope beats static friction
      if (Math.hypot(sx, sy) <= sp.roll0 * 0.95) { ball.phase = 'rest'; return; }
      ball.vx += sx * dt; ball.vy += sy * dt;
    } else {
      const fx = -ball.vx / v * decel, fy = -ball.vy / v * decel;
      const nvx = ball.vx + (fx + sx) * dt, nvy = ball.vy + (fy + sy) * dt;
      // friction would reverse the ball: it has stopped
      if (nvx * ball.vx + nvy * ball.vy <= 0) {
        ball.vx = 0; ball.vy = 0;
        if (Math.hypot(sx, sy) <= sp.roll0 * 0.95) { ball.phase = 'rest'; return; }
      } else { ball.vx = nvx; ball.vy = nvy; }
    }
    const ox = ball.x, oy = ball.y;
    ball.x += ball.vx * dt; ball.y += ball.vy * dt;
    ball.z = course.heightAt(ball.x, ball.y);
    ball.rollT += dt; ball.t += dt;

    // cup
    const pin = course.pin;
    if (pin && (s === SURF.GREEN || s === SURF.FRINGE)) {
      // closest approach on this step's segment
      const ex = ball.x - ox, ey = ball.y - oy;
      const l2 = ex * ex + ey * ey;
      let t = l2 > 0 ? ((pin.x - ox) * ex + (pin.y - oy) * ey) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ox + ex * t - pin.x, oy + ey * t - pin.y);
      v = Math.hypot(ball.vx, ball.vy);
      if (d < P.cupRadius && v < P.cupMaxSpeed) {
        ball.x = pin.x; ball.y = pin.y; ball.phase = 'holed'; ball.holed = true; ball.vx = ball.vy = 0; return;
      }
      if (d < P.cupRadius * 0.8 && v < P.lipSpeed && !ball.lipped) {
        ball.lipped = true;
        const a = Math.atan2(ball.vx, ball.vy) + (hashf(ball.t * 31 + ball.x) < 0.5 ? -1 : 1) * (0.4 + hashf(ball.y) * 0.5);
        const nv = v * 0.55;
        ball.vx = Math.sin(a) * nv; ball.vy = Math.cos(a) * nv;
        ball.events.push({ type: 'lip', x: ball.x, y: ball.y });
      }
      if (d > P.cupRadius * 2) ball.lipped = false;
    }
    if (ball.rollT > P.maxRollTime) { ball.phase = 'rest'; ball.vx = ball.vy = 0; }
  }

  // Advance a live ball by dt seconds (substepped). env: {course, wind, trees, windMul}
  function step(ball, dt, env) {
    const course = env.course || FLAT;
    let left = dt;
    while (left > 1e-9 && (ball.phase === 'flight' || ball.phase === 'roll')) {
      const h = Math.min(P.dt, left); left -= h;
      if (ball.phase === 'flight') {
        if (flightStep(ball, h, env)) bounce(ball, course, env);
      } else rollStep(ball, h, course, env);
    }
  }

  // Simulate until the ball first lands. Returns landing + ground track.
  function predict(x, y, z, shot, env, wantPath) {
    const b = newBall(x, y, z);
    launch(b, shot, env.course);
    const path = wantPath ? [] : null;
    const course = env.course || FLAT;
    const e = { course, wind: env.wind, windMul: env.windMul, full: false };
    let n = 0;
    while (n++ < 2400) {
      if (flightStep(b, P.dt, e)) break;
      if (path && n % 6 === 0) path.push({ x: b.x, y: b.y, z: b.z });
    }
    return { x: b.x, y: b.y, carry: Math.hypot(b.x - x, b.y - y), apex: b.maxZ, time: b.t, path };
  }

  // Whole shot on the real course: flight, bounces and roll, until it stops (or holes / finds water).
  // Same physics as the live ball (no trees). Used for the blue power line, roll-out line and hologram.
  //   flight: points in the air before the first landing; ground: bounces + roll after it (z = height)
  function predictFull(x, y, z, shot, env) {
    const b = newBall(x, y, z);
    launch(b, shot, env.course);
    const e = { course: env.course || FLAT, wind: env.wind, windMul: env.windMul, full: false };
    const flight = [{ x, y, z }], ground = [];
    let n = 0, land = null;
    while ((b.phase === 'flight' || b.phase === 'roll') && n++ < 4000) {
      step(b, P.dt, e);
      if (!land && b.landed) { land = { x: b.landX, y: b.landY, z: e.course.heightAt(b.landX, b.landY) }; flight.push(land); ground.push(land); continue; }
      if (n % 3 === 0) (land ? ground : flight).push({ x: b.x, y: b.y, z: b.z });
    }
    const rest = { x: b.x, y: b.y, z: b.z };
    if (land) ground.push(rest); else land = rest;
    return { land, rest, flight, ground, phase: b.phase, carry: b.carry || Math.hypot(land.x - x, land.y - y), apex: b.maxZ };
  }

  // Full simulation on a flat surface (calibration + estimates)
  function simulateTotal(shot, flatCourse) {
    const b = newBall(0, 0, 0);
    launch(b, shot, flatCourse);
    const env = { course: flatCourse, wind: ZERO2, full: false };
    let n = 0;
    while ((b.phase === 'flight' || b.phase === 'roll') && n++ < 6000) step(b, P.dt, env);
    return { carry: b.carry, total: Math.hypot(b.x, b.y), apex: b.maxZ, time: b.t };
  }

  // -------------------------------------------------------- calibration
  // For each club, build a table carry(speed) so power maps linearly to carry.
  const tables = {};
  let puttTable = null;
  function calibrate() {
    for (const c of DATA.CLUBS) {
      if (c.putter) continue;
      const sp = [], ca = [];
      let last = -1, guess = c.carry * 0.05;
      for (let v = 6; v <= 130; v += 2) {
        // spin depends on the carry, which depends on the spin: settle it in a few passes
        let r = null;
        for (let k = 0; k < 3; k++) { r = predict(0, 0, 0, { speed: v, launch: c.launch, dir: 0, back: spinFor(c, guess), side: 0 }, { course: FLAT }); guess = r.carry; }
        if (r.carry <= last) break; // keep monotonic
        sp.push(v); ca.push(r.carry); last = r.carry;
      }
      tables[c.id] = { sp, ca };
      const full = simulateTotal({ speed: speedFor(c, c.carry), launch: c.launch, dir: 0, back: c.spin, side: 0 }, FLAT);
      c.total = full.total; c.apex = full.apex; c.hang = full.time;
    }
    // putting: roll distance on a flat green for initial speed v
    const sp = [], di = [];
    for (let v = 0.05; v <= 16; v += 0.05) {
      const b = newBall(0, 0, 0);
      launchPutt(b, v, 0, FLAT_GREEN);
      let n = 0;
      while (b.phase === 'roll' && n++ < 8000) rollStep(b, P.dt, FLAT_GREEN, {});
      sp.push(v); di.push(b.y);
    }
    puttTable = { sp, di };
  }

  function interp(xs, ys, x) {
    const n = xs.length;
    if (x <= xs[0]) return ys[0] * (x / xs[0]);
    for (let i = 1; i < n; i++) if (x <= xs[i]) {
      const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return ys[i - 1] + (ys[i] - ys[i - 1]) * t;
    }
    const t = (x - xs[n - 2]) / (xs[n - 1] - xs[n - 2]);
    return ys[n - 2] + (ys[n - 1] - ys[n - 2]) * t;
  }
  function speedFor(club, carry) { const t = tables[club.id]; return Math.max(1, interp(t.ca, t.sp, Math.max(0.5, carry))); }
  function puttSpeedFor(dist) { return interp(puttTable.di, puttTable.sp, Math.max(0.05, dist)); }

  return { newBall, launch, launchPutt, step, predict, simulateTotal, predictFull, calibrate, speedFor, puttSpeedFor, spinFor, FLAT, FLAT_GREEN, tables: () => tables };
})();
