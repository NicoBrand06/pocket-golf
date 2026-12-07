'use strict';
/* ===========================================================================
   POCKET TOUR · course.js
   Seeded procedural holes: centerline with doglegs, fairway, green with
   slopes, bunkers, water / void, trees, elevation.  Produces a surface grid
   (physics) and a texture grid (palette index = surface*8 + shade) for the
   Mode-7 renderer.
   =========================================================================== */
const Course = (() => {
  const T = 0.5;            // yards per texel
  const INV_T = 1 / T;

  // ------------------------------------------------------------ randomness
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function hashi(x, y, s) {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise(x, y, s) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hashi(xi, yi, s), b = hashi(xi + 1, yi, s), c = hashi(xi, yi + 1, s), d = hashi(xi + 1, yi + 1, s);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(x, y, s, oct) {
    let t = 0, a = 0.5, f = 1, n = 0;
    for (let i = 0; i < oct; i++) { t += vnoise(x * f, y * f, s + i * 31) * a; n += a; a *= 0.5; f *= 2.03; }
    return t / n;
  }
  const smooth = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

  function themeById(id) { return DATA.THEMES.find(t => t.id === id) || DATA.THEMES[0]; }

  // Par for each of the 18 holes on a themed course (seeded rotation)
  function coursePars(themeId) {
    const pat = DATA.COURSE.parPattern;
    const off = hashStr(themeId + ':pars') % pat.length;
    return pat.map((_, i) => pat[(i + off) % pat.length]);
  }
  function holeSeed(themeId, index) { return hashStr(themeId + ':hole:' + index + ':v1'); }

  // ================================================================ build
  function generate(themeId, seed, par, opts) {
    opts = opts || {};
    const theme = themeById(themeId);
    const rng = mulberry32(seed);
    const R = (a, b) => a + (b - a) * rng();
    const pick = arr => arr[Math.floor(rng() * arr.length)];
    const C = DATA.COURSE;
    const fantasy = !!theme.fantasy;
    const nseed = seed & 0xffff;

    const range = !!opts.range;
    let L, ys, xs;
    if (range) { par = 3; L = 300; }
    else { const lr = C.len[par]; L = Math.round(R(lr[0], lr[1])); }
    const dl = rng() < 0.5 ? -1 : 1;

    // ---- centerline control points (y increasing) ----
    let pts;
    if (range) pts = [[-80, 0], [0, 0], [L + 120, 0]];
    else if (par === 3) { const e = dl * R(0, 12); pts = [[-80, 0], [0, 0], [L * 0.35, 0], [L, e], [L + 100, e]]; }
    else if (par === 4) {
      if (rng() < C.doglegChance) {
        const yb = L * R(0.5, 0.6), off = dl * R(C.doglegOffset[0], C.doglegOffset[1]);
        const fin = off + dl * R(-4, 10);
        pts = [[-80, 0], [0, 0], [yb - 45, 0], [yb + 45, off], [L, fin], [L + 100, fin]];
      } else {
        const w = R(-10, 10), fin = w * 0.4 + R(-8, 8);
        pts = [[-80, 0], [0, 0], [L * 0.5, w], [L, fin], [L + 100, fin]];
      }
    } else {
      const yb1 = R(200, 235), off1 = dl * R(8, 30);
      const yb2 = R(330, 370), off2 = off1 + (rng() < 0.55 ? -dl : dl) * R(14, 34);
      pts = [[-80, 0], [0, 0], [yb1 - 35, 0], [yb1 + 40, off1], [yb2, off1], [yb2 + 60, off2], [L, off2], [L + 100, off2]];
    }
    ys = pts.map(p => p[0]); xs = pts.map(p => p[1]);
    function seg(y) {
      let i = 0;
      while (i < ys.length - 2 && y > ys[i + 1]) i++;
      return i;
    }
    function cx(y) {
      if (y <= ys[0]) return xs[0];
      if (y >= ys[ys.length - 1]) return xs[xs.length - 1];
      const i = seg(y), t = (y - ys[i]) / (ys[i + 1] - ys[i]);
      return xs[i] + (xs[i + 1] - xs[i]) * smooth(t);
    }
    function dcx(y) {
      if (y <= ys[0] || y >= ys[ys.length - 1]) return 0;
      const i = seg(y), t = (y - ys[i]) / (ys[i + 1] - ys[i]);
      return (xs[i + 1] - xs[i]) * 6 * t * (1 - t) / (ys[i + 1] - ys[i]);
    }

    // ---- green ----
    const gx = cx(L), gy = L;
    const grx = range ? 14 : R(C.greenR[0], C.greenR[1]);
    const gry = grx * R(1.0, 1.3);
    const gph1 = R(0, 6.28), gph2 = R(0, 6.28), gw1 = R(0.05, 0.13), gw2 = R(0.03, 0.08);
    function greenE(x, y) {
      const dx = (x - gx) / grx, dy = (y - gy) / gry;
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r > 1.6) return r;
      const a = Math.atan2(dy, dx);
      return r / (1 + gw1 * Math.sin(3 * a + gph1) + gw2 * Math.sin(5 * a + gph2));
    }
    const fringeE = 1 + 1.7 / Math.min(grx, gry);
    // pin: somewhere sensible on the green
    const pa = R(0, Math.PI * 2), pr = R(0.15, 0.55);
    let pin = { x: gx + Math.cos(pa) * grx * pr, y: gy + Math.sin(pa) * gry * pr };
    if (range) pin = { x: gx, y: gy };

    // ---- fairway ----
    const fwHalf = R(C.fairwayHalf[0], C.fairwayHalf[1]) * (theme.fairwayMul || 1) * (range ? 2.6 : 1);
    const fwStart = range ? -20 : par === 3 ? gy - gry - R(18, 30) : R(28, 55);
    const fwEnd = gy - gry * 0.4;
    const fwHalfAt = y => {
      let w = fwHalf * (0.82 + 0.36 * vnoise(y / 70, 3.3, nseed));
      if (par === 3 && !range) w *= 0.7;
      // rounded ends
      const a = (y - fwStart) / 18, b = (fwEnd - y) / 10;
      if (a < 1) w *= Math.sqrt(Math.max(0, a * (2 - a)));
      if (b < 1 && b > 0) w *= Math.max(0.65, Math.sqrt(b * (2 - b)));
      return w;
    };
    const roughW = C.roughWidth * (theme.waste ? 0.55 : 1);
    const oobLat = C.oobLat;

    // ---- bunkers ----
    const bunkers = [];
    if (!range) {
      const cands = [-Math.PI / 2 - 0.7, -Math.PI / 2 + 0.7, Math.PI, 0, Math.PI / 2, -Math.PI / 2];
      const nG = par === 3 ? 2 + (rng() < 0.4 ? 1 : 0) : 1 + Math.floor(rng() * 3);
      for (let i = 0; i < nG; i++) {
        const k = Math.floor(rng() * cands.length);
        const a = cands.splice(k, 1)[0] + R(-0.2, 0.2);
        const br = R(3.5, 6);
        bunkers.push({
          x: gx + Math.cos(a) * (grx + br * 0.75), y: gy + Math.sin(a) * (gry + br * 0.75),
          rx: br * R(1.0, 1.5), ry: br * R(0.8, 1.2), ph: R(0, 6.28),
        });
      }
      if (par >= 4) {
        const nF = Math.floor(rng() * 3);
        for (let i = 0; i < nF; i++) {
          const y = R(215, 262), side = rng() < 0.5 ? -1 : 1;
          bunkers.push({ x: cx(y) + side * (fwHalfAt(y) + R(-3, 3)), y, rx: R(4, 7), ry: R(7, 11), ph: R(0, 6.28) });
        }
      }
      if (par === 5 && rng() < 0.6) {
        const y = R(380, 430), side = rng() < 0.5 ? -1 : 1;
        bunkers.push({ x: cx(y) + side * (fwHalfAt(y) * 0.6), y, rx: R(3, 5), ry: R(4, 7), ph: R(0, 6.28) });
      }
    }
    function inBlob(b, x, y, wob) {
      const dx = (x - b.x) / b.rx, dy = (y - b.y) / b.ry;
      const r2 = dx * dx + dy * dy;
      if (r2 > 1.7) return 9;
      const a = Math.atan2(dy, dx);
      return Math.sqrt(r2) / (1 + wob * Math.sin(2 * a + b.ph) + wob * 0.6 * Math.sin(3 * a + b.ph * 1.7));
    }

    // ---- water / void ----
    const waters = [];
    if (!range && rng() < theme.water) {
      const type = par === 3 ? pick(['front', 'front', 'side']) : pick(['creek', 'side', 'side']);
      if (type === 'front') waters.push({ x: gx + R(-6, 6), y: gy - gry - R(13, 19), rx: R(16, 26), ry: R(7, 11), ph: R(0, 6) });
      else if (type === 'creek') {
        const y = par === 4 ? R(115, 165) : R(300, 340);
        waters.push({ x: cx(y), y, rx: 90, ry: R(5, 8), ph: R(0, 6) });
      } else {
        const y = par === 3 ? gy - R(5, 25) : R(190, 260), side = rng() < 0.5 ? -1 : 1;
        const rx = R(12, 20);
        waters.push({ x: cx(y) + side * (fwHalfAt(y) + rx * 0.55 + 2), y, rx, ry: R(25, 42), ph: R(0, 6) });
      }
    }
    if (fantasy && !range && par >= 4) {
      // a chasm the tee shot has to carry
      const y = R(70, 105);
      waters.push({ x: cx(y), y, rx: 120, ry: R(7, 11), ph: R(0, 6) });
    }
    const oceanSide = theme.ocean ? (rng() < 0.5 ? -1 : 1) : 0;

    // ---- elevation & green slope ----
    const elev = range ? 0 : R(theme.elevation[0], theme.elevation[1]);
    const und = range ? 0.3 : theme.undulation;
    const gsMag = R(theme.greenSlope[0], theme.greenSlope[1]) / 100;
    const gsA = R(0, Math.PI * 2);
    const gsx = Math.cos(gsA) * gsMag, gsy = Math.sin(gsA) * gsMag;
    const bump = { x: gx + R(-0.5, 0.5) * grx, y: gy + R(-0.5, 0.5) * gry, a: R(0.08, 0.22) * (rng() < 0.5 ? -1 : 1), s: R(3.5, 6) };
    const gBase = (fbm(gx / 45, gy / 45, nseed + 7, 3) - 0.5) * 2 * und;
    function heightAt(x, y) {
      const base = elev * smooth(y / Math.max(1, L));
      const dx = (x - gx) / grx, dy = (y - gy) / gry;
      const e = Math.sqrt(dx * dx + dy * dy);
      const gm = 1 - smooth((e - 1.05) / 0.6);
      let h = base;
      if (gm < 1) h += (fbm(x / 45, y / 45, nseed + 7, 3) - 0.5) * 2 * und * (1 - gm);
      if (gm > 0) {
        const bx = x - bump.x, by = y - bump.y;
        const gh = gBase + gsx * (x - gx) + gsy * (y - gy) + bump.a * Math.exp(-(bx * bx + by * by) / (2 * bump.s * bump.s));
        h += gh * gm;
      }
      return h;
    }
    const gradOut = { x: 0, y: 0 };
    function gradAt(x, y) {
      const e = 0.15;
      gradOut.x = (heightAt(x + e, y) - heightAt(x - e, y)) / (2 * e);
      gradOut.y = (heightAt(x, y + e) - heightAt(x, y - e)) / (2 * e);
      return gradOut;
    }

    // ---- analytic surface ----
    function surfAnalytic(x, y, cxy, sec, fw) {
      if (y < -45 || y > gy + gry + 50) return fantasy ? SURF.VOID : SURF.OOB;
      // green / fringe
      if (Math.abs(x - gx) < grx * 1.7 && Math.abs(y - gy) < gry * 1.7) {
        const e = greenE(x, y);
        if (e < 1) return SURF.GREEN;
        if (e < fringeE) return SURF.FRINGE;
      }
      for (let i = 0; i < waters.length; i++) {
        const w = waters[i];
        if (Math.abs(x - w.x) > w.rx * 1.3 || Math.abs(y - w.y) > w.ry * 1.3) continue;
        const e = inBlob(w, x, y, 0.12) + (vnoise(x / 7, y / 7, nseed + 3) - 0.5) * 0.18;
        if (e < 1) return fantasy ? SURF.VOID : SURF.WATER;
      }
      for (let i = 0; i < bunkers.length; i++) {
        const b = bunkers[i];
        if (Math.abs(x - b.x) > b.rx * 1.4 || Math.abs(y - b.y) > b.ry * 1.4) continue;
        if (inBlob(b, x, y, 0.16) < 1) return SURF.SAND;
      }
      if (!range && Math.abs(x) <= 5 && y >= -7 && y <= 5) return SURF.TEE;
      if (range && Math.abs(x) <= 12 && y >= -8 && y <= 5) return SURF.TEE;
      const lat = (x - cxy) / sec, alat = Math.abs(lat);
      if (y > fwStart && y < fwEnd && alat < fw) return SURF.FAIRWAY;
      const behind = y < -31 || y > gy + gry + 25;
      if (!behind && !oceanSide && !fantasy && alat < fwHalf + roughW - 3.2) return SURF.ROUGH;
      const edgeN = (vnoise(x / 9, y / 9, nseed + 11) - 0.5) * 6;
      if (oceanSide && lat * oceanSide > 44 + edgeN) return lat * oceanSide > 52 + edgeN * 1.5 ? SURF.WATER : SURF.BEACH;
      if (fantasy && (alat > fwHalf + roughW * 1.1 + edgeN || (behind && y > gy + gry + 32 + edgeN) || y < -32 + edgeN)) return SURF.VOID;
      if (!behind && alat < fwHalf + roughW + edgeN) return SURF.ROUGH;
      if (alat < oobLat && y > -40 && y < gy + gry + 45) return theme.waste ? SURF.DEEP : SURF.DEEP;
      return SURF.OOB;
    }

    // ---- grid bounds ----
    let minX = Infinity, maxX = -Infinity;
    for (const v of xs) { minX = Math.min(minX, v); maxX = Math.max(maxX, v); }
    const x0 = Math.floor(minX - oobLat - 14), x1 = Math.ceil(maxX + oobLat + 14);
    const y0 = -50, y1 = Math.ceil(gy + gry + 55);
    const tw = Math.ceil((x1 - x0) * INV_T), th = Math.ceil((y1 - y0) * INV_T);
    const surf = new Uint8Array(tw * th);
    const tex = new Uint8Array(tw * th);

    // height grid (1 yd) for lighting
    const HS = 2; // yards per height cell
    const hw = Math.ceil((x1 - x0) / HS) + 2, hh = Math.ceil((y1 - y0) / HS) + 2;
    const hg = new Float32Array(hw * hh);
    for (let j = 0; j < hh; j++) for (let i = 0; i < hw; i++) hg[j * hw + i] = heightAt(x0 + i * HS, y0 + j * HS);

    const sunX = -0.6, sunY = 0.8; // light from the left/back
    for (let j = 0; j < th; j++) {
      const y = y0 + (j + 0.5) * T;
      const cxy = cx(y), d = dcx(y), sec = Math.sqrt(1 + d * d);
      const fw = fwHalfAt(y);
      for (let i = 0; i < tw; i++) {
        const x = x0 + (i + 0.5) * T;
        const s = surfAnalytic(x, y, cxy, sec, fw);
        surf[j * tw + i] = s;
        // lighting from height grid
        const hi = Math.min(hw - 2, Math.max(1, Math.round((x - x0) / HS))), hj = Math.min(hh - 2, Math.max(1, Math.round((y - y0) / HS)));
        const gX = (hg[hj * hw + hi + 1] - hg[hj * hw + hi - 1]) / (2 * HS);
        const gY = (hg[(hj + 1) * hw + hi] - hg[(hj - 1) * hw + hi]) / (2 * HS);
        let light = (gX * sunX + gY * sunY) * (s === SURF.GREEN ? -90 : -40);
        let sh = 4;
        const n = (s === SURF.ROUGH || s === SURF.DEEP || s === SURF.OOB) ? vnoise(x / 3.2, y / 3.2, nseed + 21) : 0.5;
        switch (s) {
          case SURF.FAIRWAY: case SURF.DIRT: {
            sh = (Math.floor((y + 1000) / 7) & 1) ? 4 : 5;
            const lat = Math.abs((x - cxy) / sec);
            if (lat > fw - 1.1) sh = 3;
            break;
          }
          case SURF.TEE: sh = ((Math.floor(x / 2) + Math.floor(y / 2)) & 1) ? 4 : 5; break;
          case SURF.GREEN: sh = ((Math.floor((x - y) / 3.5) + 1000) & 1) ? 4 : 5; break;
          case SURF.FRINGE: sh = 4; break;
          case SURF.ROUGH: sh = n > 0.62 ? 5 : n < 0.36 ? 3 : 4; break;
          case SURF.DEEP: case SURF.OOB: sh = n > 0.6 ? 4 : n < 0.38 ? 2 : 3; break;
          case SURF.SAND: case SURF.BEACH: {
            sh = 5;
            for (const b of bunkers) {
              if (Math.abs(x - b.x) < b.rx * 1.4 && Math.abs(y - b.y) < b.ry * 1.4) {
                const e = inBlob(b, x, y, 0.16);
                if (e > 0.8) sh = y < b.y ? 3 : 6; // near lip in shadow, far face lit
              }
            }
            light = 0;
            break;
          }
          case SURF.WATER: sh = Math.floor(fbm(x / 6, y / 4, nseed + 40, 2) * 16) & 7; light = 0; break;
          case SURF.VOID: sh = Math.floor(fbm(x / 20, y / 20, nseed + 50, 2) * 12) & 7; light = 0; break;
        }
        if (light > 0.5) sh++; else if (light < -0.5) sh--;
        if (light > 1.5) sh++; else if (light < -1.5) sh--;
        sh = clamp(sh, 0, 7);
        tex[j * tw + i] = s * 8 + sh;
      }
    }
    // shoreline foam: water texels next to land get a bright shade
    for (let j = 1; j < th - 1; j++) for (let i = 1; i < tw - 1; i++) {
      const k = j * tw + i;
      if (surf[k] !== SURF.WATER) continue;
      if (surf[k - 1] !== SURF.WATER || surf[k + 1] !== SURF.WATER || surf[k - tw] !== SURF.WATER || surf[k + tw] !== SURF.WATER) tex[k] = SURF.WATER * 8 + 7;
    }
    // void: land edges get a cliff shade so islands read as floating
    if (fantasy) for (let j = 1; j < th; j++) for (let i = 0; i < tw; i++) {
      const k = j * tw + i;
      if (surf[k] === SURF.VOID && surf[k - tw] !== SURF.VOID) tex[k] = SURF.DIRT * 8 + 1;
      else if (surf[k] === SURF.VOID && j > 2 && surf[k - 2 * tw] !== SURF.VOID && surf[k - tw] === SURF.VOID) tex[k] = SURF.DIRT * 8 + 0;
    }

    function surfaceAt(x, y) {
      const i = Math.floor((x - x0) * INV_T), j = Math.floor((y - y0) * INV_T);
      if (i < 0 || j < 0 || i >= tw || j >= th) {
        if (fantasy) return SURF.VOID;
        if (oceanSide && (x - cx(y)) * oceanSide > 0) return SURF.WATER;
        return SURF.OOB;
      }
      return surf[j * tw + i];
    }

    // ---- sprites: trees, tufts, stakes, markers ----
    const sprites = [], trees = [];
    const tset = theme.sprites.trees, fset = theme.sprites.tufts;
    const META = Course.SPRITE_META;
    function addSprite(kind, x, y, scale, z) {
      const m = META[kind];
      const sc = scale || R(0.8, 1.2);
      const sp = { kind, x, y, z: z || 0, h: m.h * sc, flip: rng() < 0.5 };
      sprites.push(sp);
      if (m.r) trees.push({ x, y, h: m.h * sc, r: m.r * sc, trunk: m.trunk * sc });
      return sp;
    }
    const okForTree = s => s === SURF.DEEP || s === SURF.ROUGH || s === SURF.OOB;
    const dens = theme.treeDensity * (range ? 0.5 : 1);
    for (let y = -30; y < gy + gry + 45; y += R(5, 11)) {
      for (const side of [-1, 1]) {
        if (rng() > dens) continue;
        if (oceanSide === side) continue;
        const c = cx(y), sec = Math.sqrt(1 + dcx(y) ** 2);
        const inner = fwHalf + roughW + (rng() < 0.18 ? -R(2, 8) : R(1, 26));
        const x = c + side * inner * sec;
        const s = surfaceAt(x, y);
        if (!okForTree(s)) continue;
        if (Math.hypot(x, y) < 12) continue;
        addSprite(pick(tset), x, y);
      }
    }
    // trees behind the green frame it nicely
    for (let i = 0; i < 6 * dens + 2; i++) {
      const x = gx + R(-40, 40), y = gy + gry + R(16, 40);
      if (okForTree(surfaceAt(x, y))) addSprite(pick(tset), x, y);
    }
    // ground tufts (decor only)
    const ntuft = Math.floor((L / 3) * theme.tuftDensity);
    for (let i = 0; i < ntuft; i++) {
      const y = R(-30, gy + gry + 40), side = rng() < 0.5 ? -1 : 1;
      const x = cx(y) + side * (fwHalf + R(1, oobLat - fwHalf));
      const s = surfaceAt(x, y);
      if (s === SURF.DEEP || s === SURF.ROUGH || s === SURF.BEACH) addSprite(pick(fset), x, y);
    }
    if (theme.night) {
      // lamps around the tee and green
      for (const p of [[-8, -2], [8, -2]]) addSprite('lamp', p[0], p[1], 1);
      for (let a = 0; a < 3; a++) { const an = Math.PI * 0.3 + a * 0.6; addSprite('lamp', gx + Math.cos(an) * (grx + 9), gy + Math.sin(an) * (gry + 9), 1); }
    }
    if (fantasy) {
      for (let i = 0; i < 26; i++) {
        const x = cx(0) + R(-160, 160), y = R(-60, gy + 160), z = R(-26, 12);
        if (surfaceAt(x, y) === SURF.VOID) addSprite('island', x, y, R(0.7, 1.6), z);
      }
    }
    // OOB stakes
    if (!fantasy && !range) {
      for (let y = -20; y < gy + gry + 30; y += 22) {
        for (const side of [-1, 1]) {
          if (oceanSide === side) continue;
          const x = cx(y) + side * oobLat * Math.sqrt(1 + dcx(y) ** 2);
          addSprite('stake', x, y, 1);
        }
      }
    }
    // tee markers
    const tm = range ? 10 : 4;
    addSprite('teemark', -tm, 1.5, 1); addSprite('teemark', tm, 1.5, 1);
    if (range) {
      // target flags at distances
      for (const d of [50, 100, 150, 200, 250]) addSprite('yardflag', (d % 100 === 0 ? -1 : 1) * 14, d, 1).label = d;
    }

    // tree shadows on the texture
    for (const sp of sprites) {
      const m = META[sp.kind];
      if (!m.shadow || sp.z) continue;
      const rr = m.shadow * sp.h / m.h;
      const scx = sp.x + rr * 0.6, scy = sp.y - rr * 0.35;
      for (let yy = scy - rr; yy <= scy + rr; yy += T) for (let xx = scx - rr * 1.3; xx <= scx + rr * 1.3; xx += T) {
        const dx = (xx - scx) / (rr * 1.3), dy = (yy - scy) / rr;
        if (dx * dx + dy * dy > 1) continue;
        const i = Math.floor((xx - x0) * INV_T), j = Math.floor((yy - y0) * INV_T);
        if (i < 0 || j < 0 || i >= tw || j >= th) continue;
        const k = j * tw + i, s = surf[k];
        if (s === SURF.WATER || s === SURF.VOID) continue;
        const sh = tex[k] & 7;
        tex[k] = s * 8 + Math.max(0, sh - 2);
      }
    }

    // yardage along the centerline (for display)
    let yards = 0, px = cx(0), py = 0;
    for (let y = 2; y <= L; y += 2) { const nx = cx(y); yards += Math.hypot(nx - px, y - py); px = nx; py = y; }
    yards = Math.round(yards);

    // wind
    const wspd = range ? R(0, 6) : R(theme.wind[0], theme.wind[1]);
    const wdir = R(0, Math.PI * 2);
    const wyps = wspd * DATA.PHYSICS.mphToYps;

    // point on the centerline about `dist` yards from (bx,by), further down the hole
    function targetAlong(bx, by, dist) {
      let best = null;
      for (let y = Math.max(by, -10); y <= gy; y += 1) {
        const x = cx(y);
        if (Math.hypot(x - bx, y - by) >= dist) { best = { x, y }; break; }
      }
      return best || { x: pin.x, y: pin.y };
    }

    return {
      themeId, theme, seed, par, L, yards, range,
      tee: { x: 0, y: 0 }, pin, green: { x: gx, y: gy, rx: grx, ry: gry },
      wind: { speed: wspd, dir: wdir, x: Math.sin(wdir) * wyps, y: Math.cos(wdir) * wyps },
      elev, oceanSide, fantasy,
      grid: { x0, y0, tw, th, T, surf, tex, x1, y1 },
      sprites, trees, bunkers, waters,
      surfaceAt, heightAt, gradAt, cx, targetAlong,
      fwHalf, oobLat,
    };
  }

  return { generate, coursePars, holeSeed, hashStr, mulberry32, vnoise, hashi, themeById, T };
})();

