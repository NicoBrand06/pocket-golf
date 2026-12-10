'use strict';
/* ===========================================================================
   POCKET TOUR · render.js
   ---------------------------------------------------------------------------
   STYLE GUIDE  (every asset follows this; the numbers live in DATA.STYLE)
   1. ONE PIXEL GRID. The whole frame (world, sprites, golfer, ball, effects
      AND the UI) is drawn into one game-pixel buffer, then upscaled once by a
      whole number (PX device pixels per game pixel) with smoothing off.
      PX is picked so the short side of the screen is ~DATA.STYLE.shortSide
      game pixels (about 300). Nothing else is ever scaled.
   2. NO SCALED SPRITES. Trees, rocks, clouds, the golfer and the ball are
      rasterised at the exact pixel size they appear on screen (cached by
      size). A close-up gets MORE pixels, never bigger pixels.
   3. WHOLE PIXELS ONLY. Every draw call is snapped to integer coordinates.
      No anti-aliased arcs or strokes: circles/lines use pixel routines.
      No alpha blending in sprites or UI: translucency is an ordered 4x4
      Bayer dither (each pixel is fully coloured or untouched). The only
      blends are fixed-strength terrain overlays (ball shadow, cup, trail)
      and full-screen dims/fades, which darken every pixel evenly.
   4. PALETTE. Every material is a 3-tone ramp built by darkOf / base /
      lightOf (shadows lean cool, highlights warm); terrain uses the theme
      ramps + distance fog levels; UI uses the COL set in game.js on solid
      navy panels.
   5. SHADING. 2-3 tones per material, light from the TOP-LEFT.
   6. OUTLINE. Objects (trees, rocks, golfer, ball, flag) get a 1-game-pixel
      dark outline. Terrain, particles and objects under 5 px get none.
      UI panels get a 1-game-pixel light border.
   =========================================================================== */
