'use strict';
/* ===========================================================================
   POCKET TOUR · game.js
   State machine, swipe swing, shot logic, HUD, menus, shop, achievements,
   save (localStorage, versioned), sound (off by default), debug mode.
   =========================================================================== */
const Game = (() => {
  const S = DATA.SWING, PT = DATA.PUTT, PH = DATA.PHYSICS;
  const CLUBS = DATA.CLUBS;
  const PUTTER = CLUBS.findIndex(c => c.putter);
  const DR = 0;
  const DEG = Math.PI / 180, TAU = Math.PI * 2;
  const DEBUG = /[?&]debug=1\b/.test(location.search);
  // ?swingsheet=1 : debug page that draws every key pose of every Swing Rank side by side (&tier=1..5, &mids=N, &h=px)
  const QS = new URLSearchParams(location.search);
  const SHEET = QS.get('swingsheet') === '1' ? { tier: QS.has('tier') ? (+QS.get('tier') - 1) : -1, mids: +(QS.get('mids') || 0), h: +(QS.get('h') || 44) } : null;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const now = () => performance.now() / 1000;
  const wrap = a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
  const COL = { text: '#f4f1e8', dim: '#9aa3c0', good: '#7dfc9a', warn: '#ffcf5a', bad: '#ff6a6a', blue: '#8fd8ff', gold: '#ffd23f', purple: '#c49cff' };
  const R = Render;

  // ================================================================ SAVE
  function defaults() {
    return {
      version: DATA.VERSION,
      settings: { sound: false, hint: false, puttHint: false, holo: DATA.PREVIEW.holo, soundHint: false },
      stats: { rounds: 0, holes: 0, longestDrive: 0, bestToPar: null, purchases: 0, perfectStreak: 0 },
      upgrades: { dist: 0, forg: 0 },
      owned: { clubs: ['rental'], balls: ['range'], trails: ['none'], outfits: ['classic'], hats: ['cap', 'none'], skins: ['steel'], themes: ['coastal'] },
      equip: { clubs: 'rental', ball: 'range', trail: 'none', outfit: 'classic', hat: 'cap', skin: 'steel' },
      achievements: {}, daily: {}, quickPtr: {},
      theme: 'coastal', mode: 'quick',
      xp: 0, rankSeen: 0,
    };
  }
  function merge(def, src) {
    if (src === undefined || src === null) return def;
    if (typeof def !== 'object' || def === null || Array.isArray(def)) return src;
    if (typeof src !== 'object' || Array.isArray(src)) return def;
    const out = {};
    for (const k of Object.keys(def)) out[k] = merge(def[k], src[k]);
    for (const k of Object.keys(src)) if (!(k in out)) out[k] = src[k];
    return out;
  }
  let save = defaults(), wallet = { version: 1, coins: 0 };
  function load() {
    try {
      const raw = localStorage.getItem(DATA.STORAGE.save);
      if (raw) { const p = JSON.parse(raw); save = merge(defaults(), p); save.version = DATA.VERSION; }
    } catch (e) { save = defaults(); }
    try {
      const raw = localStorage.getItem(DATA.STORAGE.wallet);
      if (raw) { const p = JSON.parse(raw); wallet = { version: 1, coins: Math.max(0, Math.floor(+p.coins || 0)) }; }
    } catch (e) { wallet = { version: 1, coins: 0 }; }
    // Spin Grooves was removed (Spin Control now comes from the club set): refund what was spent on it
    const grooves = save.upgrades.spin | 0;
    if (grooves > 0) {
      refundNote = [100, 200, 350, 550, 800].slice(0, grooves).reduce((a, b) => a + b, 0);
      wallet.coins += refundNote;
    }
    delete save.upgrades.spin;
    if (grooves > 0) persist();
  }
  let refundNote = 0;
  function persist() {
    try { localStorage.setItem(DATA.STORAGE.save, JSON.stringify(save)); } catch (e) { /* private mode / full */ }
    try {
      // re-read the shared wallet's other fields so other games' data survives
      let w = {};
      try { w = JSON.parse(localStorage.getItem(DATA.STORAGE.wallet)) || {}; } catch (e) { w = {}; }
      w.version = w.version || 1; w.coins = wallet.coins;
      localStorage.setItem(DATA.STORAGE.wallet, JSON.stringify(w));
    } catch (e) { /* ignore */ }
  }
  function addCoins(n, why, x, y) {
    if (!n) return;
    wallet.coins += n;
    if (round) round.coins += n;
    popups.push({ text: '+' + n, x: x === undefined ? R.W / 2 : x, y: y === undefined ? R.H * 0.32 : y, t: 0, coin: true });
    Sound.play('coin');
    persist();
  }

  // =============================================================== SOUND
  /* ================================================================ SOUND
     Everything is synthesised with the Web Audio API (no audio files). Each recipe draws into
     `out` at time `t` on context `a`, so the same code plays live or renders offline (debug).
     Recipes are modelled on real golf: a bright metal "tink" for the driver, a tight click + turf
     thump for irons, a soft click for wedges, a low "tock" for the putter. Strike quality q
     (1 = PERFECT ... 0 = bad mishit) makes the click crisper or duller, so the sound tells you
     how well you hit it. Every sound gets +/-3% pitch variation. Volumes are gentle. */
  const Sound = (() => {
    let ac = null, master = null;
    const noiseBufs = new WeakMap();
    function ensure() {
      if (!ac) {
        try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
        master = chain(ac);
      }
      if (ac.state === 'suspended') ac.resume();
      return ac;
    }
    // master: gentle overall level + a soft compressor so stacked sounds never get harsh
    function chain(a) {
      const g = a.createGain(); g.gain.value = 0.55;
      const c = a.createDynamicsCompressor(); c.threshold.value = -18; c.knee.value = 12; c.ratio.value = 4; c.attack.value = 0.002; c.release.value = 0.12;
      g.connect(c); c.connect(a.destination);
      return g;
    }
    function noiseBuf(a) {
      let b = noiseBufs.get(a);
      if (!b) { b = a.createBuffer(1, a.sampleRate, a.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; noiseBufs.set(a, b); }
      return b;
    }
    const vary = () => 1 + (Math.random() - 0.5) * 0.06;   // +/-3% pitch
    // short decaying sine/triangle "partial" (ring, body, thump). f1 = optional end frequency
    function osc(a, out, t, f, dur, vol, type, f1, attack) {
      const o = a.createOscillator(), g = a.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
      if (f1) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      const at = attack || 0.001;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + at); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.02);
    }
    // filtered noise burst. type: lowpass / highpass / bandpass; f1 = optional filter sweep end
    function nz(a, out, t, dur, vol, type, f, q, attack, f1) {
      const s = a.createBufferSource(), fl = a.createBiquadFilter(), g = a.createGain();
      s.buffer = noiseBuf(a); s.loop = true;
      fl.type = type; fl.frequency.setValueAtTime(f, t); if (f1) fl.frequency.exponentialRampToValueAtTime(f1, t + dur); fl.Q.value = q || 0.8;
      const at = attack || 0.001;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + at); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(fl); fl.connect(g); g.connect(out); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
    }
    const R = {
      // ---- club strikes. o = { kind: driver|wood|iron|wedge, q: 0..1 quality, power: 0..1.15 }
      strike(a, out, t, o) {
        const v = vary(), q = clamp(o.q === undefined ? 1 : o.q, 0, 1), p = clamp(o.power || 1, 0.05, 1.15);
        const chip = o.kind === 'wedge' && p < 0.5;
        const vol = (o.kind === 'wedge' ? (chip ? 0.35 + 0.6 * p : 0.75) : 1) * (0.55 + 0.45 * Math.min(1, p));
        const bright = 0.55 + 0.45 * q;                   // mishits are duller and lower...
        const thud = (1 - q);                              // ...with a dead "thud" underneath
        if (o.kind === 'driver' || o.kind === 'wood') {
          // "tink / crack": a very short bright transient + quick filtered-noise burst, metal ring (more for the driver)
          const ring = o.kind === 'driver' ? 0.09 : 0.06;
          nz(a, out, t, 0.012, 0.55 * vol, 'highpass', 5200 * bright * v, 0.7);
          nz(a, out, t, 0.07, 0.32 * vol, 'bandpass', 3400 * bright * v, 1.2, 0.002, 1800 * bright * v);
          osc(a, out, t, 1850 * bright * v, ring * (0.5 + 0.5 * q), 0.16 * vol * q + 0.02, 'sine');
          osc(a, out, t, 3350 * bright * v, ring * 0.6 * (0.4 + 0.6 * q), 0.09 * vol * q + 0.01, 'sine');
          osc(a, out, t, 210 * v, 0.05, 0.16 * vol, 'sine', 140);
          if (thud > 0.15) osc(a, out, t, 150 * v, 0.09, 0.3 * vol * thud, 'triangle', 90);
        } else {
          // irons / wedges: tighter, lower "click / thwack", then a turf thump and a brush of noise (the divot)
          const w = o.kind === 'wedge', cf = (w ? 2300 : 2700) * bright * v;
          nz(a, out, t, w ? 0.01 : 0.012, (w ? 0.4 : 0.55) * vol, 'bandpass', cf, 1.4);
          osc(a, out, t, (w ? 1250 : 1100) * bright * v, 0.03, (w ? 0.1 : 0.15) * vol * (0.4 + 0.6 * q), 'triangle');
          osc(a, out, t + 0.006, 120 * v, 0.07, (w ? 0.18 : 0.26) * vol, 'sine', 70);             // turf thump
          nz(a, out, t + 0.008, chip ? 0.05 : 0.12, (chip ? 0.05 : 0.13) * vol, 'bandpass', 1500 * v, 0.6, 0.01, 700);   // divot brush
          if (thud > 0.15) osc(a, out, t, 130 * v, 0.1, 0.32 * vol * thud, 'triangle', 80);
        }
      },
      // ---- putter: a soft, low "tock"; volume follows putt strength (s 0..1)
      putt(a, out, t, o) {
        const v = vary(), s = clamp(o.power || 0.5, 0.05, 1.12), vol = 0.12 + 0.42 * Math.min(1, s);
        osc(a, out, t, 640 * v, 0.045, 0.32 * vol, 'sine', 560);
        osc(a, out, t, 1450 * v, 0.018, 0.12 * vol, 'triangle');
        nz(a, out, t, 0.014, 0.16 * vol, 'bandpass', 1900 * v, 1.5);
      },
      // ---- ball landing. surf: fairway | rough | green | sand ; hard 0..1 (first landing = 1)
      land(a, out, t, o) {
        const v = vary(), h = clamp(o.hard === undefined ? 1 : o.hard, 0.15, 1);
        if (o.surf === 'sand') {   // muffled "poof"
          nz(a, out, t, 0.18, 0.22 * h, 'bandpass', 650 * v, 0.7, 0.012, 380);
          osc(a, out, t, 90 * v, 0.08, 0.1 * h, 'sine', 60);
          return;
        }
        const g = o.surf === 'green' ? 0.45 : o.surf === 'rough' ? 0.7 : 1;   // quieter on the green
        osc(a, out, t, 95 * v, 0.07, 0.3 * g * h, 'sine', 55);                // soft thud
        nz(a, out, t, 0.05, 0.08 * g * h, 'lowpass', 700 * v, 0.7);
        if (o.surf === 'rough') nz(a, out, t + 0.005, 0.14, 0.06 * h, 'bandpass', 2600 * v, 0.6, 0.01);   // grass brush
      },
      // ---- water: splash (bright noise sweep down) + a few bubbles
      splash(a, out, t) {
        const v = vary();
        nz(a, out, t, 0.45, 0.32, 'bandpass', 3200 * v, 0.6, 0.004, 700);
        nz(a, out, t, 0.25, 0.2, 'lowpass', 600 * v, 0.7, 0.003);
        for (let i = 0; i < 4; i++) osc(a, out, t + 0.12 + i * 0.07 + Math.random() * 0.04, (380 + Math.random() * 300) * v, 0.05, 0.05, 'sine', (900 + Math.random() * 400) * v);
      },
      // ---- tree: leafy rustle (crackly bursts of bright noise) + a small woody knock
      tree(a, out, t) {
        const v = vary();
        for (let i = 0; i < 9; i++) nz(a, out, t + i * 0.028 + Math.random() * 0.02, 0.04 + Math.random() * 0.05, 0.06 + Math.random() * 0.06, 'highpass', (3000 + Math.random() * 2500) * v, 0.7);
        osc(a, out, t, 420 * v, 0.05, 0.12, 'triangle', 300);
      },
      // ---- cup: rattle around the rim (quick metallic ticks, speeding up) then a hollow drop
      cup(a, out, t) {
        const v = vary(); let tt = t;
        for (let i = 0; i < 4; i++) {
          osc(a, out, tt, (2600 - i * 180) * v, 0.025, 0.08 - i * 0.012, 'triangle');
          nz(a, out, tt, 0.012, 0.06, 'bandpass', 4200 * v, 2);
          tt += 0.075 - i * 0.015;
        }
        osc(a, out, tt + 0.02, 230 * v, 0.16, 0.3, 'sine', 120);   // drops in: hollow "thunk"
        osc(a, out, tt + 0.02, 460 * v, 0.06, 0.08, 'triangle', 300);
      },
      // ---- small crowd cheer (birdie or better). big = eagle / ace
      cheer(a, out, t, o) {
        const big = o && o.big, len = big ? 2.2 : 1.5, v = vary();
        for (let i = 0; i < 3; i++) nz(a, out, t + i * 0.05, len, (big ? 0.12 : 0.08), 'bandpass', (900 + i * 450) * v, 1.1, 0.25);   // voices
        const claps = big ? 34 : 18;
        for (let i = 0; i < claps; i++) nz(a, out, t + 0.15 + Math.random() * (len - 0.4), 0.025, 0.05 + Math.random() * 0.05, 'highpass', 1400 + Math.random() * 1200, 0.8);
      },
      // ---- swing whoosh: band of noise sweeping down, louder for bigger swings
      swing(a, out, t, o) {
        const p = clamp((o && o.power) || 1, 0.1, 1.15), v = vary();
        nz(a, out, t, 0.12 + 0.08 * p, 0.035 + 0.05 * p, 'bandpass', 1800 * v, 1.2, 0.05, 600);
      },
      // ---- UI
      click(a, out, t) { osc(a, out, t, 660 * vary(), 0.05, 0.05, 'square'); },
      coin(a, out, t) { osc(a, out, t, 988, 0.05, 0.05, 'square'); osc(a, out, t + 0.05, 1319, 0.1, 0.05, 'square'); },
      bad(a, out, t) { osc(a, out, t, 240, 0.3, 0.06, 'sawtooth', 120); },
      ace(a, out, t) { for (let i = 0; i < 10; i++) osc(a, out, t + i * 0.08, 523 * Math.pow(2, (i % 5) / 4), 0.16, 0.07, 'square'); R.cheer(a, out, t + 0.2, { big: true }); },
    };
    function play(n, o) {
      if (!save.settings.sound || !R[n]) return;
      const a = ensure(); if (!a) return;
      R[n](a, master, a.currentTime + 0.005, o || {});
    }
    // debug: render a sound offline and return simple measurements (length, peak, loudness, brightness)
    async function analyse(n, o) {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext, sr = 44100;
      const a = new OAC(1, Math.round(sr * 3), sr);
      R[n](a, chain(a), 0.01, o || {});
      const d = (await a.startRendering()).getChannelData(0);
      let peak = 0, sum = 0, last = 0, zc = 0;
      for (let i = 0; i < d.length; i++) { const x = Math.abs(d[i]); if (x > peak) peak = x; sum += d[i] * d[i]; if (x > 0.003) last = i; if (i && (d[i] >= 0) !== (d[i - 1] >= 0)) zc++; }
      const len = Math.max(1, last), rms = Math.sqrt(sum / len);
      // brightness: zero-crossing rate over the audible part (Hz)
      let z2 = 0; for (let i = 1; i <= len; i++) if ((d[i] >= 0) !== (d[i - 1] >= 0)) z2++;
      return { ms: Math.round(len / sr * 1000), peakDb: +(20 * Math.log10(peak + 1e-9)).toFixed(1), rmsDb: +(20 * Math.log10(rms + 1e-9)).toFixed(1), brightHz: Math.round(z2 / 2 / (len / sr)) };
    }
    return { play, ensure, analyse, recipes: R };
  })();

  // ================================================================ STATE
  let canvas;
  let screen = 'menu';      // menu | play | shop | awards
  let round = null, hole = null, ball = null;
  let strokes = 0, phase = 'aim', phaseT = 0, followT = 0, sinkAt = -1;   // sinkAt: time the ball reached the cup (drop animation)
  let setup = null, swing = null, lastShot = null, debugShot = null;
  let cam = { x: 0, y: -7, h: 2.5, heading: 0, hor: 0.4 };
  let particles = [], trail = [], confetti = [], popups = [], toasts = [];
  let banner = null, fade = null, flash = 0, shake = 0;
  let prevPos = null, shotsLog = [], shotStart = null;
  let fast = false, paused = false, holeEvents = null;
  let menuCourse = null, menuT = 0;
  let shopTab = 0, shopPage = 0, awardsPage = 0;
  let time = 0, fps = 60;
  let hintAnim = 0;
  let tapIn = null, react = null, rankUp = null, pendingRank = null, galTier = 0, galT = 0, galSlow = false;
  const keys = {};

  // =============================================================== COURSES
  const courseCache = new Map();
  function getCourse(themeId, seed, par, range) {
    const k = themeId + ':' + seed + ':' + par + ':' + !!range;
    if (courseCache.has(k)) return courseCache.get(k);
    const c = Course.generate(themeId, seed, par, { range });
    courseCache.set(k, c);
    if (courseCache.size > 4) courseCache.delete(courseCache.keys().next().value);
    return c;
  }
  const themeOf = id => Course.themeById(id);
  function dateKey(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function dayNumber() { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); }

  // ================================================================ ROUND
  function startRound(mode) {
    let themeId = save.theme, holes;
    if (mode === 'daily') {
      themeId = DATA.THEMES[dayNumber() % DATA.THEMES.length].id;
      const dk = dateKey();
      const r = Course.mulberry32(Course.hashStr('daily:' + dk));
      const pars = [3, 4, 5].sort(() => r() - 0.5);
      holes = pars.map((p, i) => ({ index: i, par: p, seed: Course.hashStr('daily:' + dk + ':' + i) }));
    } else if (mode === 'range') {
      holes = [{ index: 0, par: 3, seed: Course.hashStr('range:' + themeId), range: true }];
    } else {
      const pars = Course.coursePars(themeId);
      let idx;
      if (mode === 'quick') {
        const st = save.quickPtr[themeId] || 0;
        idx = [0, 1, 2].map(i => (st + i) % 18);
        save.quickPtr[themeId] = (st + 3) % 18;
      } else idx = Array.from({ length: DATA.MODES[mode].holes }, (_, i) => i);
      holes = idx.map(i => ({ index: i, par: pars[i], seed: Course.holeSeed(themeId, i) }));
    }
    round = { mode, themeId, holes, i: 0, scores: [], coins: 0, parStreak: 0, dateKey: dateKey(), unlocks: [], awards: [] };
    persist();
    if (!save.settings.soundHint) { save.settings.soundHint = true; persist(); }   // the sound hint is shown on the first visit only
    doFade(() => { screen = 'play'; paused = false; loadHole(0); });
  }

  function loadHole(i) {
    round.i = i;
    const h = round.holes[i];
    hole = getCourse(round.themeId, h.seed, h.par, h.range);
    R.setTheme(hole.theme);
    R.setHole(hole);
    ball = Physics.newBall(0, 0, hole.heightAt(0, 0));
    strokes = 0; shotsLog = []; particles = []; trail = []; prevPos = null; sinkAt = -1;
    tapIn = null; react = null; shotStart = null;
    holeEvents = { longDrive: false };
    setupShot();
    if (round.mode !== 'range') {
      const label = round.mode === 'daily' ? 'DAILY ' + (i + 1) + '/3' : 'HOLE ' + (h.index + 1);
      banner = { t: 0, dur: 2.0, big: label, small: 'PAR ' + hole.par + '  ' + hole.yards + ' YDS', color: COL.text };
    } else banner = { t: 0, dur: 1.8, big: 'PRACTICE RANGE', small: 'TARGETS AT 50 - 250 YDS', color: COL.text };
  }

  // ================================================================ SHOT SETUP
  // carry multiplier from the lie AND the club set in the bag (so auto club / aim know your real yardages)
  function lieMult(clubIdx, lie) {
    const c = CLUBS[clubIdx], sp = DATA.SURFACES[lie] || DATA.SURFACES[SURF.ROUGH];
    let m = sp.lie || 1;
    if ((lie === SURF.SAND || lie === SURF.BEACH) && c.sandWedge) m = DATA.SAND_WEDGE_LIE;
    if (c.id === 'DR' && lie !== SURF.TEE) m *= DATA.DRIVER_OFF_DECK;
    return m * clubSet().dist;
  }
  const distTo = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function equipped(list, id) { return list.find(x => x.id === id) || list[0]; }
  const ballItem = () => equipped(DATA.BALLS, save.equip.ball);
  const clubSet = () => equipped(DATA.CLUB_SETS, save.equip.clubs);
  const upg = id => save.upgrades[id] * DATA.UPGRADES.find(u => u.id === id).per;

  // ---- player level & swing rank
  function levelOf(xp) { const LV = DATA.LEVELS; let l = 1; while (l < LV.length && xp >= LV[l]) l++; return l; }
  const level = () => levelOf(save.xp || 0);
  function rankIdx(lv) { lv = lv || level(); let r = 0; DATA.SWING_RANKS.forEach((k, i) => { if (lv >= k.level) r = i; }); return r; }
  const rank = () => DATA.SWING_RANKS[rankIdx()];
  const tier = () => rankIdx();
  function addXP(n) {
    if (!(n > 0)) return;
    save.xp = (save.xp || 0) + n;
    if (round) round.xp = (round.xp || 0) + n;
    const r = rankIdx();
    if (r > (save.rankSeen || 0)) { save.rankSeen = r; pendingRank = r; }
    persist();
  }
  function rangeXP(n) {
    if (!round) return;
    const room = DATA.XP.rangeCap - (round.xp || 0);
    if (room > 0) addXP(Math.min(n, room));
  }
  // which strike sound a club makes
  function soundKind(i) { const k = clubKind(i); return k === 'iron' && /W$/.test(CLUBS[i].id) ? 'wedge' : k; }   // PW GW SW LW
  function clubKind(i) { const id = CLUBS[i].id; return id === 'DR' ? 'driver' : id === '3W' ? 'wood' : id === 'PT' ? 'putter' : 'iron'; }

  function setupShot() {
    ball.z = hole.heightAt(ball.x, ball.y);
    ball.phase = 'rest'; ball.vx = ball.vy = ball.vz = 0;
    let lie = hole.surfaceAt(ball.x, ball.y);
    if (lie === SURF.DIRT) lie = SURF.FAIRWAY;
    const dPin = distTo(ball, hole.pin);
    const putting = lie === SURF.GREEN || (lie === SURF.FRINGE && dPin < 14);
    const keepClub = setup && round && round.mode === 'range' ? setup.club : null;
    setup = { lie, putting, club: 0, aim: 0, aimManual: false, shapeH: 0, shapeV: 0, spin: 0, pred: null, aimHold: 0 };
    setup.club = putting ? PUTTER : keepClub !== null && keepClub !== PUTTER ? keepClub : autoClub();
    autoAim();
    phase = 'aim'; phaseT = 0; swing = null; fast = false;
    snapCam();
    if (round.mode !== 'range' && strokes >= hole.par + DATA.COURSE.maxOverPar) { holeOut(true); }
  }

  function autoClub() {
    const lie = setup.lie;
    const d = distTo(ball, hole.pin) + (hole.heightAt(hole.pin.x, hole.pin.y) - ball.z);
    if (round.mode === 'range') return 4;
    if (lie === SURF.TEE && hole.par >= 4) return DR;
    if (lie === SURF.SAND || lie === SURF.BEACH) {   // bunkers: the sand wedge if it gets there
      const sw = CLUBS.findIndex(c => c.sandWedge);
      if (sw > 0 && CLUBS[sw].carry * lieMult(sw, lie) >= d) return sw;
    }
    for (let i = PUTTER - 1; i >= 1; i--) {   // shortest club that gets there (the lob wedge around the green)
      const c = CLUBS[i];
      const roll = Math.min(10, (c.total - c.carry) * 0.45);
      if (c.carry * lieMult(i, lie) + roll >= d) return i;
    }
    return lie === SURF.TEE ? DR : 1;
  }

  // pathEff = swipe curve in "degrees past the dead zone" (+ = right / fade-slice)
  function shotParams(power, te, pathEff, perfect) {
    const c = CLUBS[setup.club], lie = setup.lie, sp = DATA.SURFACES[lie] || DATA.SURFACES[1];
    const b = ballItem();
    const over = Math.max(0, power - 1);
    let carry = c.carry * Math.min(power, 1) * (1 + over * S.overswingDistBonus);
    carry *= (1 - Math.abs(te) * S.tempoDistLoss) * lieMult(setup.club, lie) * (1 + upg('dist')) * b.dist * (1 + rank().dist);
    let launch = c.launch, spin = Physics.spinFor(c, carry) * (sp.spin || 1) * b.spin, side = pathEff * S.curvePerDeg;
    // shot shape pad (continuous): each effect scales with how far the dot is from center
    const sh = DATA.SHAPING, h = setup.shapeH, v = setup.shapeV;
    const lerp1 = (k, edge) => 1 + (edge - 1) * k;
    if (h < 0) { side += sh.draw.side * -h; carry *= lerp1(-h, sh.draw.carry); spin *= lerp1(-h, sh.draw.spin); }
    if (h > 0) { side += sh.fade.side * h; carry *= lerp1(h, sh.fade.carry); spin *= lerp1(h, sh.fade.spin); }
    if (v > 0) { launch += sh.high.launch * v; spin *= lerp1(v, sh.high.spin); carry *= lerp1(v, sh.high.carry); }
    if (v < 0) { launch += sh.low.launch * -v; spin *= lerp1(-v, sh.low.spin); carry *= lerp1(-v, sh.low.carry); }
    // ball spin picker: landing spin (+ topspin releases, - backspin checks), capped by Spin Control
    const SP = DATA.SPIN_PICK;
    const check = -setup.spin * SP.maxRpm * clamp(c.spin / SP.clubRef, SP.clubMin, 1);
    spin *= 1 - setup.spin * SP.flight;
    side *= Math.pow(c.spin / 2600, S.loftCurveExp);   // so an iron slice still looks like a slice
    if (lie === SURF.ROUGH || lie === SURF.DEEP) launch += 1.5;
    if (perfect) carry *= 1 + S.perfectBonus;
    return { speed: Physics.speedFor(c, carry), launch, dir: setup.aim, back: spin, side, carry, check };  // always starts on the aim line
  }
  // debug (?debug=1): hit one shot with the real shot maths on a flat surface, no wind.
  // power is searched so the ball carries `carry` yards (0 = full swing). Returns carry / roll / total.
  function simShot(clubId, carry, o) {
    o = o || {};
    const keep = setup, ci = CLUBS.findIndex(c => c.id === clubId);
    setup = Object.assign({}, setup, { club: ci, lie: SURF.FAIRWAY, shapeH: o.h || 0, shapeV: o.v || 0, spin: o.spin || 0 });
    const run = pw => { const p = shotParams(pw, 0, 0, false); return Physics.simulateTotal(p, o.fairway ? Physics.FLAT : Physics.FLAT_GREEN); };
    let pw = 1, r = run(1);
    if (carry) { let lo = 0.02, hi = 1; for (let i = 0; i < 30; i++) { pw = (lo + hi) / 2; r = run(pw); if (r.carry < carry) lo = pw; else hi = pw; } }
    setup = keep;
    return { club: clubId, power: +pw.toFixed(3), carry: +r.carry.toFixed(1), roll: +(r.total - r.carry).toFixed(1), total: +r.total.toFixed(1) };
  }
  function windMul() {
    const sh = DATA.SHAPING, v = setup.shapeV;
    return ballItem().wind * (v > 0 ? 1 + (sh.high.wind - 1) * v : 1 + (sh.low.wind - 1) * -v);
  }
  // Spin Control: how much of the full spin range the club set allows (0..1)
  const spinControl = () => clubSet().spinControl;

  function predict(path) {
    const p = shotParams(1, 0, 0, false);
    return Physics.predict(ball.x, ball.y, ball.z, p, { course: hole, wind: hole.wind, windMul: windMul() }, path);
  }

  function autoAim() {
    if (setup.putting) { setup.aim = Math.atan2(hole.pin.x - ball.x, hole.pin.y - ball.y); updatePrediction(); return; }
    setup.planTarget = null;   // stop at the pin (a spot dragged on the map sets its own target)
    if (round.mode === 'range') { setup.aim = 0; updatePrediction(); return; }
    const c = CLUBS[setup.club], lm = lieMult(setup.club, setup.lie);
    const reach = c.carry * lm + Math.min(10, (c.total - c.carry) * 0.5);
    const target = distTo(ball, hole.pin) <= reach * 1.03 ? hole.pin : hole.targetAlong(ball.x, ball.y, c.carry * lm);
    setup.aim = Math.atan2(target.x - ball.x, target.y - ball.y);
    for (let k = 0; k < 2; k++) {
      const pr = predict(false);
      const err = wrap(Math.atan2(pr.x - ball.x, pr.y - ball.y) - Math.atan2(target.x - ball.x, target.y - ball.y));
      setup.aim = wrap(setup.aim - err);
    }
    updatePrediction();
  }

  // ---- SHOT PLAN: one full prediction (flight + bounces + roll on the real slopes, with wind, spin,
  // shape and lie) drives the blue power line, the bird's-eye roll-out line and the 3D hologram.
  function simAt(power) {
    const p = shotParams(power, 0, 0, true);   // the blue line is the PERFECT-strike line (a perfect strike adds S.perfectBonus)
    return Physics.predictFull(ball.x, ball.y, ball.z, p, { course: hole, wind: hole.wind, windMul: windMul() });
  }
  // the blue line: the power that makes the ball STOP at the target (the pin, or the spot dragged on the map)
  function solvePlan() {
    const tg = setup.planTarget || hole.pin;
    const sx = Math.sin(setup.aim), sy = Math.cos(setup.aim);
    const along = q => (q.x - ball.x) * sx + (q.y - ball.y) * sy;
    const D = along(tg), full = simAt(1), fFull = along(full.rest) - D;
    const off = Math.abs(wrap(Math.atan2(tg.x - ball.x, tg.y - ball.y) - setup.aim));
    let plan = { power: 1, sim: full, reach: false };
    if (D > 1 && off < 0.35 && fFull >= 0) {   // reachable and roughly on the aim line: solve f(p) = 0 (secant, nearly linear)
      let p0 = clamp(Math.pow(D / Math.max(1, along(full.rest)), 0.9), minPow(), 1), s0 = simAt(p0), f0 = along(s0.rest) - D;
      let p1 = 1, f1 = fFull, best = { p: p0, s: s0, f: f0 };
      for (let i = 0; i < 6 && Math.abs(best.f) > 0.25; i++) {
        const p2 = clamp(p1 - f1 * (p1 - p0) / ((f1 - f0) || 1e-6), minPow(), 1);
        const s2 = simAt(p2), f2 = along(s2.rest) - D;
        if (Math.abs(f2) < Math.abs(best.f)) best = { p: p2, s: s2, f: f2 };
        p0 = p1; f0 = f1; p1 = p2; f1 = f2;
      }
      plan = { power: best.p, sim: best.s, reach: true };
    }
    plan.fullCarry = full.carry;
    return plan;
  }
  function refreshPlan() {
    const t0 = performance.now();
    let pl = solvePlan();
    // auto aim: also correct the direction so the ball STOPS at the pin (wind, curve and slope on the roll)
    if (!setup.aimManual && pl.reach && round.mode !== 'range') {
      const tg = setup.planTarget || hole.pin;
      const err = wrap(Math.atan2(pl.sim.rest.x - ball.x, pl.sim.rest.y - ball.y) - Math.atan2(tg.x - ball.x, tg.y - ball.y));
      if (Math.abs(err) > 0.002) { setup.aim = wrap(setup.aim - err); pl = solvePlan(); }
    }
    planMs = performance.now() - t0;
    const sm = pl.sim;
    setup.plan = pl; setup.planDirty = false; setup.planT = time; setup.live = null;
    setup.pred = { x: sm.land.x, y: sm.land.y, carry: sm.carry, path: sm.flight, fullCarry: pl.fullCarry };
    setup.reticle = { x: sm.land.x, y: sm.land.y, r: CLUBS[setup.club].reticle || 4 };
  }
  let planMs = 0;   // debug: how long the last plan took
  function updatePrediction() {
    if (setup.putting) {
      const d = distTo(ball, hole.pin);
      setup.pred = null; setup.plan = null;
      setup.puttLine = { x: ball.x, y: ball.y, dir: setup.aim, len: clamp(d, 1, 22) };
      return;
    }
    // re-solve now, or (while an aim button is held) at most every PREVIEW.replanEvery seconds
    if (!setup.plan || time - (setup.planT || -9) >= DATA.PREVIEW.replanEvery) refreshPlan();
    else setup.planDirty = true;
  }
  // per frame: finish a pending re-plan; while pulling back, predict at the current power (once per 0.5% change)
  function updatePlan() {
    if (!setup || setup.putting) return;
    if (setup.planDirty && phase === 'aim' && time - setup.planT >= DATA.PREVIEW.replanEvery) refreshPlan();
    if (phase === 'swing' && swing && swing.phase === 'back' && swing.power >= minPow() && holoOn()) {
      if (!setup.live || Math.abs(setup.liveP - swing.power) >= 0.005) { setup.liveP = swing.power; setup.live = simAt(Math.min(swing.power, overMax())); }
    }
  }
  // which club set the player has (index into CLUB_SETS)
  const clubSetIdx = () => Math.max(0, DATA.CLUB_SETS.findIndex(c => c.id === clubSet().id));
  // 3D hologram: chips and pitches (short carries, or a short-game wedge), if the player hasn't turned it off
  function holoOn() {
    if (!save.settings.holo || !setup || setup.putting || !setup.plan) return false;
    return setup.plan.sim.carry < DATA.PREVIEW.holoMaxYds || DATA.PREVIEW.holoClubs.includes(CLUBS[setup.club].id);
  }
  const rollOutShown = () => clubSetIdx() >= DATA.PREVIEW.rollOutMinSet;
  // hologram points for the renderer (height above the ground), rebuilt only when the prediction changes
  let holoCache = { sim: null, roll: null, out: null };
  function holoScene() {
    const pulling = phase === 'swing' && swing && swing.phase === 'back';
    if (!(phase === 'aim' || pulling) || !holoOn()) return null;   // gone the moment you swing
    const sm = pulling && setup.live ? setup.live : setup.plan.sim, roll = rollOutShown();
    if (holoCache.sim === sm && holoCache.roll === roll) return holoCache.out;
    const rel = q => ({ x: q.x, y: q.y, z: Math.max(0, q.z - hole.heightAt(q.x, q.y)) });
    const out = { flight: sm.flight.map(rel), ground: roll ? sm.ground.map(rel) : null, land: sm.land, rest: roll ? sm.rest : null, color: DATA.PREVIEW.color };
    holoCache = { sim: sm, roll, out };
    return out;
  }

  // ================================================================ CAMERA
  function camBase(putting) {
    const portrait = R.H > R.W * 1.1;
    const hor = putting ? 0.28 : portrait ? 0.42 : 0.38;
    const back = putting ? 3.4 : 7;
    const ballRow = putting ? 0.74 : portrait ? 0.66 : 0.68;
    const h = clamp(back * (ballRow * R.bh - hor * R.bh) / R.F, 1.0, 8);
    return { hor, back, h };
  }
  function snapCam() {
    const b = camBase(setup.putting);
    cam = { x: ball.x - Math.sin(setup.aim) * b.back, y: ball.y - Math.cos(setup.aim) * b.back, h: b.h, heading: setup.aim, hor: b.hor };
  }
  function updateCam(dt) {
    if (screen !== 'play' || !setup) return;
    if (phase === 'aim' || phase === 'swing' || phase === 'down') { snapCam(); return; }
    if (phase === 'flight') {
      followT += dt;
      if (followT < (setup.putting ? 0.5 : S.finishTime + 0.1 + (anim.twirl ? 1.3 : 0))) return;   // hold on the finish for a beat
      const b = camBase(setup.putting);
      const rel = Math.max(0, ball.z - hole.heightAt(ball.x, ball.y));
      const back = (setup.putting ? 4 : 11) + rel * 1.1;
      const head = cam.heading;
      const tx = ball.x - Math.sin(head) * back, ty = ball.y - Math.cos(head) * back, th = b.h + rel * 0.72;
      const k = 1 - Math.exp(-dt * (setup.putting ? 2 : 3.2));
      if (setup.putting && distTo(cam, ball) < 9) return;
      cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.h += (th - cam.h) * k;
    }
  }

  // ================================================================ SWING INPUT
  function pullPx() {
    const base = clamp(R.H * S.pullFullFrac, S.pullFullMinPx / R.PS, S.pullFullMaxPx / R.PS);   // tunables are CSS px of finger travel
    return setup.putting ? base * PT.pullScale : base;
  }
  const overMax = () => setup.putting ? PT.overswingMax : S.overswingMax;
  // pull (1 = a full backswing) -> power. Full swings use SWING.powerCurve below 100% so short swings
  // have finer control; past 100% (overswing) it stays a straight line. Putts keep the straight line.
  const minPow = () => powerOf(S.minPower);
  // inverse of powerOf: the pull (what the meter shows) that gives power p
  const pullOf = p => setup.putting || p >= 1 ? p : Math.pow(Math.max(0, p), 1 / S.powerCurve);   // minPower is a PULL fraction (tiny accidental pulls are ignored)
  function powerOf(f) {
    f = clamp(f, 0, overMax());
    return setup.putting || f >= 1 ? f : Math.pow(f, S.powerCurve);
  }

  function swingStart(x, y) {
    if (phase !== 'aim' || paused) return false;
    const t = now();
    swing = { mode: 'touch', sx: x, sy: y, maxPull: 0, topX: x, topY: y, topT: t, nearTopT: t, phase: 'back', power: 0, lx: x, ly: y, lt: t, pull: pullPx(), cx: x, cy: y, t0: t };
    phase = 'swing';
    return true;
  }
  function swingMove(x, y) {
    const sw = swing; if (!sw || sw.mode !== 'touch') return;
    const t = now();
    sw.cx = x; sw.cy = y;
    if (sw.phase === 'back') {
      const pull = y - sw.sy;
      if (pull > sw.maxPull) { sw.maxPull = pull; sw.topX = x; sw.topY = y; sw.topT = t; }
      if (y >= sw.topY - S.reversePx / R.PS * 0.5) sw.nearTopT = t;
      sw.power = powerOf(sw.maxPull / sw.pull);
      if (sw.topY - y > S.reversePx / R.PS && sw.power >= minPow()) {
        sw.phase = 'down'; sw.downT0 = sw.nearTopT; sw.pause = sw.nearTopT - sw.topT;
        if (!setup.putting) Sound.play('swing', { power: sw.power });
      }
    } else if (sw.phase === 'down') {
      if (y <= sw.sy) {
        const f = (sw.ly - sw.sy) / Math.max(1e-6, sw.ly - y);
        impact(sw.lx + (x - sw.lx) * f, sw.sy, sw.lt + (t - sw.lt) * f);
        return;
      }
    }
    sw.lx = x; sw.ly = y; sw.lt = t;
  }
  function swingEnd(x, y) {
    const sw = swing; if (!sw || sw.mode !== 'touch') return;
    if (sw.phase === 'down') {
      const upFrac = (sw.topY - y) / Math.max(1, sw.topY - sw.sy);
      if (upFrac >= S.abortUpFrac) { impact(x, y, now()); return; }
    }
    cancelSwing(sw.power >= minPow() && sw.phase === 'back' ? 'FLICK UP TO SWING' : null);
  }
  function cancelSwing(msg) {
    swing = null; phase = 'aim';
    if (msg) popups.push({ text: msg, x: R.W / 2, y: R.H * 0.45, t: 0, warn: true });
  }
  function impact(ix, iy, it) {
    const sw = swing;
    const downDist = sw.topY - iy, downTime = Math.max(0.005, it - sw.downT0);
    // path = angle of the upward flick from straight up, + = drifted RIGHT
    const ang = Math.atan2(ix - sw.topX, Math.max(1, sw.topY - iy)) / DEG;
    const tempoSpeed = (downDist / sw.pull) / downTime;
    let te = 0;
    const rw = rank().tempoWiden, pMax = S.tempoPerfectMax * (1 + rw), pMin = S.tempoPerfectMin * (1 - rw);   // swing-rank perk
    if (tempoSpeed > pMax) te = -Math.min(1, (tempoSpeed - pMax) / Math.max(1, S.tempoFastLimit - pMax));
    else if (tempoSpeed < pMin) te = Math.min(1, (pMin - tempoSpeed) / Math.max(0.1, pMin - S.tempoSlowLimit));
    if (sw.pause > S.transitionMaxPause) te = Math.max(te, Math.min(1, (sw.pause - S.transitionMaxPause) / 1.0));
    resolveSwing({ power: sw.power, te, rawPath: ang, tempoSpeed, downTime, pause: sw.pause });
  }

  // keyboard swing
  function keySwingStart() {
    if (phase !== 'aim' || paused) return;
    swing = { mode: 'key', t0: now(), power: 0, phase: 'back', keyPath: 0, topT: null };
    phase = 'swing';
  }
  function keySwingUpdate() {
    const sw = swing; if (!sw || sw.mode !== 'key') return;
    const t = now();
    if (sw.phase === 'back') {
      const e = t - sw.t0, om = overMax();
      sw.power = e < S.keyFullTime ? powerOf(e / S.keyFullTime) : Math.min(om, 1 + (e - S.keyFullTime) / S.keyOverTime * (om - 1));
      if (sw.power >= om && sw.topT === null) sw.topT = t;
    } else if (sw.phase === 'down' && t - sw.downStart >= S.downswingAnim) {
      let te = 0;
      const hold = sw.topT !== null ? sw.downStart - sw.topT : 0;
      if (hold > S.keyHoldSlow) te = Math.min(1, (hold - S.keyHoldSlow) / 0.8);
      if (sw.downStart - sw.t0 < S.keyMinTime) te = -0.6;
      resolveSwing({ power: sw.power, te, rawPath: sw.keyPath, tempoSpeed: 0, downTime: S.downswingAnim, pause: hold, key: true });
    }
  }
  function keySwingRelease() {
    const sw = swing; if (!sw || sw.mode !== 'key' || sw.phase !== 'back') return;
    if (sw.power < minPow()) { cancelSwing(); return; }
    sw.phase = 'down'; sw.downStart = now();
    if (!setup.putting) Sound.play('swing', { power: sw.power });
  }

  // ================================================================ RESOLVE SHOT
  // Swipe angle (deg) -> curve amount (deg past the dead zone, eased in smoothly).
  function pathCurve(raw, dz) {
    const x = Math.max(0, Math.abs(raw) - dz), Rr = S.pathRampDeg;
    return Math.sign(raw) * (x < Rr ? x * x / (2 * Rr) : x - Rr / 2);
  }
  function resolveSwing(r) {
    const putting = setup.putting;
    const c = CLUBS[setup.club];
    const raw = clamp(r.rawPath, -S.pathMaxDeg, S.pathMaxDeg);
    const a = Math.abs(raw);
    const over = Math.max(0, r.power - 1);
    const shapeMag = Math.min(1, Math.hypot(setup.shapeH, setup.shapeV) / Math.SQRT2);
    const errMult = (1 + over * S.overswingErrorMult) * c.err * clubSet().err * Math.max(0.2, 1 - upg('forg')) * (1 + shapeMag * DATA.SHAPING.dispersion);
    // putts: the ball starts where the flick drifts. Full swings: out-to-in (drift left) slices, in-to-out (drift right) hooks
    const eff = pathCurve(raw, putting ? PT.deadzone : S.pathDeadzone) * (putting ? 1 : errMult * S.pathSign);
    const tempoLabel = Math.abs(r.te) < 1e-6 ? 'PERFECT' : r.te < 0 ? 'FAST' : 'SLOW';
    const perfect = tempoLabel === 'PERFECT' && a <= S.perfectPathMax;

    swing = null;
    prevPos = { x: ball.x, y: ball.y, z: ball.z };
    shotStart = { x: ball.x, y: ball.y, lie: setup.lie, putting, club: setup.club, dist: distTo(ball, hole.pin), aim: setup.aim };
    shotsLog.push({ x: ball.x, y: ball.y });
    if (round.mode !== 'range') strokes++;
    else rangeXP(DATA.XP.rangeShot);

    let params = null, pathLabel;
    if (putting) {
      const dist = PT.maxDistYd * Math.min(r.power, PT.overswingMax) * (1 - r.te * PT.tempoDistError);
      params = { dist, dir: setup.aim + eff * PT.pathDegPerDeg * DEG, putt: true };
      pathLabel = Math.abs(eff) < 1e-6 ? 'STRAIGHT' : eff < 0 ? 'PULLED' : 'PUSHED';
    } else {
      params = shotParams(r.power, r.te, eff, perfect);
      // label from the TOTAL curve (swipe + chosen shape)
      const shaped = Math.abs(setup.shapeH) * Math.abs(DATA.SHAPING.draw.side);
      const hookRpm = S.curvePerDeg * (S.pathShapeMax - S.pathDeadzone - S.pathRampDeg / 2) * c.err + shaped;
      const sd = params.side / Math.pow(c.spin / 2600, S.loftCurveExp), as = Math.abs(sd);
      pathLabel = as < 120 ? 'STRAIGHT' : as <= hookRpm ? (sd < 0 ? 'DRAW' : 'FADE') : (sd < 0 ? 'HOOK' : 'SLICE');
      if (perfect) { save.stats.perfectStreak++; if (save.stats.perfectStreak >= 5) award('perfect5'); if (round.mode === 'range') rangeXP(DATA.XP.perfect); else addXP(DATA.XP.perfect); }
      else save.stats.perfectStreak = 0;
    }
    lastShot = { club: c.name, clubId: c.id, putting, tempoLabel, pathLabel, perfect, power: r.power, carry: 0, total: 0 };
    debugShot = { power: r.power, te: r.te, tempoSpeed: r.tempoSpeed, downMs: r.downTime * 1000, pause: r.pause, raw, eff, params, key: !!r.key, aim: setup.aim, sx: ball.x, sy: ball.y };
    if (!save.settings.hint) { save.settings.hint = true; persist(); }
    if (putting && !save.settings.puttHint) { save.settings.puttHint = true; persist(); }
    // the club finishes its downswing on screen, freezes for a beat at impact, THEN the ball goes
    anim.great = !putting && (perfect || (tempoLabel === 'PERFECT' && a <= S.pathDeadzone));
    anim.power = r.power;
    if (anim.stage !== 'down') { anim.stage = 'down'; anim.d = 0; anim.topPower = Math.min(1.15, r.power); anim.arc = []; }
    // strike quality for the sound: 1 = PERFECT; bad tempo, a crooked path or overswing make it duller
    const q = perfect ? 1 : clamp(1 - 0.55 * Math.abs(r.te) - Math.max(0, a - S.pathDeadzone) / 18 - over * 2, 0, 0.92);
    pendingLaunch = { params, putting, perfect, q, power: r.power, hitStop: putting ? 0 : S.hitStop };
    phase = 'down'; phaseT = 0;
  }
  let pendingLaunch = null;
  function launchBall() {
    const L0 = pendingLaunch; pendingLaunch = null;
    if (L0.putting) { Physics.launchPutt(ball, Physics.puttSpeedFor(L0.params.dist), L0.params.dir, hole); Sound.play('putt', { power: L0.params.dist / PT.maxDistYd }); }
    else { Physics.launch(ball, L0.params, hole); Sound.play('strike', { kind: soundKind(setup.club), q: L0.q, power: L0.power }); impactFx(); if (L0.perfect) shake = Math.max(shake, 0.25); }
    phase = 'flight'; phaseT = 0; followT = 0; fast = false; trail = [];
    anim.stage = 'follow'; anim.f = 0; anim.ft = 0;
    anim.fMax = clamp(0.5 + anim.power * 0.55, 0.62, 1);
    anim.twirl = !L0.putting && setup.club <= 1 && L0.perfect && anim.power >= 0.95;   // club twirl on a great drive
  }

  // ---- golfer animation state ------------------------------------------
  // stage: address -> back (follows the pull) -> down (auto, quick) -> hold (impact freeze) -> follow -> finish held
  let anim = { stage: 'address', p: 0, d: 0, f: 0, fMax: 1, topPower: 1, arc: [], great: false, hold: 0 };
  function updateAnim(dt) {
    if (phase === 'aim') { anim.stage = 'address'; anim.idle = phaseT; anim.arc = []; anim.great = false; anim.twirl = false; return; }
    if (phase === 'swing' && swing) {
      if (swing.phase === 'back') { anim.stage = 'back'; anim.p = swing.power; anim.topPower = swing.power; anim.d = 0; }
      else {
        if (anim.stage !== 'down') { anim.stage = 'down'; anim.d = 0; anim.arc = []; }
        anim.d = Math.min(0.85, anim.d + dt / S.downswingAnim);   // wait at "delivery" until the flick lands
      }
    } else if (phase === 'down') {
      if (anim.stage === 'down') {
        anim.d = Math.min(1, anim.d + dt / S.downswingAnim);
        if (anim.d >= 1) { anim.stage = 'hold'; anim.hold = pendingLaunch ? pendingLaunch.hitStop : 0; }
      } else if (anim.stage === 'hold') {
        anim.hold -= dt;
        if (anim.hold <= 0 && pendingLaunch) launchBall();
      } else if (pendingLaunch) launchBall();
    } else if (anim.stage === 'follow') {
      anim.f = Math.min(1, anim.f + dt / S.finishTime);
      if (anim.f >= 1) anim.ft = (anim.ft || 0) + dt;
    }
    if ((anim.stage === 'down' && anim.d > 0.3) || (anim.stage === 'follow' && anim.f < 0.8)) {
      const ch = R.clubHead(R.poseFor(anim, tier()), clubKind(setup.club));
      anim.arc.push(ch); if (anim.arc.length > 40) anim.arc.shift();
    }
  }

  function impactFx() {
    const lie = setup.lie;
    const dir = setup.aim;
    if (lie === SURF.SAND || lie === SURF.BEACH) {
      for (let i = 0; i < 40; i++) burst(ball.x, ball.y, 0.1, '#efe0b0', dir, 4, 0.12, 0.7);
    } else if (lie === SURF.FAIRWAY || lie === SURF.ROUGH || lie === SURF.DEEP) {
      const gc = R.css(R.rgb(hole.theme.ground[lie]));
      const iron = setup.club > 1;
      const n = iron ? 26 : 10;
      for (let i = 0; i < n; i++) burst(ball.x, ball.y, 0.1, i % 3 ? gc : '#5a3e28', dir, iron ? 6 : 4, i % 4 ? 0.07 : 0.12, 0.7);
      if (iron) addDivot(ball.x, ball.y, dir);
    }
  }
  function burst(x, y, z, color, dir, spd, size, life) {
    const a = dir + (Math.random() - 0.5) * 1.6, s = spd * (0.3 + Math.random());
    particles.push({ x, y, z, vx: Math.sin(a) * s, vy: Math.cos(a) * s, vz: 2 + Math.random() * 4, life: life * (0.6 + Math.random() * 0.6), max: life, color, size, g: 14 });
  }
  function ring(x, y, color, n, spd, size, life, up) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, s = spd * (0.3 + Math.random() * 0.7);
      particles.push({ x, y, z: 0.05, vx: Math.sin(a) * s, vy: Math.cos(a) * s, vz: up * (0.5 + Math.random()), life: life * (0.6 + Math.random() * 0.6), max: life, color, size, g: 12 });
    }
  }
  function addDivot(x, y, dir) {
    const g = hole.grid;
    for (let t = -0.2; t <= 1.2; t += 0.25) for (let w = -0.3; w <= 0.3; w += 0.25) {
      const px = x + Math.sin(dir) * (t - 1.2) + Math.cos(dir) * w, py = y + Math.cos(dir) * (t - 1.2) - Math.sin(dir) * w;
      const i = Math.floor((px - g.x0) / g.T), j = Math.floor((py - g.y0) / g.T);
      if (i < 0 || j < 0 || i >= g.tw || j >= g.th) continue;
      const k = j * g.tw + i, s = g.surf[k];
      if (s === SURF.FAIRWAY || s === SURF.ROUGH || s === SURF.TEE || s === SURF.DEEP) g.tex[k] = SURF.DIRT * 8 + 2 + ((i + j) & 1);
    }
  }

  // ================================================================ FLIGHT
  let evIndex = 0;
  function updateFlight(dt) {
    const sc = (setup.putting ? PH.puttTimeScale : ball.phase === 'flight' ? PH.flightTimeScale : PH.rollTimeScale) * (fast ? PH.fastForward : 1);
    evIndex = Math.min(evIndex, ball.events.length);
    if (phaseT === 0) evIndex = 0;
    Physics.step(ball, dt * sc, { course: hole, wind: hole.wind, windMul: windMul(), trees: hole.trees, full: true });
    phaseT += dt;
    if (ball.phase === 'flight' || (trail.length && trail.length < 140 && ball.phase === 'roll' && !setup.putting && ball.rollT < 0.4)) {
      trail.push({ x: ball.x, y: ball.y, z: Math.max(0, ball.z - hole.heightAt(ball.x, ball.y)) });
      if (trail.length > 140) trail.shift();
      const ts = equipped(DATA.TRAILS, save.equip.trail);
      if (ts.sparks && Math.random() < 0.6) particles.push({ x: ball.x, y: ball.y, z: Math.max(0, ball.z - hole.heightAt(ball.x, ball.y)), vx: (Math.random() - 0.5) * 2, vy: (Math.random() - 0.5) * 2, vz: -1, life: 0.5, max: 0.5, color: ts.colors[(Math.random() * ts.colors.length) | 0], size: 0.12, g: 2 });
    }
    // events
    for (; evIndex < ball.events.length; evIndex++) {
      const e = ball.events[evIndex];
      if (e.type === 'land' && !lastShot.putting) {
        lastShot.carry = Math.round(ball.carry);
        landFx(e.x, e.y, e.surf, true);
      } else if (e.type === 'bounce') landFx(e.x, e.y, e.surf, false);
      else if (e.type === 'tree') { Sound.play('tree'); for (let i = 0; i < 18; i++) burst(e.x, e.y, Math.max(1, e.z - hole.heightAt(e.x, e.y)), R.css(R.rgb(hole.theme.tree.mid)), Math.random() * TAU, 3, 0.15, 1.0); }
      else if (e.type === 'lip') Sound.play('land', { surf: 'green', hard: 0.3 });
    }
    if (ball.phase === 'rest') onRest();
    else if (ball.phase === 'holed') { if (sinkAt < 0) sinkAt = time; onHoled(); }
    else if (ball.phase === 'water') onHazard('water');
    else if (ball.phase === 'oob') onHazard('oob');
  }
  const landSurf = s => s === SURF.GREEN || s === SURF.FRINGE ? 'green' : s === SURF.ROUGH || s === SURF.DEEP ? 'rough' : 'fairway';
  function landFx(x, y, s, first) {
    if (s === SURF.SAND || s === SURF.BEACH) { ring(x, y, '#f2e4b8', first ? 26 : 8, 3, 0.14, 0.8, 3); Sound.play('land', { surf: 'sand', hard: first ? 1 : 0.35 }); }
    else if (s === SURF.WATER) { }
    else if (first) { ring(x, y, R.css(R.rgb(hole.theme.ground[s] || '#88aa55')), 8, 2, 0.08, 0.5, 2); Sound.play('land', { surf: landSurf(s) }); }
  }

  function onRest() {
    const total = distTo(ball, shotStart);
    lastShot.total = Math.round(total);
    if (!lastShot.carry && !lastShot.putting) lastShot.carry = Math.round(ball.carry || total);
    lastShot.ft = Math.round(total * 3);
    // long drives
    if (!lastShot.putting && shotStart.club === DR) {
      save.stats.longestDrive = Math.max(save.stats.longestDrive, lastShot.total);
      if (lastShot.total >= 300) award('drive300');
      if (lastShot.total >= DATA.COINS.longDriveYds && !holeEvents.longDrive && round.mode !== 'range') { holeEvents.longDrive = true; addCoins(DATA.COINS.longDrive); popups.push({ text: 'LONG DRIVE!', x: R.W / 2, y: R.H * 0.25, t: 0 }); }
    }
    // gimme
    const lie = hole.surfaceAt(ball.x, ball.y);
    if (round.mode !== 'range' && (lie === SURF.GREEN || lie === SURF.FRINGE) && distTo(ball, hole.pin) <= PT.tapInFt / 3) {
      startTapIn();
      return;
    }
    phase = 'result'; phaseT = 0;
  }

  // ---- tap-in: the golfer walks up and knocks it in (counts a stroke)
  const sm01 = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
  function golferSpot(x, y, h, putt) {
    const o = (putt ? R.GOLFER.PUTT_BALL_U : R.GOLFER.BALL_U) / 100 * R.GOLFER.H_YD;
    return { x: x - Math.cos(h) * o, y: y + Math.sin(h) * o };
  }
  function startTapIn() {
    const h = Math.atan2(hole.pin.x - ball.x, hole.pin.y - ball.y);
    const g1 = golferSpot(ball.x, ball.y, h, true);
    const g0 = { x: g1.x - Math.cos(h) * 2.6 - Math.sin(h) * 0.5, y: g1.y + Math.sin(h) * 2.6 - Math.cos(h) * 0.5 };
    tapIn = { t: 0, h, g0, g1, x: g0.x, y: g0.y, bx: ball.x, by: ball.y, struck: false, sunk: false, anim: { stage: 'walk', t: 0 } };
    const b = camBase(true), back = b.back + 2.4;
    cam = { x: ball.x - Math.sin(h) * back, y: ball.y - Math.cos(h) * back, h: b.h * 1.3, heading: h, hor: b.hor };
    popups.push({ text: 'TAP-IN', x: R.W / 2, y: R.H * 0.3, t: 0 });
    phase = 'tapin'; phaseT = 0;
  }
  function updateTapIn(dt) {
    const T = tapIn; T.t += dt; const t = T.t, WALK = 0.95;
    if (t < WALK) {
      const k = sm01(t / WALK) * 0.35 + (t / WALK) * 0.65;
      T.x = T.g0.x + (T.g1.x - T.g0.x) * k; T.y = T.g0.y + (T.g1.y - T.g0.y) * k;
      T.anim = { stage: 'walk', t };
    } else {
      T.x = T.g1.x; T.y = T.g1.y;
      const u = t - WALK;
      if (u < 0.22) T.anim = { stage: 'putt', s: 0 };
      else if (u < 0.45) T.anim = { stage: 'putt', s: -sm01((u - 0.22) / 0.23) };
      else {
        T.anim = { stage: 'putt', s: Math.min(1, -1 + 2 * (u - 0.45) / 0.14) };
        if (!T.struck && u >= 0.52) { T.struck = true; T.st = t; strokes++; Sound.play('putt', { power: 0.08 }); }
      }
    }
    if (T.struck) {
      const k = Math.min(1, (t - T.st) / 0.4);
      ball.x = T.bx + (hole.pin.x - T.bx) * k; ball.y = T.by + (hole.pin.y - T.by) * k; ball.z = hole.heightAt(ball.x, ball.y);
      if (k >= 1 && !T.sunk) { T.sunk = true; sinkAt = time; Sound.play('cup'); }
      if (T.sunk && t - T.st > 0.8) onHoled(true);
    }
  }
  // ---- reactions after holing out
  function startReaction(score, par) {
    const d = score - par;
    const type = score === 1 || d <= -2 ? 'celebrate' : d === -1 ? 'pump' : d === 0 ? 'tip' : 'drop';
    if (tapIn) { react = { type, t: 0, x: tapIn.g1.x, y: tapIn.g1.y, club: 'putter' }; return; }
    if (!shotStart) return;
    const sp = shotStart, putt = !!sp.putting;
    const h = Math.atan2(hole.pin.x - sp.x, hole.pin.y - sp.y);
    const g = golferSpot(sp.x, sp.y, h, putt);
    react = { type, t: 0, x: g.x, y: g.y, club: putt ? 'putter' : clubKind(sp.club) };
    const b = camBase(putt), back = b.back + (putt ? 2.4 : 1.2);
    cam = { x: sp.x - Math.sin(h) * back, y: sp.y - Math.cos(h) * back, h: b.h * (putt ? 1.3 : 1), heading: h, hor: b.hor };
  }

  function onHazard(type) {
    if (round.mode === 'range') {
      // the range never penalises or drops: show the result, then back to the mat
      if (type === 'water' && ball.hazardSurf !== SURF.VOID) { ring(ball.x, ball.y, '#dff4ff', 40, 4, 0.14, 1.0, 6); Sound.play('splash'); }
      lastShot.hazard = type;
      lastShot.total = Math.round(distTo(ball, shotStart));
      if (!lastShot.carry) lastShot.carry = Math.round(ball.carry || lastShot.total);
      banner = { t: 0, dur: 1.4, big: type === 'water' ? 'SPLASH' : 'OUT OF BOUNDS', small: 'NO PENALTY ON THE RANGE', color: type === 'water' ? COL.blue : COL.bad };
      phase = 'result'; phaseT = 0;
      return;
    }
    if (type === 'water') {
      const vd = ball.hazardSurf === SURF.VOID;
      if (!vd) ring(ball.x, ball.y, '#dff4ff', 40, 4, 0.14, 1.0, 6);
      Sound.play('splash');
      banner = { t: 0, dur: 1.6, big: vd ? 'LOST TO THE VOID' : 'WATER HAZARD', small: '+1 PENALTY - DROP', color: COL.blue };
    } else {
      Sound.play('bad');
      banner = { t: 0, dur: 1.6, big: 'OUT OF BOUNDS', small: '+1 PENALTY - REPLAY', color: COL.bad };
    }
    if (round.mode !== 'range') strokes++;
    lastShot.hazard = type;
    phase = 'hazard'; phaseT = 0;
  }
  function hazardDrop() {
    if (lastShot.hazard === 'oob') { ball.x = prevPos.x; ball.y = prevPos.y; return; }
    // drop at the last dry point, nudged back toward where the shot came from
    let x = ball.lastDryX, y = ball.lastDryY;
    const dx = prevPos.x - x, dy = prevPos.y - y, d = Math.hypot(dx, dy) || 1;
    for (let s = 1.5; s < d; s += 1) {
      const px = x + dx / d * s, py = y + dy / d * s;
      const sf = hole.surfaceAt(px, py);
      if (sf !== SURF.WATER && sf !== SURF.VOID && sf !== SURF.OOB) { x = px; y = py; break; }
      if (s + 1 >= d) { x = prevPos.x; y = prevPos.y; }
    }
    ball.x = x; ball.y = y;
  }

  function onHoled(gimme) {
    if (!gimme) Sound.play('cup');
    if (round.mode === 'range') {
      banner = { t: 0, dur: 1.6, big: 'IN THE HOLE!', small: 'NICE SHOT', color: COL.gold };
      confettiBurst(80); phase = 'result'; phaseT = 0; return;
    }
    holeOut(false);
  }

  function scoreName(score, par) {
    if (score === 1) return 'HOLE IN ONE';
    const d = score - par;
    return d <= -3 ? 'ALBATROSS' : d === -2 ? 'EAGLE' : d === -1 ? 'BIRDIE' : d === 0 ? 'PAR' : d === 1 ? 'BOGEY' : d === 2 ? 'DOUBLE BOGEY' : d === 3 ? 'TRIPLE BOGEY' : '+' + d;
  }
  function scoreColor(score, par) {
    const d = score - par;
    return score === 1 || d <= -2 ? COL.gold : d === -1 ? COL.bad : d === 0 ? COL.text : d === 1 ? COL.blue : COL.purple;
  }

  function holeOut(pickedUp) {
    const par = hole.par;
    const score = pickedUp ? par + DATA.COURSE.maxOverPar : strokes;
    round.scores.push(score);
    save.stats.holes++;
    const d = score - par, name = pickedUp ? 'PICKED UP' : scoreName(score, par);
    const C = DATA.COINS;
    let coins = score === 1 ? C.holeInOne : d <= -3 ? C.albatross : d === -2 ? C.eagle : d === -1 ? C.birdie : d === 0 ? C.par : d === 1 ? C.bogey : C.other;
    if (pickedUp) coins = 0;
    banner = { t: 0, dur: score === 1 ? 4 : 2.4, big: name + (d < 0 || score === 1 ? '!' : ''), small: pickedUp ? 'MAX STROKES' : score + ' STROKES', color: scoreColor(score, par), huge: score === 1 };
    if (!pickedUp && shotStart) {
      if (score === 1) { award('holeInOne'); flash = 1; shake = 1.2; Sound.play('ace'); confettiBurst(260); fireworks(10); }
      else if (d <= -2) { award('firstEagle'); confettiBurst(160); fireworks(4); Sound.play('cheer', { big: true }); }
      else if (d === -1) { award('firstBirdie'); confettiBurst(90); Sound.play('cheer'); }
      if (!shotStart.putting && shotStart.lie !== SURF.GREEN && score > 1) award('chipIn'), addCoins(C.chipIn);
      if (shotStart.putting && shotStart.dist >= 10) award('longPutt');
      if (shotStart.putting && shotStart.dist * 3 >= C.longPuttFt) addCoins(C.longPutt);
      if (shotStart.lie === SURF.SAND || shotStart.lie === SURF.BEACH) award('sandHole');
    }
    round.parStreak = d <= 0 ? round.parStreak + 1 : 0;
    if (round.parStreak >= 3) award('parade');
    addCoins(coins);
    const X = DATA.XP;
    addXP(X.hole + (pickedUp ? 0 : score === 1 ? X.ace : d <= -2 ? X.eagle : d === -1 ? X.birdie : d === 0 ? X.par : d === 1 ? X.bogey : 0));
    if (!pickedUp) startReaction(score, par);
    persist();
    phase = 'holed'; phaseT = 0;
  }

  function nextHoleOrEnd() {
    if (round.i + 1 < round.holes.length) doFade(() => loadHole(round.i + 1));
    else finishRound();
  }

  function finishRound() {
    const C = DATA.COINS;
    const total = round.scores.reduce((a, b) => a + b, 0);
    const par = round.holes.reduce((a, h) => a + h.par, 0);
    const toPar = total - par;
    round.total = total; round.toPar = toPar;
    save.stats.rounds++;
    addCoins(C.roundComplete + C.perHoleRound * round.holes.length);
    addXP(DATA.XP.round + DATA.XP.perHoleRound * round.holes.length);
    award('firstRound');
    if (toPar < 0) { award('underPar'); addCoins(C.underParRound); }
    if (round.holes.length >= 18) award('full18');
    if (save.stats.bestToPar === null || toPar < save.stats.bestToPar) save.stats.bestToPar = toPar;
    if (round.mode === 'daily') {
      const prev = save.daily[round.dateKey];
      round.dailyBest = prev === undefined || toPar < prev;
      if (prev === undefined) { addCoins(C.dailyComplete); addXP(DATA.XP.daily); if (toPar < 0) addCoins(C.dailyUnderPar); }
      save.daily[round.dateKey] = prev === undefined ? toPar : Math.min(prev, toPar);
      award('daily');
    }
    // unlocks by rounds played
    for (const t of DATA.THEMES) {
      if (!save.owned.themes.includes(t.id) && save.stats.rounds >= t.unlockRounds) { save.owned.themes.push(t.id); round.unlocks.push(t.name); }
    }
    checkAllThemes();
    persist();
    phase = 'end'; phaseT = 0;
  }
  function checkAllThemes() { if (DATA.THEMES.every(t => save.owned.themes.includes(t.id))) award('allThemes'); }

  function award(id) {
    if (save.achievements[id]) return;
    const a = DATA.ACHIEVEMENTS.find(x => x.id === id); if (!a) return;
    save.achievements[id] = Date.now();
    toasts.push({ title: a.name, sub: a.desc, coins: a.coins, t: 0 });
    wallet.coins += a.coins; if (round) round.coins += a.coins;
    if (round) round.awards.push(a.name);
    persist();
  }

  // ================================================================ EFFECTS
  const CONF = ['#ff5a5a', '#ffd23f', '#7dfc9a', '#59c3ff', '#ff9ff3', '#ffffff'];
  function confettiBurst(n) {
    for (let i = 0; i < n; i++) confetti.push({ x: R.W * (0.2 + Math.random() * 0.6), y: R.H * 0.35, vx: (Math.random() - 0.5) * R.W * 1.2, vy: -Math.random() * R.H * 1.1 - 100, life: 2.5 + Math.random() * 1.5, c: CONF[i % CONF.length], s: 3 + Math.random() * 4, rot: Math.random() * TAU });
  }
  let fwQueue = [];
  function fireworks(n) { for (let i = 0; i < n; i++) fwQueue.push(i * 0.35 + Math.random() * 0.2); }
  function spawnFirework() {
    const x = R.W * (0.15 + Math.random() * 0.7), y = R.H * (0.12 + Math.random() * 0.3), c = CONF[(Math.random() * CONF.length) | 0];
    for (let i = 0; i < 46; i++) { const a = i / 46 * TAU, s = 120 + Math.random() * 160; confetti.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1.2 + Math.random() * 0.5, c, s: 3, rot: 0, spark: true }); }
    Sound.play('coin');
  }
  // drop finished items in place (no new array every frame)
  function keep(arr, ok) { let n = 0; for (let i = 0; i < arr.length; i++) if (ok(arr[i])) arr[n++] = arr[i]; arr.length = n; return arr; }
  const alive = p => p.life > 0, confettiAlive = c => c.life > 0 && c.y < R.H + 20, popupAlive = p => p.t < 1.6;
  function updateFx(dt) {
    for (const p of particles) { p.vz -= p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; if (p.z < 0) { p.z = 0; p.vz *= -0.2; p.vx *= 0.5; p.vy *= 0.5; } p.life -= dt; }
    keep(particles, alive);
    for (const c of confetti) { c.vy += (c.spark ? 160 : 420) * dt; c.vx *= c.spark ? 0.97 : 0.985; c.x += c.vx * dt; c.y += c.vy * dt; c.life -= dt; c.rot += dt * 8; }
    keep(confetti, confettiAlive);
    for (let i = 0; i < fwQueue.length; i++) fwQueue[i] -= dt; while (fwQueue.length && fwQueue[0] <= 0) { fwQueue.shift(); spawnFirework(); }
    for (const p of popups) p.t += dt; keep(popups, popupAlive);
    if (toasts.length) { toasts[0].t += dt; if (toasts[0].t > 3) toasts.shift(); }
    if (banner) { banner.t += dt; if (banner.t > banner.dur) banner = null; }
    flash = Math.max(0, flash - dt * 1.5); shake = Math.max(0, shake - dt);
    if (fade) { fade.t += dt; if (!fade.done && fade.t >= fade.dur / 2) { fade.done = true; fade.cb(); } if (fade.t >= fade.dur) fade = null; }
  }
  function doFade(cb, dur) { fade = { t: 0, dur: dur || 0.4, cb, done: false }; }

  // ================================================================ UPDATE
  function update(dt) {
    time += dt;
    updateFx(dt);
    // show a pending SWING UPGRADED moment at a calm point
    if (pendingRank !== null && !rankUp && !fade && (screen === 'menu' || screen === 'gallery' || (screen === 'play' && round && (phase === 'end' || (round.mode === 'range' && (phase === 'aim' || phase === 'result')))))) {
      rankUp = { tier: pendingRank, t: 0 }; pendingRank = null; Sound.play('cheer'); confettiBurst(120);
    }
    if (rankUp) rankUp.t += dt;
    if (screen === 'menu') { menuT += dt; return; }
    if (screen !== 'play' || !hole || paused) return;
    updatePlan();
    if (phase === 'aim') {
      phaseT += dt;
      // keyboard aim / held aim buttons
      const dir = (keys.ArrowLeft ? -1 : 0) + (keys.ArrowRight ? 1 : 0) + aimHoldDir;
      if (dir) {
        setup.aimHold += dt;
        const dist = setup.putting ? Math.max(3, distTo(ball, hole.pin)) : Math.max(20, setup.pred ? distTo(ball, setup.pred) : 100);
        const rate = (setup.putting ? 1.2 : 9) * (1 + Math.min(3, setup.aimHold * 1.8)) / dist;
        setup.aim = wrap(setup.aim + dir * rate * dt);
        setup.aimManual = true;
        updatePrediction();
      } else setup.aimHold = 0;
    }
    if (phase === 'swing') keySwingUpdate();
    updateAnim(dt);
    if (phase === 'flight') updateFlight(dt);
    if (phase === 'result') { phaseT += dt; if (phaseT > (lastShot && lastShot.hazard ? 2.3 : 1.9)) advanceAfterShot(); }
    if (phase === 'hazard') { phaseT += dt; if (phaseT > 1.7) { phase = 'drop'; doFade(() => { hazardDrop(); setupShot(); }, 0.4); } }
    if (phase === 'tapin') updateTapIn(dt);
    if (react) react.t += dt;
    if (phase === 'holed') { phaseT += dt; if (phaseT > (banner && banner.huge ? 4 : 2.4)) { phase = 'card'; phaseT = 0; if (round.i + 1 >= round.holes.length) finishRound(); } }
    updateCam(dt);
  }
  function advanceAfterShot() {
    if (phase !== 'result') return;
    phase = 'next';
    doFade(() => {
      if (round.mode === 'range') { ball = Physics.newBall(hole.tee.x, hole.tee.y, hole.heightAt(hole.tee.x, hole.tee.y)); trail = []; }
      setupShot();
    }, 0.4);
  }

  // ================================================================ UI SYSTEM
  let uiButtons = [], pressedBtn = null, aimHoldDir = 0;
  let L = {};
  function layout() {
    const W = R.W, H = R.H, m = Math.min(W, H);
    // everything is in game pixels. Text uses only the DATA.TYPE sizes (whole-pixel font scales);
    // fs = the label size, also the spacing unit, so gaps shrink with the text
    const TY = DATA.TYPE, gp = 7 * R.PS;   // CSS px per font-scale step (glyphs are 7 px tall)
    const sz = css => Math.max(1, Math.round(css / gp));
    const label = Math.min(sz(TY.label), Math.max(1, Math.floor(H / TY.labelPerRows))), tiny = Math.min(label, sz(TY.tiny));   // short screens (phone landscape) get smaller text
    const head = clamp(sz(TY.head), label, Math.max(label, Math.floor(label * TY.headMaxStep)));
    const big = Math.max(head + 1, Math.min(sz(TY.big), Math.floor(H / TY.bigPerRows)));
    const fs = label;
    // controls: a comfortable thumb size in CSS px, whatever the pixel grid
    const btn = Math.round(clamp(m * 0.115 * R.PS, 44, 58) / R.PS);
    const pad = Math.round(clamp(m * 0.025 * R.PS, 8, 14) / R.PS);
    const sa = safeArea(), safe = { top: Math.ceil(sa.top / R.PS), bottom: Math.ceil(sa.bottom / R.PS), left: Math.ceil(sa.left / R.PS), right: Math.ceil(sa.right / R.PS) };
    L = { W, H, fs, btn, pad, portrait: H > W * 1.1, safe, ty: { tiny, label, head, big } };
    return L;
  }
  let safeCache = null, safeAt = 0;
  function safeArea() {
    if (safeCache && time - safeAt < 1) return safeCache;
    const el = document.getElementById('safe');
    const cs = el ? getComputedStyle(el) : null;
    safeCache = cs ? { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0, right: parseFloat(cs.paddingRight) || 0 } : { top: 0, bottom: 0, left: 0, right: 0 };
    safeAt = time;
    return safeCache;
  }
  const T = (s, x, y, size, color, align, alpha) => R.text(s, x, y, { size: size || L.fs, color: color || COL.text, align: align || 'left', alpha });

  // button(id, x, y, w, h, label, opts) ; opts.onClick / onHold / active / disabled / size / sub / color / fill
  function button(id, x, y, w, h, label, opts) {
    opts = opts || {};
    const b = { id, x, y, w, h, opts };
    uiButtons.push(b);
    const down = pressedBtn && pressedBtn.id === id;
    const u = Math.max(2, L.fs);
    const fill = opts.disabled ? 'rgba(40,44,60,0.7)' : opts.active ? (opts.activeFill || 'rgba(255,210,63,0.92)') : opts.fill || 'rgba(16,20,46,0.82)';
    R.panel(x, y + (down ? u / 2 : 0), w, h, { fill, unit: u, border: opts.active ? 'rgba(255,255,255,0.9)' : opts.border || 'rgba(255,255,255,0.3)', top: down ? null : 'rgba(255,255,255,0.12)' });
    let size = opts.size || L.fs;
    while (size > 1 && Math.max(...String(label).split('\n').map(l => R.measure(l, size) + (opts.icon === 'coin' ? 8 * size : 0))) > w - 2 * u) size--;   // fit the label
    const col = opts.disabled ? '#6a7090' : opts.active ? '#1a1430' : opts.color || COL.text;
    const lines = String(label).split('\n');
    const lh = 9 * size, sub = opts.sub ? 8 * L.ty.tiny : 0;
    let ty = y + h / 2 - (lines.length * lh + sub) / 2 + size + (down ? u / 2 : 0);
    if (opts.icon === 'coin') {
      const tw = R.measure(lines[0], size) + 8 * size;
      R.coin(x + w / 2 - tw / 2, ty, size);
      R.text(lines[0], x + w / 2 - tw / 2 + 8 * size, ty, { size, color: col, shadow: !opts.active });
    } else lines.forEach((ln, i) => R.text(ln, x + w / 2, ty + i * lh, { size, color: col, align: 'center', shadow: !opts.active }));
    if (opts.sub) R.text(opts.sub, x + w / 2, ty + lines.length * lh, { size: L.ty.tiny, color: opts.active ? '#3a2a50' : COL.dim, align: 'center', shadow: false });
    return b;
  }
  function hitButton(x, y) {
    for (let i = uiButtons.length - 1; i >= 0; i--) { const b = uiButtons[i]; if (x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h && !b.opts.disabled) return b; }
    return null;
  }

  // ================================================================ INPUT
  let activePointer = null;
  function pos(e) { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / R.PS, (e.clientY - r.top) / R.PS]; }   // -> game pixels
  function onDown(e) {
    e.preventDefault();
    if (activePointer !== null) return;
    Sound.ensure && save.settings.sound && Sound.ensure();
    const [x, y] = pos(e);
    const b = hitButton(x, y);
    activePointer = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { }
    if (b) {
      pressedBtn = b;
      if (b.opts.onHold) aimHoldDir = b.opts.holdDir || 0;
      if (b.opts.onDrag) b.opts.onDrag(x, y);
      return;
    }
    pressedBtn = null;
    if (rankUp || screen === 'gallery') return;
    if (screen === 'play' && !paused && birds) { birdsDown(x, y); return; }
    if (screen === 'play' && !paused) {
      if (phase === 'aim') { if (!fade) swingStart(x, y); }
      else if (phase === 'flight') fast = true;
      else if (phase === 'result' && phaseT > 0.3) advanceAfterShot();
      else if (phase === 'holed' && phaseT > 0.8) { phaseT = 99; }
      else if (phase === 'hazard' && phaseT > 0.4) phaseT = 99;
    }
  }
  function onMove(e) {
    if (e.pointerId !== activePointer) return;
    e.preventDefault();
    const [x, y] = pos(e);
    if (pressedBtn) { if (pressedBtn.opts.onDrag) pressedBtn.opts.onDrag(x, y); return; }
    if (birds) { birdsMove(x, y); return; }
    if (swing && swing.mode === 'touch') swingMove(x, y);
  }
  function onUp(e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    const [x, y] = pos(e);
    aimHoldDir = 0;
    if (pressedBtn) {
      const b = pressedBtn; pressedBtn = null;
      if (x >= b.x - 10 / R.PS && y >= b.y - 10 / R.PS && x <= b.x + b.w + 10 / R.PS && y <= b.y + b.h + 10 / R.PS && b.opts.onClick) { Sound.play('click'); b.opts.onClick(); }
      return;
    }
    if (birds) { birdsUp(x, y); return; }
    if (swing && swing.mode === 'touch') swingEnd(x, y);
  }
  function onCancel(e) { if (e.pointerId !== activePointer) return; activePointer = null; aimHoldDir = 0; pressedBtn = null; if (swing && swing.mode === 'touch') cancelSwing(); }

  function onKey(e, down) {
    if (SHEET) {
      if (!down) return;
      if (e.key >= '0' && e.key <= '5') SHEET.tier = +e.key - 1;
      else if (e.key === 'm' || e.key === 'M') SHEET.mids = (SHEET.mids + 1) % 4;
      else if (e.key === '+' || e.key === '=') SHEET.h = Math.min(160, SHEET.h + 8);
      else if (e.key === '-') SHEET.h = Math.max(16, SHEET.h - 8);
      return;
    }
    const k = e.code === 'Space' ? 'Space' : e.key;
    if (down && keys[k]) { if (k === 'Space' || k.startsWith('Arrow')) e.preventDefault(); return; }
    keys[k] = down;
    if (k === 'Space' || k.startsWith('Arrow')) e.preventDefault();
    if (!down) { if (k === 'Space' && swing && swing.mode === 'key') keySwingRelease(); return; }
    if (DEBUG) debugKey(k);
    if (rankUp) { if (k === 'Enter' || k === 'Escape' || k === 'Space') rankUp = null; return; }
    if (screen === 'gallery') {
      if (k === 'Escape') screen = 'menu';
      if (k === 'ArrowLeft') { galTier = (galTier + 4) % 5; galT = 0; }
      if (k === 'ArrowRight') { galTier = (galTier + 1) % 5; galT = 0; }
      if (k === 'Space' || k === 's' || k === 'S') galSlow = !galSlow;
      return;
    }
    if (screen === 'play' && !paused && birds && (k === 'Escape' || k === 'm' || k === 'M' || k === 'Space' || k === 'Enter')) { closeBirds(); return; }
    if (screen === 'play' && !paused && !birds && phase === 'aim' && (k === 'm' || k === 'M') && !setup.putting) { openBirds(); return; }
    if (screen === 'play' && !paused) {
      if (k === 'Escape') { paused = true; return; }
      if (k === 'Space') {
        if (phase === 'aim') keySwingStart();
        else if (phase === 'flight') fast = true;
        else if (phase === 'result') advanceAfterShot();
        else if (phase === 'holed' || phase === 'hazard') phaseT = 99;
        else if (phase === 'card') nextHoleOrEnd();
        return;
      }
      if (swing && swing.mode === 'key' && (k === 'ArrowLeft' || k === 'ArrowRight')) { swing.keyPath = clamp(swing.keyPath + (k === 'ArrowLeft' ? -1 : 1) * S.keyPathStep, -S.pathMaxDeg, S.pathMaxDeg); return; }
      if (phase === 'aim') {
        if (k === 'ArrowUp') changeClub(-1);
        if (k === 'ArrowDown') changeClub(1);
        if (k === 'd' || k === 'D') setShape(setup.shapeH - 0.25, setup.shapeV);
        if (k === 'f' || k === 'F') setShape(setup.shapeH + 0.25, setup.shapeV);
        if (k === 'h' || k === 'H') setShape(setup.shapeH, setup.shapeV + 0.25);
        if (k === 'l' || k === 'L') setShape(setup.shapeH, setup.shapeV - 0.25);
        if (k === 'w' || k === 'W') setSpin(setup.spin + 0.25);
        if (k === 's' || k === 'S') setSpin(setup.spin - 0.25);
        if (k === '0') { shotUI.spinX = 0; resetShot(); }
      }
      if (k === 'Enter' && phase === 'card') nextHoleOrEnd();
    } else if (screen === 'play' && paused && k === 'Escape') paused = false;
    else if (screen === 'menu' && (k === 'Enter' || k === ' ')) { if (themeUnlocked(save.theme)) startRound(save.mode); }
    else if ((screen === 'shop' || screen === 'awards') && k === 'Escape') screen = 'menu';
  }

  function debugKey(k) {
    if (k === 'c' || k === 'C') { wallet.coins += 500; persist(); popups.push({ text: '+500 (DEBUG)', x: R.W / 2, y: R.H / 2, t: 0, coin: true }); }
    if ((k === 'n' || k === 'N') && screen === 'play' && round && round.mode !== 'range' && phase === 'aim' && !fade) { strokes = hole.par; holeOut(false); }
    if ((k === 'g' || k === 'G') && screen === 'play' && phase === 'aim') { const a = Math.random() * TAU; ball.x = hole.pin.x + Math.sin(a) * 5; ball.y = hole.pin.y + Math.cos(a) * 5; setupShot(); }
    if ((k === 'b' || k === 'B') && screen === 'play' && phase === 'aim') {   // drop the ball in the nearest bunker
      let best = null;
      for (let y = hole.pin.y - 80; y < hole.pin.y + 30; y += 1.5) for (let x = hole.pin.x - 50; x < hole.pin.x + 50; x += 1.5)
        if (hole.surfaceAt(x, y) === SURF.SAND) { const d = Math.hypot(x - hole.pin.x, y - hole.pin.y); if (!best || d < best.d) best = { x, y, d }; }
      if (best) { ball.x = best.x; ball.y = best.y; ball.z = hole.heightAt(ball.x, ball.y); setupShot(); }
    }
    if ((k === 't' || k === 'T') && screen === 'play' && phase === 'aim' && round.mode !== 'range') {   // set up a tap-in
      const a = Math.random() * TAU; ball.x = hole.pin.x + Math.sin(a) * 0.5; ball.y = hole.pin.y + Math.cos(a) * 0.5; ball.z = hole.heightAt(ball.x, ball.y);
      shotStart = { x: ball.x, y: ball.y, putting: true, club: PUTTER, lie: SURF.GREEN, dist: 0.5 }; startTapIn();
    }
    if (k === 'x' || k === 'X') { addXP(300); popups.push({ text: '+300 XP (DEBUG)', x: R.W / 2, y: R.H / 2, t: 0 }); }
    if (k === 'u' || k === 'U') { for (const t of DATA.THEMES) if (!save.owned.themes.includes(t.id)) save.owned.themes.push(t.id); persist(); }
  }

  function changeClub(d) {
    let i = setup.club + d;
    if (setup.putting) i = clamp(i, 0, PUTTER); else i = clamp(i, 0, PUTTER);
    if (i === setup.club) return;
    setup.club = i;
    if (i === PUTTER && !setup.putting) { setup.putting = true; setup.aim = Math.atan2(hole.pin.x - ball.x, hole.pin.y - ball.y); }
    else if (i !== PUTTER && setup.putting) setup.putting = false;
    if (!setup.aimManual) autoAim(); else updatePrediction();
    snapCam();
  }
  // ---- shot shape pad + ball spin picker (continuous values)
  let shotUI = { open: false };
  const snap0 = v => Math.abs(v) < DATA.SHAPING.snap ? 0 : v;
  function setShape(h, v) {
    if (setup.putting) return;
    h = snap0(clamp(h, -1, 1)); v = snap0(clamp(v, -1, 1));
    if (h === setup.shapeH && v === setup.shapeV) return;
    setup.shapeH = h; setup.shapeV = v;
    if (!setup.aimManual) autoAim(); else updatePrediction();   // reticle + preview line follow live
  }
  function setSpin(sv) {
    if (setup.putting) return;
    const m = spinControl();
    sv = snap0(clamp(sv, -m, m));
    if (sv === setup.spin) return;
    setup.spin = sv;
    if (!setup.aimManual) autoAim(); else updatePrediction();
  }
  function resetShot() { setShape(0, 0); setSpin(0); }
  const pct = v => Math.round(Math.abs(v) * 100);
  // short readouts: never longer than "FADE HIGH" / "BACK 100%"
  function shapeWords() {
    const h = setup.shapeH, v = setup.shapeV;
    const w = [h < 0 ? 'DRAW' : h > 0 ? 'FADE' : '', v > 0 ? 'HIGH' : v < 0 ? 'LOW' : ''].filter(Boolean).join(' ');
    return w || 'STRAIGHT';
  }
  const spinWords = () => setup.spin === 0 ? 'NO SPIN' : (setup.spin > 0 ? 'TOP ' : 'BACK ') + pct(setup.spin) + '%';
  // curved-arrow glyph: bends like the shot (draw curves right->left, fade left->right), taller when high, shorter when low.
  // occupies 7u x 11u; x,y = top-left
  function shapeGlyph(x, y, u, col) {
    const h = setup.shapeH, v = setup.shapeV;
    const ht = (8 + 2.5 * v) * u, y0 = y + 10.5 * u, pts = [];
    for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([x + 3.5 * u - h * 2.5 * u + h * 5 * u * t * t, y0 - t * ht]); }
    const lw = Math.max(1, Math.round(u * 0.75));
    for (let i = 1; i < pts.length; i++) R.pline(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], col, 0, lw);
    const [tx, ty] = pts[pts.length - 1], [px2, py2] = pts[pts.length - 2];
    const dx = tx - px2, dy = ty - py2, dl = Math.hypot(dx, dy) || 1, ux = dx / dl, uy = dy / dl;   // arrow head along the curve
    for (const sgn of [-1, 1]) R.pline(tx, ty, tx - ux * 2.5 * u + -uy * sgn * 2 * u, ty - uy * 2.5 * u + ux * sgn * 2 * u, col, 0, lw);
  }
  // spin dot glyph: a ball with the dot where the spin is (7u x 7u)
  function spinGlyph(x, y, u) {
    const r = 3.3 * u, cx2 = x + 3.5 * u, cy2 = y + 3.5 * u;
    R.disc(cx2, cy2, r, '#f4f4f4');
    R.disc(cx2, cy2 - setup.spin * r * 0.6, Math.max(1, u * 1.1), setup.spin === 0 ? '#8a90a8' : setup.spin > 0 ? '#2fa858' : '#d8343e');
  }
  // badge by the club name: arrow + spin ball
  function shotIcon(x, y, u) {
    shapeGlyph(x, y - u, u, setup.shapeH === 0 && setup.shapeV === 0 ? COL.dim : COL.gold);
    spinGlyph(x + 8 * u, y + 1.5 * u, u);
  }
  // the compact panel: collapsed chip, or chip + [shape pad | spin ball] + reset
  function drawShotPanel(x, chipBottom, minTop) {
    const { fs, btn, pad } = L, tiny = L.ty.tiny, ctx = R.ctx;
    if (setup.putting) return;
    const chipH = Math.round(btn * 0.62), chipW = Math.round(R.measure('SHOT }', tiny) + 12 * tiny + 10 * tiny);
    const cy = chipBottom - chipH;
    button('shotChip', x, cy, chipW, chipH, shotUI.open ? 'SHOT {' : 'SHOT }', { size: tiny, active: shotUI.open, onClick: () => { shotUI.open = !shotUI.open; } });
    if (!shotUI.open) return;
    // two separate columns, each s wide; every label sits in its own row, outside the pad and the ball
    const lh = 9 * tiny;
    const gap = pad, rbh = Math.round(btn * 0.6);
    const rows = pad * 0.6 + lh * 3 + 12 * tiny + pad * 0.4 + rbh + pad * 0.6;   // everything but the pad itself
    const room = cy - pad * 0.5 - (minTop || 0) - rows;   // never grow up into the HUD
    const s = Math.round(Math.max(36, Math.min(Math.max(btn * 1.6, R.measure('FADE HIGH', tiny) + 12 * tiny), room)));
    const pw = s * 2 + gap + pad * 2;
    const ph = Math.round(pad * 0.6 + lh * 2 + s + lh + 12 * tiny + pad * 0.4 + rbh + pad * 0.6);
    const px = x, py = Math.round(cy - pad * 0.5 - ph);
    R.panel(px, py, pw, ph, { unit: 1, fill: '#0c1028' });
    uiButtons.push({ id: 'shotPanel', x: px, y: py, w: pw, h: ph, opts: {} });   // swallow taps on the panel body
    const colA = Math.round(px + pad), colB = colA + s + gap;
    const rHead = py + pad * 0.6, rTop = rHead + lh, ay = Math.round(rTop + lh), rBot = ay + s + 2, rRead = rBot + lh;
    ctx.fillStyle = '#2c3658'; ctx.fillRect(colB - Math.round(gap / 2), rHead, 1, rRead + 12 * tiny - rHead);   // divider
    // --- SHAPE column
    T('SHAPE', colA + s / 2, rHead, tiny, COL.dim, 'center');
    T('HIGH', colA + s / 2, rTop, tiny, '#6a7498', 'center');
    T('LOW', colA + s / 2, rBot, tiny, '#6a7498', 'center');
    ctx.fillStyle = '#1c2442'; ctx.fillRect(colA, ay, s, s);
    ctx.fillStyle = '#2c3658'; ctx.fillRect(colA, ay + Math.floor(s / 2), s, 1); ctx.fillRect(colA + Math.floor(s / 2), ay, 1, s);
    ctx.fillStyle = '#3a4670'; ctx.fillRect(colA, ay, s, 1); ctx.fillRect(colA, ay + s - 1, s, 1); ctx.fillRect(colA, ay, 1, s); ctx.fillRect(colA + s - 1, ay, 1, s);
    T('D', colA + 2 * tiny, ay + 2 * tiny, tiny, '#6a7498'); T('F', colA + s - 7 * tiny, ay + 2 * tiny, tiny, '#6a7498');
    const dotR = Math.max(2, Math.round(s / 18));
    const dx = colA + s / 2 + setup.shapeH * (s / 2 - dotR - 2), dy = ay + s / 2 - setup.shapeV * (s / 2 - dotR - 2);
    R.disc(dx, dy, dotR, COL.gold); R.ring(dx, dy, dotR + 1, '#1a1430');
    uiButtons.push({ id: 'shapePad', x: colA - 4, y: ay - 4, w: s + 8, h: s + 8, opts: { onDrag: (mx, my) => setShape((mx - colA - s / 2) / (s / 2 - dotR - 2), -(my - ay - s / 2) / (s / 2 - dotR - 2)) } });
    { const word = shapeWords(), ww = 9 * tiny + R.measure(word, tiny), wx = Math.round(colA + s / 2 - ww / 2);
      shapeGlyph(wx, rRead, tiny, setup.shapeH || setup.shapeV ? COL.gold : COL.dim);
      T(word, wx + 9 * tiny, rRead + 3 * tiny, tiny, COL.text); }
    // --- SPIN column
    const bx = colB + s / 2, by = ay + s / 2, r = s / 2 - 1, m = spinControl();
    T('SPIN', bx, rHead, tiny, COL.dim, 'center');
    T('TOP', bx, rTop, tiny, '#6a7498', 'center');
    T('BACK', bx, rBot, tiny, '#6a7498', 'center');
    R.disc(bx, by, r, '#5a6078'); R.disc(bx, by, r - 1, '#e8e8ec'); R.disc(bx - r * 0.3, by - r * 0.3, r * 0.45, '#ffffff');   // 3 tones, light top-left
    ctx.fillStyle = '#b8bccc'; ctx.fillRect(Math.round(bx), Math.round(by - r + 2), 1, Math.round(r * 2 - 4));
    if (m < 0.999) R.ring(bx, by, Math.max(2, r * m), '#9aa3c0', 2);   // Spin Control limit (club set)
    const sdx = shotUI.spinX || 0, sdy = -setup.spin * r;
    R.disc(bx + sdx, by + sdy, dotR, setup.spin === 0 ? '#6a7090' : setup.spin > 0 ? '#2fa858' : '#d8343e'); R.ring(bx + sdx, by + sdy, dotR + 1, '#1a1430');
    uiButtons.push({ id: 'spinBall', x: bx - r - 4, y: by - r - 4, w: r * 2 + 8, h: r * 2 + 8, opts: { onDrag: (mx, my) => {
      // dot goes anywhere on the face (clamped to the Spin Control ring); up/down sets the spin
      let ox = mx - bx, oy = my - by; const d = Math.hypot(ox, oy), lim = r * m;
      if (d > lim) { ox *= lim / d; oy *= lim / d; }
      shotUI.spinX = ox; setSpin(-oy / r); if (setup.spin === 0) shotUI.spinX = Math.abs(ox) < r * 0.1 ? 0 : ox;
    } } });
    { const word = spinWords(), ww = 9 * tiny + R.measure(word, tiny), wx = Math.round(bx - ww / 2);
      spinGlyph(wx, rRead + 2 * tiny, tiny);
      T(word, wx + 9 * tiny, rRead + 3 * tiny, tiny, COL.text); }
    // --- reset
    button('shotReset', px + pad, py + ph - pad * 0.6 - rbh, pw - pad * 2, rbh, 'RESET', { size: tiny, onClick: () => { shotUI.spinX = 0; resetShot(); } });
  }

  // ================================================================ DRAW: PLAY
  function golferLook(club) {
    const o = equipped(DATA.OUTFITS, save.equip.outfit), h = equipped(DATA.HATS, save.equip.hat), s = equipped(DATA.SKINS, save.equip.skin);
    return { shirt: o.shirt, pants: o.pants, shoes: o.shoes, hat: h.id, hatColor: h.color, shaft: s.shaft, head: s.head, club: club || 'iron' };
  }
  function golferArc() {
    if (!anim.great || anim.arc.length < 2) return null;
    const arc = anim.arc.slice();
    arc.alpha = anim.stage === 'follow' ? Math.max(0, 1 - Math.max(0, anim.f - 0.6) / 0.4) : 1;
    return arc.alpha > 0 ? arc : null;
  }

  function drawPlay(dt) {
    const showSetup = phase === 'aim' || phase === 'swing' || phase === 'down';
    let golferShown = null;
    if (phase === 'tapin' && tapIn) golferShown = { x: tapIn.x, y: tapIn.y, pose: R.poseFor(tapIn.anim, tier()), look: golferLook('putter') };
    else if ((phase === 'holed' || phase === 'card') && react) golferShown = { x: react.x, y: react.y, pose: R.poseFor({ stage: 'react', react: react.type, rt: react.t }, tier()), look: golferLook(react.club) };
    else if (!setup.putting && (showSetup || phase === 'flight' || phase === 'result')) {
      const gp = showSetup ? ball : prevPos || ball;
      const g = golferSpot(gp.x, gp.y, showSetup ? setup.aim : cam.heading, false);
      golferShown = { x: g.x, y: g.y, pose: R.poseFor(anim, tier()), arc: golferArc(), look: golferLook(clubKind(setup.club)) };
    }
    const ts = equipped(DATA.TRAILS, save.equip.trail);
    const sx = shake > 0 ? (Math.random() - 0.5) * shake * 0.6 : 0;
    const scene = {
      cam: shake > 0 ? Object.assign({}, cam, { x: cam.x + sx, heading: cam.heading + sx * 0.01 }) : cam,
      time, dt, ball,
      ballVisible: (phase !== 'holed' && phase !== 'card' && phase !== 'end' && !(phase === 'hazard' && lastShot && lastShot.hazard === 'water')) || (sinkAt >= 0 && time - sinkAt < 0.3 && distTo(ball, hole.pin) < 0.3),
      ballSink: sinkAt >= 0 && distTo(ball, hole.pin) < 0.3 ? Math.min(1, (time - sinkAt) / 0.3) : 0,   // round sprite drops through the cup mouth
      golfer: golferShown, particles,
      holo: holoScene(),
      reticle: (phase === 'aim' || phase === 'swing') && !setup.putting && !holoOn() ? setup.reticle : null,   // the hologram has its own landing ring
      aimPath: (phase === 'aim' || phase === 'swing') && !setup.putting && setup.pred && !holoOn() ? setup.pred.path : null,
      puttLine: (phase === 'aim' || phase === 'swing') && setup.putting ? setup.puttLine : null,
      slopes: setup.putting && (showSetup || phase === 'flight'),
      cup: setup.putting || distTo(cam, hole.pin) < 40,
      trail: phase === 'flight' || phase === 'result' ? trail : null, trailStyle: ts,
      ballColor: ballItem().color,
    };
    R.drawWorld(scene);
    if (birds && phase === 'aim') drawBirdsEye(); else { birds = null; drawHUD(dt); }
  }

  function drawHUD() {
    const { W, H, fs, btn, pad, safe } = L;
    const top = pad + safe.top, left = pad + safe.left, right = W - pad - safe.right, bottom = H - pad - safe.bottom;
    const ctx = R.ctx;
    const inRange = round.mode === 'range';

    // --- pause button
    button('pause', left, top, btn * 0.85, btn * 0.85, '=', { size: L.ty.head, onClick: () => { paused = true; } });

    // --- hole info panel
    const ix = left + btn * 0.85 + pad * 0.6;
    const dPin = distTo(ball, hole.pin);
    const lineH = 10 * fs;
    const mmW0 = L.portrait ? W * 0.2 : Math.min(W * 0.12, 150), windL = right - mmW0 - Math.max(btn * 0.62 * 2, R.measure('00 MPH', L.ty.tiny) + fs * 6) - pad * 1.2;
    const pw = Math.min(W * 0.48, 128 * fs / 2 * 1.25 + 30, windL - ix - pad * 0.5);   // never under the wind box
    R.panel(ix, top, pw, lineH * 3 + fs * 6, { unit: fs });
    if (inRange) {
      T('RANGE', ix + fs * 4, top + fs * 4, L.ty.head, COL.gold);
      T('LONGEST ' + (save.stats.longestDrive || 0) + 'Y', ix + fs * 4, top + fs * 4 + lineH * 1.3, fs, COL.dim);
    } else {
      const h = round.holes[round.i];
      const hl = round.mode === 'daily' ? 'DAILY ' + (round.i + 1) : 'HOLE ' + (h.index + 1);
      T(hl, ix + fs * 4, top + fs * 4, L.ty.head, COL.text);
      T('PAR ' + hole.par, ix + pw - fs * 4, top + fs * 4, fs, COL.dim, 'right');
      const putt = setup.putting;
      const dTxt = putt ? Math.round(dPin * 3) + ' FT' : Math.round(dPin) + ' YDS';
      T('PIN ' + dTxt, ix + fs * 4, top + fs * 4 + lineH * 1.15, fs, COL.gold);
      const tot = round.scores.reduce((a, b) => a + b, 0) - round.holes.slice(0, round.scores.length).reduce((a, h2) => a + h2.par, 0);
      const tp = tot === 0 ? 'E' : tot > 0 ? '+' + tot : String(tot);
      T('SHOT ' + (strokes + (phase === 'aim' || phase === 'swing' ? 1 : 0)), ix + fs * 4, top + fs * 4 + lineH * 2.15, fs, COL.text);
      T(tp, ix + pw - fs * 4, top + fs * 4 + lineH * 2.15, fs, tot < 0 ? COL.bad : COL.text, 'right');
    }

    // --- lie chip + elevation
    if (phase === 'aim' || phase === 'swing') {
      const ly = top + lineH * 3 + fs * 6 + pad * 0.5;
      const sp = DATA.SURFACES[setup.lie] || { name: '?' };
      const pct = Math.round(lieMult(setup.club, setup.lie) / clubSet().dist * 100);   // the lie only, not the club set
      const lieTxt = sp.name + ' ' + pct + '%';
      const lw = R.measure(lieTxt, fs) + fs * 8;
      const lc = pct >= 100 ? COL.good : pct >= 85 ? COL.warn : COL.bad;
      R.panel(ix, ly, lw, lineH + fs * 4, { unit: fs, fill: 'rgba(14,18,40,0.72)' });
      hudBottom = ly + lineH + fs * 4;
      T(lieTxt, ix + fs * 4, ly + fs * 2.5, fs, lc);
      const dz = (hole.heightAt(hole.pin.x, hole.pin.y) - ball.z) * 3;
      if (Math.abs(dz) >= 3 && !inRange) {
        const et = (dz > 0 ? '^ ' : '~ ') + Math.round(Math.abs(dz)) + ' FT';
        R.panel(ix + lw + fs * 3, ly, R.measure(et, fs) + fs * 8, lineH + fs * 4, { unit: fs, fill: 'rgba(14,18,40,0.72)' });
        T(et, ix + lw + fs * 7, ly + fs * 2.5, fs, dz > 0 ? COL.warn : COL.blue);
      }
    }

    // --- minimap (top right)
    const mmW = L.portrait ? W * 0.2 : Math.min(W * 0.12, 150), mmH = L.portrait ? H * 0.2 : H * 0.42;
    const mmRect = { x: right - mmW, y: top + 4, w: mmW, h: mmH };
    hudMM = mmRect;
    R.drawMinimap(mmRect, { ball, aim: (phase === 'aim' || phase === 'swing') && !setup.putting && setup.reticle ? setup.reticle : null, aimR: setup.reticle ? setup.reticle.r : 3, shots: shotsLog });
    if (phase === 'aim' && !setup.putting) {
      uiButtons.push({ id: 'minimap', x: mmRect.x - 6, y: mmRect.y - 6, w: mmRect.w + 12, h: mmRect.h + 12, opts: { onClick: openBirds } });
      T('TAP MAP', mmRect.x + mmRect.w / 2, mmRect.y + mmRect.h + fs * 2, L.ty.tiny, COL.dim, 'center');
    }

    // --- wind (left of minimap)
    const wr = btn * 0.62;
    const wTxt = Math.round(hole.wind.speed) + ' MPH', wbw = Math.max(wr * 2, R.measure(wTxt, L.ty.tiny) + fs * 6);   // the label always fits inside
    const wcx = mmRect.x - wbw / 2 - pad * 1.2, wcy = top + wr + 2;
    R.panel(wcx - wbw / 2, wcy - wr, wbw, wr * 2 + 7 * L.ty.tiny + fs * 4, { unit: fs, fill: 'rgba(14,18,40,0.72)' });
    const wang = Math.atan2(hole.wind.x, hole.wind.y) - cam.heading;
    if (hole.wind.speed >= 0.5) R.arrow(wcx, wcy, wr * 1.1, wang, L.ty.tiny, hole.wind.speed > 12 ? COL.bad : hole.wind.speed > 6 ? COL.warn : COL.blue);
    else T('-', wcx, wcy - fs * 3, fs, COL.dim, 'center');
    T(wTxt, wcx, wcy + wr + fs, L.ty.tiny, COL.text, 'center');

    // --- bottom controls
    if (phase === 'aim') drawControls(left, right, bottom);
    if (phase === 'swing' && swing) drawSwingMeter(right, top, bottom);

    // first-time hint
    if (!save.settings.hint && (phase === 'aim' || (phase === 'swing' && swing && swing.mode === 'touch' && swing.phase === 'back'))) drawHint();
    if (setup.putting && phase === 'aim' && !save.settings.puttHint) {
      R.panel(W / 2 - 150 * fs / 2, H * 0.52, 150 * fs, 22 * fs, { unit: fs });
      T('PUTTING: DOTS FLOW DOWNHILL', W / 2, H * 0.52 + 4 * fs, fs, COL.gold, 'center');
      T('AIM ABOVE THE BREAK', W / 2, H * 0.52 + 13 * fs, fs, COL.text, 'center');
    }

    // flight info
    if (phase === 'flight') {
      if (!setup.putting) {
        const dd = Math.round(distTo(ball, shotStart));
        T(dd + ' YDS', W / 2, top + fs * 2, L.ty.head, COL.text, 'center');
      }
      if (!fast) T('TAP TO SPEED UP', W / 2, bottom - fs * 8, fs, COL.dim, 'center', 0.8);
    }
    if (phase === 'result' && lastShot) drawShotCard(bottom);
    if (phase === 'card') drawScorecardOverlay();
    if (phase === 'end') drawRoundEnd();
    if (inRange && (phase === 'aim')) button('exit', right - btn * 1.8, mmRect.y + mmRect.h + pad + fs * 10, btn * 1.8, btn * 0.8, 'EXIT', { onClick: () => { screen = 'menu'; round = null; } });
    if (paused) drawPause();
  }

  // ================================================================ BIRD'S-EYE AIM VIEW
  let birds = null;   // { map, drag, downX, downY, moved, nearRet }
  function openBirds() { if (phase !== 'aim' || setup.putting) return; birds = { map: null, drag: false, full: false }; }   // always reopens zoomed
  function closeBirds() { birds = null; Sound.play('click'); }
  function birdsDown(x, y) {
    const b = birds; if (!b) return;
    b.downX = x; b.downY = y; b.moved = false; b.drag = false;
    const m = b.map, r = setup.reticle;
    b.nearRet = !!(m && r) && Math.hypot(m.map(r.x, r.y)[0] - x, m.map(r.x, r.y)[1] - y) < Math.max(44 / R.PS, r.r * m.sc + 24 / R.PS);
    if (b.nearRet) b.drag = true;
  }
  function birdsMove(x, y) {
    const b = birds; if (!b || b.downX === undefined) return;
    if (!b.drag && Math.hypot(x - b.downX, y - b.downY) > 10 / R.PS) b.drag = true;
    if (b.drag) { b.moved = true; birdsAimAt(x, y); }
  }
  function birdsUp(x, y) {
    const b = birds; if (!b || b.downX === undefined) return;
    if (b.drag && b.moved) { birdsAimAt(x, y, true); b.downX = undefined; b.drag = false; return; }
    b.downX = undefined;
    if (!b.nearRet) closeBirds();   // a plain tap on the map returns to the shot view
  }
  // aim at a map point; on release pick the club that carries closest to it
  function birdsAimAt(px, py, release) {
    const m = birds && birds.map; if (!m) return;
    const [wx, wy] = m.unmap(px, py);
    const d = Math.hypot(wx - ball.x, wy - ball.y);
    if (d < 3) return;
    setup.aim = Math.atan2(wx - ball.x, wy - ball.y);
    setup.aimManual = true;
    birds.target = { x: wx, y: wy, d };
    setup.planTarget = { x: wx, y: wy };   // the blue line now stops the ball here
    if (release && round.mode !== 'range') {
      let best = setup.club, bd = 1e9;
      for (let i = 0; i < PUTTER; i++) {
        if (i === DR && setup.lie !== SURF.TEE) continue;
        const c = CLUBS[i], carry = c.carry * lieMult(i, setup.lie);
        const e = Math.abs(carry - d) + (carry < d ? 4 : 0);
        if (e < bd) { bd = e; best = i; }
      }
      setup.club = best;
      birds.target = null;
    }
    updatePrediction();
  }
  // walk the aim line and report hazards it crosses
  // (same answer until the ball, aim or reach change: cached so the aim view doesn't re-walk it every frame)
  let hazMemo = { key: '', hole: null, out: null };
  function aimLineHazards(maxD) {
    const key = ball.x + ',' + ball.y + ',' + setup.aim + ',' + maxD;
    if (hazMemo.key === key && hazMemo.hole === hole) return hazMemo.out;
    hazMemo = { key, hole, out: aimLineHazardsWalk(maxD) };
    return hazMemo.out;
  }
  function aimLineHazardsWalk(maxD) {
    const out = [];
    let cur = null;
    const sx = Math.sin(setup.aim), sy = Math.cos(setup.aim);
    for (let t = 4; t <= maxD; t += 1) {
      const s2 = hole.surfaceAt(ball.x + sx * t, ball.y + sy * t);
      const kind = s2 === SURF.WATER || s2 === SURF.VOID ? 'WATER' : s2 === SURF.SAND ? 'BUNKER' : s2 === SURF.OOB ? 'OOB' : null;
      if (kind && cur && cur.kind === kind) cur.to = t;
      else if (kind) { cur = { kind, from: t, to: t }; out.push(cur); }
      else cur = null;
      if (out.length >= 4 && !cur) break;
    }
    return out.filter(h => h.to - h.from >= 2 || h.kind === 'OOB');
  }
  function drawBirdsEye() {
    const { W, H, fs, btn, pad, safe } = L;
    const ctx = R.ctx;
    const top = pad + safe.top, left = pad + safe.left, right = W - pad - safe.right, bottom = H - pad - safe.bottom;
    ctx.fillStyle = 'rgba(6,8,22,0.93)'; ctx.fillRect(0, 0, W, H);
    const headH = btn * 0.85;
    const footH = fs * 26;
    const rect = { x: left, y: top + headH + pad, w: right - left, h: bottom - footH - (top + headH + pad) };
    const ret = setup.reticle;
    // zoomed on the landing ring (held still while the target is being dragged, so the map doesn't slide under the finger)
    if (ret && !(birds.drag && birds.vc)) birds.vc = { cx: ret.x, cy: ret.y };
    const view = !birds.full && birds.vc ? { cx: birds.vc.cx, cy: birds.vc.cy, span: DATA.AIMVIEW.spanYds } : null;
    const m = R.drawMinimap(rect, { ball, aim: ret, aimR: ret ? ret.r : 4, shots: shotsLog, rotate: rect.w > rect.h * 1.15, view });
    birds.map = m;
    if (!m) return;
    ctx.save(); ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();   // markers stay inside the map
    const P = (x, y) => m.map(x, y);
    // predicted flight (ground track)
    if (setup.pred && setup.pred.path) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      for (const q of setup.pred.path) { const a = P(q.x, q.y); ctx.fillRect(Math.round(a[0]) - 1, Math.round(a[1]) - 1, 2, 2); }
    }
    const pin = hole.pin, bp = P(ball.x, ball.y), pp = P(pin.x, pin.y);
    const placed = [];
    const inMap = (x, y) => x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
    const lab = (txt, x, y, col, align) => {
      if (!inMap(x - (align === 'left' ? fs * 5 : 0), y)) return;   // its marker is off the (zoomed) map: the footer lists it
      const w2 = R.measure(txt, fs) + fs * 4;
      let xx = align === 'right' ? x - w2 : align === 'left' ? x : x - w2 / 2;
      if (xx + w2 > W - 4) xx = Math.min(align === 'left' ? x - w2 - fs * 10 : W - 4 - w2, W - 4 - w2);
      xx = Math.max(4, xx); y = clamp(y, rect.y + fs * 2, rect.y + rect.h - fs * 9);
      for (let k = 0; k < 6; k++) {   // nudge down past any label already placed (no overlaps)
        const hit = placed.find(q => xx < q.x + q.w && xx + w2 > q.x && y - fs * 1.5 < q.y + q.h && y + fs * 8.5 > q.y);
        if (!hit) break;
        y = hit.y + hit.h + fs * 1.5 + 1;
      }
      placed.push({ x: xx, y: y - fs * 1.5, w: w2, h: fs * 10 });
      ctx.fillStyle = 'rgba(8,10,26,0.82)'; ctx.fillRect(Math.round(xx), Math.round(y - fs * 1.5), Math.round(w2), Math.round(fs * 10));
      T(txt, xx + w2 / 2, y, fs, col, 'center');
    };
    // hazards on the aim line
    const carry = setup.pred ? setup.pred.carry : CLUBS[setup.club].carry;
    const hz = aimLineHazards(Math.min(420, carry + 70));
    const sx = Math.sin(setup.aim), sy = Math.cos(setup.aim);
    for (const h of hz) {
      const a = P(ball.x + sx * h.from, ball.y + sy * h.from), b = P(ball.x + sx * h.to, ball.y + sy * h.to);
      const col = h.kind === 'WATER' ? COL.blue : h.kind === 'BUNKER' ? '#f2e4b8' : COL.bad;
      ctx.fillStyle = col;
      ctx.fillRect(Math.round(a[0]) - 3, Math.round(a[1]) - 3, 6, 6);
      ctx.fillRect(Math.round(b[0]) - 2, Math.round(b[1]) - 2, 4, 4);
      const txt = h.kind === 'OOB' ? 'OB ' + h.from + 'Y' : h.kind + ' ' + h.from + '-' + h.to + 'Y';
      lab(txt, a[0] + fs * 5, a[1] - fs * 3, col, 'left');
    }
    // landing spot + distances
    if (ret) {
      const rp = P(ret.x, ret.y);
      const rr = Math.max(4, ret.r * m.sc);
      R.ring(rp[0], rp[1], rr, COL.gold, 3); R.ring(rp[0], rp[1], rr + 1, COL.gold, 3);
      const land = Math.round(distTo(ball, ret));
      lab('LAND ' + land + 'Y', rp[0] + Math.max(8, ret.r * m.sc) + fs * 2, rp[1] - fs * 4, COL.gold, 'left');
      if (setup.plan && rollOutShown()) {
        // roll-out: dotted line from the landing spot to where the ball stops, and a ring there
        const sm = setup.plan.sim; let acc = 0;
        ctx.fillStyle = DATA.PREVIEW.color;
        for (let i = 1; i < sm.ground.length; i++) {
          const a = P(sm.ground[i - 1].x, sm.ground[i - 1].y), b = P(sm.ground[i].x, sm.ground[i].y), n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
          for (let k = 0; k < n; k++, acc++) if (acc % 3 === 0) ctx.fillRect(Math.round(a[0] + (b[0] - a[0]) * k / n) - 1, Math.round(a[1] + (b[1] - a[1]) * k / n) - 1, 2, 2);
        }
        const r0 = P(sm.rest.x, sm.rest.y), off = Math.round(distTo(sm.rest, pin));
        R.ring(r0[0], r0[1], 3, DATA.PREVIEW.color, 2);
        lab(off <= 1 ? 'STOPS AT PIN' : 'STOPS ' + off + 'Y FROM PIN', r0[0] + fs * 4, r0[1] + fs * 4, DATA.PREVIEW.color, 'left');
      } else {
        R.pline(rp[0], rp[1], pp[0], pp[1], '#c8cce0', 2);   // landing -> pin
        const left2 = Math.round(distTo(ret, pin)), mx = (rp[0] + pp[0]) / 2, my = (rp[1] + pp[1]) / 2;
        if (left2 > 3) lab(left2 + 'Y TO PIN', mx + fs * 4, my, COL.text, 'left');
      }
    }
    if (birds.target) {
      const tp = P(birds.target.x, birds.target.y);
      R.ring(tp[0], tp[1], 5, '#ffffff');
      lab(Math.round(birds.target.d) + 'Y', tp[0], tp[1] + 8, '#fff');
    }
    ctx.fillStyle = '#000'; ctx.fillRect(Math.round(pp[0]) - 1, Math.round(pp[1]) - 15, 4, 16);
    ctx.fillStyle = '#fff'; ctx.fillRect(Math.round(pp[0]), Math.round(pp[1]) - 14, 2, 14);
    ctx.fillStyle = R.theme.flag; ctx.fillRect(Math.round(pp[0]) + 2, Math.round(pp[1]) - 14, 9, 6);
    lab('PIN ' + Math.round(distTo(ball, pin)) + 'Y', pp[0] + fs * 4, pp[1] - fs * 9, COL.text, 'left');
    ctx.restore();
    drawShotPanel(left, rect.y + rect.h - fs, rect.y + fs);
    { const fw = Math.max(btn * 1.9, R.measure('FULL HOLE', fs) + fs * 8);
      button('birdsFull', right - fw, top, fw, headH, birds.full ? 'ZOOM' : 'FULL HOLE', { size: fs, active: birds.full, onClick: () => { birds.full = !birds.full; } }); }
    // header
    button('birdsBack', left, top, btn * 1.9, headH, 'BACK', { size: fs, onClick: closeBirds });
    T('AIM VIEW', left + btn * 1.9 + pad, top + fs * 2, L.ty.head, COL.gold);
    T('DRAG THE TARGET', left + btn * 1.9 + pad, top + fs * 2 + 11 * fs, L.ty.tiny, COL.dim);
    // footer summary
    const c = CLUBS[setup.club];
    const fy = bottom - footH + fs * 4;
    T(c.name + '   CARRY ' + Math.round(carry) + 'Y   PIN ' + Math.round(distTo(ball, pin)) + 'Y', W / 2, fy, fs, COL.text, 'center');
    const hzTxt = hz.length ? hz.map(h => h.kind === 'OOB' ? 'OB ' + h.from + 'Y' : h.kind + ' ' + h.from + '-' + h.to + 'Y').join('   ') : 'NO HAZARDS ON THIS LINE';
    T(hzTxt, W / 2, fy + 11 * fs, (R.measure(hzTxt, fs) > W - 20 ? L.ty.tiny : fs), hz.length ? COL.warn : COL.good, 'center');
  }

  function drawControls(left, right, bottom) {
    const { W, fs, btn, pad } = L;
    const c = CLUBS[setup.club];
    // aim buttons: side by side in the bottom-right corner (right thumb)
    const aw = btn * 1.1, ag = Math.max(4, pad * 0.4), aimX = right - aw * 2 - ag;
    button('aimL', aimX, bottom - btn * 1.15, aw, btn * 1.15, '{', { size: L.ty.head, onHold: true, holdDir: -1, sub: 'AIM' });
    button('aimR', aimX + aw + ag, bottom - btn * 1.15, aw, btn * 1.15, '}', { size: L.ty.head, onHold: true, holdDir: 1, sub: 'AIM' });
    // club selector: centred if it fits, otherwise pushed left of the aim buttons
    const avail = aimX - pad - left;
    const cw = Math.min(avail, Math.max(210, 84 * fs));
    const cx = Math.max(left, Math.min(W / 2 - cw / 2, aimX - pad - cw)), cy = bottom - btn * 1.15;
    const ccx = cx + cw / 2;
    const ab = Math.min(btn * 0.8, cw * 0.22);
    button('clubPrev', cx, cy, ab, btn * 1.15, '<', { size: fs, onClick: () => changeClub(-1) });
    button('clubNext', cx + cw - ab, cy, ab, btn * 1.15, '>', { size: fs, onClick: () => changeClub(1) });
    R.panel(cx + ab + fs, cy, cw - ab * 2 - fs * 2, btn * 1.15, { unit: fs, fill: 'rgba(10,14,34,0.85)' });
    const inner = cw - ab * 2 - fs * 6;
    T(c.name, ccx, cy + btn * 0.22, R.measure(c.name, L.ty.head) <= inner - fs * 2 ? L.ty.head : fs, COL.text, 'center');
    let sub;
    if (setup.putting) sub = Math.round(distTo(ball, hole.pin) * 3) + ' FT PUTT';
    else {
      const carry = Math.round(setup.pred ? setup.pred.carry : c.carry);
      sub = carry + 'Y CARRY';
    }
    T(sub, ccx, cy + btn * 0.22 + 11 * fs, fs, COL.gold, 'center');
    if (!setup.putting) {   // current shape + spin: a small badge on the club name panel's corner
      const iu = fs, bw3 = 17 * iu, bh3 = 13 * iu, bx3 = cx + cw - ab - fs - bw3, by3 = cy - bh3 + fs * 2;
      R.panel(bx3, by3, bw3, bh3, { unit: 1, fill: '#0a0e22', border: setup.shapeH || setup.shapeV || setup.spin ? COL.gold : 'rgba(255,255,255,0.3)' });
      shotIcon(bx3 + iu, by3 + iu, iu);
    }
    drawShotPanel(left, cy - pad * 0.6, hudBottom + pad * 0.5);
  }

  function drawSwingMeter(right, top, bottom) {
    const { fs, H, W } = L;
    const mh = Math.min(H * 0.42, 260), mw = Math.max(14, fs * 7);
    const x = right - mw, y = (top + bottom) / 2 - mh / 2;
    const om = overMax();
    const fullH = mh / om;
    R.panel(x - fs * 2, y - fs * 2, mw + fs * 4, mh + fs * 4, { unit: fs });
    const ctx = R.ctx;
    ctx.fillStyle = 'rgba(255,90,90,0.35)'; ctx.fillRect(x, y, mw, mh - fullH);
    const p = swing.power, mp = pullOf(p);   // the meter follows your pull; the curve is applied after
    const ph = Math.min(mp, om) * fullH;
    const col = p > 1 ? COL.bad : p > 0.92 ? COL.gold : COL.good;
    ctx.fillStyle = col; ctx.fillRect(x, y + mh - ph, mw, ph);
    ctx.fillStyle = '#fff'; ctx.fillRect(x - fs, y + mh - fullH, mw + fs * 2, Math.max(2, fs / 2));
    // target tick: power to reach the pin
    if (!setup.putting) {
      // blue line: the power that STOPS the ball at the target, roll included (see solvePlan)
      const need = setup.plan && setup.plan.reach ? setup.plan.power : 2;
      if (need <= 1) { const ty = y + mh - pullOf(need) * fullH; ctx.fillStyle = COL.blue; ctx.fillRect(x - fs * 2, ty, mw + fs * 4, Math.max(2, fs / 2)); }
    } else {
      const need = distTo(ball, hole.pin) / PT.maxDistYd;
      if (need < om) { const ty = y + mh - need * fullH; ctx.fillStyle = COL.blue; ctx.fillRect(x - fs * 2, ty, mw + fs * 4, Math.max(2, fs / 2)); }
    }
    { const pt = Math.round(mp * 100) + '%'; T(pt, Math.min(x + mw / 2, W - L.safe.right - 2 - R.measure(pt, fs) / 2), y - fs * 11, fs, col, 'center'); }
    if (setup.putting) T(Math.round(PT.maxDistYd * Math.min(p, om) * 3) + ' FT', x + mw / 2, y + mh + fs * 4, fs, COL.text, 'center');
    else T(Math.round(setup.live && swing.phase === 'back' ? setup.live.carry : (setup.pred ? setup.pred.fullCarry : CLUBS[setup.club].carry) * Math.min(p, 1)) + 'Y', x + mw / 2, y + mh + fs * 4, fs, COL.text, 'center');
    // swipe trace
    if (swing.mode === 'touch') {
      const d = fs;   // dot size = one font pixel
      R.pline(swing.sx, swing.sy, swing.topX, swing.topY, '#c8cce0', d, d);
      ctx.fillStyle = '#ffffff'; ctx.fillRect(swing.sx - 5 * d, swing.sy - 1, 10 * d, d);
      if (swing.phase === 'down') R.pline(swing.topX, swing.topY, swing.cx, swing.cy, R.theme.accent, d + 1, d + 1);
      R.ring(swing.cx, swing.cy, 8 * d / 2 + 2, '#ffffff'); R.ring(swing.cx, swing.cy, 8 * d / 2 + 3, '#ffffff');
    } else {
      T(swing.keyPath ? (swing.keyPath < 0 ? 'PATH < ' : 'PATH > ') + Math.abs(swing.keyPath) : 'RELEASE SPACE', W / 2, H * 0.3, fs, COL.text, 'center');
    }
  }

  let hudMM = null, hudBottom = 0;   // minimap rect from the last HUD draw (the hint box goes under it in portrait)
  function drawHint() {
    const { W, H, fs } = L;
    hintAnim += 1 / 60;
    const pull = pullPx();
    const cx = W / 2, cy = H * 0.42;
    const t = hintAnim % 2.2;
    let y = cy, a = 1;
    if (t < 1.0) y = cy + pull * 0.85 * (t / 1.0);
    else if (t < 1.35) y = cy + pull * 0.85;
    else if (t < 1.55) y = cy + pull * 0.85 - (pull * 0.85 + 30) * ((t - 1.35) / 0.2);
    else { y = cy - 30; a = Math.max(0, 1 - (t - 1.55) / 0.5); }
    const ctx = R.ctx;
    ctx.globalAlpha = 0.35 * a; ctx.fillStyle = '#fff'; ctx.fillRect(cx - 1, cy, 2, pull * 0.85);
    ctx.globalAlpha = 1;
    if (a > 0.3) {   // finger: dithered disc + ring
      R.disc(cx, y, 6 * L.fs / 2 + 2, 'rgba(255,255,255,' + (0.4 * a) + ')');
      for (let k = 0; k < 2; k++) R.ring(cx, y, 9 * L.fs / 2 + k, '#ffffff');
    }
    // the text box sits up in the sky, clear of the golfer: top-centre in landscape, under the minimap in portrait
    const ty = (L.portrait && hudMM ? Math.max(H * 0.2, hudMM.y + hudMM.h + fs * 14) : L.pad + L.safe.top + fs * 2) + fs * 4;
    const w = Math.min(W - 20, R.measure('PULL DOWN TO BACK SWING', fs) + 20 * fs);
    R.panel(cx - w / 2, ty - fs * 4, w, 31 * fs + L.ty.tiny * 2, { unit: fs, fill: 'rgba(14,18,40,0.85)' });
    T('PULL DOWN TO BACK SWING', cx, ty, fs, COL.gold, 'center');
    T('FLICK UP TO SWING', cx, ty + 10 * fs, fs, COL.text, 'center');
    T('KEYS: HOLD SPACE, RELEASE', cx, ty + 19 * fs, L.ty.tiny, COL.dim, 'center');
  }

  function drawShotCard(bottom) {
    const { W, fs } = L;
    const s = lastShot;
    const lines = [];
    if (s.putting) {
      lines.push([s.club, COL.text], ['ROLLED ' + s.ft + ' FT', COL.gold]);
    } else {
      lines.push([s.club + (s.perfect ? '  PERFECT!' : ''), s.perfect ? COL.gold : COL.text]);
      lines.push(['CARRY ' + s.carry + 'Y   TOTAL ' + s.total + 'Y', COL.text]);
    }
    if (s.hazard) lines.push([s.hazard === 'water' ? 'IN THE WATER' : 'OUT OF BOUNDS', s.hazard === 'water' ? COL.blue : COL.bad]);
    lines.push(['TEMPO ' + s.tempoLabel, s.tempoLabel === 'PERFECT' ? COL.good : COL.warn]);
    lines.push(['PATH ' + s.pathLabel, s.pathLabel === 'STRAIGHT' ? COL.good : (s.pathLabel === 'DRAW' || s.pathLabel === 'FADE') ? COL.blue : COL.bad]);
    if (DEBUG && debugShot) {
      const d = debugShot, sg = v => (v >= 0 ? '+' : '') + v.toFixed(1);
      lines.push(['SWIPE ' + sg(d.raw) + ' DEG  CURVE ' + sg(d.eff), '#9effa0']);
      if (!s.putting && d.params) {
        // sideways distance from the aim line where the ball finished
        const dx = ball.x - d.sx, dy = ball.y - d.sy;
        const lat = dx * Math.cos(d.aim) - dy * Math.sin(d.aim);
        lines.push(['SIDESPIN ' + Math.round(d.params.side) + ' RPM  ' + Math.abs(lat).toFixed(0) + 'Y ' + (lat >= 0 ? 'RIGHT' : 'LEFT'), '#9effa0']);
      }
    }
    const w = Math.min(W - 20, Math.max(...lines.map(l => R.measure(l[0], fs))) + fs * 14);
    const h = lines.length * 10 * fs + fs * 8;
    const y = bottom - h;
    R.panel(W / 2 - w / 2, y, w, h, { unit: fs, fill: 'rgba(12,16,38,0.9)', top: 'rgba(255,255,255,0.15)' });
    lines.forEach((l, i) => T(l[0], W / 2, y + fs * 4 + i * 10 * fs, fs, l[1], 'center'));
  }

  function scoreTable(x, y, w) {
    const { fs } = L;
    const n = round.holes.length;
    const per = Math.min(9, n);
    const cw = w / (per + 1.6);
    let yy = y;
    const ctx = R.ctx;
    for (let blk = 0; blk < Math.ceil(n / per); blk++) {
      const rows = [['HOLE', i => String(round.holes[i].index + 1)], ['PAR', i => String(round.holes[i].par)], ['SCORE', i => round.scores[i] !== undefined ? String(round.scores[i]) : '-']];
      if (round.mode === 'daily') rows[0][1] = i => String(i + 1);
      rows.forEach(([lab, fn], r) => {
        T(lab, x, yy, L.ty.tiny, COL.dim);
        for (let k = 0; k < per; k++) {
          const i = blk * per + k; if (i >= n) break;
          const cx = x + cw * 1.6 + cw * k + cw / 2;
          if (r === 2 && round.scores[i] !== undefined) {
            const sc = round.scores[i], p = round.holes[i].par, d = sc - p;
            if (d !== 0) { ctx.fillStyle = scoreColor(sc, p); ctx.globalAlpha = 0.28; ctx.fillRect(cx - cw * 0.42, yy - fs * 2, cw * 0.84, fs * 11); ctx.globalAlpha = 1; }
            T(fn(i), cx, yy, fs, scoreColor(sc, p), 'center');
          } else T(fn(i), cx, yy, fs, r === 0 ? COL.gold : COL.text, 'center');
        }
        yy += 12 * fs;
      });
      yy += 6 * fs;
    }
    return yy;
  }

  function drawScorecardOverlay() {
    const { W, H, fs, btn } = L;
    const w = Math.min(W - 24, 330 * fs / 2 + 60), x = W / 2 - w / 2;
    const n = round.holes.length;
    const h = Math.ceil(n / 9) * 42 * fs + 50 * fs + btn;
    const y = H / 2 - h / 2;
    R.panel(x, y, w, h, { unit: fs, fill: 'rgba(12,16,38,0.94)' });
    T('SCORECARD', W / 2, y + fs * 5, L.ty.head, COL.gold, 'center');
    const yy = scoreTable(x + fs * 6, y + fs * 20, w - fs * 12);
    const tot = round.scores.reduce((a, b) => a + b, 0), par = round.holes.slice(0, round.scores.length).reduce((a, h2) => a + h2.par, 0);
    const d = tot - par;
    T('TOTAL ' + tot + '  (' + (d === 0 ? 'E' : d > 0 ? '+' + d : d) + ')', W / 2, yy, fs, COL.text, 'center');
    button('nextHole', W / 2 - w * 0.35, y + h - btn - fs * 5, w * 0.7, btn, 'NEXT HOLE', { size: L.ty.head, active: true, onClick: nextHoleOrEnd });
  }

  function drawRoundEnd() {
    const { W, H, fs, btn, pad } = L;
    const w = Math.min(W - 24, 340 * fs / 2 + 60), x = W / 2 - w / 2;
    const n = round.holes.length;
    // height from the actual content; awards are trimmed if the screen is short
    const ab = Math.round(btn * 0.8);   // ARCADE row under the main buttons
    const fixed = 46 * fs + Math.ceil(n / 9) * 42 * fs + 23 * fs + (round.mode === 'daily' ? 12 * fs : 0) + round.unlocks.length * 11 * fs + btn + 10 * fs + ab + 4 * fs;
    const nAw = Math.max(0, Math.min(3, round.awards.length, Math.floor((H - 8 - fixed) / (9 * fs))));
    const h = Math.min(H - 8, fixed + nAw * 9 * fs);
    const y = Math.round(H / 2 - h / 2);
    R.panel(x, y, w, h, { unit: fs, fill: 'rgba(12,16,38,0.95)' });
    T(round.mode === 'daily' ? 'DAILY COMPLETE' : 'ROUND COMPLETE', W / 2, y + fs * 5, L.ty.head, COL.gold, 'center');
    const d = round.toPar;
    T(String(round.total), W / 2 - fs * 6, y + fs * 18, L.ty.big, COL.text, 'right');
    T(d === 0 ? 'EVEN' : d > 0 ? '+' + d : String(d), W / 2 + fs * 4, y + fs * 22, L.ty.head, d < 0 ? COL.bad : d === 0 ? COL.text : COL.blue, 'left');
    let yy = scoreTable(x + fs * 6, y + fs * 46, w - fs * 12);
    R.coin(W / 2 - R.measure('+' + round.coins + ' COINS', fs) / 2 - fs * 9, yy, fs);
    T('+' + round.coins + ' COINS', W / 2, yy, fs, COL.gold, 'center'); yy += 12 * fs;
    T('+' + (round.xp || 0) + ' XP   ' + xpLine(), W / 2, yy, L.ty.tiny, COL.blue, 'center'); yy += 11 * fs;
    if (round.mode === 'daily') { T(round.dailyBest ? 'NEW DAILY BEST!' : 'DAILY BEST ' + fmtPar(save.daily[round.dateKey]), W / 2, yy, fs, COL.good, 'center'); yy += 12 * fs; }
    for (const u of round.unlocks) { T('UNLOCKED: ' + u, W / 2, yy, fs, COL.good, 'center'); yy += 11 * fs; }
    for (const a of round.awards.slice(0, nAw)) { T('* ' + a, W / 2, yy, L.ty.tiny, COL.warn, 'center'); yy += 9 * fs; }
    const aby = y + h - ab - fs * 5, by = aby - fs * 4 - btn, bw = (w - fs * 18) / 2;
    button('arcade', W / 2 - bw / 2, aby, bw, ab, '{ ARCADE', { size: L.ty.tiny, onClick: goArcade });
    if (round.mode !== 'daily') button('again', x + fs * 6, by, bw, btn, 'PLAY AGAIN', { active: true, onClick: () => startRound(round.mode) });
    button('menu', round.mode !== 'daily' ? x + w - fs * 6 - bw : W / 2 - bw / 2, by, bw, btn, 'MENU', { onClick: () => { doFade(() => { screen = 'menu'; round = null; }); } });
  }
  const fmtPar = d => d === undefined || d === null ? '-' : d === 0 ? 'E' : d > 0 ? '+' + d : String(d);

  function drawPause() {
    const { W, H, fs, btn } = L;
    R.ctx.fillStyle = 'rgba(5,6,20,0.6)'; R.ctx.fillRect(0, 0, W, H);
    const w = Math.min(W - 40, 220 * fs / 2 + 40), x = W / 2 - w / 2;
    const h = btn * 5 + fs * 42, y = H / 2 - h / 2;   // title + 5 buttons (RESUME, SOUND, PREVIEW, QUIT, ARCADE)
    R.panel(x, y, w, h, { unit: fs, fill: 'rgba(12,16,38,0.95)' });
    T('PAUSED', W / 2, y + fs * 5, L.ty.head, COL.gold, 'center');
    let by = y + fs * 20;
    button('resume', x + fs * 6, by, w - fs * 12, btn, 'RESUME', { active: true, onClick: () => { paused = false; } }); by += btn + fs * 4;
    button('sound', x + fs * 6, by, w - fs * 12, btn, 'SOUND: ' + (save.settings.sound ? 'ON' : 'OFF'), { onClick: toggleSound }); by += btn + fs * 4;
    { const t = 'SHOT PREVIEW: ' + (save.settings.holo ? 'ON' : 'OFF');
      button('holo', x + fs * 6, by, w - fs * 12, btn, t, { size: R.measure(t, fs) > w - fs * 16 ? L.ty.tiny : fs, onClick: () => { save.settings.holo = !save.settings.holo; persist(); } }); by += btn + fs * 4; }
    button('quit', x + fs * 6, by, w - fs * 12, btn, 'QUIT TO MENU', { onClick: () => { paused = false; screen = 'menu'; round = null; } }); by += btn + fs * 4;
    button('arcade', x + fs * 6, by, w - fs * 12, btn, '{ ARCADE', { onClick: goArcade });
  }
  function toggleSound() { save.settings.sound = !save.settings.sound; save.settings.soundHint = true; persist(); if (save.settings.sound) { Sound.ensure(); Sound.play('coin'); } }
  // back to the Pocket Arcade hub. Full URL so it also works when the game is opened as a local file. Saves first.
  const ARCADE_URL = 'https://nicobrand06.github.io/';
  function goArcade() { persist(); location.href = ARCADE_URL; }

  // ================================================================ DRAW: MENU
  const themeUnlocked = id => save.owned.themes.includes(id);
  function ensureMenuCourse() {
    const th = save.theme;
    const pars = Course.coursePars(th);
    const st = save.quickPtr[th] || 0;
    menuCourse = getCourse(th, Course.holeSeed(th, st), pars[st], false);
    R.setTheme(menuCourse.theme); R.setHole(menuCourse);
  }
  function drawMenuBackdrop() {
    if (!menuCourse || menuCourse.themeId !== save.theme) ensureMenuCourse();
    if (hole !== menuCourse) { /* keep Render pointed at menu course */ R.setTheme(menuCourse.theme); R.setHole(menuCourse); hole = menuCourse; }
    const c = menuCourse;
    const span = Math.max(60, c.L - 40);
    const y = (menuT * 14) % span - 20;
    const x = c.cx(y);
    const heading = Math.atan2(c.cx(y + 90) - x, 90) + Math.sin(menuT * 0.3) * 0.15;
    R.drawWorld({ cam: { x, y, h: 9, heading, hor: 0.4 }, time, dt: 1 / 60, ball: null, particles: [], cup: false });
  }
  function drawTitle(y, cx, maxW, maxH) {
    const { W, fs } = L;
    cx = cx === undefined ? W / 2 : cx;
    // the logo is artwork: up to 2x the big size, but never more than the room it has (18 rows of glyph per scale step)
    const big = clamp(Math.floor(Math.min((maxW || W) / 40, L.H / 45, (maxH || L.H) / 18)), L.ty.head, L.ty.big * 2);
    if (y === null) y = L.H / 2 - 9 * big;
    const bob = Math.sin(time * 2) * fs;
    R.text('POCKET', cx, y + bob, { size: big, color: '#ffffff', align: 'center', shadowColor: 'rgba(20,20,60,0.9)' });
    R.text('TOUR', cx, y + 9 * big + bob, { size: big, color: R.theme.accent, align: 'center', shadowColor: 'rgba(20,20,60,0.9)' });
    return y + 18 * big;
  }
  function coinBadge(right, top) {
    const { fs } = L;
    const s = String(wallet.coins);
    const w = R.measure(s, fs) + fs * 16;
    R.panel(right - w, top, w, fs * 13, { unit: fs });
    R.coin(right - w + fs * 4, top + fs * 3.5, fs);
    T(s, right - fs * 4, top + fs * 3, fs, COL.gold, 'right');
  }

  function drawMenu() {
    drawMenuBackdrop();
    const { W, H, fs, btn, pad, safe } = L;
    const top = pad + safe.top;
    R.ctx.fillStyle = 'rgba(8,10,30,0.25)'; R.ctx.fillRect(0, 0, W, H);
    coinBadge(W - pad - safe.right, top);
    const sndW = Math.max(btn * 1.6, R.measure('SND OFF', L.ty.tiny) + fs * 6);
    button('snd', pad + safe.left, top, sndW, btn * 0.75, 'SND ' + (save.settings.sound ? 'ON' : 'OFF'), { size: L.ty.tiny, onClick: toggleSound });
    button('arcade', pad + safe.left + sndW + pad / 2, top, R.measure('{ ARCADE', L.ty.tiny) + fs * 6, btn * 0.75, '{ ARCADE', { size: L.ty.tiny, onClick: goArcade });
    const twoCol = W > H * 1.25 && H < 720;
    let y, cw, x;
    if (twoCol) {
      cw = Math.min(W * 0.5 - pad * 2, 330 * fs / 2 + 30);
      x = W * 0.75 - cw / 2 - pad;
      drawTitle(null, W * 0.26, W * 0.42);
      y = top + btn * 0.9 + pad;
    } else {
      const content = btn * 6.3 + pad * 5 + fs * 20;   // selector, modes, PLAY, daily/range, shop row, stats
      y = drawTitle(top + btn * 0.9, undefined, undefined, H - safe.bottom - top - btn * 0.9 - content) + pad;
      cw = Math.min(W - pad * 2, 330 * fs / 2 + 30);
      x = W / 2 - cw / 2;
    }
    const CX = x + cw / 2;
    const th = themeOf(save.theme), unlocked = themeUnlocked(th.id);
    // course selector
    const sel = (d) => { const i = DATA.THEMES.findIndex(t => t.id === save.theme); save.theme = DATA.THEMES[(i + d + DATA.THEMES.length) % DATA.THEMES.length].id; persist(); };
    button('thPrev', x, y, btn, btn, '{', { onClick: () => sel(-1) });
    button('thNext', x + cw - btn, y, btn, btn, '}', { onClick: () => sel(1) });
    R.panel(x + btn + fs * 2, y, cw - btn * 2 - fs * 4, btn, { unit: fs });
    T(th.name, CX, y + btn / 2 - (unlocked ? 3.5 : 8) * fs, R.measure(th.name, L.ty.head) < cw - btn * 2 - fs * 8 ? L.ty.head : fs, unlocked ? COL.text : COL.dim, 'center');
    if (!unlocked) T('@ PLAY ' + th.unlockRounds + ' ROUNDS', CX, y + btn / 2 + 1.5 * fs, L.ty.tiny, COL.warn, 'center');
    y += btn + pad * 0.8;
    // mode chips
    const modes = ['quick', 'front', 'full'];
    const mw = (cw - pad) / 3;
    modes.forEach((m, i) => button('mode' + m, x + i * (mw + pad / 2), y, mw, btn * 0.8, DATA.MODES[m].label, { size: (mw < 60 * fs ? L.ty.tiny : fs), active: save.mode === m, onClick: () => { save.mode = m; persist(); } }));
    y += btn * 0.8 + pad * 0.8;
    // PLAY
    if (unlocked) button('play', x, y, cw, btn * 1.4, 'PLAY', { size: L.ty.big, active: true, onClick: () => startRound(save.mode) });
    else button('unlock', x, y, cw, btn * 1.4, String(th.price), { size: L.ty.big, icon: 'coin', disabled: wallet.coins < th.price, sub: 'UNLOCK NOW', onClick: () => buyTheme(th) });
    y += btn * 1.4 + pad * 0.8;
    const hw = (cw - pad / 2) / 2;
    const today = save.daily[dateKey()];
    button('daily', x, y, hw, btn * 1.1, 'DAILY', { sub: today === undefined ? 'NEW TODAY' : 'BEST ' + fmtPar(today), onClick: () => startRound('daily') });
    button('range', x + hw + pad / 2, y, hw, btn * 1.1, 'RANGE', { sub: 'PRACTICE', onClick: () => startRound('range') });
    y += btn * 1.1 + pad * 0.6;
    const tw = (cw - pad) / 3, small = (tw < 64 * fs ? L.ty.tiny : fs);
    button('shop', x, y, tw, btn, 'SHOP', { size: small, onClick: () => { screen = 'shop'; shopPage = 0; } });
    const got = Object.keys(save.achievements).length;
    button('awards', x + tw + pad / 2, y, tw, btn, 'AWARDS', { size: small, sub: got + '/' + DATA.ACHIEVEMENTS.length, onClick: () => { screen = 'awards'; awardsPage = 0; } });
    button('gallery', x + (tw + pad / 2) * 2, y, tw, btn, 'SWING', { size: small, sub: 'LV ' + level(), onClick: openGallery });
    y += btn + pad;
    if (y < H - fs * 20) { T(rank().name + '   ' + xpLine(), CX, Math.min(H - pad - safe.bottom - fs * 17, y), L.ty.tiny, COL.gold, 'center'); y += fs * 10; }
    if (y < H - fs * 10) T('ROUNDS ' + save.stats.rounds + '   BEST ' + fmtPar(save.stats.bestToPar) + '   LONG ' + save.stats.longestDrive + 'Y', CX, Math.min(H - pad - safe.bottom - fs * 7, y), L.ty.tiny, COL.dim, 'center');
  }
  function buyTheme(th) {
    if (wallet.coins < th.price || themeUnlocked(th.id)) return;
    wallet.coins -= th.price; save.owned.themes.push(th.id);
    save.stats.purchases++; if (save.stats.purchases >= 5) award('shopper');
    checkAllThemes(); persist();
  }

  // ================================================================ DRAW: SHOP
  const SHOP_TABS = [
    { id: 'clubs', name: 'CLUBS' }, { id: 'balls', name: 'BALLS', list: 'BALLS', slot: 'ball', own: 'balls' },
    { id: 'trails', name: 'TRAILS', list: 'TRAILS', slot: 'trail', own: 'trails' },
    { id: 'outfits', name: 'OUTFITS', list: 'OUTFITS', slot: 'outfit', own: 'outfits' },
    { id: 'hats', name: 'HATS', list: 'HATS', slot: 'hat', own: 'hats' },
    { id: 'skins', name: 'CLUB SKINS', list: 'SKINS', slot: 'skin', own: 'skins' },
    { id: 'courses', name: 'COURSES' },
  ];
  function buy(price, fn) {
    if (wallet.coins < price) { Sound.play('bad'); return; }
    wallet.coins -= price; fn();
    save.stats.purchases++; if (save.stats.purchases >= 5) award('shopper');
    persist(); Sound.play('coin');
  }
  function drawShop() {
    drawMenuBackdrop();
    const { W, H, fs, btn, pad, safe } = L;
    R.ctx.fillStyle = 'rgba(8,10,30,0.72)'; R.ctx.fillRect(0, 0, W, H);
    const top = pad + safe.top;
    button('back', pad + safe.left, top, btn * 1.4, btn * 0.8, 'BACK', { onClick: () => { screen = 'menu'; } });
    coinBadge(W - pad - safe.right, top);
    T('PRO SHOP', W / 2, top + fs * 3, L.ty.head, COL.gold, 'center');
    const cw = Math.min(W - pad * 2, 360 * fs / 2 + 40), x = W / 2 - cw / 2;
    let y = top + btn * 0.8 + pad;
    const tab = SHOP_TABS[shopTab];
    button('tabPrev', x, y, btn, btn * 0.9, '{', { onClick: () => { shopTab = (shopTab + SHOP_TABS.length - 1) % SHOP_TABS.length; shopPage = 0; } });
    button('tabNext', x + cw - btn, y, btn, btn * 0.9, '}', { onClick: () => { shopTab = (shopTab + 1) % SHOP_TABS.length; shopPage = 0; } });
    R.panel(x + btn + fs * 2, y, cw - btn * 2 - fs * 4, btn * 0.9, { unit: fs });
    T(tab.name, W / 2, y + btn * 0.45 - 3.5 * fs, L.ty.head, COL.text, 'center');
    y += btn * 0.9 + pad;

    // golfer preview on style tabs
    const style = ['outfits', 'hats', 'skins'].includes(tab.id);
    if (style) {
      const gh = Math.min(H * 0.18, 120);
      R.panel(W / 2 - gh * 0.6, y, gh * 1.2, gh + fs * 4, { unit: fs, fill: 'rgba(60,110,70,0.6)' });
      R.drawGolferAt(null, W / 2 - gh * 0.12, y + gh + fs * 2, gh * 0.8, R.poseFor({ stage: 'address', idle: time }, tier()), golferLook(), null, 0, true);
      y += gh + fs * 4 + pad;
    }

    // rows
    let rows = [];
    if (tab.id === 'clubs') {
      // club sets first (own / equip like balls), then the level-up upgrades
      const descW = cw - Math.min(cw * 0.36, 60 * fs) - fs * 13;
      rows = DATA.CLUB_SETS.map((it, k) => {
        const own = save.owned.clubs.includes(it.id), eq = save.equip.clubs === it.id;
        const sc = pct(it.spinControl), fg = k + 1, n = DATA.CLUB_SETS.length, dd = Math.round((it.dist - 1) * 100);
        const dist = (dd > 0 ? '+' : '') + dd + '% DIST';
        const desc = ['SPIN CONTROL ' + sc + '%  FORGIVE ' + fg + '/' + n + '  ' + dist, 'SPIN CTRL ' + sc + '%  FORGIVE ' + fg + '/' + n, 'SPIN CTRL ' + sc + '%']
          .find(t => R.measure(t, L.ty.tiny) <= descW) || 'SPIN ' + sc + '%';
        return { name: it.name, desc, action: eq ? 'EQUIPPED' : own ? 'EQUIP' : String(it.price), coin: !own, active: eq, disabled: !own && wallet.coins < it.price, onClick: () => { if (own) { save.equip.clubs = it.id; persist(); } else buy(it.price, () => { save.owned.clubs.push(it.id); save.equip.clubs = it.id; }); } };
      }).concat(DATA.UPGRADES.map(u => {
        const lv = save.upgrades[u.id], maxed = lv >= u.max;
        return { name: u.name + '  LV ' + lv + '/' + u.max, desc: u.desc, action: maxed ? 'MAX' : String(u.prices[lv]), coin: !maxed, disabled: maxed || wallet.coins < u.prices[lv], onClick: () => buy(u.prices[lv], () => { save.upgrades[u.id]++; }) };
      }));
    } else if (tab.id === 'courses') {
      rows = DATA.THEMES.map(t => {
        const own = themeUnlocked(t.id);
        return { name: t.name, desc: own ? 'UNLOCKED' : 'OR PLAY ' + t.unlockRounds + ' ROUNDS', action: own ? (save.theme === t.id ? 'SELECTED' : 'SELECT') : String(t.price), coin: !own, active: own && save.theme === t.id, disabled: !own && wallet.coins < t.price, onClick: () => { if (own) { save.theme = t.id; persist(); } else buyTheme(t); } };
      });
    } else {
      const list = DATA[tab.list];
      rows = list.map(it => {
        const own = save.owned[tab.own].includes(it.id), eq = save.equip[tab.slot] === it.id;
        return { name: it.name, desc: it.desc || (it.price ? '' : 'FREE'), swatch: it.shirt || it.color || (it.colors && it.colors[1]) || it.head, action: eq ? 'EQUIPPED' : own ? 'EQUIP' : String(it.price), coin: !own, active: eq, disabled: !own && wallet.coins < it.price, onClick: () => { if (own) { save.equip[tab.slot] = it.id; persist(); } else buy(it.price, () => { save.owned[tab.own].push(it.id); save.equip[tab.slot] = it.id; }); } };
      });
    }
    const rh = Math.max(btn, 22 * fs);
    const avail = H - y - btn - pad * 2 - safe.bottom;
    const per = Math.max(1, Math.floor(avail / (rh + pad * 0.5)));
    const pages = Math.ceil(rows.length / per);
    shopPage = clamp(shopPage, 0, pages - 1);
    rows.slice(shopPage * per, shopPage * per + per).forEach((r, i) => {
      const ry = y + i * (rh + pad * 0.5);
      R.panel(x, ry, cw, rh, { unit: fs, fill: 'rgba(16,20,46,0.85)' });
      let tx = x + fs * 5;
      if (r.swatch) { R.ctx.fillStyle = r.swatch; R.ctx.fillRect(tx, ry + rh / 2 - fs * 3, fs * 6, fs * 6); tx += fs * 9; }
      T(r.name, tx, ry + rh / 2 - 8.5 * fs, fs, COL.text);
      T(r.desc, tx, ry + rh / 2 + 1.5 * fs, L.ty.tiny, COL.dim);
      const aw = Math.min(cw * 0.36, 60 * fs);
      button('row' + shopTab + ':' + (shopPage * per + i), x + cw - aw - fs * 3, ry + fs * 3, aw, rh - fs * 6, r.action, { size: (r.action.length > 6 ? L.ty.tiny : fs), icon: r.coin ? 'coin' : null, active: r.active, disabled: r.disabled && !r.active, onClick: r.active ? null : r.onClick });
    });
    if (pages > 1) pager(shopPage, pages, p => { shopPage = p; });
  }
  function pager(page, pages, set) {
    const { W, H, fs, btn, pad, safe } = L;
    const y = H - btn - pad - safe.bottom;
    button('pgPrev', W / 2 - btn * 2.2, y, btn * 1.4, btn * 0.9, '{', { disabled: page <= 0, onClick: () => set(page - 1) });
    T((page + 1) + '/' + pages, W / 2, y + btn * 0.45 - 3.5 * fs, fs, COL.text, 'center');
    button('pgNext', W / 2 + btn * 0.8, y, btn * 1.4, btn * 0.9, '}', { disabled: page >= pages - 1, onClick: () => set(page + 1) });
  }

  function drawAwards() {
    drawMenuBackdrop();
    const { W, H, fs, btn, pad, safe } = L;
    R.ctx.fillStyle = 'rgba(8,10,30,0.72)'; R.ctx.fillRect(0, 0, W, H);
    const top = pad + safe.top;
    button('back', pad + safe.left, top, btn * 1.4, btn * 0.8, 'BACK', { onClick: () => { screen = 'menu'; } });
    T('AWARDS', W / 2, top + fs * 3, L.ty.head, COL.gold, 'center');
    const cw = Math.min(W - pad * 2, 360 * fs / 2 + 40), x = W / 2 - cw / 2;
    const y = top + btn * 0.8 + pad;
    const rh = 22 * fs;
    const per = Math.max(1, Math.floor((H - y - btn - pad * 2 - safe.bottom) / (rh + pad * 0.4)));
    const pages = Math.ceil(DATA.ACHIEVEMENTS.length / per);
    awardsPage = clamp(awardsPage, 0, pages - 1);
    DATA.ACHIEVEMENTS.slice(awardsPage * per, awardsPage * per + per).forEach((a, i) => {
      const ry = y + i * (rh + pad * 0.4), got = !!save.achievements[a.id];
      R.panel(x, ry, cw, rh, { unit: fs, fill: got ? 'rgba(40,70,50,0.85)' : 'rgba(16,20,46,0.85)' });
      T((got ? '& ' : '@ ') + a.name, x + fs * 5, ry + fs * 3, fs, got ? COL.good : COL.text);
      T(a.desc, x + fs * 5, ry + fs * 12, L.ty.tiny, COL.dim);
      R.coin(x + cw - fs * 5 - R.measure(String(a.coins), fs) - fs * 8, ry + rh / 2 - fs * 3, fs);
      T(String(a.coins), x + cw - fs * 5, ry + rh / 2 - fs * 3.5, fs, COL.gold, 'right');
    });
    if (pages > 1) pager(awardsPage, pages, p => { awardsPage = p; });
  }

  // ================================================================ OVERLAYS
  // ================================================================ SWING VIEWER (gallery + rank-up replay)
  const VIEW = { addr: 1.1, back: 0.9, top: 0.1, down: 0.16, hold: 0.07, follow: 0.75, fin: 1.6 };
  const VIEW_TOTAL = Object.values(VIEW).reduce((a, b) => a + b, 0);
  function viewAnim(t) {
    let a = t % VIEW_TOTAL;
    if (a < VIEW.addr) return { anim: { stage: 'address', idle: a + 0.25 }, hit: -1 };
    a -= VIEW.addr; if (a < VIEW.back) { const k = a / VIEW.back; return { anim: { stage: 'back', p: 1 - Math.pow(1 - k, 1.7) * (1 - k * 0.3) - 0 }, hit: -1 }; }
    a -= VIEW.back; if (a < VIEW.top) return { anim: { stage: 'back', p: 1 }, hit: -1 };
    a -= VIEW.top; if (a < VIEW.down) return { anim: { stage: 'down', d: Math.pow(a / VIEW.down, 1.5), topPower: 1 }, hit: -1 };
    a -= VIEW.down; if (a < VIEW.hold) return { anim: { stage: 'hold', topPower: 1 }, hit: 0 };
    a -= VIEW.hold; if (a < VIEW.follow) return { anim: { stage: 'follow', f: a / VIEW.follow, fMax: 1 }, hit: a };
    a -= VIEW.follow; return { anim: { stage: 'follow', f: 1, fMax: 1, ft: a }, hit: VIEW.follow + a };
  }
  const arcCache = {};
  function tierArc(ti) {
    if (arcCache[ti]) return arcCache[ti];
    const pts = [];
    for (let d = 0.35; d <= 1.001; d += 0.05) pts.push(R.clubHead(R.poseFor({ stage: 'down', d, topPower: 1 }, ti), 'driver'));
    for (let f = 0.05; f <= 0.8; f += 0.05) pts.push(R.clubHead(R.poseFor({ stage: 'follow', f, fMax: 1 }, ti), 'driver'));
    return (arcCache[ti] = pts);
  }
  function drawRangeScene(rect) {
    const ctx = R.ctx, { x, y, w, h } = rect;
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    const hz = y + h * 0.5;
    const bands = ['#5aa6ef', '#6fb3f1', '#86c0f4', '#9ecdf7', '#b6dafb', '#cfe8ff'];   // banded sky (no gradients)
    bands.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(x, y + (hz - y) * i / bands.length, w, (hz - y) / bands.length + 1); });
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 4; i++) { const cx = x + ((i * 0.31 + time * 0.004) % 1.1) * w - w * 0.05, cy = y + h * (0.1 + (i % 2) * 0.08); ctx.fillRect(cx, cy, w * 0.09, h * 0.025); ctx.fillRect(cx + w * 0.02, cy - h * 0.02, w * 0.05, h * 0.025); }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#3d6e3c'; for (let i = 0; i < 40; i++) { const tx = x + i / 40 * w, th = h * (0.03 + ((i * 37) % 7) / 140); ctx.fillRect(tx, hz - th, w / 40 + 1, th); }
    for (let i = 0; i < 10; i++) { const t0 = i / 10, yy = hz + (h * 0.5) * t0 * t0, yy2 = hz + (h * 0.5) * (t0 + 0.1) * (t0 + 0.1); ctx.fillStyle = i % 2 ? '#6fae4c' : '#78b955'; ctx.fillRect(x, yy, w, yy2 - yy + 1); }
    ctx.fillStyle = '#ffd23f'; for (const [fx, fd] of [[0.62, 0.06], [0.8, 0.1], [0.45, 0.03]]) { const fy = hz + h * fd * 0.5; ctx.fillRect(x + w * fx, fy - h * 0.06, 2, h * 0.06); ctx.fillRect(x + w * fx + 2, fy - h * 0.06, h * 0.03, h * 0.02); }
    ctx.fillStyle = '#2f5a32'; ctx.fillRect(x + w * 0.12, y + h * 0.84, w * 0.5, h * 0.09);
    ctx.fillStyle = '#3f7a42'; ctx.fillRect(x + w * 0.12, y + h * 0.84, w * 0.5, h * 0.015);
    ctx.restore();
  }
  function drawSwingViewer(rect, ti, t) {
    const ctx = R.ctx;
    drawRangeScene(rect);
    const v = viewAnim(t);
    const hpx = Math.round(Math.min(rect.h * 0.55, rect.w * 0.62)), u = hpx / 100;   // more pixels, never bigger pixels
    const fx = Math.round(rect.x + rect.w * 0.3), fy = Math.round(rect.y + rect.h * 0.885);
    const great = ti >= 2 && v.hit >= 0 && v.hit < VIEW.follow + 0.5;
    const arc = great ? Object.assign(tierArc(ti).slice(), { alpha: Math.max(0, 1 - Math.max(0, v.hit - VIEW.follow * 0.6) / 0.6) }) : null;
    ctx.save(); ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();
    R.drawGolferAt(null, fx, fy, hpx, R.poseFor(v.anim, ti), golferLook('driver'), arc);
    const bx = fx + R.GOLFER.BALL_U * u, by = fy, bd = Math.max(3, Math.round(2.6 * u));
    if (v.hit < 0) R.drawBallAt(bx, by, bd, ballItem().color);
    else if (v.hit < 0.6) {   // ball leaves: shrinks with distance, stays a round sprite
      const k = v.hit / 0.6, px = bx + k * rect.w * 0.75, py = by - k * rect.h * 0.55 + k * k * rect.h * 0.1;
      R.drawBallAt(px, py, Math.max(1, Math.round(bd * (1 - k * 0.6))), ballItem().color);
    }
    ctx.restore();
  }
  function perkText(r) {
    if (!r.tempoWiden && !r.dist) return 'NO PERKS YET';
    return '+' + Math.round(r.tempoWiden * 100) + '% TEMPO WINDOW   +' + Math.round(r.dist * 100) + '% DISTANCE';
  }
  function xpLine() {
    const lv = level(), LV = DATA.LEVELS, xp = save.xp || 0;
    if (lv >= LV.length) return 'LV ' + lv + '  MAX';
    return 'LV ' + lv + '  ' + (xp - LV[lv - 1]) + '/' + (LV[lv] - LV[lv - 1]) + ' XP';
  }
  function openGallery() { galTier = rankIdx(); galT = 0; screen = 'gallery'; }
  function drawGallery(dt) {
    drawMenuBackdrop();
    const { W, H, fs, btn, pad, safe } = L, ctx = R.ctx;
    ctx.fillStyle = 'rgba(8,10,30,0.82)'; ctx.fillRect(0, 0, W, H);
    galT += dt * (galSlow ? 0.33 : 1);
    const top = pad + safe.top, left = pad + safe.left, right = W - pad - safe.right, bottom = H - pad - safe.bottom;
    button('galBack', left, top, btn * 1.7, btn * 0.8, 'BACK', { size: fs, onClick: () => { screen = 'menu'; } });
    T('SWING GALLERY', W / 2, top + fs * 3, L.ty.head, COL.gold, 'center');
    const r = DATA.SWING_RANKS[galTier], mine = rankIdx(), unlocked = galTier <= mine;
    const land = W > H * 1.15;
    const vy = top + btn * 0.8 + pad;
    let vr, ix, iy, iw;
    if (land) { vr = { x: left, y: vy, w: (right - left) * 0.56, h: bottom - vy }; ix = vr.x + vr.w + pad; iy = vy; iw = right - ix; }
    else { vr = { x: left, y: vy, w: right - left, h: Math.min((bottom - vy) * 0.48, (right - left) * 0.9) }; ix = left; iy = vr.y + vr.h + pad; iw = right - left; }
    R.panel(vr.x - fs, vr.y - fs, vr.w + fs * 2, vr.h + fs * 2, { unit: fs, fill: '#000' });
    drawSwingViewer(vr, galTier, galT);
    if (!unlocked) { ctx.fillStyle = 'rgba(0,0,20,0.35)'; ctx.fillRect(vr.x, vr.y, vr.w, vr.h); T('PREVIEW', vr.x + vr.w / 2, vr.y + fs * 4, fs, COL.warn, 'center'); }
    if (galSlow) T('SLOW-MO', vr.x + vr.w - fs * 3, vr.y + fs * 4, fs, '#fff', 'right');
    // info
    const ab = btn * 0.9;
    button('galPrev', ix, iy, ab, ab, '<', { onClick: () => { galTier = (galTier + 4) % 5; galT = 0; } });
    button('galNext', ix + iw - ab, iy, ab, ab, '>', { onClick: () => { galTier = (galTier + 1) % 5; galT = 0; } });
    const nameSize = R.measure(r.name, L.ty.head) < iw - ab * 2 - fs * 4 ? L.ty.head : fs;
    T(r.name, ix + iw / 2, iy + ab / 2 - 9 * fs, nameSize, unlocked ? COL.gold : COL.dim, 'center');
    T('RANK ' + (galTier + 1) + ' OF 5', ix + iw / 2, iy + ab / 2 + 2 * fs, L.ty.tiny, COL.dim, 'center');
    let y = iy + ab + pad;
    const line = (txt, col, sz) => { sz = sz || fs; while (sz > L.ty.tiny && R.measure(txt, sz) > iw) sz--; T(txt, ix + iw / 2, y, sz, col, 'center'); y += 10 * sz + fs * 2; };
    line(R.tierFrames[galTier] + ' KEY POSES', COL.text, L.ty.tiny);
    if (galTier === mine) line('YOUR CURRENT SWING', COL.good);
    else if (unlocked) line('UNLOCKED', COL.good);
    else { const need = DATA.LEVELS[r.level - 1] - (save.xp || 0); line('LOCKED: REACH LEVEL ' + r.level, COL.warn); line(need + ' XP TO GO', COL.text, L.ty.tiny); }
    line(perkText(r), COL.blue, L.ty.tiny);
    // description, wrapped
    const words = r.desc.split(' '); let cur = '', sz = L.ty.tiny;
    for (const w of words) { const t2 = cur ? cur + ' ' + w : w; if (R.measure(t2, sz) > iw - fs * 2) { line(cur, COL.dim, sz); cur = w; } else cur = t2; }
    if (cur) line(cur, COL.dim, sz);
    line(xpLine(), COL.text, L.ty.tiny);
    const by = Math.min(bottom - btn * 0.85, y + fs);
    button('galSlow', ix, by, iw, btn * 0.85, galSlow ? 'NORMAL SPEED' : 'SLOW-MO', { size: fs, active: galSlow, onClick: () => { galSlow = !galSlow; } });
  }
  function drawRankUp() {
    const { W, H, fs, btn, pad } = L, ctx = R.ctx;
    const t = rankUp.t, r = DATA.SWING_RANKS[rankUp.tier];
    ctx.fillStyle = 'rgba(4,6,20,' + Math.min(0.88, t * 3) + ')'; ctx.fillRect(0, 0, W, H);
    const w = Math.min(W - 20, 560), h = Math.min(H - 20, w * 0.95 + 40 * fs);
    const x = W / 2 - w / 2, y = H / 2 - h / 2;
    R.panel(x, y, w, h, { unit: fs, fill: 'rgba(14,18,44,0.97)', border: COL.gold });
    const pulse = 1 + Math.max(0, 1 - t * 2) * 0.6;
    T('SWING UPGRADED', W / 2, y + fs * 4, Math.round(L.ty.head * pulse), COL.gold, 'center');
    T(r.name, W / 2, y + fs * 16, L.ty.head, COL.text, 'center');
    const vh = h - fs * 72 - btn;
    const vr = { x: x + fs * 5, y: y + fs * 29, w: w - fs * 10, h: Math.max(60, vh) };
    drawSwingViewer(vr, rankUp.tier, t * 0.35);
    T('SLOW-MO REPLAY - ON THE RANGE', vr.x + fs * 2, vr.y + fs * 2, L.ty.tiny, '#ffffff');
    let yy = vr.y + vr.h + fs * 4;
    T(perkText(r), W / 2, yy, (R.measure(perkText(r), fs) > w - fs * 8 ? L.ty.tiny : fs), COL.blue, 'center'); yy += 11 * fs;
    { const sz = L.ty.tiny, words = r.desc.split(' '); let cur = '';
      for (const wd of words) { const t2 = cur ? cur + ' ' + wd : wd; if (R.measure(t2, sz) > w - fs * 8) { T(cur, W / 2, yy, sz, COL.dim, 'center'); yy += 9 * sz; cur = wd; } else cur = t2; }
      if (cur) T(cur, W / 2, yy, sz, COL.dim, 'center'); }
    button('rankOk', W / 2 - w * 0.3, y + h - btn - fs * 4, w * 0.6, btn, 'CONTINUE', { active: true, onClick: () => { rankUp = null; } });
  }

  // first launch only: a small "sound on" hint under the SND button (gone once sound is toggled or a round starts)
  function drawSoundHint() {
    if (screen !== 'menu' || save.settings.sound || save.settings.soundHint) return;
    const b = uiButtons.find(u => u.id === 'snd'); if (!b) return;
    const { fs, pad } = L, ty = L.ty.tiny, txt = 'SOUND ON FOR THE FULL EXPERIENCE';
    const tw = R.measure(txt, ty), u = Math.max(1, ty), iw = 9 * u, w = tw + iw + fs * 8, h = 7 * ty + fs * 6;
    const x = Math.round(b.x), y = Math.round(b.y + b.h + pad * 0.6), ctx = R.ctx;
    const bob = Math.round(Math.sin(time * 4) * u);
    R.panel(x, y + bob, w, h, { unit: fs, fill: 'rgba(40,30,70,0.95)', border: COL.gold });
    ctx.fillStyle = COL.gold; ctx.fillRect(x + Math.round(b.w / 2) - u, y + bob - 2 * u, 2 * u, 2 * u);   // little notch pointing at the button
    // speaker icon in pixels: box + cone + two sound waves
    const ix = x + fs * 4, iy = y + bob + Math.round(h / 2 - 3.5 * u);
    ctx.fillStyle = COL.text;
    ctx.fillRect(ix, iy + 2 * u, 2 * u, 3 * u); ctx.fillRect(ix + 2 * u, iy + u, u, 5 * u); ctx.fillRect(ix + 3 * u, iy, u, 7 * u);
    ctx.fillStyle = COL.gold;
    ctx.fillRect(ix + 5 * u, iy + 2 * u, u, 3 * u); ctx.fillRect(ix + 7 * u, iy + u, u, 5 * u);
    T(txt, ix + iw + fs * 2, y + bob + h / 2 - 3.5 * ty, ty, COL.text);
  }
  function drawOverlays() {
    const { W, H, fs } = L;
    const ctx = R.ctx;
    drawSoundHint();
    // banner
    if (banner) {
      const b = banner, t = b.t;
      const a = Math.min(1, t * 5, (b.dur - t) * 3);
      let sz = b.huge ? L.ty.big + 1 : L.ty.big;   // big-moment size (BIRDIE!, EAGLE!)
      while (sz > L.ty.head && R.measure(b.big, sz) > W * 0.92) sz--;
      const size = t < 0.15 ? sz + 1 : sz;   // one-step pop on entry
      const y = H * 0.3;
      const col = b.huge ? ['#ff5a5a', '#ffd23f', '#7dfc9a', '#59c3ff', '#ff9ff3'][Math.floor(time * 8) % 5] : b.color;
      if (a > 0.5) {   // solid band with 1px light edges (no translucency)
        ctx.fillStyle = '#080a20'; ctx.fillRect(0, y - size * 4, W, size * 7 + fs * 16);
        ctx.fillStyle = '#2c3354'; ctx.fillRect(0, y - size * 4, W, 1); ctx.fillRect(0, y - size * 4 + size * 7 + fs * 16 - 1, W, 1);
      }
      R.text(b.big, W / 2, y - size, { size, color: col, align: 'center', alpha: a });
      if (b.small) R.text(b.small, W / 2, y + size * 7, { size: fs, color: COL.text, align: 'center', alpha: a });
    }
    // popups
    for (const p of popups) {
      const a = Math.min(1, (1.6 - p.t) * 2);
      const y = p.y - p.t * 40;
      if (p.coin) { R.coin(p.x - R.measure(p.text, fs) / 2 - fs * 9, y, fs); }
      R.text(p.text, p.x, y, { size: (p.coin ? fs : L.ty.head), color: p.coin ? COL.gold : p.warn ? COL.warn : COL.text, align: 'center', alpha: a });
    }
    // confetti
    for (const c of confetti) {
      ctx.globalAlpha = Math.min(1, c.life);
      ctx.fillStyle = c.c;
      const w = c.spark ? c.s : c.s * Math.abs(Math.cos(c.rot)) + 1;
      ctx.fillRect(Math.round(c.x), Math.round(c.y), Math.ceil(w), c.s);
    }
    ctx.globalAlpha = 1;
    // toasts
    if (toasts.length) {
      const t = toasts[0];
      const s = Math.min(1, t.t * 4, (3 - t.t) * 4);
      const head = t.head || 'ACHIEVEMENT: ' + t.title, sub = t.sub + (t.coins ? '  +' + t.coins : '');
      const w = Math.min(W - 20, Math.max(R.measure(sub, L.ty.tiny), R.measure(head, fs)) + fs * 14);
      // slides up from the bottom, above the controls: the top of the screen belongs to the HUD
      const h = fs * 14 + L.ty.tiny * 9;
      const atTop = screen !== 'play' || (!L.portrait && (phase === 'end' || phase === 'card'));   // modals own the middle; portrait has room below them
      const rest = atTop ? L.pad + L.safe.top + (screen !== 'play' ? L.btn * 0.8 + L.pad * 0.5 : 0) : H - L.pad - L.safe.bottom - L.btn * 1.4 - h;
      const y = atTop ? -h + (h + rest) * s : H + (rest - H) * s;
      R.panel(W / 2 - w / 2, y, w, h, { unit: fs, fill: 'rgba(40,30,70,0.95)', border: COL.gold });
      R.text(head, W / 2, y + fs * 4, { size: fs, color: COL.gold, align: 'center' });
      R.text(sub, W / 2, y + fs * 13, { size: L.ty.tiny, color: COL.text, align: 'center' });
    }
    if (rankUp) drawRankUp();
    if (flash > 0) { ctx.fillStyle = 'rgba(255,255,255,' + Math.min(1, flash) + ')'; ctx.fillRect(0, 0, W, H); }
    if (fade) { const a = fade.t < fade.dur / 2 ? fade.t / (fade.dur / 2) : 1 - (fade.t - fade.dur / 2) / (fade.dur / 2); ctx.fillStyle = 'rgba(4,5,16,' + clamp(a, 0, 1) + ')'; ctx.fillRect(0, 0, W, H); }
    if (DEBUG && !/[?&]dbgui=0/.test(location.search)) drawDebug();
  }

  function drawDebug() {
    const { fs } = L;
    const s = 1;
    const lines = ['FPS ' + Math.round(fps) + '  ' + screen + '/' + phase + '  BUF ' + R.bw + 'X' + R.bh];
    if (debugShot && !birds) {
      const d = debugShot, p = d.params || {};
      lines.push('POWER ' + Math.round(d.power * 100) + '%  ' + (d.key ? 'KEYS' : 'SWIPE'));
      lines.push('TEMPO ' + d.tempoSpeed.toFixed(1) + '/S  ' + Math.round(d.downMs) + 'MS  PAUSE ' + Math.round(d.pause * 1000) + 'MS  ERR ' + d.te.toFixed(2));
      lines.push('PATH SWIPE ' + d.raw.toFixed(1) + ' DEG (+R)  CURVE ' + d.eff.toFixed(1) + '  DEADZONE ' + S.pathDeadzone);
      if (p.speed) lines.push('SPD ' + p.speed.toFixed(1) + 'YPS  LAUNCH ' + p.launch.toFixed(1) + '  SPIN ' + Math.round(p.back) + '  SIDE ' + Math.round(p.side));
      if (lastShot) lines.push('CARRY ' + lastShot.carry + '  TOTAL ' + lastShot.total + '  APEX ' + (ball ? ball.maxZ.toFixed(1) : '-'));
    }
    lines.push('KEYS: N HOLE  C +500  X +XP  G GREEN  B BUNKER  T TAP-IN  U UNLOCK');
    const y0 = screen === 'play' ? L.pad + L.safe.top + L.fs * 46 : L.H - (lines.length + 1) * 9 * s - L.pad - L.safe.bottom;
    R.panel(L.pad, y0 - s * 3, Math.min(L.W - L.pad * 2, 420), lines.length * 9 * s + s * 6, { unit: s, fill: 'rgba(0,0,0,0.65)' });
    lines.forEach((ln, i) => R.text(ln, L.pad + s * 3, y0 + i * 9 * s, { size: s, color: '#9effa0', shadow: false }));
  }

  // ================================================================ LOOP
  let lastT = 0;
  function frame(ts) {
    const t = ts / 1000;
    let dt = lastT ? t - lastT : 1 / 60;
    lastT = t;
    if (dt > 0) fps += (1 / dt - fps) * 0.05;
    dt = Math.min(dt, 1 / 20);
    // held UI buttons (aim)
    if (pressedBtn && pressedBtn.opts.onHold) aimHoldDir = pressedBtn.opts.holdDir || 0;
    if (SHEET) { R.swingSheet({ look: golferLook('driver'), tier: SHEET.tier, mids: SHEET.mids, h: SHEET.h }); R.present(); requestAnimationFrame(frame); return; }
    update(dt);
    layout();
    uiButtons = [];
    if (screen === 'menu') drawMenu();
    else if (screen === 'shop') drawShop();
    else if (screen === 'awards') drawAwards();
    else if (screen === 'gallery') drawGallery(dt);
    else if (screen === 'play' && hole) drawPlay(dt);
    drawOverlays();
    R.present();   // the single integer upscale of the finished game-pixel frame
    requestAnimationFrame(frame);
  }

  function boot() {
    load();
    if (refundNote) toasts.push({ head: 'SPIN GROOVES REFUNDED', sub: 'SPIN CONTROL IS ON CLUB SETS NOW', coins: refundNote, t: 0 });
    canvas = document.getElementById('game');
    Render.init(canvas);
    Physics.calibrate();
    if (!themeUnlocked(save.theme)) save.theme = 'coastal';
    window.addEventListener('resize', () => { Render.resize(); });
    // save whenever the tab is hidden or closed (phones kill background tabs without warning)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persist(); });
    window.addEventListener('pagehide', persist);
    window.addEventListener('orientationchange', () => setTimeout(() => Render.resize(), 200));
    canvas.addEventListener('pointerdown', onDown, { passive: false });
    canvas.addEventListener('pointermove', onMove, { passive: false });
    canvas.addEventListener('pointerup', onUp, { passive: false });
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    window.addEventListener('keydown', e => onKey(e, true));
    window.addEventListener('keyup', e => onKey(e, false));
    window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; if (swing && swing.mode === 'key') cancelSwing(); });
    layout();
    ensureMenuCourse();
    const ld = document.getElementById('loading'); if (ld) ld.remove();
    if (DEBUG) window.__pt = { box: id => { const b = uiButtons.find(b => b.id === id); return b ? { x: b.x, y: b.y, w: b.w, h: b.h, ps: R.PS } : null; }, ids: () => uiButtons.map(b => b.id), btn: id => { const b = uiButtons.find(b => b.id === id); return b ? [(b.x + b.w / 2) * R.PS, (b.y + b.h / 2) * R.PS] : null; }, get shot() { return debugShot; }, get last() { return lastShot; }, get ball() { return ball; }, get phase() { return phase; }, get setup() { return setup; }, get anim() { return anim; }, get strokes() { return strokes; }, get birds() { return birds; }, get tapIn() { return tapIn; }, get react() { return react; }, get save() { return save; }, get rankUp() { return rankUp; }, get fps() { return fps; }, get planMs() { return planMs; }, sound: Sound, simShot, openGallery,
      // place the ball d yards short of the pin (straight down the range line) with a club; swing at an exact power
      place: (d, clubId, o) => { o = o || {}; ball.x = hole.pin.x; ball.y = hole.pin.y - d; setupShot(); setup.putting = false; setup.club = CLUBS.findIndex(c => c.id === clubId); setup.aim = Math.atan2(hole.pin.x - ball.x, hole.pin.y - ball.y); setup.aimManual = true; setup.spin = o.spin || 0; setup.shapeV = o.v || 0; setup.plan = null; updatePrediction(); return setup.plan; },
      // real hole: ball d yards from the pin toward the tee, auto aim (wind/slope corrected), club forced
      placeHole: (d, clubId) => { const ux = -hole.pin.x, uy = -hole.pin.y, l = Math.hypot(ux, uy); ball.x = hole.pin.x + ux / l * d; ball.y = hole.pin.y + uy / l * d; strokes = 0; setupShot(); setup.putting = false; setup.club = CLUBS.findIndex(c => c.id === clubId); setup.aimManual = false; setup.plan = null; autoAim(); return setup.plan; },
      get wind() { return hole.wind; }, get pin() { return hole.pin; }, get lie() { return setup.lie; },
      hit: (p, te, path) => resolveSwing({ power: p, te: te || 0, rawPath: path || 0, tempoSpeed: 8, downTime: 0.1, pause: 0 }) };
    requestAnimationFrame(frame);
  }

  return { boot };
})();

window.addEventListener('load', () => Game.boot());