// Sprite metadata: world height (yd), collision radius (canopy), trunk radius, shadow radius
Course.SPRITE_META = {
  pine:     { h: 12,  r: 2.2, trunk: 0.5, shadow: 3.0 },
  oak:      { h: 10,  r: 3.4, trunk: 0.6, shadow: 4.0 },
  birch:    { h: 11,  r: 2.0, trunk: 0.4, shadow: 2.6 },
  palm:     { h: 11,  r: 2.2, trunk: 0.4, shadow: 2.4 },
  cactus:   { h: 4.5, r: 1.0, trunk: 0.5, shadow: 1.2 },
  mushroom: { h: 7,   r: 3.0, trunk: 0.7, shadow: 3.2 },
  crystal:  { h: 4,   r: 1.2, trunk: 0.8, shadow: 1.2 },
  lamp:     { h: 4.5, r: 0,   trunk: 0,   shadow: 0 },
  bush:     { h: 1.6, r: 0,   trunk: 0,   shadow: 1.2 },
  rock:     { h: 1.2, r: 0,   trunk: 0,   shadow: 0.9 },
  tuft:     { h: 0.5, r: 0,   trunk: 0,   shadow: 0 },
  grass:    { h: 0.9, r: 0,   trunk: 0,   shadow: 0 },
  flower:   { h: 0.5, r: 0,   trunk: 0,   shadow: 0 },
  scrub:    { h: 0.9, r: 0,   trunk: 0,   shadow: 0.6 },
  firefly:  { h: 0.6, r: 0,   trunk: 0,   shadow: 0 },
  stake:    { h: 1.0, r: 0,   trunk: 0,   shadow: 0 },
  teemark:  { h: 0.35, r: 0,  trunk: 0,   shadow: 0 },
  island:   { h: 12,  r: 0,   trunk: 0,   shadow: 0 },
  yardflag: { h: 3,   r: 0,   trunk: 0,   shadow: 0 },
};