const Render = (() => {
  let canvas, sctx, ctx, dpr = 1, W = 0, H = 0, PX = 2;
  let buf, bctx, bw = 0, bh = 0, PS = 2, img = null, buf32 = null;
  let F = 200;
  let theme = null, course = null;
  const pal = new Uint32Array(16 * 128);
  let baseCols = [];
  let fogRGB = [0, 0, 0];
  let skyBuf = null, skyHor = -1;
  let hillFar = null, hillNear = null;
  let spr = {};
  let clouds = [], stars = [];
  let minimap = null;
  let waterPhase = -1;
  let outL = 0, outR = 0, outB = 0;
  const detailOK = new Uint8Array(16);
  [SURF.ROUGH, SURF.FAIRWAY, SURF.SAND, SURF.DEEP, SURF.OOB, SURF.TEE, SURF.BEACH, SURF.FRINGE].forEach(s => detailOK[s] = 1);
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const TAU = Math.PI * 2;

  // ------------------------------------------------------------ colours
  function rgb(hex) {
    if (Array.isArray(hex)) return hex;
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const clamp255 = v => v < 0 ? 0 : v > 255 ? 255 : v | 0;
  const pack = c => ((255 << 24) | (clamp255(c[2]) << 16) | (clamp255(c[1]) << 8) | clamp255(c[0])) >>> 0;
  const css = (c, a) => a === undefined ? `rgb(${clamp255(c[0])},${clamp255(c[1])},${clamp255(c[2])})` : `rgba(${clamp255(c[0])},${clamp255(c[1])},${clamp255(c[2])},${a})`;
  // shadows lean cool, highlights lean warm: a cohesive "modern pixel" ramp
  function darkOf(c) { return [c[0] * 0.5 + 4, c[1] * 0.58 + 6, c[2] * 0.7 + 22]; }
  function lightOf(c) { return [c[0] * 1.13 + 24, c[1] * 1.1 + 18, c[2] * 1.0 + 8]; }
  function ramp(c, k) { // k 0..7, 4 = base
    if (k < 4) return mix(darkOf(c), c, k / 4);
    return mix(c, lightOf(c), (k - 4) / 3.2);
  }

  // ----------------------------------------------------------- setup
  function init(cv) {
    canvas = cv; sctx = canvas.getContext('2d');
    buf = document.createElement('canvas'); bctx = buf.getContext('2d');
    ctx = ui;
    resize();
  }

  function resize() {
    dpr = Math.min(3, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    const dw = Math.round(W * dpr), dh = Math.round(H * dpr);
    canvas.width = dw; canvas.height = dh;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    // ONE pixel size: a whole number of device pixels per game pixel
    const ST = DATA.STYLE;
    PX = Math.max(1, Math.round(Math.min(dw, dh) / ST.shortSide));
    while (PX < 64 && Math.ceil(dw / PX) * Math.ceil(dh / PX) > ST.maxPixels) PX++;
    PS = PX / dpr;   // CSS px per game pixel (pointer input)
    bw = Math.ceil(dw / PX); bh = Math.ceil(dh / PX);
    buf.width = bw; buf.height = bh;
    bctx.imageSmoothingEnabled = false;
    img = bctx.createImageData(bw, bh); buf32 = new Uint32Array(img.data.buffer);
    F = Math.min(bw * 0.9, bh * 1.25);
    skyHor = -1;
  }
  // the single upscale of the frame
  function present() {
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.imageSmoothingEnabled = false;
    sctx.drawImage(buf, 0, 0, bw, bh, 0, 0, bw * PX, bh * PX);
  }

  // ---- UI drawing context: lands on the game buffer, snapped to whole pixels;
  // translucent colours become ordered dither.
  const patCache = new Map();
  function parseCol(v) {
    if (typeof v !== 'string') return null;
    if (v[0] === '#') return { c: rgb(v), a: 1 };
    const m = v.match(/rgba?\(([^)]+)\)/); if (!m) return null;
    const n = m[1].split(',').map(Number);
    return { c: [n[0], n[1], n[2]], a: n.length > 3 ? n[3] : 1 };
  }
  function ditherStyle(c, a) {
    const lv = Math.max(0, Math.min(16, Math.round(a * 16)));
    if (lv >= 15) return css(c);
    if (lv <= 0) return null;
    const key = (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + '|' + lv;
    let pt = patCache.get(key);
    if (!pt) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 4;
      const x = cv.getContext('2d'); x.fillStyle = css(c);
      for (let i = 0; i < 16; i++) if (BAYER[i] < lv) x.fillRect(i & 3, i >> 2, 1, 1);
      pt = bctx.createPattern(cv, 'repeat'); patCache.set(key, pt);
    }
    return pt;
  }
  const ui = {
    _fs: '#000', _ga: 1, _st: '#000',
    get fillStyle() { return this._fs; }, set fillStyle(v) { this._fs = v; this._upd(); },
    get globalAlpha() { return this._ga; }, set globalAlpha(v) { this._ga = v; this._upd(); },
    _upd() { const c = parseCol(this._fs); this._c = c; this._st = c ? ditherStyle(c.c, c.a * this._ga) : this._fs; },
    fillRect(x, y, w, h) {
      if (!(w > 0) || !(h > 0)) return;
      const x0 = Math.round(x), y0 = Math.round(y);
      const c = this._c, a = c ? c.a * this._ga : 1;
      if (c && a < 0.94 && w * h >= bw * bh * 0.5) {   // screen dim: darken every pixel evenly (no dither texture)
        bctx.globalAlpha = a; bctx.fillStyle = css(c.c); bctx.fillRect(x0, y0, Math.round(x + w) - x0, Math.round(y + h) - y0); bctx.globalAlpha = 1;
        return;
      }
      if (!this._st) return;
      bctx.fillStyle = this._st;
      bctx.fillRect(x0, y0, Math.max(1, Math.round(x + w) - x0), Math.max(1, Math.round(y + h) - y0));
    },
    drawImage(im, a, b, c, d, e, f, g, h) {
      if (this._ga < 0.5) return;
      if (c === undefined) bctx.drawImage(im, Math.round(a), Math.round(b));
      else if (e === undefined) bctx.drawImage(im, Math.round(a), Math.round(b), Math.round(c), Math.round(d));
      else bctx.drawImage(im, a, b, c, d, Math.round(e), Math.round(f), Math.round(g), Math.round(h));
    },
    save() { bctx.save(); }, restore() { bctx.restore(); }, beginPath() { bctx.beginPath(); },
    rect(x, y, w, h) { bctx.rect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); }, clip() { bctx.clip(); },
    get imageSmoothingEnabled() { return false; }, set imageSmoothingEnabled(v) { },
  };
  // pixel primitives for the UI
  function disc(cx, cy, r, col) {
    ui.fillStyle = col;
    if (r < 0.75) { ui.fillRect(cx - 0.5, cy - 0.5, 1, 1); return; }
    for (let y = -Math.ceil(r); y <= Math.ceil(r); y++) {
      const w = Math.sqrt(Math.max(0, r * r - (y + 0) * (y + 0)));
      if (w < 0.5) continue;
      ui.fillRect(Math.round(cx - w), Math.round(cy) + y, Math.round(w * 2), 1);
    }
  }
  function ring(cx, cy, r, col, dash, phase) {
    ui.fillStyle = col;
    const n = Math.max(8, Math.ceil(r * 6.3));
    let lx = null, ly = null;
    for (let i = 0; i < n; i++) {
      if (dash && (Math.floor(i / dash + (phase || 0)) & 1)) continue;
      const a = i / n * TAU, x = Math.round(cx + Math.cos(a) * r), y = Math.round(cy + Math.sin(a) * r);
      if (x === lx && y === ly) continue; lx = x; ly = y;
      ui.fillRect(x, y, 1, 1);
    }
  }
  function pline(x0, y0, x1, y1, col, gap, size) {
    ui.fillStyle = col; size = size || 1;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= n; i++) {
      if (gap && (i % (gap * 2)) >= gap) continue;
      const t = i / n;
      ui.fillRect(Math.round(x0 + (x1 - x0) * t - (size - 1) / 2), Math.round(y0 + (y1 - y0) * t - (size - 1) / 2), size, size);
    }
  }
  function dim(a, col) { ui.fillStyle = 'rgba(' + (col || '6,8,24') + ',' + a + ')'; ui.fillRect(0, 0, bw, bh); }



  // --------------------------------------------------------- theme
  function setTheme(th) {
    if (theme === th) return;
    theme = th;
    fogRGB = rgb(th.fog);
    baseCols = new Array(128);
    for (let s = 0; s < 16; s++) {
      const c = rgb(th.ground[s] || th.ground[0]);
      for (let k = 0; k < 8; k++) baseCols[s * 8 + k] = ramp(c, k);
    }
    // water ramp
    const wc = rgb(th.ground[SURF.WATER]), wl = rgb(th.waterLight);
    for (let k = 0; k < 8; k++) baseCols[SURF.WATER * 8 + k] = k < 6 ? mix(darkOf(wc), wc, k / 5) : mix(wc, wl, (k - 5) / 2);
    // void: dreamy gradient
    const vc = rgb(th.ground[SURF.VOID]);
    for (let k = 0; k < 8; k++) baseCols[SURF.VOID * 8 + k] = mix(darkOf(vc), mix(vc, fogRGB, 0.5), k / 7);
    buildPalette();
    waterPhase = -1;
    outB = SURF.OOB * 8 + 3;
    outL = outR = th.fantasy ? SURF.VOID * 8 + 2 : SURF.OOB * 8 + 3;
    buildHills();
    buildSprites();
    buildClouds();
    skyHor = -1;
  }

  function buildPalette() {
    for (let l = 0; l < 16; l++) {
      const t = Math.pow(l / 15, 1.15) * 0.92;
      for (let i = 0; i < 128; i++) pal[l * 128 + i] = pack(mix(baseCols[i] || [0, 0, 0], fogRGB, t));
    }
  }
  const WATER_PAT = [1, 2, 3, 3, 2, 2, 4, 6];
  function cycleWater(time) {
    const ph = Math.floor(time * 3.5) & 7;
    if (ph === waterPhase) return;
    waterPhase = ph;
    const base = SURF.WATER * 8;
    const cols = [];
    for (let k = 0; k < 7; k++) cols.push(baseCols[base + WATER_PAT[(k + ph) & 7]]);
    cols.push(baseCols[base + 7]); // foam stays
    for (let l = 0; l < 16; l++) {
      const t = Math.pow(l / 15, 1.15) * 0.92;
      for (let k = 0; k < 8; k++) pal[l * 128 + base + k] = pack(mix(cols[k], fogRGB, t));
    }
  }

  // --------------------------------------------------------- sky + hills
  function buildSky(hor) {
    skyHor = hor;
    skyBuf = new Uint32Array(bw * Math.max(1, hor));
    const s0 = rgb(theme.sky[0]), s1 = rgb(theme.sky[1]), s2 = rgb(theme.sky[2]);
    const N = 14;
    const bands = [];
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1);
      let c = t < 0.55 ? mix(s0, s1, t / 0.55) : mix(s1, s2, (t - 0.55) / 0.45);
      if (t > 0.9) c = mix(c, fogRGB, (t - 0.9) / 0.1 * 0.7);
      bands.push(pack(c));
    }
    for (let y = 0; y < hor; y++) {
      const L = (y / Math.max(1, hor - 1)) * (N - 1);
      const lo = Math.floor(L), fr = L - lo;
      for (let x = 0; x < bw; x++) {
        const th = BAYER[(y & 3) * 4 + (x & 3)] / 16;
        skyBuf[y * bw + x] = bands[Math.min(N - 1, fr > th ? lo + 1 : lo)];
      }
    }
  }

  function profile(seed, ks, pow) {
    const r = Course.mulberry32(seed);
    const comps = ks.map(k => ({ k, a: 1 / Math.pow(k, pow), p: r() * TAU }));
    const out = new Float32Array(1024);
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < 1024; i++) {
      const a = i / 1024 * TAU;
      let v = 0;
      for (const c of comps) v += Math.sin(a * c.k + c.p) * c.a;
      out[i] = v; mn = Math.min(mn, v); mx = Math.max(mx, v);
    }
    for (let i = 0; i < 1024; i++) out[i] = (out[i] - mn) / (mx - mn);
    return out;
  }
  function buildHills() {
    const st = theme.hillStyle, seed = Course.hashStr(theme.id + 'hills');
    hillFar = profile(seed, [2, 3, 5, 7, 11, 17, 29, 41], 0.9);
    hillNear = profile(seed + 99, [3, 4, 9, 13, 19, 31, 53, 77], 0.75);
    for (let i = 0; i < 1024; i++) {
      let f = hillFar[i], n = hillNear[i];
      if (st === 'peaks') f = Math.pow(f, 1.5) * 1.4 + 0.1;
      if (st === 'mesa') f = f > 0.55 ? 0.95 - (1 - f) * 0.15 : f * 0.35;
      if (st === 'dunes') { f = f * 0.55; n = n * 0.5; }
      if (st === 'treeline') n = n * 0.6 + 0.35 + 0.18 * Math.abs(Math.sin(i * 0.9)) * (0.5 + 0.5 * Math.sin(i * 0.13));
      hillFar[i] = f; hillNear[i] = n;
    }
  }
  function drawHills(cam, hor) {
    const far = pack(mix(rgb(theme.hillsFar), fogRGB, 0.35));
    const farLit = pack(mix(lightOf(rgb(theme.hillsFar)), fogRGB, 0.3));
    const snow = pack(mix([245, 248, 255], fogRGB, 0.15));
    const near = pack(rgb(theme.hillsNear));
    const nearLit = pack(lightOf(rgb(theme.hillsNear)));
    const farAmp = bh * (theme.hillStyle === 'peaks' ? 0.13 : 0.095), nearAmp = bh * 0.05;
    const islands = theme.hillStyle === 'islands';
    const rxv = Math.cos(cam.heading), ryv = -Math.sin(cam.heading);
    const nearOff = ((cam.x * rxv + cam.y * ryv) * 0.25) | 0;
    for (let col = 0; col < bw; col++) {
      const a = cam.heading + Math.atan((col + 0.5 - bw / 2) / F);
      const idx = ((((a / TAU) * 1024) % 1024) + 1024) % 1024 | 0;
      const pf = hillFar[idx], pn = hillNear[(idx + nearOff + 4096) & 1023];
      if (islands) {
        if (pf < 0.5) continue;
        const k = (pf - 0.5) * 2;
        const top = (hor - farAmp * 1.2 - k * farAmp * 0.4) | 0;
        const bot = (hor - farAmp * 1.2 + k * farAmp * 0.6) | 0;
        for (let y = Math.max(0, top); y < Math.min(hor, bot); y++) buf32[y * bw + col] = y < top + 2 ? farLit : far;
        continue;
      }
      const topF = (hor - pf * farAmp) | 0, topN = (hor - pn * nearAmp) | 0;
      const start = Math.max(0, Math.min(topF, topN));
      for (let y = start; y < hor; y++) {
        let c;
        if (y >= topN) c = y === topN ? nearLit : near;
        else if (theme.hillStyle === 'peaks' && pf > 0.62 && y < topF + (pf - 0.62) * farAmp * 0.9) c = snow;
        else c = y < topF + 1 ? farLit : far;
        buf32[y * bw + col] = c;
      }
    }
  }

  function buildClouds() {
    const r = Course.mulberry32(Course.hashStr(theme.id + 'clouds'));
    clouds = [];
    for (let i = 0; i < theme.cloudCount; i++) clouds.push({ a: r() * TAU, e: 0.35 + r() * 0.55, s: 0.6 + r() * 0.8, v: (r() * 0.5 + 0.5) * 0.004, k: i % 3 });
    stars = [];
    if (theme.night) for (let i = 0; i < 220; i++) stars.push({ a: r() * TAU, e: r(), b: r() });
  }

  // ------------------------------------------------------ sprite painting
  // Sprites are designed on a small grid in "design units" and rasterised at
  // exactly the pixel height they are shown at (SC = pixels per design unit).
  let SC = 2;
  function paint(w, h) {
    const W2 = Math.max(1, Math.round(w * SC)), H2 = Math.max(1, Math.round(h * SC));
    const px = new Array(W2 * H2).fill(null);
    const set = (x, y, c) => { x = Math.floor(x); y = Math.floor(y); if (c && x >= 0 && y >= 0 && x < W2 && y < H2) px[y * W2 + x] = c; };
    const fill = fn => { for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) { const c = fn((x + 0.5) / SC, (y + 0.5) / SC, x, y); if (c) px[y * W2 + x] = c; } };
    const line = (x0, y0, x1, y1, th, c) => {
      const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * SC * 2) + 1, r = Math.max(0.5, th * SC / 2);
      for (let i = 0; i <= n; i++) {
        const t = i / n, cx = (x0 + (x1 - x0) * t) * SC, cy = (y0 + (y1 - y0) * t) * SC;
        const col = typeof c === 'function' ? c(t) : c;
        for (let yy = -r; yy < r; yy++) for (let xx = -r; xx < r; xx++) set(cx + xx, cy + yy, col);
      }
    };
    return { w: W2, h: H2, px, set, fill, line };
  }
  function outline(sp, col) {
    const { w, h, px } = sp, out = px.slice();
    if (h < 5) return sp;   // style rule: no outline under 5 px
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (px[y * w + x]) continue;
      if ((x > 0 && px[y * w + x - 1]) || (x < w - 1 && px[y * w + x + 1]) || (y > 0 && px[(y - 1) * w + x]) || (y < h - 1 && px[(y + 1) * w + x])) out[y * w + x] = col;
    }
    sp.px = out; return sp;
  }
  function toCanvas(sp, l) {
    const c = document.createElement('canvas'); c.width = sp.w; c.height = sp.h;
    const x = c.getContext('2d'), id = x.createImageData(sp.w, sp.h), d = id.data;
    const t = [0, 0.28, 0.55, 0.8][l];
    for (let i = 0; i < sp.px.length; i++) {
      const p = sp.px[i]; if (!p) continue;
      if (p[3] !== undefined && p[3] < 255 && BAYER[(((i / sp.w) | 0) & 3) * 4 + ((i % sp.w) & 3)] >= p[3] / 16) continue;   // dither, no alpha
      const m = mix(p, fogRGB, t);
      d[i * 4] = m[0]; d[i * 4 + 1] = m[1]; d[i * 4 + 2] = m[2]; d[i * 4 + 3] = 255;
    }
    x.putImageData(id, 0, 0);
    return c;
  }
  const DESIGN_H = { pine: 40, oak: 34, birch: 34, palm: 42, cactus: 30, bush: 10, scrub: 10, rock: 9, tuft: 6, grass: 11, flower: 6, firefly: 3, mushroom: 28, crystal: 20, lamp: 26, stake: 9, teemark: 3, yardflag: 24, island: 28 };
  const perf = { map: 0, sprite: 0, golfer: 0, golferMs: 0, spriteMs: 0, mapMs: 0 };   // debug counters: expensive repaints (shown with ?debug=1)
  /* Sprite cache. Heights snap to a ladder of sizes: every pixel up to 32 px, then steps of
     about 3% (2 px from 64, 3 px from 96 ...). Each size is still painted on the game grid
     and drawn 1:1, so it stays pixel-crisp; there are just far fewer sizes to paint.
     Sizes a hole needs are painted ahead of time in spare frame time (prewarmSprites),
     and old sizes are evicted least-recently-used once the cache holds SPR_MAX_PX pixels. */
  const sprCache = new Map(); let paintBudget = 0, sprFrame = 0, sprPixels = 0;
  const SPR_PAINTS_PER_FRAME = 4, SPR_MAX_PX = 6e6;
  const sprSize = h => { h = Math.max(1, Math.round(h)); if (h <= 32) return h; const st = Math.floor(h / 32); return Math.round(h / st) * st; };
  function paintSpriteSize(kind, H0, lv, key) {
    SC = H0 / (DESIGN_H[kind] || 10);
    perf.sprite++; const pt0 = performance.now();
    const c = toCanvas(paintSprite(kind), lv);
    perf.spriteMs += performance.now() - pt0;
    c._u = sprFrame; sprPixels += c.width * c.height;
    sprCache.set(key, c);
    if (sprPixels > SPR_MAX_PX) evictSprites();
    return c;
  }
  function evictSprites() {   // drop the least recently used quarter
    const all = [...sprCache.entries()].sort((a, b) => a[1]._u - b[1]._u);
    for (let i = 0; i < all.length && sprPixels > SPR_MAX_PX * 0.75; i++) {
      const c = all[i][1]; if (c._u === sprFrame) continue;
      sprCache.delete(all[i][0]); sprPixels -= c.width * c.height;
    }
  }
  function getSprite(kind, hpx, lv) {
    const H0 = sprSize(hpx);
    let key = kind + '|' + H0 + '|' + lv, c = sprCache.get(key);
    if (c) { c._u = sprFrame; return c; }
    if (paintBudget <= 0) {   // too many new sizes this frame: borrow the nearest cached size (drawn 1:1)
      for (let d = 1; d <= 12; d++) for (const s2 of [sprSize(H0 - d), sprSize(H0 + d)]) { c = sprCache.get(kind + '|' + s2 + '|' + lv); if (c) { c._u = sprFrame; return c; } }
    }
    paintBudget--;
    return paintSpriteSize(kind, H0, lv, key);
  }
  // Every sprite size the hole will need, seen from stations along the fairway, nearest the tee first.
  let warmQ = [], warmKey = '', warmGen = 0;
  function buildWarmQueue() {
    const seen = new Set(), q = [], fogS = theme.fogStart, fogR = theme.fogEnd - theme.fogStart, pin = course.pin;
    const add = (kind, hpx, f) => {
      if (hpx < 0.8) return;
      const H0 = sprSize(hpx), lv = Math.max(0, Math.min(3, Math.floor((f - fogS) / fogR * 4))), key = kind + '|' + H0 + '|' + lv;
      if (!seen.has(key)) { seen.add(key); q.push([kind, H0, lv, key]); }
    };
    for (let y = -8; y < pin.y; y += 15) {
      const cx = course.cx(Math.max(0, y)), hd = Math.atan2(pin.x - cx, pin.y - y);
      const fx = Math.sin(hd), fy = Math.cos(hd), rx = Math.cos(hd), ry = -Math.sin(hd);
      for (const sp of course.sprites) {
        const dx = sp.x - cx, dy = sp.y - y, f = dx * fx + dy * fy;
        if (f < 0.6 || f > 700 || Math.abs(dx * rx + dy * ry) > f * (bw / F) * 0.6 + 15) continue;
        add(sp.kind, sp.h * F / f, f);
      }
    }
    warmQ = q.reverse();   // pop() from the end = tee first
  }
  function prewarmSprites(ms) {
    const k = warmGen + '|' + bw + '|' + F;
    if (k !== warmKey) { warmKey = k; buildWarmQueue(); }
    const t0 = performance.now();
    while (warmQ.length && performance.now() - t0 < ms) {
      const [kind, H0, lv, key] = warmQ.pop();
      if (!sprCache.has(key)) paintSpriteSize(kind, H0, lv, key);
    }
  }
  const cloudCache = new Map();
  function getCloud(k, hpx) {
    const H0 = Math.max(2, Math.round(hpx)), key = k + '|' + H0;
    let c = cloudCache.get(key); if (c) return c;
    SC = H0 / [16, 20, 12][k];
    c = paintCloud(k); cloudCache.set(key, c); return c;
  }
  // dithered glow (night lamps, fireflies, ball): solid pixels, density falls off
  const glowCache = new Map();
  function getGlow(size) {
    size = Math.max(3, Math.round(size) | 1);
    let c = glowCache.get(size); if (c) return c;
    c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d'), r = size / 2;
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      const d = Math.hypot(i + 0.5 - r, j + 0.5 - r) / r; if (d >= 1) continue;
      const dens = (1 - d) * (1 - d) * 0.9;
      if (BAYER[(j & 3) * 4 + (i & 3)] / 16 < dens) { x.fillStyle = d < 0.35 ? '#e8fff4' : '#9ef0d8'; x.fillRect(i, j, 1, 1); }
    }
    glowCache.set(size, c); return c;
  }
  function hash2(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
  const dith = (x, y) => BAYER[(y & 3) * 4 + (x & 3)] / 16;

  function leafShade(v, x, y, cols) {
    v += (hash2(x, y) - 0.5) * 0.3;
    const t = dith(x, y) * 0.3 - 0.15;
    // style rule: 3 tones per material (light from the top-left)
    if (v + t > 0.42) return cols.light;
    if (v + t > -0.2) return cols.mid;
    return cols.dark;
  }
  function barkAt(rel, w, x, y, c) {
    const t = rel / w;
    let col = t > 0.62 ? darkOf(c) : t < 0.22 ? lightOf(c) : c;
    if (hash2(x, y >> 2) < 0.2) col = darkOf(c);   // bark grain uses the dark tone (still 3 tones)
    return col;
  }
  function inCircles(X, Y, circ) {
    for (const c of circ) { const dx = X - c[0], dy = Y - c[1]; if (dx * dx + dy * dy < c[2] * c[2]) return true; }
    return false;
  }
  // leafy clumps: each 2.4-unit cell is a little ball of leaves lit from the top-left
  function clumpV(X, Y) {
    const s = 2.4, row = Math.floor(Y / s), off = (row & 1) * 0.5;
    const cx = (X / s + off) % 1, cy = (Y / s) % 1;
    return -((cx - 0.45) * 0.7 + (cy - 0.4) * 0.9) * 0.9 - ((cx - 0.5) ** 2 + (cy - 0.5) ** 2) * 0.6;
  }

  function paintSprite(kind) {   // returns a pixel array at the current SC
    const tc = theme.tree;
    const cols = { dark: rgb(tc.dark), mid: rgb(tc.mid), light: rgb(tc.light), trunk: rgb(tc.trunk) };
    cols.hi = lightOf(cols.light); cols.deep = darkOf(cols.dark);
    const outlineC = mix(cols.dark, [10, 10, 30], 0.55);
    const g = theme.ground;
    let sp;
    switch (kind) {
      case 'pine': {
        sp = paint(22, 40);
        sp.fill((X, Y, x, y) => {
          for (let i = 0; i < 4; i++) {
            const ty = 1 + i * 7.6, hw = 3 + i * 2.4;
            if (Y < ty || Y >= ty + 11 || Y >= 35) continue;
            const t = (Y - ty) / 11;
            const jag = (0.5 + 0.5 * Math.sin(X * 2.6 + i * 1.7)) * t;
            const w = 0.6 + t * hw - jag * 0.9;
            const d = X - 11;
            if (Math.abs(d) > w) continue;
            let v = -d / w * 0.75 + (1 - t) * 0.3 + ((((x >> 1) + (y >> 1)) & 1) ? 0.07 : -0.07);
            if (t > 0.78 && Math.abs(d) > w - 2.4) v -= 0.7;
            return leafShade(v, x, y, cols);
          }
          if (X >= 10 && X < 12.2 && Y >= 30) return barkAt(X - 10, 2.2, x, y, cols.trunk);
          return null;
        });
        outline(sp, outlineC);
        break;
      }
      case 'oak': case 'birch': {
        const birch = kind === 'birch';
        sp = paint(30, 34);
        const circ = birch ? [[15, 11, 7], [11, 15, 5], [19, 14, 5.5], [15, 5, 5]] : [[15, 12, 10], [7, 16, 7], [23, 16, 7.5], [13, 5, 7], [21, 8, 6]];
        const lc = birch ? { deep: cols.dark, dark: cols.mid, mid: cols.light, light: lightOf(cols.light), hi: lightOf(lightOf(cols.light)) } : cols;
        sp.fill((X, Y, x, y) => {
          if (inCircles(X, Y, circ)) {
            const nx = (X - 15) / 13, ny = (Y - 12) / 12;
            return leafShade(-(nx * 0.6 + ny * 0.8) + clumpV(X, Y) + 0.1, x, y, lc);
          }
          if (birch) {
            if (X >= 14 && X < 16 && Y >= 16) { if (hash2(x, y >> 1) < 0.22) return [40, 40, 44]; return X > 15.2 ? [200, 198, 188] : [236, 234, 224]; }
            return null;
          }
          // trunk with flared roots and two branches
          const flare = Y > 30 ? (Y - 30) * 0.6 : 0;
          if (Y >= 19 && X >= 13 - flare && X < 17 + flare) return barkAt(X - 13 + flare, 4 + flare * 2, x, y, cols.trunk);
          if (Y >= 20 && Y < 26 && Math.abs((X - 13) + (Y - 20) * 0.8) < 0.8 && X < 13) return cols.trunk;
          return null;
        });
        outline(sp, outlineC);
        break;
      }
      case 'palm': {
        sp = paint(28, 42);
        sp.fill((X, Y, x, y) => {
          if (Y < 10 || Y >= 42) return null;
          const cx = 14 + Math.sin((Y - 10) * 0.07) * 3, d = X - cx;
          if (d < -1.1 || d >= 1.3) return null;
          let c = ((Y * 1.4) % 2) < 0.5 ? darkOf(cols.trunk) : cols.trunk;
          if (d > 0.45) c = darkOf(c); else if (d < -0.5) c = lightOf(c);
          return c;
        });
        for (let k = 0; k < 8; k++) {
          const a = -Math.PI + k * (Math.PI / 7) + 0.05;
          const pts = [];
          for (let t = 0; t <= 1.001; t += 0.1) pts.push([15 + Math.cos(a) * t * 13, 10 + Math.sin(a) * t * 7 + t * t * 9]);
          for (let i = 1; i < pts.length; i++) {
            const t = i / pts.length;
            sp.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], 1.4 * (1 - t) + 0.5, t < 0.4 ? cols.mid : cols.dark);
            const nx = -(pts[i][1] - pts[i - 1][1]), ny = pts[i][0] - pts[i - 1][0], nl = Math.hypot(nx, ny) || 1;
            sp.line(pts[i][0], pts[i][1], pts[i][0] + nx / nl * 1.8 * (1 - t * 0.5), pts[i][1] + ny / nl * 1.8 + 1.2, 0.5, i % 2 ? cols.light : cols.mid);
          }
        }
        for (const [cx, cy] of [[14.2, 10.6], [15.6, 11], [14.9, 11.8]]) sp.fill((X, Y) => ((X - cx) ** 2 + (Y - cy) ** 2 < 0.7 ? [110, 74, 40] : null));
        outline(sp, outlineC);
        break;
      }
      case 'cactus': {
        sp = paint(16, 30);
        const parts = [[6, 10.5, 3, 29.5], [2, 4.6, 9, 17.5], [2, 6.5, 15.8, 18.6], [12, 14.6, 6, 20.5], [10, 14.6, 18.8, 21.6]];
        sp.fill((X, Y, x, y) => {
          for (const [x0, x1, y0, y1] of parts) {
            if (X < x0 || X >= x1 || Y < y0 || Y >= y1) continue;
            const w = x1 - x0, t = (X - x0) / w;
            if (y1 - y0 > w && Y < y0 + w * 0.5) {
              const dx = (X - (x0 + x1) / 2) / (w / 2), dy = (Y - (y0 + w * 0.5)) / (w / 2);
              if (dx * dx + dy * dy > 1) continue;
            }
            let c = t < 0.25 ? cols.light : t > 0.72 ? cols.dark : cols.mid;
            if (y1 - y0 > w && (x % 3) === 0 && t > 0.15 && t < 0.85) c = darkOf(c);
            if (hash2(x, y) < 0.03) c = [250, 240, 205];
            return c;
          }
          return null;
        });
        outline(sp, outlineC);
        break;
      }
      case 'bush': case 'scrub': {
        const scrub = kind === 'scrub';
        sp = paint(16, 10);
        const lc = scrub ? { deep: [86, 66, 40], dark: [120, 96, 60], mid: [160, 136, 84], light: [196, 176, 112], hi: [222, 206, 150] } : cols;
        sp.fill((X, Y, x, y) => {
          const dx = (X - 8) / 7.5, dy = (Y - 6) / 5;
          if (dx * dx + dy * dy > 1 || (scrub && hash2(x >> 1, y >> 1) < 0.28)) return null;
          return leafShade(-(dx * 0.55 + dy * 0.8) + clumpV(X * 1.4, Y * 1.4), x, y, lc);
        });
        outline(sp, scrub ? [90, 70, 40] : outlineC);
        break;
      }
      case 'rock': {
        sp = paint(14, 9);
        const rc = theme.night ? [70, 74, 96] : [150, 148, 150];
        sp.fill((X, Y, x, y) => {
          const dx = (X - 7) / 6.5, dy = (Y - 7) / 6.5;
          if (dx * dx + dy * dy > 1) return null;
          const facet = Math.floor(X / 3.2 + Y / 4.5) & 1;
          let v = -(dx * 0.7 + dy * 0.7) + (facet ? 0.2 : -0.1) + (hash2(x, y) - 0.5) * 0.25;
          let c = v > 0.5 ? lightOf(lightOf(rc)) : v > 0.15 ? lightOf(rc) : v > -0.3 ? rc : darkOf(rc);
          if (Math.abs(X - 7.5 - (Y - 5) * 0.6) < 0.25 && Y > 3) c = darkOf(darkOf(rc));
          return c;
        });
        outline(sp, darkOf(darkOf(rc)));
        break;
      }
      case 'tuft': case 'grass': case 'flower': {
        const tall = kind === 'grass';
        sp = paint(8, tall ? 11 : 6);
        const base = rgb(g[SURF.ROUGH]);
        const blade = tall ? [[160, 140, 72], [200, 186, 112], [230, 218, 156]] : [darkOf(base), base, lightOf(base)];
        const H0 = tall ? 11 : 6;
        for (let b = 0; b < 7; b++) {
          const x0 = 0.8 + b * 1.05, lean = (hash2(b, kind.length) - 0.5) * 2.4, hgt = (tall ? 6 : 3) + hash2(b, 3) * (tall ? 5 : 3);
          sp.line(x0, H0 - 0.2, x0 + lean, H0 - hgt, 0.5, t => blade[t < 0.3 ? 0 : t < 0.7 ? 1 : 2]);
        }
        if (kind === 'flower') {
          const fc = [[255, 240, 120], [255, 140, 200], [255, 255, 255]][Math.floor(hash2(1, 9) * 3)];
          for (const [fx, fy] of [[2, 1.2], [5.2, 0.6], [6.4, 2.2]]) sp.fill((X, Y) => ((X - fx) ** 2 + (Y - fy) ** 2 < 0.45 ? fc : null));
        }
        break;
      }
      case 'firefly': {
        sp = paint(3, 3);
        sp.fill((X, Y) => { const d = (X - 1.5) ** 2 + (Y - 1.5) ** 2; return d < 0.35 ? [250, 255, 170] : d < 1.4 ? [150, 210, 90, 120] : null; });
        break;
      }
      case 'mushroom': {
        sp = paint(24, 28);
        sp.fill((X, Y, x, y) => {
          const dx = (X - 12) / 12, dy = (Y - 12) / 11.5;
          if (Y < 12.6 && dx * dx + dy * dy <= 1) {
            if (Y > 11.6) return darkOf(cols.dark);
            const sx = Math.floor(X / 3.2), sy = Math.floor(Y / 3.2);
            const spot = hash2(sx, sy) > 0.7 && ((X / 3.2 % 1) - 0.5) ** 2 + ((Y / 3.2 % 1) - 0.5) ** 2 < 0.12;
            if (spot && Y < 10) return Y < 5 ? [255, 255, 250] : [244, 232, 222];
            return leafShade(-(dx * 0.6 + dy * 0.9), x, y, cols);
          }
          if (Y >= 12.6 && X >= 10 && X < 14) {
            if (Y < 13.6) return darkOf(cols.trunk);
            return barkAt(X - 10, 4, x, y, cols.trunk);
          }
          return null;
        });
        outline(sp, outlineC);
        break;
      }
      case 'crystal': {
        sp = paint(12, 20);
        const cc = rgb(theme.accent);
        sp.fill((X, Y, x, y) => {
          const w = Y < 8 ? Y / 8 * 5.5 : (19.5 - Y) / 11.5 * 5.5;
          const d = X - 6;
          if (Math.abs(d) > w || Y > 19.5) return null;
          if (Math.abs(d + 1.6 - (Y - 8) * 0.12) < 0.25 && Y > 2 && Y < 15) return [255, 255, 255];
          return d < -1.2 ? lightOf(cc) : d < 1.4 ? cc : darkOf(cc);
        });
        outline(sp, darkOf(darkOf(cc)));
        break;
      }
      case 'lamp': {
        sp = paint(7, 26);
        sp.fill((X, Y) => {
          if (Y >= 6 && X >= 3 && X < 4.6) return X < 3.7 ? [70, 70, 88] : [36, 36, 48];
          if (Y >= 1 && Y < 6 && X >= 1 && X < 6) return Y < 2 ? [40, 40, 52] : (X > 2.5 && X < 4.5 && Y < 4) ? [255, 255, 255] : [255, 236, 160];
          return null;
        });
        break;
      }
      case 'stake': {
        sp = paint(2, 9);
        sp.fill((X, Y) => (Y < 1.2 ? [230, 60, 60] : X < 1 ? [245, 245, 245] : [190, 190, 196]));
        break;
      }
      case 'teemark': {
        sp = paint(4, 3);
        const tc2 = rgb(theme.accent);
        sp.fill((X, Y) => { const dx = (X - 2) / 2, dy = (Y - 2) / 2; if (dx * dx + dy * dy > 1) return null; return dy < -0.4 && dx < 0 ? lightOf(tc2) : dx > 0.3 ? darkOf(tc2) : tc2; });
        break;
      }
      case 'yardflag': {
        sp = paint(10, 24);
        sp.fill((X, Y) => {
          if (X >= 1 && X < 1.6 && Y >= 2) return [235, 235, 235];
          if (Y >= 2 && Y < 8 && X >= 1.6 && X < 9 - (Y - 2) * 0.9) return Y < 3 ? [255, 236, 120] : [255, 206, 50];
          return null;
        });
        break;
      }
      case 'island': {
        sp = paint(40, 28);
        const top = rgb(g[SURF.ROUGH]), dirt = rgb(g[SURF.DIRT]);
        sp.fill((X, Y, x, y) => {
          const dx = (X - 20) / 19;
          if (Y < 6) { const dy = (Y - 5) / 5; if (dx * dx + dy * dy > 1) return null; return Y < 1.6 ? lightOf(top) : hash2(x, y) < 0.15 ? darkOf(top) : top; }
          const w = 19 * Math.pow(1 - (Y - 6) / 22, 1.3) * (0.85 + 0.15 * Math.sin(X * 0.7));
          if (Math.abs(X - 20) >= w) return null;
          if (Y < 7) return darkOf(top);
          const strata = Math.floor(Y / 2.6 + Math.sin(X * 0.4)) & 1;
          let c = X < 20 ? dirt : darkOf(dirt);
          if (strata) c = mix(c, lightOf(dirt), 0.25);
          return c;
        });
        outline(sp, darkOf(darkOf(dirt)));
        break;
      }
      default: sp = paint(2, 2);
    }
    return sp;
  }

  function paintCloud(k) {
    const w = [40, 56, 30][k], h = [16, 20, 12][k];
    const sp = paint(w, h);
    const r = Course.mulberry32(k * 77 + 5);
    const blobs = [];
    for (let i = 0; i < 7 + k; i++) blobs.push([w * (0.18 + r() * 0.64), h * (0.45 + r() * 0.3), h * (0.28 + r() * 0.3)]);
    const cc = rgb(theme.clouds), mid = mix(cc, rgb(theme.sky[1]), 0.25), sh = mix(cc, rgb(theme.sky[1]), 0.5);
    sp.fill((X, Y, x, y) => {
      if (Y > h * 0.82) return null;
      let best = -1;
      for (const b of blobs) { const dx = (X - b[0]) / (b[2] * 1.5), dy = (Y - b[1]) / b[2]; const d = 1 - (dx * dx + dy * dy); if (d > best) best = d; }
      if (best < 0) return null;
      const v = (Y / h) + dith(x, y) * 0.25 - best * 0.2;
      return v > 0.72 ? sh : v > 0.5 ? mid : cc;
    });
    const c = document.createElement('canvas'); c.width = sp.w; c.height = sp.h;
    const cx2 = c.getContext('2d'), id = cx2.createImageData(sp.w, sp.h);
    for (let i = 0; i < sp.px.length; i++) {
      const p = sp.px[i]; if (!p) continue;
      if (theme.night && BAYER[(((i / sp.w) | 0) & 3) * 4 + ((i % sp.w) & 3)] >= 9) continue;   // night clouds: dithered, not alpha
      id.data[i * 4] = p[0]; id.data[i * 4 + 1] = p[1]; id.data[i * 4 + 2] = p[2]; id.data[i * 4 + 3] = 255;
    }
    cx2.putImageData(id, 0, 0);
    return c;
  }

  function buildSprites() {
    sprCache.clear(); cloudCache.clear(); sprPixels = 0; warmGen++;
  }

  // ------------------------------------------------------------- hole
  function setHole(c) {
    course = c; warmGen++;
    buildMinimap();
  }

  function buildMinimap() {
    const g = course.grid;
    let minX = Infinity, maxX = -Infinity;
    for (let y = -10; y < course.green.y + 20; y += 10) { const x = course.cx(y); minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
    const pad = course.fwHalf + 26;
    minimap = { x0: Math.max(g.x0, minX - pad), x1: Math.min(g.x1, maxX + pad), y0: -22, y1: course.green.y + course.green.ry + 22, cache: new Map(), tiles: new Map() };
  }
  // rasterise map pixels into d32 (w x h). Pixel (i, j) samples the world at
  //   normal:  x = X0 + (i + .5) / sc,  y = Y1 - (j + .5) / sc
  //   rot:     x = X0 + (j + .5) / sc,  y = Y0 + (i + .5) / sc   (tee left, green right)
  // Trees are written straight into the pixels as round blobs (no fillRect per pixel).
  function rasterMap(d32, w, h, sc, rot, X0, Y) {
    const g = course.grid;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const wx = rot ? X0 + (j + 0.5) / sc : X0 + (i + 0.5) / sc;
      const wy = rot ? Y + (i + 0.5) / sc : Y - (j + 0.5) / sc;
      const gi = Math.floor((wx - g.x0) / g.T), gj = Math.floor((wy - g.y0) / g.T);
      let idx;
      if (gi >= 0 && gj >= 0 && gi < g.tw && gj < g.th) idx = g.tex[gj * g.tw + gi];
      else { const s2 = course.surfaceAt(wx, wy); idx = s2 * 8 + 3; }
      const s2 = idx >> 3;
      if (s2 === SURF.GREEN || s2 === SURF.FAIRWAY) idx = Math.min(idx | 0, s2 * 8 + 7) + ((idx & 7) < 6 ? 1 : 0);
      d32[j * w + i] = pack(baseCols[idx] || [0, 0, 0]);
    }
    const dk = pack(rgb(theme.tree.dark)), md = pack(rgb(theme.tree.mid));
    for (const t of course.trees) {   // trees as pixel blobs
      const px = rot ? (t.y - Y) * sc : (t.x - X0) * sc, py = rot ? (t.x - X0) * sc : (Y - t.y) * sc;
      const r = Math.max(1, t.r * 0.9 * sc), rc = Math.ceil(r);
      if (px < -r || py < -r || px > w + r || py > h + r) continue;   // off this canvas
      const cx = Math.round(px), cy = Math.round(py);
      for (let yy = -rc; yy <= rc; yy++) {
        const Yp = cy + yy; if (Yp < 0 || Yp >= h) continue;
        for (let xx = -rc; xx <= rc; xx++) {
          const Xp = cx + xx; if (Xp < 0 || Xp >= w || Math.hypot(xx, yy) > r) continue;
          d32[Yp * w + Xp] = (xx + yy < -r * 0.3) ? md : dk;
        }
      }
    }
  }
  function newMapCanvas(w, h, sc, rot, X0, Y) {
    perf.map++; const pt0 = performance.now();
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'), id = x.createImageData(w, h);
    rasterMap(new Uint32Array(id.data.buffer), w, h, sc, rot, X0, Y);
    x.putImageData(id, 0, 0);
    perf.mapMs += performance.now() - pt0;
    return c;
  }
  // the whole hole at exactly w x h game pixels (sc = pixels per yard)
  function mapCanvas(w, h, sc, rot) {
    const m = minimap, key = w + 'x' + h + (rot ? 'r' : ''), cache = m.cache;
    let c = cache.get(key); if (c) return c;
    c = newMapCanvas(w, h, sc, rot, m.x0, rot ? m.y0 : m.y1);
    if (cache.size > 8) cache.clear();
    cache.set(key, c); return c;
  }
  // Zoomed map: one fixed pixel grid per hole and zoom scale (map pixel I covers world (I .. I+1) / sc),
  // cut into tiles that are rasterised once and then only copied. Moving the aim just copies tiles.
  const MAP_TILE = 128, MAP_TILES_MAX = 48;
  function mapTile(sc, rot, tx, ty) {
    const m = minimap, key = sc.toFixed(4) + (rot ? 'r' : '') + tx + ',' + ty;
    let c = m.tiles.get(key);
    if (c) { m.tiles.delete(key); m.tiles.set(key, c); return c; }   // most recently used goes last
    const T = MAP_TILE;
    // grid pixel (I, J): normal x = (I + .5)/sc, y = -(J + .5)/sc ; rot x = (J + .5)/sc, y = (I + .5)/sc
    c = rot ? newMapCanvas(T, T, sc, true, ty * T / sc, tx * T / sc) : newMapCanvas(T, T, sc, false, tx * T / sc, -ty * T / sc);
    if (m.tiles.size >= MAP_TILES_MAX) m.tiles.delete(m.tiles.keys().next().value);   // drop the least recently used
    m.tiles.set(key, c); return c;
  }
  // draw grid pixels (I0, J0) .. (I0 + w, J0 + h) at (ox, oy)
  function drawMapWindow(sc, rot, I0, J0, w, h, ox, oy) {
    const T = MAP_TILE;
    for (let ty = Math.floor(J0 / T); ty * T < J0 + h; ty++) for (let tx = Math.floor(I0 / T); tx * T < I0 + w; tx++)
      bctx.drawImage(mapTile(sc, rot, tx, ty), ox + tx * T - I0, oy + ty * T - J0);
  }

  // ------------------------------------------------------------ camera
  let cam = { x: 0, y: -8, h: 2.5, heading: 0, hor: 0.4 };
  let horRow = 80, cfx = 0, cfy = 1, crx = 1, cry = 0;
  function setCamera(c) {
    cam = c;
    horRow = Math.round(bh * c.hor);
    cfx = Math.sin(c.heading); cfy = Math.cos(c.heading);
    crx = Math.cos(c.heading); cry = -Math.sin(c.heading);
  }
  const projOut = { x: 0, y: 0, k: 0, f: 0 };
  function project(wx, wy, wz, out) {
    out = out || projOut;
    const dx = wx - cam.x, dy = wy - cam.y;
    const f = dx * cfx + dy * cfy;
    if (f < 0.25) return null;
    const s = dx * crx + dy * cry;
    const k = F / f;
    out.x = bw / 2 + s * k; out.y = horRow + (cam.h - wz) * k; out.k = k; out.f = f;
    return out;
  }
  // buffer px -> css px
  function toScreen(p) { return { x: p.x * PS, y: p.y * PS }; }

  // ------------------------------------------------------- ground pass
  function drawGround() {
    const g = course.grid, tex = g.tex, tw = g.tw, th = g.th, x0 = g.x0, y0 = g.y0;
    const half = bw / 2;
    const fogS = theme.fogStart, fogInv = 15 / (theme.fogEnd - theme.fogStart);
    for (let row = horRow; row < bh; row++) {
      const dyp = row + 0.5 - horRow;
      const f = cam.h * F / dyp;
      let fl = ((f - fogS) * fogInv) | 0; if (fl < 0) fl = 0; else if (fl > 15) fl = 15;
      const po = fl * 128;
      const k = f / F;
      const wx = cam.x + cfx * f + crx * (0.5 - half) * k, wy = cam.y + cfy * f + cry * (0.5 - half) * k;
      let u = (wx - x0) * 2, v = (wy - y0) * 2;
      const du = crx * k * 2, dv = cry * k * 2;
      let p = row * bw;
      const near = f < 34, dith = f < 70;
      const brow = (row & 3) << 2;
      for (let col = 0; col < bw; col++, p++, u += du, v += dv) {
        let idx, uu = u, vv = v;
        if (dith) {
          // ordered dither of the sample point: soft, detailed edges instead of blocky texels
          uu += BAYER[brow | (col & 3)] * 0.0625 - 0.47;
          vv += BAYER[((col & 3) << 2) | (row & 3)] * 0.0625 - 0.47;
        }
        if (uu >= 0 && vv >= 0 && uu < tw && vv < th) {
          idx = tex[(vv | 0) * tw + (uu | 0)];
          if (near && detailOK[idx >> 3]) {
            const hsh = (Math.imul((u * 6) | 0, 73856093) ^ Math.imul((v * 6) | 0, 19349663)) >>> 0;
            const h4 = (hsh >>> 7) & 15;
            if (h4 < 3) { if (idx & 7) idx--; } else if (h4 > 12) { if ((idx & 7) < 7) idx++; }
          }
        } else idx = uu < 0 ? outL : uu >= tw ? outR : outB;
        buf32[p] = pal[po + idx];
      }
    }
  }

  // ------------------------------------------------------- pixel helpers
  function pset(x, y, c) { x |= 0; y |= 0; if (x >= 0 && y >= 0 && x < bw && y < bh) buf32[y * bw + x] = c; }
  function pblend(x, y, c, a) {
    x |= 0; y |= 0; if (x < 0 || y < 0 || x >= bw || y >= bh) return;
    const i = y * bw + x, o = buf32[i];
    const r = (o & 255) + (c[0] - (o & 255)) * a, gg = ((o >> 8) & 255) + (c[1] - ((o >> 8) & 255)) * a, b = ((o >> 16) & 255) + (c[2] - ((o >> 16) & 255)) * a;
    buf32[i] = ((255 << 24) | (clamp255(b) << 16) | (clamp255(gg) << 8) | clamp255(r)) >>> 0;
  }
  function lineBlend(x0, y0, x1, y1, c, a) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) | 0;
    if (n > 600) return;
    for (let i = 0; i <= n; i++) { const t = n ? i / n : 0; pblend(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, c, a); }
  }

  // ------------------------------------------------------- overlays
  function drawShadow(x, y, z) {
    const p = project(x, y, 0); if (!p) return;
    const w = Math.max(2, 0.18 * p.k * (1 + Math.min(z, 30) * 0.04)), hgt = Math.max(1, w * cam.h / p.f);
    const a = Math.max(0.12, 0.5 - z * 0.012);
    for (let yy = -hgt / 2; yy <= hgt / 2; yy++) for (let xx = -w / 2; xx <= w / 2; xx++) {
      const e = (xx / (w / 2)) ** 2 + (yy / Math.max(0.5, hgt / 2)) ** 2;
      if (e <= 1.05) pblend(p.x + xx, p.y + yy, [10, 20, 30], a);
    }
  }

  function drawReticle(r, time) {
    const pulse = 1 + Math.sin(time * 5) * 0.08;
    const n = 28, col = rgb(theme.accent);
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU;
      const p = project(r.x + Math.cos(a) * r.r * pulse, r.y + Math.sin(a) * r.r * pulse, 0);
      if (!p) continue;
      if ((i + ((time * 8) | 0)) % 2) { pblend(p.x, p.y, col, 0.95); pblend(p.x + 1, p.y, col, 0.6); }
    }
    for (let i = 0; i < 4; i++) {
      const a = i / 4 * TAU + time * 0.8;
      const p1 = project(r.x + Math.cos(a) * r.r * 0.25, r.y + Math.sin(a) * r.r * 0.25, 0);
      const p2 = project(r.x + Math.cos(a) * r.r * 0.6, r.y + Math.sin(a) * r.r * 0.6, 0);
      if (p1 && p2) lineBlend(p1.x, p1.y, p2.x, p2.y, [255, 255, 255], 0.85);
    }
    const c = project(r.x, r.y, 0); if (c) { pset(c.x, c.y, pack([255, 255, 255])); }
  }

  function drawAimPath(path, time) {
    if (!path) return;
    const col = [255, 255, 255];
    for (let i = 1; i < path.length; i++) {
      if (((i + Math.floor(time * 6)) % 3) === 0) continue;
      const a = path[i - 1], b = path[i];
      const p1 = project(a.x, a.y, 0, {}), p2 = project(b.x, b.y, 0, {});
      if (!p1 || !p2) continue;
      lineBlend(p1.x, p1.y, p2.x, p2.y, col, 0.5);
    }
  }

  /* Shot preview "hologram": one colour, solid pixels on the game grid (no alpha), dots that march
     and flicker so it reads as a guide. h = { flight, ground, land, rest, color } with points
     { x, y, z } where z = height above the ground. ground/rest are null when the roll-out is hidden. */
  function drawHolo(h, time) {
    const col = pack(rgb(h.color)), hi = pack(mix(rgb(h.color), [255, 255, 255], 0.6));
    const march = (time * 14) | 0, q = {};
    // dotted polyline in screen space: a dot every `gap` px, marching; a few dots blink off
    const dotted = (pts, gap, size) => {
      let acc = 0, n = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = project(pts[i - 1].x, pts[i - 1].y, pts[i - 1].z, q); if (!a) continue;
        const ax = a.x, ay = a.y;
        const b = project(pts[i].x, pts[i].y, pts[i].z, q); if (!b) continue;
        const len = Math.hypot(b.x - ax, b.y - ay), steps = Math.max(1, Math.ceil(len));
        for (let k = 0; k < steps; k++, acc++) {
          if ((acc + march) % gap) continue;
          n++;
          if (hash2(n, march >> 1) < 0.12) continue;   // flicker
          const t = k / steps, x = ax + (b.x - ax) * t, y = ay + (b.y - ay) * t;
          pset(x, y, col); if (size > 1) { pset(x + 1, y, col); pset(x, y + 1, col); pset(x + 1, y + 1, hi); }
        }
      }
    };
    dotted(h.flight, 3, PS >= 3 ? 1 : 2);   // chunkier dots on fine pixel grids so the arc reads
    // pulsing landing ring
    const pulse = 0.9 + 0.25 * Math.sin(time * 6), rr = 1.5 * pulse, n = 22;
    for (let i = 0; i < n; i++) {
      if ((i + march) % 3 === 0) continue;
      const a = i / n * TAU, p = project(h.land.x + Math.cos(a) * rr, h.land.y + Math.sin(a) * rr, 0, q);
      if (p) pset(p.x, p.y, i % 2 ? col : hi);
    }
    if (!h.ground) return;
    dotted(h.ground, 3, 1);
    // ghost ball where it stops: a dithered (every other pixel) disc, see-through without alpha
    const p = project(h.rest.x, h.rest.y, 0, q); if (!p) return;
    const d = Math.max(2, Math.round(0.09 * p.k)), r = d / 2, cx = Math.round(p.x), cy = Math.round(p.y - r);
    for (let y = -Math.ceil(r); y <= Math.ceil(r); y++) for (let x = -Math.ceil(r); x <= Math.ceil(r); x++) {
      if (x * x + y * y > r * r + 0.5) continue;
      if (((cx + x + cy + y + (march >> 2)) & 1) === 0) pset(cx + x, cy + y, x * x + y * y > (r - 1) * (r - 1) ? col : hi);
    }
  }

  function drawPuttLine(line, time) {
    const col = [255, 255, 255];
    const n = Math.ceil(line.len / 0.25);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      if (((i + Math.floor(time * 10)) % 4) === 0) continue;
      const p = project(line.x + Math.sin(line.dir) * line.len * t, line.y + Math.cos(line.dir) * line.len * t, 0);
      if (!p) continue;
      pblend(p.x, p.y, col, 0.9 - t * 0.5);
      if (p.k > 30) pblend(p.x + 1, p.y, col, 0.7 - t * 0.4);
    }
  }

  // animated slope dots that flow downhill on the green
  const sOut = {};
  function drawSlopes(time) {
    const step = 0.9;
    for (let fwd = 0.5; fwd < 28; fwd += step) {
      for (let side = -12; side <= 12; side += step) {
        const wx0 = cam.x + cfx * fwd + crx * side, wy0 = cam.y + cfy * fwd + cry * side;
        const qx = Math.round(wx0 / step) * step, qy = Math.round(wy0 / step) * step;
        const s = course.surfaceAt(qx, qy);
        if (s !== SURF.GREEN && s !== SURF.FRINGE) continue;
        const gr = course.gradAt(qx, qy);
        const m = Math.hypot(gr.x, gr.y);
        if (m < 0.002) continue;
        const dx = -gr.x / m, dy = -gr.y / m;
        const ph = (time * (0.25 + m * 18) + hash2(qx, qy)) % 1;
        const len = 0.75;
        const p0 = project(qx, qy, 0, sOut); if (!p0) continue;
        const bx = p0.x, by = p0.y;
        const p1 = project(qx + dx * len, qy + dy * len, 0, sOut); if (!p1) continue;
        const ex = p1.x, ey = p1.y;
        const steep = Math.min(1, m / 0.025);
        const col = steep < 0.5 ? mix([150, 230, 255], [255, 240, 120], steep * 2) : mix([255, 240, 120], [255, 110, 90], (steep - 0.5) * 2);
        lineBlend(bx, by, ex, ey, col, 0.14 + steep * 0.14);
        const dx2 = bx + (ex - bx) * ph, dy2 = by + (ey - by) * ph;
        pblend(dx2, dy2, col, 1); pblend(dx2 + 1, dy2, col, 0.85);
        if (p0.k > 18) { pblend(dx2, dy2 + 1, col, 0.85); pblend(dx2 + 1, dy2 + 1, col, 0.7); }
      }
    }
  }

  function drawCup(pin) {
    const p = project(pin.x, pin.y, 0); if (!p) return;
    const w = Math.max(1, 0.12 * p.k), hgt = Math.max(1, w * cam.h / p.f);
    for (let yy = -hgt; yy <= hgt; yy++) for (let xx = -w; xx <= w; xx++) {
      const e = (xx / w) ** 2 + (yy / Math.max(0.6, hgt)) ** 2;
      if (e <= 1) pblend(p.x + xx, p.y + yy, e > 0.6 && yy < 0 ? [240, 240, 240] : [12, 16, 20], e > 0.6 && yy < 0 ? 0.5 : 0.92);
    }
  }

  function drawTrail(trail, style, time) {
    if (!trail || trail.length < 2) return;
    const cols = style.colors.map(rgb);
    const n = trail.length;
    const night = theme.night;
    for (let i = 1; i < n; i++) {
      const a = trail[i - 1], b = trail[i];
      const p1 = project(a.x, a.y, a.z, {}), p2 = project(b.x, b.y, b.z, {});
      if (!p1 || !p2) continue;
      const age = (n - i) / n;
      const c = cols.length > 1 ? cols[Math.floor(i / 3 + time * 6) % cols.length] : cols[0];
      const alpha = (1 - age) * (style.id === 'none' ? 0.55 : 0.9) * (night ? 1.2 : 1);
      lineBlend(p1.x, p1.y, p2.x, p2.y, c, Math.min(1, alpha));
      if (style.id !== 'none' && p2.k > 6) lineBlend(p1.x, p1.y + 1, p2.x, p2.y + 1, c, alpha * 0.6);
    }
  }

  // ------------------------------------------------------------ flag
  function drawFlag(pin, time, wind) {
    const base = project(pin.x, pin.y, 0, {}); if (!base || base.f < 1.6) return;
    const top = project(pin.x, pin.y, 2.4, {});
    const poleW = Math.max(1, Math.round(0.04 * base.k));
    const fc = rgb(theme.flag);
    bctx.fillStyle = theme.night ? '#e8f0ff' : '#f4f4f4';
    const ph = Math.max(2, base.y - top.y);
    bctx.fillRect(Math.round(base.x), Math.round(top.y), poleW, Math.round(ph));
    // flag cloth: extends in the wind direction
    const wl = Math.max(0.15, Math.min(1, wind.speed / 12));
    const wd = Math.atan2(wind.x, wind.y);
    const tip = project(pin.x + Math.sin(wd) * 0.8, pin.y + Math.cos(wd) * 0.8, 2.4, {});
    let len = tip ? tip.x - top.x : 4;
    const minL = 4;
    if (Math.abs(len) < minL) len = (len < 0 ? -1 : 1) * minL;
    const fh = Math.max(2, Math.round(0.5 * top.k));
    const n = Math.abs(Math.round(len)), dir = len < 0 ? -1 : 1;
    const flap = 2 + wl * 6;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const off = Math.sin(time * flap - t * 5) * t * fh * 0.35 * (0.4 + wl);
      const shade = Math.sin(time * flap - t * 5 + 0.8) > 0.3 ? lightOf(fc) : Math.sin(time * flap - t * 5) < -0.5 ? darkOf(fc) : fc;
      const hh = fh * (1 - t * 0.35);
      bctx.fillStyle = css(shade);
      bctx.fillRect(Math.round(top.x + poleW / 2 + dir * i), Math.round(top.y + off + (fh - hh) * 0.5), 1, Math.max(1, Math.round(hh)));
    }
    if (theme.night) {
      const gv = getGlow(Math.max(7, top.k * 1.2));
      bctx.drawImage(gv, Math.round(top.x - gv.width / 2 + dir * n / 2), Math.round(top.y - gv.height / 2 + fh / 2));
    }
  }

  // ------------------------------------------------------------ golfer
  // Down-the-line golfer, facing right (+u). Model units: 100 = standing height,
  // feet at v = 0. Poses are AUTHORED as targets (pelvis, spine, turn, hands, club
  // angle...) and converted once into joint angles for the rig below. The golfer is
  // rasterised directly at its on-screen size in game pixels, like every sprite.
  const GP = ['px', 'py', 'sp', 'tr', 'hr', 'hx', 'hy', 'ga', 'cl', 'lf', 'tf', 'th', 'hd', 'hw', 't2x', 't2y', 't2w'];
  const GI = {}; GP.forEach((k, i) => GI[k] = i);
  //   px,py pelvis   sp spine tilt fwd (deg)   tr/hr shoulder/hip turn (deg, + = backswing, - = toward target)
  //   hx,hy hands (grip)   ga club angle (deg, unwrapped)   cl club foreshortening
  //   lf/tf lead/trail foot u   th trail heel lift 0..1   hd head pitch down (deg)   hw head yaw (+ camera, - target)
  //   t2x,t2y,t2w  free trail hand (fist pump, cap tip...) and how much it has left the grip
  const GOLFER = { H_YD: 1.95, BALL_U: 47, PUTT_BALL_U: 30 };
  const CLUB_LEN = 52, PUTTER_LEN = 44;
  const ADDRESS = { px: -6, py: 47, sp: 38, tr: 0, hr: 0, hx: 16, hy: 40, ga: -52, cl: 1, lf: 2, tf: 0, th: 0, hd: 34, hw: 0, t2x: 0, t2y: 0, t2w: 0 };
  const STAND = { px: 1, py: 52, sp: 5, tr: -15, hr: -12, hx: 12, hy: 54, ga: -80, cl: 1, lf: 4, tf: -2, th: 0, hd: 6, hw: 15, t2x: 0, t2y: 0, t2w: 0 };
  const PUTT_ADDR = { px: -4, py: 48, sp: 30, tr: 0, hr: 0, hx: 12, hy: 42.5, ga: -68, cl: 1, lf: 1, tf: -1, th: 0, hd: 40, hw: 0, t2x: 0, t2y: 0, t2w: 0 };

  // ---- the five swing ranks (keyframes: [t, changes from the previous key]) ----
  const TIER_DEFS = [
    { // WEEKEND HACKER: short stiff arms-only swing, over the top, falls back off balance
      addr: { sp: 30, py: 49, px: -5, hx: 15, hy: 42, ga: -52, cl: 1.04, hd: 38 }, wobble: true,
      back: [
        [0.3, { hx: 9, hy: 46, ga: -95, cl: 0.8, tr: 15, hr: 12, hd: 36 }],
        [0.65, { hx: 4, hy: 56, ga: -200, cl: 0.6, tr: 30, hr: 22, sp: 28, py: 50 }],
        [1.0, { hx: 3, hy: 63, ga: -262, cl: 0.9, tr: 42, hr: 30, sp: 24, py: 51, px: -3.5 }],
        [1.15, { hx: 2, hy: 66, ga: -275, tr: 46 }],
      ],
      down: [
        [0.35, { hx: 12, hy: 60, ga: -235, cl: 0.7, tr: 28, hr: 10, sp: 30 }],
        [0.7, { hx: 17, hy: 48, ga: -140, cl: 0.75, tr: 10, hr: -5, py: 49 }],
        [1.0, { hx: 16, hy: 42, ga: -56, cl: 1.02, tr: 0, hr: -12, sp: 30, px: -5, th: 0.1, hd: 30 }],
      ],
      follow: [
        [0.25, { hx: 18, hy: 48, ga: 10, cl: 0.7, tr: -25, hr: -25, sp: 25, hd: 15, hw: -10, th: 0.2 }],
        [0.5, { hx: 12, hy: 62, ga: 100, cl: 0.85, tr: -50, hr: -40, sp: 10, px: -6, hd: 0, hw: -40, th: 0.25 }],
        [0.75, { hx: 6, hy: 68, ga: 135, cl: 0.8, tr: -60, hr: -45, sp: -6, px: -10, py: 50, tf: -12, th: 0.1, hd: -10, hw: -50 }],
        [1.0, { hx: 3, hy: 66, ga: 150, cl: 0.8, tr: -62, hr: -45, sp: -9, px: -13, py: 49, tf: -18, th: 0, lf: 4, hd: -12, hw: -55, t2w: 0.7, t2x: -16, t2y: 64 }],
      ],
    },
    { // CLUB PLAYER: fuller turn, decent tempo, simple three-quarter finish
      back: [
        [0.15, { hx: 12, hy: 41.5, ga: -63, cl: 0.95, tr: 12, hr: 6, px: -6.2 }],
        [0.35, { hx: 5, hy: 47, ga: -170, cl: 0.55, tr: 38, hr: 22 }],
        [0.6, { hx: 0, hy: 59, ga: -262, cl: 0.85, tr: 60, hr: 35, hd: 32 }],
        [0.82, { hx: -2, hy: 67, ga: -300, cl: 0.75, tr: 72, hr: 42 }],
        [1.0, { hx: -1.5, hy: 71, ga: -322, cl: 0.7, tr: 78, hr: 45, sp: 36, py: 47.5 }],
        [1.15, { hx: -1, hy: 73, ga: -338, tr: 82 }],
      ],
      down: [
        [0.3, { hx: 1, hy: 64, ga: -300, cl: 0.75, tr: 65, hr: 28, py: 47 }],
        [0.62, { hx: 8, hy: 50, ga: -220, cl: 0.55, tr: 35, hr: 0 }],
        [0.85, { hx: 14, hy: 43, ga: -120, cl: 0.85, tr: 14, hr: -15 }],
        [1.0, { hx: 17.5, hy: 40.5, ga: -55, cl: 1, tr: 4, hr: -25, px: -5, th: 0.2, hd: 33 }],
      ],
      follow: [
        [0.22, { hx: 22, hy: 46, ga: -5, cl: 0.65, tr: -30, hr: -45, th: 0.4, hd: 25, hw: -15, sp: 32 }],
        [0.5, { hx: 16, hy: 64, ga: 85, cl: 0.85, tr: -65, hr: -65, th: 0.7, sp: 22, hd: 8, hw: -50, px: -3 }],
        [0.78, { hx: 8, hy: 76, ga: 130, cl: 0.8, tr: -80, hr: -75, th: 0.85, sp: 16, py: 49, hw: -70 }],
        [1.0, { hx: 5, hy: 80, ga: 150, cl: 0.8, tr: -85, hr: -78, th: 0.9, sp: 14, px: -2, py: 49.5, hd: 2, hw: -75 }],
      ],
    },
    { // SCRATCH GOLFER: full shoulder turn, smooth transition, balanced finish
      back: [
        [0.12, { hx: 12.5, hy: 41, ga: -62, cl: 0.95, tr: 12, hr: 5 }],
        [0.3, { hx: 5, hy: 46.5, ga: -172, cl: 0.55, tr: 38, hr: 16 }],
        [0.5, { hx: -0.5, hy: 58, ga: -262, cl: 0.85, tr: 64, hr: 28, hd: 32 }],
        [0.7, { hx: -3, hy: 68, ga: -305, cl: 0.75, tr: 80, hr: 36 }],
        [0.86, { hx: -2.5, hy: 74, ga: -335, cl: 0.62, tr: 88, hr: 40 }],
        [1.0, { hx: -1.5, hy: 77, ga: -352, cl: 0.5, tr: 92, hr: 42, py: 47.5 }],
        [1.15, { hx: -1, hy: 79, ga: -370, tr: 98 }],
      ],
      down: [
        [0.22, { hx: -1.5, hy: 73, ga: -345, cl: 0.55, tr: 86, hr: 28, px: -5.5, py: 46.5 }],
        [0.48, { hx: 2, hy: 60, ga: -288, cl: 0.8, tr: 58, hr: 2, py: 46 }],
        [0.72, { hx: 9, hy: 48, ga: -212, cl: 0.5, tr: 28, hr: -20 }],
        [0.88, { hx: 14.5, hy: 42, ga: -112, cl: 0.85, tr: 12, hr: -32 }],
        [1.0, { hx: 18, hy: 40, ga: -55, cl: 1, tr: 4, hr: -38, px: -4.5, py: 47, th: 0.25 }],
      ],
      follow: [
        [0.16, { hx: 23, hy: 44, ga: -12, cl: 0.6, tr: -28, hr: -55, th: 0.45, hd: 28, hw: -10 }],
        [0.35, { hx: 20, hy: 57, ga: 58, cl: 0.85, tr: -58, hr: -68, th: 0.65, sp: 28, hd: 14, hw: -35 }],
        [0.58, { hx: 11, hy: 73, ga: 105, cl: 0.85, tr: -82, hr: -80, th: 0.82, sp: 18, px: -2, py: 49, hd: 4, hw: -65 }],
        [0.8, { hx: 4, hy: 83, ga: 155, cl: 0.8, tr: -92, hr: -86, th: 0.95, sp: 10, px: -0.5, py: 50.5, hw: -80 }],
        [1.0, { hx: 1, hy: 85, ga: 180, cl: 0.75, tr: -95, hr: -88, th: 1, sp: 8, px: 0, py: 51, hd: 0, hw: -85 }],
      ],
    },
    { // TOUR PRO: wide arc, lower body leads, powerful release, high finish
      back: [
        [0.1, { hx: 13, hy: 41, ga: -60, cl: 0.97, tr: 9, hr: 3 }],
        [0.24, { hx: 7, hy: 44, ga: -120, cl: 0.7, tr: 26, hr: 10 }],
        [0.38, { hx: 2.5, hy: 49, ga: -180, cl: 0.5, tr: 44, hr: 18 }],
        [0.54, { hx: -3, hy: 60, ga: -258, cl: 0.85, tr: 68, hr: 28, hd: 32 }],
        [0.7, { hx: -5.5, hy: 71, ga: -302, cl: 0.78, tr: 86, hr: 36 }],
        [0.86, { hx: -4.5, hy: 78, ga: -336, cl: 0.6, tr: 98, hr: 41 }],
        [1.0, { hx: -3, hy: 81, ga: -356, cl: 0.48, tr: 102, hr: 43, py: 47.5, px: -6.3 }],
        [1.15, { hx: -2, hy: 83, ga: -374, tr: 108 }],
      ],
      down: [
        [0.16, { hx: -3.5, hy: 79, ga: -350, cl: 0.5, tr: 98, hr: 30, px: -5.2, py: 46.5 }],
        [0.36, { hx: -1, hy: 69, ga: -328, cl: 0.62, tr: 80, hr: 5, py: 45.8 }],
        [0.56, { hx: 3, hy: 57, ga: -290, cl: 0.82, tr: 55, hr: -15 }],
        [0.74, { hx: 9.5, hy: 47, ga: -222, cl: 0.5, tr: 28, hr: -32 }],
        [0.88, { hx: 15, hy: 41.5, ga: -118, cl: 0.85, tr: 12, hr: -42 }],
        [1.0, { hx: 19, hy: 40, ga: -55, cl: 1, tr: 4, hr: -46, px: -4.2, py: 47, th: 0.3, hd: 34 }],
      ],
      follow: [
        [0.12, { hx: 24, hy: 43, ga: -20, cl: 0.7, tr: -22, hr: -58, th: 0.45, hd: 30, hw: -5 }],
        [0.26, { hx: 25, hy: 52, ga: 30, cl: 0.6, tr: -48, hr: -68, th: 0.6, sp: 32, hd: 20, hw: -25 }],
        [0.42, { hx: 19, hy: 64, ga: 72, cl: 0.85, tr: -70, hr: -78, th: 0.75, sp: 24, hd: 10, hw: -50 }],
        [0.6, { hx: 10, hy: 78, ga: 115, cl: 0.85, tr: -88, hr: -86, th: 0.88, sp: 14, px: -1, py: 50, hd: 3, hw: -72 }],
        [0.8, { hx: 3, hy: 88, ga: 165, cl: 0.8, tr: -98, hr: -90, th: 0.97, sp: 6, px: 0, py: 51.5, hw: -85 }],
        [1.0, { hx: -1, hy: 91, ga: 195, cl: 0.75, tr: -102, hr: -92, th: 1, sp: 3, px: 0.5, py: 52, hd: -4, hw: -90 }],
      ],
    },
    { // ELITE: huge turn over stable hips, very wide arc, explosive hips, whip release, tall held finish
      back: [
        [0.07, { hx: 14, hy: 40.5, ga: -56, cl: 0.99, tr: 6, hr: 2 }],
        [0.16, { hx: 10, hy: 42, ga: -82, cl: 0.88, tr: 17, hr: 6 }],
        [0.26, { hx: 5, hy: 45, ga: -128, cl: 0.66, tr: 31, hr: 11 }],
        [0.37, { hx: 0.5, hy: 50, ga: -182, cl: 0.5, tr: 47, hr: 17 }],
        [0.5, { hx: -5, hy: 59, ga: -250, cl: 0.82, tr: 68, hr: 24, hd: 32 }],
        [0.63, { hx: -8, hy: 69, ga: -290, cl: 0.82, tr: 86, hr: 30 }],
        [0.76, { hx: -8.5, hy: 78, ga: -322, cl: 0.7, tr: 102, hr: 34 }],
        [0.89, { hx: -6.5, hy: 84, ga: -345, cl: 0.56, tr: 113, hr: 37 }],
        [1.0, { hx: -4.5, hy: 86, ga: -358, cl: 0.46, tr: 118, hr: 38, py: 47.6, px: -6.4 }],
        [1.15, { hx: -3, hy: 87.5, ga: -372, tr: 124 }],
      ],
      down: [
        [0.12, { hx: -5.5, hy: 84, ga: -354, cl: 0.48, tr: 114, hr: 22, px: -5, py: 46.6 }],
        [0.26, { hx: -4, hy: 77, ga: -346, cl: 0.52, tr: 100, hr: 0, py: 45.6 }],
        [0.4, { hx: -1, hy: 68, ga: -330, cl: 0.62, tr: 80, hr: -18 }],
        [0.54, { hx: 3, hy: 58, ga: -300, cl: 0.8, tr: 57, hr: -32 }],
        [0.68, { hx: 8, hy: 49.5, ga: -252, cl: 0.62, tr: 34, hr: -42 }],
        [0.8, { hx: 12.5, hy: 44, ga: -190, cl: 0.45, tr: 20, hr: -48 }],
        [0.91, { hx: 16.5, hy: 41, ga: -110, cl: 0.85, tr: 10, hr: -52 }],
        [1.0, { hx: 19.5, hy: 40, ga: -55, cl: 1, tr: 5, hr: -55, px: -4, py: 47.2, th: 0.35, hd: 35 }],
      ],
      follow: [
        [0.08, { hx: 24, hy: 42, ga: -28, cl: 0.78, tr: -14, hr: -62, th: 0.45, hd: 33 }],
        [0.18, { hx: 27, hy: 48, ga: 12, cl: 0.55, tr: -38, hr: -70, th: 0.55, hd: 26, hw: -12 }],
        [0.3, { hx: 25, hy: 57, ga: 48, cl: 0.7, tr: -58, hr: -78, th: 0.66, sp: 30, hd: 18, hw: -30 }],
        [0.44, { hx: 19, hy: 68, ga: 82, cl: 0.88, tr: -76, hr: -85, th: 0.78, sp: 22, hd: 10, hw: -55 }],
        [0.58, { hx: 11, hy: 79, ga: 118, cl: 0.88, tr: -92, hr: -90, th: 0.88, sp: 13, px: -0.5, py: 50.5, hd: 4, hw: -75 }],
        [0.72, { hx: 4, hy: 88, ga: 158, cl: 0.82, tr: -102, hr: -94, th: 0.95, sp: 6, px: 0.5, py: 52, hw: -86 }],
        [0.86, { hx: 0, hy: 93, ga: 188, cl: 0.76, tr: -108, hr: -96, th: 1, sp: 1, px: 1, py: 53, hd: -3, hw: -90 }],
        [1.0, { hx: -1.5, hy: 94, ga: 200, cl: 0.74, tr: -110, hr: -97, th: 1, sp: 0, px: 1.2, py: 53.2, hd: -5, hw: -92 }],
      ],
    },
  ];
  function cum(base, frames) { let prev = base; return frames.map(([t, o]) => { const p = Object.assign({}, prev, o); prev = p; return [t, p]; }); }
  // keys are authored a touch low; this stands the golfer up (athletic, not squatting)
  const lift = p => Object.assign({}, p, { py: Math.min(53.3, p.py + 3.5), hy: p.hy + 3.5, px: p.px + 2 });
  const DEGR = Math.PI / 180;
  const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k];
  const clampV = (v, a, b) => v < a ? a : v > b ? b : v;
  const sm = x => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
  const wrapNear = (a, ref) => { while (a - ref > 180) a -= 360; while (a - ref < -180) a += 360; return a; };

  // ---- the 2D skeleton rig ----------------------------------------------------
  // Joints: hips (px,py + hip turn hr), spine (tilt sp), shoulders (turn tr),
  // lead upper arm (ua, relative to the spine; af = how much it points at / away
  // from the camera, i.e. foreshortening), lead forearm (elbow flex ef),
  // hands/wrist (hinge wh), club (+ cs, a free spin used only by the club twirl).
  // Every animation is keyframed in these JOINT ANGLES and interpolated as angles.
  // Each frame: angles are clamped to LIMITS, the lead arm is solved forward
  // (shoulder -> elbow -> hands -> club), and the trail arm is solved toward a
  // point on the grip with two-bone IK, so both hands are always on the club.
  const JP = ['px', 'py', 'sp', 'tr', 'hr', 'ua', 'ef', 'wh', 'cl', 'lf', 'tf', 'th', 'hd', 'hw', 't2x', 't2y', 't2w', 'cs', 'af'];
  const JI = {}; JP.forEach((k, i) => JI[k] = i);
  const UA_L = 17, FA_L = 15.5;           // upper arm / forearm length (model units)
  const LIMITS = {                         // joint limits (deg); see ?swingsheet=1
    ua: [-100, 100],                       // lead shoulder: upper arm vs. spine (never swings through the back)
    ef: [-95, 155],                        // lead elbow flex (0 = straight)
    af: [0.55, 1],                         // lead arm foreshortening (depth), never longer than the arm
    wh: [-145, 145],                       // lead wrist hinge vs. forearm
    trailFlex: 152,                        // trail elbow max flex
    trailStretch: 1.08,                    // trail arm may read up to 8% long in projection
  };
  function torsoOf(q) {
    const sp = q[2] * DEGR, st = Math.sin(q[3] * DEGR), ct = Math.cos(q[3] * DEGR);
    const P = [q[0], q[1]], sd = [Math.sin(sp), Math.cos(sp)], n = [Math.cos(sp), -Math.sin(sp)];
    const S = add(P, sd, 32);
    return { P, sd, n, S, st, ct, down: Math.atan2(-sd[1], -sd[0]) / DEGR,
      LS: add(add(S, n, st * 11), sd, -st * 3), TS: add(add(S, n, -st * 11), sd, st * 3) };
  }
  // authored target pose (hands hx,hy + club angle ga) -> joint angles
  // straight (0..1): how strongly the lead arm prefers to stay straight and read
  // the shorter 2D reach as depth (backswing/downswing) instead of bending (finish)
  function toJoint(g, ref, straight) {
    if (straight === undefined) straight = 1;
    const T = torsoOf(g), H = [g[5], g[6]];
    const dx = H[0] - T.LS[0], dy = H[1] - T.LS[1], d = Math.hypot(dx, dy) || 1e-6;
    const base = Math.atan2(dy, dx) / DEGR;
    const af = clampV(d / (UA_L + FA_L), 1 - 0.45 * straight, 1);
    const l1 = UA_L * af, l2 = FA_L * af;
    let ua = base, ef = 0;
    if (d < l1 + l2 - 1e-6) {
      const off = Math.acos(clampV((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1)) / DEGR;
      const flex = 180 - Math.acos(clampV((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1)) / DEGR;
      // elbow on the lower side of the shoulder-hand line (the natural lead-arm bend)
      const e1 = Math.sin((base + off) * DEGR), e2 = Math.sin((base - off) * DEGR);
      const s = e1 < e2 ? 1 : -1;
      ua = base + s * off; ef = -s * flex;
    }
    const r = ref || null;
    const uaRel = wrapNear(ua - T.down, r ? r[JI.ua] : 0);
    const fa = T.down + uaRel + ef;
    const wh = wrapNear(g[7] - fa, r ? r[JI.wh] : 0);
    const q = JP.map(k => k in GI ? g[GI[k]] : 0);
    q[JI.ua] = uaRel; q[JI.ef] = ef; q[JI.wh] = wh; q[JI.af] = af; q[JI.cs] = 0;
    return q;
  }
  const gpOf = o => GP.map(k => o[k]);
  const jTrack = (fr, ref, folds) => fr.map(([t, p]) => { const j = toJoint(gpOf(lift(p)), ref, folds ? 1 - sm(t / 0.4) : 1); ref = j; return [t, j]; });
  const TIERS = TIER_DEFS.map(def => {
    const A = Object.assign({}, ADDRESS, def.addr || {});
    const b = cum(A, [[0, {}]].concat(def.back));
    const top = b.find(f => f[0] === 1)[1];
    const d = cum(top, [[0, {}]].concat(def.down));
    const f = cum(d[d.length - 1][1], [[0, {}]].concat(def.follow));
    const back = jTrack(b, null);
    const down = jTrack(d, back.find(k => k[0] === 1)[1]);
    const follow = jTrack(f, down[down.length - 1][1], true);   // lead arm folds only after impact
    const frames = 1 + def.back.filter(k => k[0] <= 1).length + def.down.length + def.follow.length;
    return { back, down, follow, addrGP: gpOf(lift(A)), wobble: !!def.wobble, frames };
  });

  function cr(a, b, c, d, s) { return 0.5 * (2 * b + (-a + c) * s + (2 * a - 5 * b + 4 * c - d) * s * s + (-a + 3 * b - 3 * c + d) * s * s * s); }
  function sampleTrack(tr, t) {
    const n = tr.length;
    if (t <= tr[0][0]) return tr[0][1].slice();
    if (t >= tr[n - 1][0]) return tr[n - 1][1].slice();
    let i = 0; while (t > tr[i + 1][0]) i++;
    const s = (t - tr[i][0]) / (tr[i + 1][0] - tr[i][0]);
    const p0 = tr[Math.max(0, i - 1)][1], p1 = tr[i][1], p2 = tr[i + 1][1], p3 = tr[Math.min(n - 1, i + 2)][1];
    return p1.map((_, j) => cr(p0[j], p1[j], p2[j], p3[j], s));
  }
  const arrOf = o => GP.map(k => o[k]);
  const lerpA = (a, b, t) => a.map((v, j) => v + (b[j] - v) * t);
  const span = (t, a, b) => sm((t - a) / (b - a));
  const bump = (t, a, b) => (t < a || t > b) ? 0 : Math.sin((t - a) / (b - a) * Math.PI);
  const J0 = () => TIERS[0].back[0][1];

  const IDLE_QUIET_HZ = 10;
  function idleLife(p, t) {   // on an authored (GP) pose
    p[GI.px] += Math.sin(t * 1.3) * 0.6;              // small weight shifts
    p[GI.py] += Math.sin(t * 2.6) * 0.15;
    const c = t % 7;
    const w = bump(c, 0.4, 1.9);                       // waggle
    if (w > 0) { const s = Math.sin((c - 0.4) * Math.PI * 2 * 1.35) * w; p[GI.ga] += s * 11; p[GI.hx] -= s * 1.3; p[GI.cl] -= Math.abs(s) * 0.1; }
    const l = Math.min(1, bump(c, 2.6, 4.4) * 1.7);   // look down the target line
    if (l > 0) { p[GI.hw] -= 62 * l; p[GI.hd] -= 30 * l; }
  }
  function walkPose(t) {
    const ph = t * Math.PI * 2 / 0.64, s = Math.sin(ph), c = Math.cos(ph);
    return toJoint(arrOf(Object.assign({}, STAND, {
      lf: 3 + 8 * s, tf: 0 - 8 * s, th: Math.max(0, s) * 0.3, py: 51.6 + Math.abs(c) * 1.1, sp: 7, tr: -8, hr: -6,
      hx: 9 + s * 2, hy: 46, ga: -96, cl: 0.85, hd: 14, hw: 8, t2w: 1, t2x: 4 - 6 * s, t2y: 50,
    })), J0());
  }
  function puttPose(s) {
    const p = arrOf(PUTT_ADDR);
    if (s < 0) { const k = -s; p[GI.tr] += 7 * k; p[GI.hx] -= 3 * k; p[GI.hy] += 0.6 * k; p[GI.ga] -= 6 * k; }
    else { const k = s; p[GI.tr] -= 7 * k; p[GI.hx] += 3.5 * k; p[GI.ga] += 7 * k; }
    return toJoint(p, J0());
  }
  function reactPose(type, t) {
    const o = Object.assign({}, STAND);
    if (type === 'pump') {               // birdie: fist pump
      const up = span(t, 0, 0.3);
      Object.assign(o, { t2w: up, t2x: 19, t2y: 74 - 13 * (bump(t, 0.35, 0.62) + bump(t, 0.75, 1.05)), hw: 40 * up, hd: 6 - 12 * up, tr: -25, sp: 3, ga: -85 });
    } else if (type === 'drop') {        // bogey: head drop, shoulders slump
      const k = span(t, 0, 0.6);
      Object.assign(o, { sp: 5 + 16 * k, hd: 6 + 46 * k, py: 52 - 1.2 * k, hx: 12, hy: 54 - 6 * k, ga: -80 - 14 * k, hw: 10 + Math.sin(t * 9) * 18 * bump(t, 0.9, 1.9) });
    } else if (type === 'tip') {         // par: tip of the cap
      const k = Math.min(1, bump(t, 0.15, 1.3) * 1.6);
      Object.assign(o, { t2w: k, t2x: 11, t2y: 97, hw: 25, hd: 4 + 8 * k });
    } else if (type === 'celebrate') {   // eagle / hole-in-one: arms up, club raised, jumps
      const k = span(t, 0, 0.3), j = Math.max(0, Math.sin((t - 0.3) * 7.5)) * (t > 0.3 && t < 1.55 ? 1 : 0);
      Object.assign(o, { hx: 12 - 7 * k, hy: 54 + 64 * k, ga: -80 + 165 * k, cl: 1 - 0.2 * k, py: 52 + j * 7, lf: 4 + 3 * k, tf: -2 - 3 * k, sp: 5 - 5 * k, tr: -15 + 10 * k, hw: 15 + 30 * k, hd: 6 - 18 * k });
    }
    return toJoint(arrOf(o), J0());
  }
  function twirlPose(fin, t) {   // great drive: drop the hands from the finish and spin the club in the fingers
    const a = span(t, 0, 0.3), b = span(t, 0.3, 1.0), c = span(t, 1.0, 1.25);
    const g = arrOf(Object.assign({}, STAND, { hx: 12, hy: 60 - 6 * c, ga: 100, cl: 0.9, hw: 20 }));
    const tw = toJoint(g, fin);
    tw[JI.cs] = -540 * b;
    return lerpA(fin, tw, a);
  }
  const clampTier = ti => Math.max(0, Math.min(TIERS.length - 1, ti | 0));
  // a: { stage: 'address'|'back'|'down'|'hold'|'follow'|'walk'|'putt'|'react', ... } -> joint-angle pose
  function poseFor(a, ti) {
    const T = TIERS[clampTier(ti)];
    a = a || { stage: 'address' };
    let p;
    switch (a.stage) {
      case 'walk': return walkPose(a.t || 0);
      case 'putt': return puttPose(a.s || 0);
      case 'react': return reactPose(a.react, a.rt || 0);
      case 'back': return sampleTrack(T.back, a.p);
      case 'down': case 'hold': {
        const d = a.stage === 'hold' ? 1 : a.d, tp = a.topPower || 1;
        const dn = sampleTrack(T.down, d);
        if (tp >= 0.97) return dn;
        const bk = sampleTrack(T.back, tp * (1 - d));
        const w = Math.min(1, tp) * Math.min(1, d * 2.5);
        return bk.map((v, j) => v + (dn[j] - v) * w);
      }
      case 'follow': {
        p = sampleTrack(T.follow, (a.f || 0) * (a.fMax === undefined ? 1 : a.fMax));
        const ft = a.ft || 0;
        if (T.wobble && ft > 0) { const e = Math.exp(-ft * 1.4); p[JI.px] += Math.sin(ft * 7) * 2.2 * e; p[JI.sp] += Math.sin(ft * 7 + 0.6) * 3 * e; }
        if (a.twirl && ft > 0.2) p = twirlPose(p, ft - 0.2);
        return p;
      }
      default: {
        if (a.idle === undefined) return T.back[0][1].slice();
        // between the waggle and the look the golfer only sways ~0.5 px a second: step that
        // part at IDLE_QUIET_HZ so the cached picture is reused (the waggle stays at full rate)
        const c = a.idle % 7, quiet = c < 0.4 || (c > 1.9 && c < 2.6) || c > 4.4;
        const g = T.addrGP.slice(); idleLife(g, quiet ? Math.floor(a.idle * IDLE_QUIET_HZ) / IDLE_QUIET_HZ : a.idle);
        return toJoint(g, T.back[0][1]);
      }
    }
  }
  function ik(a, b, l1, l2, maxFlex, stretch) {   // two-bone IK, elbow on the lower side, with limits
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1e-6;
    const reach = l1 + l2;
    if (d >= reach - 1e-3) {   // straight arm, a little projected stretch allowed, then the hand is pulled in
      const k = Math.min(d, reach * stretch) / d;
      const hand = [a[0] + dx * k, a[1] + dy * k];
      return { e: [a[0] + (hand[0] - a[0]) * l1 / reach, a[1] + (hand[1] - a[1]) * l1 / reach], h: hand, s: d / reach };
    }
    const minD = Math.sqrt(l1 * l1 + l2 * l2 - 2 * l1 * l2 * Math.cos((180 - maxFlex) * DEGR));
    const dd = Math.max(d, minD);
    const x = (l1 * l1 - l2 * l2 + dd * dd) / (2 * dd), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const ux = dx / d, uy = dy / d;
    const e1 = [a[0] + ux * x - uy * h, a[1] + uy * x + ux * h], e2 = [a[0] + ux * x + uy * h, a[1] + uy * x - ux * h];
    return { e: e1[1] < e2[1] ? e1 : e2, h: b, s: d / reach };
  }
  // solve the rig for one frame: every joint position + which limits were hit
  function solve(q, kind) {
    const T = torsoOf(q);
    const hits = [];
    const lim = (v, r, name) => { if (v < r[0] || v > r[1]) { hits.push(name); return clampV(v, r[0], r[1]); } return v; };
    const ua = lim(q[JI.ua], LIMITS.ua, 'shoulder') + T.down;
    const ef = lim(q[JI.ef], LIMITS.ef, 'elbow');
    const wh = lim(q[JI.wh], LIMITS.wh, 'wrist');
    const af = lim(q[JI.af], LIMITS.af, 'depth');
    const LE = add(T.LS, [Math.cos(ua * DEGR), Math.sin(ua * DEGR)], UA_L * af);
    const fa = ua + ef;
    const H = add(LE, [Math.cos(fa * DEGR), Math.sin(fa * DEGR)], FA_L * af);
    const ga = (fa + wh + q[JI.cs]) * DEGR, cd = [Math.cos(ga), Math.sin(ga)];
    const cl = q[JI.cl], clg = Math.max(0.35, cl);
    const C = add(H, cd, (kind === 'putter' ? PUTTER_LEN : CLUB_LEN) * cl);
    // trail hand: below the lead hand on the grip; slides up the grip if the arm can't reach
    let grip = 4.6 * clg;
    for (let k = 0; k < 4 && Math.hypot(H[0] + cd[0] * grip - T.TS[0], H[1] + cd[1] * grip - T.TS[1]) > (UA_L + FA_L) * LIMITS.trailStretch; k++) grip -= 0.8 * clg;
    let TH = add(H, cd, Math.max(1.5 * clg, grip));
    const t2w = q[JI.t2w];
    if (t2w > 0) TH = [TH[0] + (q[JI.t2x] - TH[0]) * t2w, TH[1] + (q[JI.t2y] - TH[1]) * t2w];
    const tr = ik(T.TS, TH, UA_L, FA_L, LIMITS.trailFlex, t2w > 0.5 ? 1 : LIMITS.trailStretch);
    if (tr.s > LIMITS.trailStretch && t2w < 0.5) hits.push('reach');
    return { T, LE, H, cd, ga, cl, clg, C, TE: tr.e, TH: tr.h, trailStretch: tr.s, hits };
  }
  function clubHead(p, kind) { return solve(p, kind).C; }

  // ---- painting: straight into game pixels ----------------------------------------
  // 3 tones per material (darkOf / base / lightOf), light from the top-left,
  // 1px outline around the figure and between overlapping parts.
  let GW = 0, GH = 0, gcol = null, gidb = null, gcv = null, gcx = null, gImg = null;
  let gS = 1, gOX = 0, gOY = 0;
  const OUTLINE = rgb(DATA.STYLE.outline);
  const LX = -0.6, LY = -0.8;   // toward the light, screen space
  const tones = c => [darkOf(c), c, lightOf(c)].map(pack);
  const toPx = v => [gOX + v[0] * gS, gOY - v[1] * gS];
  function cap(a, b, r0, r1, col, id, rim, only) {   // capsule between model points a,b; radii in model units
    a = toPx(a); b = toPx(b); r0 *= gS; r1 *= gS;
    r0 = Math.max(0.5, r0); r1 = Math.max(0.5, r1);
    const rm = rim ? 1 : 0, R = Math.max(r0, r1) + rm;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - R)), x1 = Math.min(GW - 1, Math.ceil(Math.max(a[0], b[0]) + R));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - R)), y1 = Math.min(GH - 1, Math.ceil(Math.max(a[1], b[1]) + R));
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-6;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const t = clampV(((px - a[0]) * dx + (py - a[1]) * dy) / L2, 0, 1);
      const ox = px - (a[0] + dx * t), oy = py - (a[1] + dy * t), r = r0 + (r1 - r0) * t;
      const d2 = ox * ox + oy * oy;
      if (d2 > (r + rm) * (r + rm)) continue;
      const i = y * GW + x;
      if (only && gidb[i] !== only) continue;
      if (d2 > r * r) { if (gidb[i] && gidb[i] !== id) { gcol[i] = OUT32; gidb[i] = 250; } continue; }
      let tone = 1;
      if (r >= 1.4) { const k = (ox * LX + oy * LY) / r; tone = k > 0.42 ? 2 : k < -0.3 ? 0 : 1; }
      else if (r >= 0.9 && (ox * LX + oy * LY) < -0.45) tone = 0;
      gcol[i] = col[tone]; gidb[i] = id;
    }
  }
  function polyFill(pts, col, id, only) {   // flat-tone polygon (model points)
    const P = pts.map(toPx);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(GW - 1, Math.ceil(x1)); y1 = Math.min(GH - 1, Math.ceil(y1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5; let inside = false;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
        if ((P[i][1] > py) !== (P[j][1] > py) && px < (P[j][0] - P[i][0]) * (py - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) inside = !inside;
      }
      if (!inside) continue;
      const k = y * GW + x;
      if (only && gidb[k] !== only) continue;
      gcol[k] = col; gidb[k] = id;
    }
  }
  function dot(v, col, id) { const p = toPx(v), x = Math.floor(p[0]), y = Math.floor(p[1]); if (x >= 0 && y >= 0 && x < GW && y < GH) { gcol[y * GW + x] = col; gidb[y * GW + x] = id; } }
  let OUT32 = 0;

  function paintGolfer(q, look, hpx) {
    OUT32 = pack(OUTLINE);
    const kind = look.club || 'iron';
    const R = solve(q, kind);
    const { T, H, cd, cl, clg, C } = R;
    const P = T.P, sd = T.sd, n = T.n, S = T.S, st = T.st, ct = T.ct;
    const detail = hpx >= 34, fine = hpx >= 70;
    const shirt = rgb(look.shirt), pants = rgb(look.pants), shoes = rgb(look.shoes);
    const tShirt = tones(shirt), tPants = tones(pants), tShoes = tones(shoes);
    const far = c => tones(mix(c, darkOf(c), 0.35));
    const fShirt = far(shirt), fPants = far(pants), fShoes = far(shoes);
    const tSkin = tones([226, 172, 132]), fSkin = far([226, 172, 132]), tHair = tones([82, 56, 36]);
    const tGlove = tones([240, 240, 232]), tGrip = tones([44, 42, 52]), tShaft = tones(rgb(look.shaft));
    const belt = pack([34, 30, 36]);
    const hr = q[JI.hr] * DEGR;
    const eh = Math.hypot(9.5 * Math.sin(hr), 8.6 * Math.cos(hr)), es = Math.hypot(12.5 * st, 8.5 * ct);
    const LHp = [P[0] + Math.sin(hr) * 6.5, P[1] - 0.5], THp = [P[0] - Math.sin(hr) * 6.5, P[1] + 0.5];
    // legs (knees solved like elbows, but bending forward)
    const th = q[JI.th] * 65 * DEGR, c0 = Math.cos(th), s0 = Math.sin(th);
    const rot = v => [v[0] * c0 + v[1] * s0, -v[0] * s0 + v[1] * c0];
    const LT = [q[JI.lf] + 11, 1.5], TT = [q[JI.tf] + 11, 1.5];
    const LA = [q[JI.lf], 4], TA = add(TT, rot([-11, 2.5]), 1);
    const knee = (hp, an) => {
      const dx = an[0] - hp[0], dy = an[1] - hp[1], d = Math.hypot(dx, dy) || 1e-6, l1 = 25, l2 = 24.5;
      if (d >= l1 + l2) return add(hp, [dx, dy], l1 / (l1 + l2));
      const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
      const e1 = [hp[0] + dx / d * x - dy / d * h, hp[1] + dy / d * x + dx / d * h], e2 = [hp[0] + dx / d * x + dy / d * h, hp[1] + dy / d * x - dx / d * h];
      return e1[0] > e2[0] ? e1 : e2;
    };
    const LK = knee(LHp, LA), TK = knee(THp, TA);
    // head frame
    const N = add(S, sd, 2.5);
    const aUp = (q[JI.sp] * 0.55 + q[JI.hd]) * DEGR, U = [Math.sin(aUp), Math.cos(aUp)], F = [U[1], -U[0]];
    const Hc = add(add(N, sd, 2.6), U, 6.6);
    const yaw = q[JI.hw] * DEGR, pf = Math.cos(yaw), ff = Math.sin(yaw);
    const hp = (x, y) => [Hc[0] + F[0] * x + U[0] * y, Hc[1] + F[1] * x + U[1] * y];

    // ---- per-frame draw order from the shoulder turn ----
    const tr = q[JI.tr];
    const leadFront = tr > 25;                   // backswing / downswing: lead arm across the chest
    const trailBehind = tr > 40 || tr < -50;     // top: folded behind the torso; finish: across the far side
    const clubBehind = (tr > 45 && H[1] > 58) || (tr < -60 && H[1] > 66);
    const leadZ = ct * 11, trailZ = -ct * 11;    // shoulder depth (+ = farther from the camera)

    const club = () => {
      cap(add(H, cd, -2.6), add(H, cd, 9.5 * clg), 1.25, 1.1, tGrip, 20, false);
      cap(add(H, cd, 9 * clg), C, 0.55, 0.45, tShaft, 21, false);
      const hs = 0.6 + 0.4 * cl, ta = R.ga + 62 * DEGR, td = [Math.cos(ta), Math.sin(ta)];
      const hc = rgb(look.head), tH = tones(hc);
      if (kind === 'driver' || kind === 'wood') {
        const r = (kind === 'driver' ? 4.2 : 3.4) * hs;
        cap(add(C, td, r * 0.9), add(C, td, r * 0.9), r, r, tones(kind === 'driver' ? [44, 44, 56] : [70, 52, 40]), 22, false);
        cap(add(C, td, 0.2), add(C, td, r * 1.7), 0.6, 0.6, tH, 22, false);
      } else if (kind === 'putter') {
        cap(add(C, td, -0.5 * hs), add(C, td, 5 * hs), 1.4 * hs, 1.4 * hs, tH, 22, false);
      } else {
        polyFill([add(C, cd, 0.8), add(C, td, 6.8 * hs), add(add(C, td, 6.6 * hs), cd, -2.8 * hs), add(C, cd, -2.6 * hs)], tH[1], 22);
        polyFill([add(C, td, 0.4), add(C, td, 6.6 * hs), add(add(C, td, 6.6 * hs), cd, -0.9 * hs), add(C, cd, -0.6 * hs)], tH[0], 22);
        if (fine) cap(add(add(C, td, 1.4 * hs), cd, -1.6 * hs), add(add(C, td, 5.4 * hs), cd, -2 * hs), 0.3, 0.3, tH, 22, false);
      }
    };
    const arm = (Sh, El, Ha, skin, sleeve, id, glove) => {
      cap(Sh, add(Sh, [El[0] - Sh[0], El[1] - Sh[1]], 0.62), 4.1, 3.7, sleeve, id, true);   // short sleeve
      cap(add(Sh, [El[0] - Sh[0], El[1] - Sh[1]], 0.62), El, 3.0, 2.8, skin, id, true);
      cap(El, Ha, 2.8, 2.3, skin, id, true);
      cap(Ha, Ha, 2.7, 2.7, glove || skin, id, true);
    };
    const lead = () => arm(T.LS, R.LE, H, leadFront ? tSkin : fSkin, leadFront ? tShirt : fShirt, 30, tGlove);
    const trail = () => arm(T.TS, R.TE, R.TH, trailBehind ? fSkin : tSkin, trailBehind ? fShirt : tShirt, 31, null);
    const armsWhere = front => {
      const list = [];
      if (leadFront === front) list.push([leadZ, lead]);
      if (!trailBehind === front) list.push([trailZ, trail]);
      list.sort((a, b) => b[0] - a[0]).forEach(a => a[1]());
    };
    const shoe = (toe, rr, col, id) => {
      const r = v => rr ? rot(v) : v;
      cap(add(toe, r([-14, 0.9]), 1), add(toe, r([-0.8, 0.9]), 1), 2.3, 1.9, col, id, true);
    };

    if (clubBehind) club();
    armsWhere(false);
    // lead (far) leg
    cap(LHp, LK, 5.4, 4.4, fPants, 10, true); cap(LK, LA, 4.3, 3.2, fPants, 10, true);
    shoe(LT, false, fShoes, 11);
    // hips + trail (near) leg
    cap(add(P, sd, 1.5), add(P, sd, 5), eh * 0.72, eh * 0.98, tPants, 12, true);   // pelvis: a short taper into the shirt, no round seat below the hip line
    cap(THp, TK, 5.6, 4.5, tPants, 13, true); cap(TK, TA, 4.4, 3.3, tPants, 13, true);
    shoe(TT, true, tShoes, 14);
    // torso, belt, collar
    cap(add(P, sd, 5), add(S, sd, -0.5), eh * 1.02, es, tShirt, 15, true);
    if (detail) {
      const b0 = add(add(P, sd, 4.6), n, -eh * 0.98), b1 = add(add(P, sd, 4.6), n, eh * 0.98);
      cap(b0, b1, 1.2, 1.2, [belt, belt, belt], 15, false, 15);
      if (fine && ct > -0.2) dot(add(add(P, sd, 4.6), n, eh * 0.92 * ct), pack([214, 200, 150]), 15);
    }
    cap(add(add(S, sd, 0.4), n, -4 * Math.abs(ct) - 4 * Math.abs(st)), add(add(S, sd, 0.4), n, 4 * Math.abs(ct) + 4 * Math.abs(st)), 1.6, 1.6, [tShirt[2], tShirt[2], tShirt[2]], 15, false);
    // neck + head
    cap(add(N, sd, -1.5), add(Hc, U, -3), 3.0, 2.8, tSkin, 16, false);
    cap(Hc, Hc, 6.2, 6.2, tSkin, 17, true);
    const back = Math.max(0, -ff);
    const hcen = add(add(Hc, F, -4.0 * Math.abs(pf) * (1 - back)), U, 1.3 + 3.2 * Math.max(0, ff));
    cap(hcen, hcen, 5.8 + back * 1.2 - Math.max(0, ff) * 1.6, 0, tHair, 17, false, 17);   // hair, clipped to the head
    if (detail && ff > -0.55 && (pf > 0.1 || ff > 0.3)) {   // one-pixel eye on the face side
      dot(hp(pf * 3.6 + ff * 2.2, 0.7), pack([34, 26, 30]), 17);
      if (ff > 0.35) dot(hp(pf * 3.6 - ff * 2.2, 0.7), pack([34, 26, 30]), 17);
    }
    if (fine && pf > 0.15 && ff > -0.75) cap(hp(5.6, -0.3), hp(7, -1.2), 0.9, 0.8, tSkin, 17, false);
    if (look.hatColor) {
      const hc = rgb(look.hatColor), tHat = tones(hc), dk = tHat[0];
      const brim = (len, y0) => {
        if (pf > 0.12 && ff < 0.55) cap(hp(4.2, y0), hp(4.2 + len * pf, y0 - 0.2), 0.8, 0.7, [dk, dk, dk], 18, false);
        else if (ff >= 0.55) cap(hp(-len * 0.9, y0 - 0.2), hp(len * 0.9, y0 - 0.2), 0.9, 0.9, [dk, dk, dk], 18, false);
      };
      const dome = (r, y0) => { const pts = []; for (let i = 0; i <= 10; i++) { const a = i / 10 * Math.PI; pts.push(hp(Math.cos(a) * r, y0 + Math.sin(a) * r * 0.95)); } return pts; };
      const solid = (pts) => { polyFill(pts, tHat[1], 18); };
      switch (look.hat) {
        case 'cap': solid(dome(6.6, 0.6)); polyFill(dome(6.6, 0.6).filter((p, i) => i <= 3).concat([hp(0, 0.6)]), tHat[2], 18); brim(5.6, 1.0); break;
        case 'visor': cap(hp(-6.5, 1.8), hp(6.5, 1.8), 1.2, 1.2, tHat, 18, false); brim(5.8, 1.6); break;
        case 'bucket': solid([hp(-6, 0.4), hp(-4.8, 7.2), hp(4.8, 7.2), hp(6, 0.4)]); cap(hp(-9, -0.4), hp(9, -0.4), 1.1, 1.1, [dk, dk, dk], 18, false); break;
        case 'beanie': solid(dome(7.0, 0.2)); cap(hp(-6.8, 1.1), hp(6.8, 1.1), 1.4, 1.4, [dk, dk, dk], 18, false); cap(hp(0, 8.4), hp(0, 8.4), 1.8, 1.8, tones([250, 250, 250]), 18, false); break;
        case 'cowboy': solid([hp(-5, 0.8), hp(-4.4, 8), hp(0, 6.8), hp(4.4, 8), hp(5, 0.8)]); cap(hp(-11, 0.6), hp(11, 0.6), 1.1, 1.1, [dk, dk, dk], 18, false); cap(hp(-11, 0.6), hp(-12, 2.6), 1, 1, [dk, dk, dk], 18, false); cap(hp(11, 0.6), hp(12, 2.6), 1, 1, [dk, dk, dk], 18, false); break;
        case 'crown': solid([hp(-5.6, 1), hp(-5.8, 6.8), hp(-3, 4.6), hp(0, 8.2), hp(3, 4.6), hp(5.8, 6.8), hp(5.6, 1)]); dot(hp(0, 3), pack([255, 60, 90]), 18); break;
      }
    }
    armsWhere(true);
    if (!clubBehind) club();
    return R;
  }
  function outlineGolfer() {
    if (GH < 12) return;   // style rule: tiny figures get no outline
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const i = y * GW + x; if (gidb[i]) continue;
      if ((x > 0 && gidb[i - 1] && gidb[i - 1] !== 254) || (x < GW - 1 && gidb[i + 1] && gidb[i + 1] !== 254) ||
          (y > 0 && gidb[i - GW] && gidb[i - GW] !== 254) || (y < GH - 1 && gidb[i + GW] && gidb[i + GW] !== 254)) { gcol[i] = OUT32; gidb[i] = 254; }
    }
  }
  // Draw into the game buffer. (x,y) = feet in GAME pixels, hpx = standing height in game pixels.
  // Returns the solved rig (for the swing sheet).
  /* Golfer cache. The rig is repainted only when the pose, look or size actually changes
     (exact match), so a still golfer reuses the last picture. See IDLE_QUIET_HZ for the idle. */
  const GOLF_CACHE_MAX = 8;
  const golfCache = new Map();
  function golferPainted(pose, look, hpx) {
    const key = hpx + '|' + look.shirt + look.pants + look.shoes + look.hat + look.hatColor + look.shaft + look.head + look.club + '|' + pose.join(',');
    let e = golfCache.get(key);
    if (e) { golfCache.delete(key); golfCache.set(key, e); return e; }   // most recently used goes last
    perf.golfer++; const pt0 = performance.now();
    gcol.fill(0); gidb.fill(0);
    const R = paintGolfer(pose, look, hpx);
    outlineGolfer();
    let c;
    if (golfCache.size >= GOLF_CACHE_MAX) { const old = golfCache.keys().next().value; c = golfCache.get(old).c; golfCache.delete(old); }   // reuse the oldest canvas
    if (!c || c.width !== GW || c.height !== GH) { c = document.createElement('canvas'); c.width = GW; c.height = GH; }
    c.getContext('2d').putImageData(gImg, 0, 0);
    perf.golferMs += performance.now() - pt0;
    e = { c, R }; golfCache.set(key, e); return e;
  }
  // dithered ground shadow (no alpha), painted once per size, night colour and dither phase
  const shadowCache = new Map();
  function golferShadow(hpx, X0, Y0) {
    const u = hpx / 100, rx = 30 * u, ry = Math.max(1.5, 4.5 * u), mx = Math.ceil(rx), my = Math.ceil(ry);
    const night = !!(theme && theme.night), key = hpx + '|' + night + '|' + (X0 & 3) + (Y0 & 3);
    let c = shadowCache.get(key);
    if (!c) {
      if (shadowCache.size > 64) shadowCache.clear();
      c = document.createElement('canvas'); c.width = mx * 2 + 1; c.height = my * 2 + 1;
      const x = c.getContext('2d');
      x.fillStyle = night ? '#05060f' : '#14202a';
      for (let j = -my; j <= my; j++) for (let i = -mx; i <= mx; i++) {
        const e = (i / rx) ** 2 + (j / ry) ** 2; if (e > 1) continue;
        const X = X0 + i, Y = Y0 + j;
        if (BAYER[(Y & 3) * 4 + (X & 3)] < (e < 0.5 ? 7 : 4)) x.fillRect(i + mx, j + my, 1, 1);
      }
      shadowCache.set(key, c);
    }
    bctx.drawImage(c, X0 - mx, Y0 - my);
  }
  // Draw into the game buffer. (x,y) = feet in GAME pixels, hpx = standing height in game pixels.
  // Returns the solved rig (for the swing sheet).
  function drawGolferAt(_g, x, y, hpx, pose, look, arc, _pixel, noShadow) {
    hpx = Math.round(hpx);
    if (hpx < 6) return null;
    const s = hpx / 100;
    const cw = Math.ceil(200 * s) + 4, ch = Math.ceil(196 * s) + 4;
    if (!gcv || GW !== cw || GH !== ch) {
      gcv = document.createElement('canvas'); gcv.width = cw; gcv.height = ch; gcx = gcv.getContext('2d');
      GW = cw; GH = ch; gImg = gcx.createImageData(cw, ch); gcol = new Uint32Array(gImg.data.buffer); gidb = new Uint8Array(cw * ch);
    }
    gS = s; gOX = Math.round(85 * s) + 2; gOY = Math.round(170 * s) + 2;
    const xi = Math.round(x), yi = Math.round(y);
    if (!noShadow) golferShadow(hpx, Math.round(xi + 12 * hpx / 100), yi);
    const G = golferPainted(pose, look, hpx), R = G.R;
    bctx.drawImage(G.c, xi - gOX, yi - gOY);
    if (arc && arc.length > 1) {   // swing arc on great swings: 1px dots, dithered fade
      for (let i = 1; i < arc.length; i++) {
        const a0 = arc[i - 1], a1 = arc[i];
        const a = (0.15 + 0.6 * (i / arc.length)) * (arc.alpha === undefined ? 1 : arc.alpha);
        ui.fillStyle = 'rgba(255,255,255,' + a + ')';
        const ax = xi + a0[0] * s, ay = yi - a0[1] * s, bx = xi + a1[0] * s, by = yi - a1[1] * s;
        const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
        for (let j = 0; j < m; j++) { const t = j / m; ui.fillRect(ax + (bx - ax) * t, ay + (by - ay) * t, 1, 1); }
      }
    }
    return R;
  }
  function drawGolfer(g, x, y, hPx, pose, look, arc) { return drawGolferAt(g, x, y, hPx, pose, look, arc, 0, true); }

  // ---- ?swingsheet=1 : every key pose (and optional in-betweens) of every tier, side by side ----
  const TIER_NAMES = ['WEEKEND HACKER', 'CLUB PLAYER', 'SCRATCH GOLFER', 'TOUR PRO', 'ELITE'];
  function tierPoses(ti, mids) {
    const T = TIERS[ti], out = [];
    const push = (tr, t0, t1) => { out.push(sampleTrack(tr, t1)); };
    const seq = [[T.back.filter(k => k[0] <= 1), T.back], [T.down, T.down], [T.follow, T.follow]];
    out.push(T.back[0][1].slice());
    for (const [keys, tr] of seq) for (let i = 1; i < keys.length; i++) {
      if (mids) for (let m = 1; m <= mids; m++) out.push(sampleTrack(tr, keys[i - 1][0] + (keys[i][0] - keys[i - 1][0]) * m / (mids + 1)));
      push(tr, keys[i - 1][0], keys[i][0]);
    }
    return out;
  }
  function swingSheet(opt) {
    const look = opt.look, only = opt.tier, mids = opt.mids || 0, gh = opt.h || 44;
    clearTo('#1b2238');
    let y = 4;
    text('SWING SHEET  ' + (mids ? 'KEYS + ' + mids + ' IN-BETWEENS' : 'KEY POSES') + '    KEYS: 0-5 TIER   M IN-BETWEENS   + - SIZE   RED BAR = JOINT LIMIT HIT', 4, y, { size: 1, color: '#ffd23f' }); y += 11;
    const cellW = Math.round(gh * 0.95), cellH = Math.round(gh * 1.32) + 9;
    const cols = Math.max(1, Math.floor((bw - 8) / cellW));
    const stats = [];
    for (let ti = 0; ti < TIERS.length; ti++) {
      if (only >= 0 && only !== ti) continue;
      const poses = tierPoses(ti, mids);
      (window.__sheetPoses = window.__sheetPoses || {})[ti] = poses.map(p => [p[JI.tr], p[JI.ua], p[JI.ef], p[JI.wh], p[JI.af] * 100].map(Math.round).join(','));
      let maxS = 0; const hit = {}; const rng = { ua: [999, -999], ef: [999, -999], wh: [999, -999] };
      poses.forEach(p => { for (const k in rng) { rng[k][0] = Math.min(rng[k][0], p[JI[k]]); rng[k][1] = Math.max(rng[k][1], p[JI[k]]); } });
      text((ti + 1) + ' ' + TIER_NAMES[ti] + '  ' + TIERS[ti].frames + ' KEYS', 4, y, { size: 1, color: '#f4f1e8' }); y += 9;
      poses.forEach((p, i) => {
        const cx = 4 + (i % cols) * cellW, cy = y + Math.floor(i / cols) * cellH;
        if (cy > bh) return;
        bctx.fillStyle = (i & 1) ? '#232c48' : '#28324f'; bctx.fillRect(cx, cy, cellW - 1, cellH - 2);
        const R = drawGolferAt(null, cx + cellW * 0.3, cy + cellH - 10, gh, p, look, null, 0, true);
        if (R) {
          maxS = Math.max(maxS, R.trailStretch);
          R.hits.forEach(h => hit[h] = (hit[h] || 0) + 1);
          if (R.hits.length) { bctx.fillStyle = '#ff6a6a'; bctx.fillRect(cx, cy + cellH - 4, cellW - 1, 2); }
        }
        text(String(i + 1), cx + 2, cy + 2, { size: 1, color: '#9aa3c0', shadow: false });
      });
      y += Math.ceil(poses.length / cols) * cellH + 2;
      stats.push(TIER_NAMES[ti] + ': ' + Object.entries(rng).map(e => e[0].toUpperCase() + ' ' + Math.round(e[1][0]) + '..' + Math.round(e[1][1])).join(' ') + '  TRAIL ARM ' + Math.round(maxS * 100) + '% REACH' + (Object.keys(hit).length ? '  LIMITS: ' + Object.entries(hit).map(e => e[0] + ' x' + e[1]).join(' ') : '  NO LIMIT HITS'));
    }
    stats.forEach(s2 => { if (y < bh - 8) { text(s2, 4, y, { size: 1, color: '#9aa3c0', shadow: false }); y += 9; } });
    window.__sheet = stats;
  }

  // ------------------------------------------------------------ frame
  const items = [], itemPool = [];   // draw list, reusing the same objects every frame (no garbage)
  function pushItem(f, sp, t) {
    let o = itemPool[items.length];
    if (!o) o = itemPool[items.length] = { f: 0, s: null, t: 0 };
    o.f = f; o.s = sp; o.t = t; items.push(o);
  }
  function drawWorld(scene) {
    const time = scene.time;
    setCamera(scene.cam);
    if (skyHor !== horRow) buildSky(horRow);
    cycleWater(time);
    // sky
    buf32.set(skyBuf.subarray(0, horRow * bw));
    if (theme.night) {
      for (const s of stars) {
        const rel = ((s.a - cam.heading + Math.PI * 3) % TAU) - Math.PI;
        if (Math.abs(rel) > 1.3) continue;
        const x = bw / 2 + Math.tan(rel) * F, y = horRow * (1 - s.e) * 0.95;
        const tw = 0.5 + 0.5 * Math.sin(time * (1 + s.b * 3) + s.a * 10);
        pblend(x, y, [255, 255, 240], 0.25 + s.b * 0.6 * tw);
      }
    }
    drawHills(cam, horRow);
    drawGround();
    // ground overlays
    if (scene.slopes) drawSlopes(time);
    if (scene.cup) drawCup(course.pin);
    if (scene.aimPath) drawAimPath(scene.aimPath, time);
    if (scene.holo) drawHolo(scene.holo, time);
    if (scene.reticle) drawReticle(scene.reticle, time);
    if (scene.puttLine) drawPuttLine(scene.puttLine, time);
    const ball = scene.ball;
    let ballRel = 0;
    if (ball && scene.ballVisible) {
      ballRel = Math.max(0, ball.z - course.heightAt(ball.x, ball.y));
      drawShadow(ball.x, ball.y, ballRel);
    }
    if (scene.trail) drawTrail(scene.trail, scene.trailStyle, time);
    bctx.putImageData(img, 0, 0);
    bctx.imageSmoothingEnabled = false;

    // clouds (after putImageData: drawn with canvas)
    for (const c of clouds) {
      c.a += c.v * (scene.dt || 0.016) * (1 + course.wind.speed * 0.05);
      const rel = ((c.a - cam.heading + Math.PI * 3) % TAU) - Math.PI;
      if (Math.abs(rel) > 1.25) continue;
      const cv = getCloud(c.k, [16, 20, 12][c.k] * c.s * bh / 170);
      const x = bw / 2 + Math.tan(rel) * F, y = horRow * (1 - c.e);
      bctx.drawImage(cv, Math.round(x - cv.width / 2), Math.round(y - cv.height / 2));
    }
    if (theme.night) {
      // moon
      const rel = ((2.2 - cam.heading + Math.PI * 3) % TAU) - Math.PI;
      if (Math.abs(rel) < 1.2) {
        const x = bw / 2 + Math.tan(rel) * F, y = horRow * 0.3, r = Math.round(bh * 0.045);
        disc(x, y, r, '#f6f2d8');
        disc(x - r * 0.3, y - r * 0.15, Math.max(1, r * 0.25), '#d8d2b4');
        disc(x + r * 0.35, y + r * 0.35, Math.max(1, r * 0.15), '#d8d2b4');
      }
    }

    // sprites, sorted far -> near
    items.length = 0;
    const fogS = theme.fogStart, fogR = theme.fogEnd - theme.fogStart;
    for (const s of course.sprites) {
      const dx = s.x - cam.x, dy = s.y - cam.y;
      const f = dx * cfx + dy * cfy;
      if (f < 0.6 || f > 700) continue;
      const side = dx * crx + dy * cry;
      if (Math.abs(side) > f * (bw / F) * 0.6 + 15) continue;
      pushItem(f, s, 0);
    }
    if (scene.golfer) {
      const gf = scene.golfer;
      const dx = gf.x - cam.x, dy = gf.y - cam.y;
      pushItem(dx * cfx + dy * cfy, null, 1);
    }
    pushItem(Math.max(0.3, (course.pin.x - cam.x) * cfx + (course.pin.y - cam.y) * cfy), null, 2);
    if (ball && scene.ballVisible) pushItem((ball.x - cam.x) * cfx + (ball.y - cam.y) * cfy - 0.01, null, 3);
    items.sort((a, b) => b.f - a.f);
    const p = {};
    paintBudget = SPR_PAINTS_PER_FRAME; sprFrame++;
    for (const it of items) {
      if (it.t === 0) {
        const s = it.s;
        if (!project(s.x, s.y, s.z, p)) continue;
        const hpx = s.h * p.k;
        if (hpx < 0.8) continue;
        const lv = Math.max(0, Math.min(3, Math.floor((it.f - fogS) / fogR * 4)));
        if (p.x + hpx < 0 || p.x - hpx > bw || p.y - hpx * 1.2 > bh) continue;
        const cv = getSprite(s.kind, hpx, lv);   // rasterised at this exact size, drawn 1:1
        const w = cv.width, hh = cv.height;
        let x = Math.round(p.x - w / 2), y = Math.round(p.y - hh);
        if (s.kind === 'island') y = Math.round(p.y - hh * 0.4);
        if (s.kind === 'firefly') { y -= Math.round(Math.sin(time * 2 + s.x) * hh * 0.8 + hh); }
        if (x > bw || x + w < 0 || y > bh) continue;
        if ((s.kind === 'lamp' || s.kind === 'firefly') && theme.night) {
          const gv = getGlow(hh * (s.kind === 'lamp' ? 1.3 : 3));
          bctx.drawImage(gv, Math.round(x + w / 2 - gv.width / 2), Math.round(y + (s.kind === 'lamp' ? hh * 0.12 : hh / 2) - gv.height / 2));
        }
        if (s.flip) { bctx.save(); bctx.translate(x + w, y); bctx.scale(-1, 1); bctx.drawImage(cv, 0, 0); bctx.restore(); }
        else bctx.drawImage(cv, x, y);
      } else if (it.t === 1) {
        const gf = scene.golfer;
        if (!project(gf.x, gf.y, 0, p)) continue;
        drawGolferAt(bctx, p.x, p.y, GOLFER.H_YD * p.k, gf.pose, gf.look, gf.arc);   // same pixel grid as everything else
      } else if (it.t === 2) {
        if (scene.flag !== false) drawFlag(course.pin, time, course.wind);
      } else if (it.t === 3) {
        drawBall(ball, ballRel, scene);
      }
    }

    // particles
    if (scene.particles) for (const q of scene.particles) {
      if (!project(q.x, q.y, q.z, p)) continue;
      const sz = Math.max(1, Math.min(4, Math.round(q.size * p.k * (0.4 + 0.6 * Math.min(1, q.life / q.max * 1.5)))));
      bctx.fillStyle = q.color;   // particles shrink instead of fading (no alpha)
      bctx.fillRect(Math.round(p.x - sz / 2), Math.round(p.y - sz / 2), sz, sz);
    }
    // spare time this frame: paint sprite sizes this hole will need later
    prewarmSprites(paintBudget < SPR_PAINTS_PER_FRAME ? 0.5 : 2);
  }

  const ballCache = new Map();
  function ballSprite(d, colHex) {
    const key = d + colHex; let c = ballCache.get(key); if (c) return c;
    const bc = rgb(colHex), dk = darkOf(bc), out = darkOf(dk), hi = lightOf(lightOf(bc));
    c = document.createElement('canvas'); c.width = c.height = d;
    const x = c.getContext('2d'), r = d / 2;
    for (let j = 0; j < d; j++) for (let i = 0; i < d; i++) {
      const dx = i + 0.5 - r, dy = j + 0.5 - r, e = Math.hypot(dx, dy);
      if (d >= 3 && e > r - (d >= 5 ? 0.2 : 0.05)) continue;          // round silhouette
      let col = bc;
      if (d >= 5 && e > r - 1.1) col = out;                             // 1px outline
      else if (dx + dy > r * 0.45) col = dk;                            // shade, lower-right
      if (d >= 5 && dx < -r * 0.15 && dy < -r * 0.15 && Math.hypot(dx + r * 0.38, dy + r * 0.38) < Math.max(0.8, r * 0.28)) col = hi;   // highlight, top-left
      if (d < 5 && d >= 2 && i === d - 1 && j === d - 1) col = dk;
      x.fillStyle = css(col); x.fillRect(i, j, 1, 1);
    }
    ballCache.set(key, c); return c;
  }
  // ball sprite at (x = centre, y = bottom) with diameter d game pixels (UI viewers)
  function drawBallAt(x, y, d, col) { d = Math.max(1, Math.round(d)); bctx.drawImage(ballSprite(d, col || '#ffffff'), Math.round(x - d / 2), Math.round(y - d)); }
  function drawBall(ball, rel, scene) {
    const p = project(ball.x, ball.y, rel, {});
    if (!p) return;
    const d = Math.max(1, Math.round(0.09 * p.k));   // diameter in game pixels (slightly oversized for readability)
    const col = scene.ballColor || '#ffffff';
    if (theme.night || scene.ballGlow) { const gv = getGlow(Math.max(7, d * 5)); bctx.drawImage(gv, Math.round(p.x - gv.width / 2), Math.round(p.y - d / 2 - gv.height / 2)); }
    const x = Math.round(p.x - d / 2);
    let y = Math.round(p.y - d);
    const sink = scene.ballSink || 0;
    if (sink > 0) {   // dropping into the cup: slide down and hide below the cup mouth
      y += Math.round(sink * d * 1.2);
      const vis = Math.round(p.y) - y;
      if (vis > 0) bctx.drawImage(ballSprite(d, col), 0, 0, d, Math.min(d, vis), x, y, d, Math.min(d, vis));
      return;
    }
    bctx.drawImage(ballSprite(d, col), x, y);
  }

    // Background for menus: the world without golfer
  function clearTo(color) { bctx.fillStyle = color; bctx.fillRect(0, 0, bw, bh); }

  // ===================================================== FONT + UI
  // 5x7 pixel font. '#' = on.
  const GLYPHS = {
    'A': '.###. #...# #...# ##### #...# #...# #...#', 'B': '####. #...# #...# ####. #...# #...# ####.',
    'C': '.###. #...# #.... #.... #.... #...# .###.', 'D': '####. #...# #...# #...# #...# #...# ####.',
    'E': '##### #.... #.... ####. #.... #.... #####', 'F': '##### #.... #.... ####. #.... #.... #....',
    'G': '.###. #...# #.... #.### #...# #...# .####', 'H': '#...# #...# #...# ##### #...# #...# #...#',
    'I': '###.. .#... .#... .#... .#... .#... ###..', 'J': '..### ...#. ...#. ...#. #..#. #..#. .##..',
    'K': '#...# #..#. #.#.. ##... #.#.. #..#. #...#', 'L': '#.... #.... #.... #.... #.... #.... #####',
    'M': '#...# ##.## #.#.# #.#.# #...# #...# #...#', 'N': '#...# ##..# #.#.# #..## #...# #...# #...#',
    'O': '.###. #...# #...# #...# #...# #...# .###.', 'P': '####. #...# #...# ####. #.... #.... #....',
    'Q': '.###. #...# #...# #...# #.#.# #..#. .##.#', 'R': '####. #...# #...# ####. #.#.. #..#. #...#',
    'S': '.#### #.... #.... .###. ....# ....# ####.', 'T': '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..',
    'U': '#...# #...# #...# #...# #...# #...# .###.', 'V': '#...# #...# #...# #...# #...# .#.#. ..#..',
    'W': '#...# #...# #...# #.#.# #.#.# #.#.# .#.#.', 'X': '#...# #...# .#.#. ..#.. .#.#. #...# #...#',
    'Y': '#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..', 'Z': '##### ....# ...#. ..#.. .#... #.... #####',
    '0': '.###. #...# #..## #.#.# ##..# #...# .###.', '1': '.#... ##... .#... .#... .#... .#... ###..',
    '2': '.###. #...# ....# ...#. ..#.. .#... #####', '3': '####. ....# ....# .###. ....# ....# ####.',
    '4': '...#. ..##. .#.#. #..#. ##### ...#. ...#.', '5': '##### #.... ####. ....# ....# #...# .###.',
    '6': '.###. #.... #.... ####. #...# #...# .###.', '7': '##### ....# ...#. ..#.. .#... .#... .#...',
    '8': '.###. #...# #...# .###. #...# #...# .###.', '9': '.###. #...# #...# .#### ....# ....# .###.',
    '.': '..... ..... ..... ..... ..... ##... ##...', ',': '..... ..... ..... ..... .#... .#... #....',
    ':': '..... ##... ##... ..... ##... ##... .....', '!': '#.... #.... #.... #.... #.... ..... #....',
    '?': '.###. #...# ....# ...#. ..#.. ..... ..#..', '-': '..... ..... ..... ####. ..... ..... .....',
    '+': '..... ..#.. ..#.. ##### ..#.. ..#.. .....', '/': '....# ....# ...#. ..#.. .#... #.... #....',
    "'": '#.... #.... #.... ..... ..... ..... .....', '"': '#.#.. #.#.. ..... ..... ..... ..... .....',
    '%': '##..# ##..# ...#. ..#.. .#... #..## #..##', '(': '.#... #.... #.... #.... #.... #.... .#...',
    ')': '#.... .#... .#... .#... .#... .#... #....', '#': '.#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.',
    '=': '..... ..... ####. ..... ####. ..... .....', '_': '..... ..... ..... ..... ..... ..... #####',
    '{': '...#. ..##. .###. ####. .###. ..##. ...#.', '}': '#.... ##... ###.. ####. ###.. ##... #....',
    '^': '..... ..#.. .###. ##### ..... ..... .....', '~': '..... ..... ##### .###. ..#.. ..... .....',
    '*': '..#.. ..#.. ##### .###. .#.#. #...# .....', '@': '.###. #...# #...# ##### ##.## ##.## #####',
    '&': '..... ....# ...## #.##. ###.. .#... .....', '|': '#.... #.... #.... #.... #.... #.... #....',
    '<': '...#. ..#.. .#... #.... .#... ..#.. ...#.', '>': '#.... .#... ..#.. ...#. ..#.. .#... #....',
    '$': '.###. ##.## #.#.# #.#.# #.#.# ##.## .###.', ' ': '..... ..... ..... ..... ..... ..... .....',
  };
  const glyphInfo = {};
  let atlas = null; const tinted = new Map();
  (function buildFont() {
    const chars = Object.keys(GLYPHS);
    atlas = document.createElement('canvas'); atlas.width = chars.length * 6; atlas.height = 7;
    const a = atlas.getContext('2d'); a.fillStyle = '#fff';
    chars.forEach((ch, i) => {
      const rows = GLYPHS[ch].split(' ');
      let maxc = -1;
      rows.forEach((r, y) => { for (let x = 0; x < 5; x++) if (r[x] === '#') { a.fillRect(i * 6 + x, y, 1, 1); maxc = Math.max(maxc, x); } });
      glyphInfo[ch] = { sx: i * 6, w: ch === ' ' ? 3 : maxc + 1 };
    });
  })();
  function atlasFor(color) {
    const pc = parseCol(color); if (pc) color = css(pc.c);   // text is always solid
    let c = tinted.get(color);
    if (c) return c;
    c = document.createElement('canvas'); c.width = atlas.width; c.height = 7;
    const x = c.getContext('2d');
    x.drawImage(atlas, 0, 0);
    x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, c.width, 7);
    tinted.set(color, c);
    return c;
  }
  function measure(str, size) {
    let w = 0; str = String(str).toUpperCase();
    for (const ch of str) { const g = glyphInfo[ch] || glyphInfo['?']; w += (g.w + 1) * size; }
    return Math.max(0, w - size);
  }
  // draw pixel text in CSS px. opts: size, color, align, shadow, alpha
  function text(str, x, y, opts) {
    opts = opts || {};
    const size = Math.max(1, Math.round(opts.size || 1));   // whole-pixel font scale
    str = String(str).toUpperCase();
    const w = measure(str, size);
    if (opts.align === 'center') x -= w / 2; else if (opts.align === 'right') x -= w;
    x = Math.round(x); y = Math.round(y);
    ctx.imageSmoothingEnabled = false;
    if (opts.alpha !== undefined) ctx.globalAlpha = opts.alpha;
    const passes = opts.shadow === false ? [[0, 0, opts.color || '#fff']] : [[Math.max(1, size >> 1), Math.max(1, size >> 1), opts.shadowColor || '#0a0c22'], [0, 0, opts.color || '#fff']];
    for (const [ox, oy, col] of passes) {
      const at = atlasFor(col);
      let cx = x + ox;
      for (const ch of str) {
        const g = glyphInfo[ch] || glyphInfo['?'];
        ctx.drawImage(at, g.sx, 0, g.w, 7, cx, y + oy, g.w * size, 7 * size);
        cx += (g.w + 1) * size;
      }
    }
    ctx.globalAlpha = 1;
    return w;
  }
  // pixel-style panel with cut corners
  function panel(x, y, w, h, opts) {
    opts = opts || {};
    const u = Math.max(1, Math.round(opts.unit || 1));
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    const fc = parseCol(opts.fill || '#0e1228') || { c: [14, 18, 40], a: 1 };
    const solid = v => { const b = parseCol(v); return b ? css(mix(fc.c, b.c, b.a)) : v; };
    opts = Object.assign({}, opts, { border: opts.border === false ? false : solid(opts.border || 'rgba(255,255,255,0.22)'), top: opts.top ? solid(opts.top) : null });
    ctx.fillStyle = css(fc.c);
    ctx.fillRect(x + u, y, w - 2 * u, h); ctx.fillRect(x, y + u, w, h - 2 * u);
    if (opts.border !== false) {
      ctx.fillStyle = opts.border || 'rgba(255,255,255,0.22)';
      ctx.fillRect(x + u, y, w - 2 * u, u); ctx.fillRect(x + u, y + h - u, w - 2 * u, u);
      ctx.fillRect(x, y + u, u, h - 2 * u); ctx.fillRect(x + w - u, y + u, u, h - 2 * u);
    }
    if (opts.top) { ctx.fillStyle = opts.top; ctx.fillRect(x + u, y + u, w - 2 * u, u); }
  }
  function coin(x, y, s) {
    ctx.fillStyle = '#7a4a00'; ctx.fillRect(x + s, y, s * 4, s * 6); ctx.fillRect(x, y + s, s * 6, s * 4);
    ctx.fillStyle = '#ffcf3a'; ctx.fillRect(x + s, y + s, s * 4, s * 4);
    ctx.fillStyle = '#fff2a8'; ctx.fillRect(x + s, y + s, s, s * 2);
    ctx.fillStyle = '#c88a10'; ctx.fillRect(x + s * 3, y + s * 2, s, s * 2);
  }
  // pixel arrow (used for wind), angle: screen radians (0 = up)
  function arrow(cx, cy, len, ang, size, color) {
    ctx.fillStyle = color;
    const dx = Math.sin(ang), dy = -Math.cos(ang);
    const n = Math.ceil(len / size);
    for (let i = -n / 2; i <= n / 2; i++) ctx.fillRect(Math.round(cx + dx * i * size - size / 2), Math.round(cy + dy * i * size - size / 2), size, size);
    const tx = cx + dx * len / 2, ty = cy + dy * len / 2;
    for (let j = 1; j <= 3; j++) for (const sgn of [-1, 1]) {
      const bx = tx - dx * j * size + (-dy) * sgn * j * size * 0.9, by = ty - dy * j * size + dx * sgn * j * size * 0.9;
      ctx.fillRect(Math.round(bx - size / 2), Math.round(by - size / 2), size, size);
    }
  }

  function drawMinimap(rect, data) {
    if (!minimap) return;
    const m = minimap;
    const ww = m.x1 - m.x0, wh = m.y1 - m.y0;
    const rot = !!data.rotate;   // tee on the left, green on the right (fills a landscape screen)
    const sw = rot ? wh : ww, sh = rot ? ww : wh;
    let sc, mw, mh, ox, oy, o = m;
    if (data.view) {   // zoomed: data.view.span yards across the rect's short side, centred on (cx, cy); only the window is drawn
      const v = data.view;
      sc = Math.min(rect.w, rect.h) / v.span;
      mw = Math.round(rect.w); mh = Math.round(rect.h); ox = Math.round(rect.x); oy = Math.round(rect.y);
      const q = a => Math.round(a * sc) / sc;   // snap the origin to whole map pixels (no shimmer)
      o = rot ? { x0: q(v.cx - mh / 2 / sc), y0: q(v.cy - mw / 2 / sc) } : { x0: q(v.cx - mw / 2 / sc), y1: q(v.cy + mh / 2 / sc) };
      if (rot) o.y1 = o.y0; else o.y0 = o.y1;
      panel(ox - 2, oy - 2, mw + 4, mh + 4, { fill: '#0a0e20', unit: 1 });
      bctx.save(); bctx.beginPath(); bctx.rect(ox, oy, mw, mh); bctx.clip();
      if (rot) drawMapWindow(sc, true, Math.round(o.y0 * sc), Math.round(o.x0 * sc), mw, mh, ox, oy);
      else drawMapWindow(sc, false, Math.round(o.x0 * sc), Math.round(-o.y1 * sc), mw, mh, ox, oy);
    } else {
      sc = Math.min(rect.w / sw, rect.h / sh);
      mw = Math.max(4, Math.floor(sw * sc)); mh = Math.max(4, Math.floor(sh * sc));
      ox = Math.round(rect.x + (rect.w - mw) / 2); oy = Math.round(rect.y + (rect.h - mh) / 2);
      panel(ox - 2, oy - 2, mw + 4, mh + 4, { fill: '#0a0e20', unit: 1 });
      bctx.drawImage(mapCanvas(mw, mh, sc, rot), ox, oy);
    }
    const map = rot ? (x, y) => [ox + (y - o.y0) * sc, oy + (x - o.x0) * sc] : (x, y) => [ox + (x - o.x0) * sc, oy + (o.y1 - y) * sc];
    if (data.aim) {
      const a = map(data.ball.x, data.ball.y), b = map(data.aim.x, data.aim.y);
      pline(a[0], a[1], b[0], b[1], '#ffffff', 1);
      ring(b[0], b[1], Math.max(2, data.aimR * sc), theme.accent);
    }
    if (data.shots) for (const s2 of data.shots) { const q = map(s2.x, s2.y); ui.fillStyle = '#c8cce0'; ui.fillRect(q[0] - 0.5, q[1] - 0.5, 1, 1); }
    const pn = map(course.pin.x, course.pin.y);
    ui.fillStyle = '#ffffff'; ui.fillRect(pn[0], pn[1] - 5, 1, 5);
    ui.fillStyle = theme.flag; ui.fillRect(pn[0] + 1, pn[1] - 5, 3, 2);
    const bp = map(data.ball.x, data.ball.y);
    ui.fillStyle = '#000000'; ui.fillRect(bp[0] - 1.5, bp[1] - 1.5, 3, 3);
    ui.fillStyle = '#ffffff'; ui.fillRect(bp[0] - 0.5, bp[1] - 0.5, 1, 1);
    if (data.view) bctx.restore();
    return { sc, map, unmap: rot ? (px, py) => [o.x0 + (py - oy) / sc, o.y0 + (px - ox) / sc] : (px, py) => [o.x0 + (px - ox) / sc, o.y1 - (py - oy) / sc] };
  }

  return {
    init, resize, setTheme, setHole, drawWorld, drawGolfer, drawGolferAt, poseFor, clubHead, GOLFER, tierFrames: TIERS.map(t => t.frames), project, setCamera, clearTo,
    get minimap() { return minimap; }, get dpr() { return dpr; }, present, disc, ring, pline, dim, swingSheet, drawBallAt,
    text, measure, panel, coin, arrow, drawMinimap, rgb, css, mix,
    // W/H are in GAME pixels: the UI is laid out on the same grid as the world
    get W() { return bw; }, get H() { return bh; }, get PS() { return PS; }, get PX() { return PX; }, get bw() { return bw; }, get bh() { return bh; }, get F() { return F; },
    get ctx() { return ctx; }, get theme() { return theme; }, perf,
  };
})();
