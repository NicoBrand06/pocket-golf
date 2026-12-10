'use strict';
/* ===========================================================================
   POCKET TOUR · data.js
   Every tuning value in the game lives in this file.

   FEEL TUNING QUICK MAP
   - DATA.SWING.pullFullFrac ........ swipe sensitivity (how far = 100% power)
   - DATA.SWING.tempo* .............. tempo window (FAST / PERFECT / SLOW)
   - DATA.SWING.path* ............... path window (DRAW / STRAIGHT / FADE ...)
   - DATA.CLUBS[].carry ............. club carry distances (yards)
   - DATA.CLUB_SETS ................. club tiers (Rental .. Tour): distance, forgiveness, Spin Control
   - DATA.PUTT ...................... putting swipe + distance
   - DATA.PHYSICS / DATA.SURFACES ... ball flight, bounce and roll
   =========================================================================== */
const DATA = {
  VERSION: 1,
  // localStorage keys. "arcade_wallet" is shared with other arcade_ games.
  STORAGE: { save: 'arcade_pockettour', wallet: 'arcade_wallet' },

  /* ---------------------------------------------------------------- STYLE
     One pixel grid for the whole game (see the style guide in render.js).
     The frame is drawn at ~shortSide game pixels on the short screen edge,
     then upscaled ONCE by a whole number (no smoothing). Everything else -
     sprites, golfer, ball, UI, effects - is drawn 1:1 on that grid. */
  STYLE: {
    shortSide: 360,          // target game pixels on the short side of the screen
    maxPixels: 340000,       // cap on buffer size (bigger pixel if exceeded, for speed)
    outline: '#161222',      // 1px outline on objects (trees/rocks tint theirs from their own darkest tone)
    outlineMinPx: 5,         // objects smaller than this get no outline
    tones: 3,                // shading tones per material: dark / base / light
    light: 'top-left',       // light direction for all shading
    ditherLevels: 16,        // translucency = 4x4 ordered dither, never alpha
  },

  /* ---------------------------------------------------------------- AIM VIEW
     The bird's-eye aim view opens zoomed on the landing spot. FULL HOLE shows
     the whole hole; reopening the view always goes back to the zoom. */
  AIMVIEW: {
    spanYds: 40,             // yards framed across the short side of the map, centred on the landing ring
  },

  /* ---------------------------------------------------------------- TYPE
     The only text sizes in the game. Each is a target cap height in CSS px;
     it is turned into a whole-pixel font scale for the current pixel grid
     (so sizes stay crisp), then kept in order tiny <= label <= head < big. */
  TYPE: {
    tiny: 9,                 // small labels (HI / LO, TAP MAP, sub-captions)
    label: 13,               // normal labels, HUD, buttons
    head: 20,                // screen titles, hole name
    big: 40,                 // big moments: BIRDIE!, final score, PLAY
    headMaxStep: 1.5,        // head is never more than this x label (keeps lines from colliding)
    labelPerRows: 300,       // label scale is at most screen height (game px) / this: short screens get smaller text
    bigPerRows: 80,          // same cap for the big size
  },

  /* ---------------------------------------------------------------- SWING */
  SWING: {
    // --- Sensitivity -------------------------------------------------------
    pullFullFrac: 0.24,      // a 100% backswing = this fraction of screen height
    pullFullMinPx: 110,      // ...but never shorter than this (px)
    pullFullMaxPx: 250,      // ...or longer than this (px)
    overswingMax: 1.15,      // pull up to 115% (the red "overswing" zone)
    overswingDistBonus: 0.6, // +carry per unit past 100%  (115% => +9%)
    overswingErrorMult: 4,   // curve growth per unit past 100% (115% => x1.6)
    powerCurve: 1.5,         // power = (pull / full pull) ^ this, up to 100%: short pulls get finer control
                             // (a 40% pull = 25% power), a full pull is still 100%. 1 = the old straight line. Not used for putts
    minPower: 0.05,          // pulls shorter than this fraction of a full backswing are ignored
    reversePx: 9,            // upward move (px) that starts the downswing
    abortUpFrac: 0.45,       // releasing early still swings if this much of the way up

    // --- Tempo ------------------------------------------------------------
    // Tempo = downswing speed, measured in "full backswings per second" so it
    // does not depend on how far you pulled.  A full pull flicked back in
    // 0.12 s = 8.3.   Inside [perfectMin, perfectMax] = PERFECT.
    // Tempo only costs DISTANCE. It never changes direction.
    tempoPerfectMin: 3.5,
    tempoPerfectMax: 16.0,
    tempoFastLimit: 40.0,    // error reaches 100% (very FAST) here
    tempoSlowLimit: 1.0,     // error reaches 100% (very SLOW) here
    transitionMaxPause: 0.7, // seconds you may hang at the top before it counts as SLOW
    tempoDistLoss: 0.10,     // carry lost at 100% tempo error

    // --- Path (curve only, the ball ALWAYS starts on your aim line) --------
    // Path = angle (deg) of your upward flick from straight up.
    //   flick drifts RIGHT -> ball curves RIGHT (fade, then slice)
    //   flick drifts LEFT  -> ball curves LEFT  (draw, then hook)
    pathDeadzone: 2.5,       // +/- degrees that still count as dead STRAIGHT (zero curve). Small on purpose: a lazy swipe curves
    pathSign: -1,            // full swings: flick drifting LEFT (out-to-in) = fade/slice, RIGHT (in-to-out) = draw/hook. +1 flips it
    pathRampDeg: 2,          // past the dead zone, curve eases in over this many degrees (short, so 3-5 deg already bends a little)
    pathShapeMax: 15,        // DRAW/FADE up to this angle, HOOK/SLICE beyond
    pathMaxDeg: 40,          // clamp
    curvePerDeg: 95,         // sidespin rpm per degree past the dead zone  <- main curve amount
    loftCurveExp: 0.6,       // irons/wedges carry more backspin, which mutes sidespin: side rpm x (clubSpin/2600)^this
    perfectPathMax: 2.5,     // flick within this AND tempo perfect => PERFECT strike
    perfectBonus: 0.03,      // +3% carry for a PERFECT strike

    // --- Swing animation -----------------------------------------------------
    downswingAnim: 0.14,     // seconds the downswing takes on screen after you flick
    hitStop: 0.07,           // tiny freeze at impact
    finishTime: 0.75,        // seconds from impact to the held finish

    // --- Keyboard (hold SPACE, release; arrows add path error) -------------
    keyFullTime: 0.95,       // seconds of holding to reach 100%
    keyOverTime: 0.45,       // extra seconds to reach overswing max
    keyPathStep: 5,          // degrees per arrow tap during the swing
    keyHoldSlow: 0.5,        // hanging at max longer than this => SLOW tempo
    keyMinTime: 0.15,        // releasing faster than this => FAST tempo
  },

  /* ----------------------------------------------------------------- PUTT */
  PUTT: {
    pullScale: 0.6,          // putting swipe is 60% the length of a full swing
    maxDistYd: 22,           // flat-green roll distance at 100% (66 ft)
    overswingMax: 1.12,
    tempoDistError: 0.08,    // +/- distance at 100% tempo error
    pathDegPerDeg: 0.15,     // putts only: degrees off-line per degree past the dead zone
    deadzone: 5,             // +/- degrees of flick wobble ignored on putts
    tapInFt: 2,              // any ball on the green this close (feet) is tapped in automatically (+1 stroke)
  },

  /* ---------------------------------------------------------------- CLUBS */
  // carry: yards for a 100% perfect swing (no wind, flat, fairway lie)
  // launch: degrees, spin: backspin rpm, err: curve scale (bigger = less forgiving)
  CLUBS: [
    { id: 'DR', name: 'DRIVER',  carry: 250, launch: 11.5, spin: 2600, err: 1.1,  reticle: 7 },
    { id: '3W', name: '3 WOOD',  carry: 226, launch: 12.5, spin: 3400, err: 1.10, reticle: 6 },
    { id: '5I', name: '5 IRON',  carry: 192, launch: 14.0, spin: 5000, err: 1.05, reticle: 5 },
    { id: '6I', name: '6 IRON',  carry: 179, launch: 15.5, spin: 5800, err: 1.00, reticle: 4.5 },
    { id: '7I', name: '7 IRON',  carry: 166, launch: 17.0, spin: 6600, err: 1.00, reticle: 4.2 },
    { id: '8I', name: '8 IRON',  carry: 153, launch: 19.0, spin: 7400, err: 0.95, reticle: 4 },
    { id: '9I', name: '9 IRON',  carry: 140, launch: 21.5, spin: 8200, err: 0.92, reticle: 3.6 },
    { id: 'PW', name: 'P WEDGE', carry: 124, launch: 25.0, spin: 9000, err: 0.88, reticle: 3.2 },
    { id: 'GW', name: 'G WEDGE', carry: 108, launch: 28.0, spin: 9400, err: 0.86, reticle: 3.1, spinExp: 1.5 },
    { id: 'SW', name: 'S WEDGE', carry: 96,  launch: 31.0, spin: 9800, err: 0.85, reticle: 3, sandWedge: true, spinExp: 1.1 },
    { id: 'LW', name: 'L WEDGE', carry: 70,  launch: 38.0, spin: 10400, err: 0.84, reticle: 2.8, lobWedge: true, spinExp: 0.9 },   // the chipping club: high, soft, little roll
    { id: 'PT', name: 'PUTTER',  carry: 0,   launch: 0,    spin: 0,    err: 0.6,  putter: true },
  ],
  /* ---- CLUB SETS (tiers): the whole bag. Everyone starts with RENTAL clubs.
     dist:  x carry for every club          err:  x curve from a crooked swipe (bigger = less forgiving)
     spinControl: how much of the spin ball you can use (0.15 = only the middle 15%, 1 = all of it) */
  CLUB_SETS: [
    { id: 'rental', name: 'RENTAL SET', price: 0,    dist: 0.94, err: 1.30, spinControl: 0.15 },
    { id: 'club',   name: 'CLUB SET',   price: 400,  dist: 0.97, err: 1.12, spinControl: 0.45 },
    { id: 'pro',    name: 'PRO SET',    price: 1200, dist: 1.00, err: 1.00, spinControl: 0.75 },
    { id: 'tour',   name: 'TOUR SET',   price: 3000, dist: 1.02, err: 0.88, spinControl: 1.00 },
  ],
  /* ---- BACKSPIN vs SWING SIZE: a club's spin (above) is for a FULL swing. Shorter swings make
     less:  spin = club spin x max(min, (carry / full carry) ^ exp).  exp 1.75 => a 50% swing has
     ~30% of the spin, a 20-yard wedge chip ~4%, so chips release and roll out. */
  SPIN_POWER: { exp: 1.75, min: 0.03 },   // a club's own spinExp overrides exp (lofted wedges keep more spin on short swings)
  DRIVER_OFF_DECK: 0.9,      // driver from fairway/rough: x carry
  SAND_WEDGE_LIE: 0.92,      // SW from sand ignores most of the sand penalty

  /* -------------------------------------------------------------- PREVIEW */
  /* Shot preview: the blue power line, the bird's-eye roll-out line and the 3D "hologram" all come
     from ONE prediction of flight + bounces + roll (club, power, spin, shape, wind, lie, slope). */
  PREVIEW: {
    holo: true,              // default for the 3D hologram (players can switch it off in the pause menu)
    holoMaxYds: 60,          // shown for shots shorter than this...
    holoClubs: ['GW', 'SW', 'LW'],   // ...and always for these clubs
    rollOutMinSet: 0,        // roll-out line + resting ghost need this club set or better (0 = RENTAL = everyone).
                             // Raise it (e.g. 2 = PRO SET) to make the roll-out a perk instead of free forever
    color: '#8ff4ff',        // the hologram's one colour (light cyan)
    replanEvery: 0.08,       // seconds: while you hold an aim button the full plan is re-solved at most this often
  },

  /* -------------------------------------------------------------- SHAPING */
  /* ---- SHOT SHAPE PAD: continuous. h = -1 full draw .. +1 full fade, v = -1 full low .. +1 full high.
     Every value below is the effect at the EDGE of the pad; it scales linearly toward the center.
     Swing-path error from the swipe is added on top of the chosen shape. */
  SHAPING: {
    draw: { side: -620, carry: 1.0,  spin: 0.9 },     // side = sidespin rpm (curve only, no start-line change)
    fade: { side: 620,  carry: 0.97, spin: 1.1 },
    high: { launch: 4.5, spin: 1.12, carry: 0.95, wind: 1.3 },   // carries shorter, catches more wind
    low:  { launch: -4,  spin: 0.75, carry: 0.98, wind: 0.65 },  // under the wind, less spin = rolls out more
    dispersion: 0.3,     // swing error x (1 + this) at full shape (both axes maxed)
    snap: 0.08,          // values closer than this to center snap to 0 (easy straight / normal)
  },
  /* ---- BALL SPIN PICKER: s = +1 full topspin (more roll) .. -1 full backspin (check / spin back) */
  SPIN_PICK: {
    maxRpm: 4200,        // landing spin at full authority on a full-spin club (wedge)
    clubRef: 7000,       // a club's base spin / this = how much it can use (driver ~0.4, wedge 1)
    clubMin: 0.3,
    // how much of this range you may use = the club set's spinControl (CLUB_SETS)
    flight: 0.12,        // small effect in the air: backspin flies a touch higher, topspin lower
  },

  /* -------------------------------------------------------------- PHYSICS */
  // Units: yards, seconds, rpm.
  PHYSICS: {
    dt: 1 / 120,
    gravity: 10.73,          // yd/s^2
    drag: 0.0040,            // quadratic drag coefficient (1/yd)
    lift: 0.0034,            // magnus lift coefficient
    spinSat: 3000,           // rpm at which lift is half-saturated
    spinDecay: 0.08,         // per second
    mphToYps: 0.4889,
    windPush: 0.06,          // extra arcade push from the wind (per yd/s of wind)
    windMinFactor: 0.45,     // wind strength at ground level (grows with height)
    windHeightRef: 22,       // yards up where full wind applies
    bounceMinVz: 1.1,        // below this vertical speed the ball starts rolling
    spinCheck: 1.6,          // yd/s of speed removed per 1000rpm backspin on first bounce (x surface grip)...
    softLanding: 14,         // yd/s of LANDING VERTICAL speed: softer/shallower landings lose less speed on the bounce...
    softLandingMin: 0.1,
    softAngle: [20, 40],     // landing angle (deg): at/below the first a soft landing skids fully, at/above the second it digs in (lob wedge)     // ...down to this fraction of the usual loss (chips skid and release; full shots land harder than this)
    checkFriction: 0.9,     // ...but never more than this x grip x (1 + bounce) x landing vertical speed:
                             // a steep landing (full wedge) can bite, a shallow soft one (chip) can't, so it releases
    spinBackMax: 0.25,       // max spin-back as a fraction of landing speed
    topspinMax: 0.35,        // max extra release speed from topspin on the first bounce
    sideKick: 0.35,          // sideways kick on first bounce per 1000rpm sidespin
    slopeGravity: 1.0,
    maxRollTime: 22,
    cupRadius: 0.075,        // capture radius (yd)  (real cup = 0.059)
    cupMaxSpeed: 1.75,       // faster than this lips out
    lipSpeed: 3.2,
    dunkRadius: 0.16,        // flying straight in
    treeDamp: 0.3,
    flightTimeScale: 1.7,    // playback speed of the ball flight (1 = real time)
    rollTimeScale: 1.25,
    puttTimeScale: 1.15,
    fastForward: 3.5,        // tap during flight
  },

  /* ------------------------------------------------------------- SURFACES */
  // lie: power multiplier from this lie,  spin: backspin multiplier
  // rest: bounce restitution, keep: horizontal speed kept per bounce,
  // grip: how well backspin bites, roll0/roll2: rolling friction (const + v^2)
  SURFACES: [
    /*0 OOB   */ { name: 'OUT OF BOUNDS', lie: 1.0,  spin: 1.0,  rest: 0.3,  keep: 0.6,  grip: 0.5, roll0: 6,    roll2: 0.1, oob: true },
    /*1 ROUGH */ { name: 'ROUGH',         lie: 0.86, spin: 0.55, rest: 0.2,  keep: 0.45, grip: 0.3, roll0: 7.0,  roll2: 0.15 },
    /*2 FAIRW */ { name: 'FAIRWAY',       lie: 1.0,  spin: 1.0,  rest: 0.3,  keep: 0.65, grip: 0.65, roll0: 2.6, roll2: 0.08 },
    /*3 FRING */ { name: 'FRINGE',        lie: 0.96, spin: 0.9,  rest: 0.27, keep: 0.62, grip: 0.8, roll0: 1.5,  roll2: 0.09 },
    /*4 GREEN */ { name: 'GREEN',         lie: 1.0,  spin: 1.0,  rest: 0.26, keep: 0.65, grip: 1.0, roll0: 0.75, roll2: 0.05 },
    /*5 SAND  */ { name: 'SAND',          lie: 0.68, spin: 0.6,  rest: 0.05, keep: 0.22, grip: 0.2, roll0: 16,   roll2: 0.3 },
    /*6 WATER */ { name: 'WATER',         hazard: true },
    /*7 TEE   */ { name: 'TEE',           lie: 1.0,  spin: 1.0,  rest: 0.3,  keep: 0.65, grip: 0.65, roll0: 2.6, roll2: 0.08 },
    /*8 DEEP  */ { name: 'DEEP ROUGH',    lie: 0.72, spin: 0.4,  rest: 0.15, keep: 0.4,  grip: 0.2, roll0: 11,   roll2: 0.2 },
    /*9 DIRT  */ { name: 'FAIRWAY',       lie: 1.0,  spin: 1.0,  rest: 0.3,  keep: 0.65, grip: 0.65, roll0: 2.6, roll2: 0.08 },
    /*10 VOID */ { name: 'THE VOID',      hazard: true },
    /*11 BEACH*/ { name: 'BEACH',         lie: 0.68, spin: 0.6,  rest: 0.05, keep: 0.22, grip: 0.2, roll0: 16,   roll2: 0.3, sand: true },
  ],

  /* --------------------------------------------------------------- COURSE */
  COURSE: {
    holes: 18,
    parPattern: [4, 4, 3, 5, 4, 3, 4, 5, 4, 4, 3, 5, 4, 4, 3, 4, 5, 4],
    len: { 3: [135, 205], 4: [330, 440], 5: [480, 555] },
    fairwayHalf: [13, 19],
    roughWidth: 15,
    oobLat: 58,
    greenR: [11, 15],
    doglegChance: 0.6,
    doglegOffset: [18, 40],
    maxOverPar: 5,           // pick up after par + this many strokes
  },

  MODES: {
    quick: { holes: 3, label: 'QUICK 3' },
    front: { holes: 9, label: 'FRONT 9' },
    full:  { holes: 18, label: 'FULL 18' },
  },

  /* ---------------------------------------------------------------- COINS */
  COINS: {
    holeInOne: 250, albatross: 150, eagle: 80, birdie: 35, par: 15, bogey: 6, other: 2,
    roundComplete: 25, underParRound: 50, perHoleRound: 3,
    longDriveYds: 280, longDrive: 15,
    chipIn: 20, longPuttFt: 25, longPutt: 10,
    dailyComplete: 40, dailyUnderPar: 40,
    rangeShot: 0,
  },

  /* ----------------------------------------------------------------- SHOP */
  UPGRADES: [
    { id: 'dist',  name: 'CLUB DISTANCE', desc: '+2% CARRY PER LEVEL',   per: 0.02, max: 5, prices: [150, 300, 500, 800, 1200] },
    { id: 'forg',  name: 'FORGIVENESS',   desc: '-8% SWING ERROR',       per: 0.08, max: 5, prices: [120, 250, 450, 700, 1000] },
  ],
  BALLS: [
    { id: 'range',   name: 'RANGE BALL', desc: 'STANDARD',                 price: 0,   dist: 1.0,   spin: 1.0,  wind: 1.0,  color: '#ffffff' },
    { id: 'bomber',  name: 'BOMBER',     desc: '+3% DIST  -SPIN',          price: 250, dist: 1.03,  spin: 0.88, wind: 1.05, color: '#ffe680' },
    { id: 'control', name: 'CONTROL',    desc: '+15% SPIN  -15% WIND',     price: 300, dist: 0.99,  spin: 1.15, wind: 0.85, color: '#9fe8ff' },
    { id: 'tour',    name: 'TOUR X',     desc: '+2% DIST +10% SPIN -10% WIND', price: 900, dist: 1.02, spin: 1.1, wind: 0.9, color: '#ffb0d0' },
  ],
  TRAILS: [
    { id: 'none',    name: 'TRACER',  desc: 'CLASSIC WHITE LINE', price: 0,   colors: ['#ffffff'] },
    { id: 'comet',   name: 'COMET',   desc: 'ICY BLUE TAIL',      price: 200, colors: ['#e8f8ff', '#7fd4ff', '#3a7cff'] },
    { id: 'fire',    name: 'FIRE',    desc: 'HOT HOT HOT',        price: 300, colors: ['#fff3a0', '#ffb030', '#ff4a20'], sparks: true },
    { id: 'sparkle', name: 'SPARKLE', desc: 'GLITTER DUST',       price: 400, colors: ['#ffffff', '#ffe066', '#ff9ff3'], sparks: true },
    { id: 'rainbow', name: 'RAINBOW', desc: 'ALL OF THEM',        price: 600, colors: ['#ff5a5a', '#ffb347', '#fff275', '#7ce07c', '#59c3ff', '#b28dff'] },
  ],
  // ---------------------------------------------------------------- PLAYER LEVEL & SWING RANK
  // XP earned for play. LEVELS[i] = total XP needed to reach level i + 1.
  XP: {
    hole: 6,                 // every hole finished
    ace: 60, eagle: 30, birdie: 14, par: 6, bogey: 2,   // bonus by score
    perfect: 2,              // PERFECT strike
    round: 25, perHoleRound: 3, daily: 30,
    rangeShot: 1, rangeCap: 40,   // range XP per shot, capped per visit
  },
  LEVELS: [0, 60, 150, 270, 420, 600, 820, 1080, 1380, 1720, 2100, 2550, 3050, 3600, 4200, 4900, 5650, 6500, 7400, 8400],
  // Swing rank = which swing animation you have, unlocked by level.
  // Perks are kept small on purpose so skill still decides most shots:
  //   tempoWiden: the PERFECT tempo window gets this much wider at both ends (0.10 = 10%)
  //   dist:       extra carry on full shots (0.02 = +2%)
  SWING_RANKS: [
    { id: 'hacker',  name: 'WEEKEND HACKER', level: 1,  tempoWiden: 0.00, dist: 0.00, desc: 'SHORT, STIFF AND ALL ARMS. FALLS OFF THE FINISH.' },
    { id: 'club',    name: 'CLUB PLAYER',    level: 3,  tempoWiden: 0.05, dist: 0.01, desc: 'FULLER TURN, DECENT TEMPO, SIMPLE FINISH.' },
    { id: 'scratch', name: 'SCRATCH GOLFER', level: 6,  tempoWiden: 0.10, dist: 0.02, desc: 'FULL SHOULDER TURN, SMOOTH TRANSITION, BALANCED.' },
    { id: 'tour',    name: 'TOUR PRO',       level: 10, tempoWiden: 0.15, dist: 0.03, desc: 'WIDE ARC, HIPS LEAD, POWERFUL RELEASE, HIGH FINISH.' },
    { id: 'elite',   name: 'ELITE',          level: 15, tempoWiden: 0.20, dist: 0.04, desc: 'HUGE TURN, EXPLOSIVE HIPS, WHIP RELEASE, HELD FINISH.' },
  ],

  OUTFITS: [
    { id: 'classic', name: 'CLASSIC',   price: 0,   shirt: '#f2efe6', pants: '#34446a', shoes: '#ffffff' },
    { id: 'sunset',  name: 'SUNSET',    price: 120, shirt: '#ff7a59', pants: '#f2e6c8', shoes: '#ffffff' },
    { id: 'mint',    name: 'MINT',      price: 120, shirt: '#7fe0b8', pants: '#2b2f3a', shoes: '#f2f2f2' },
    { id: 'royal',   name: 'ROYAL',     price: 200, shirt: '#4a5fd8', pants: '#f2f2f2', shoes: '#222222' },
    { id: 'retro',   name: 'RETRO',     price: 250, shirt: '#f4d03f', pants: '#8b3a3a', shoes: '#ffffff' },
    { id: 'tuxedo',  name: 'CRIMSON',   price: 400, shirt: '#d62f3a', pants: '#1c1c22', shoes: '#111111' },
  ],
  HATS: [
    { id: 'cap',     name: 'CAP',       price: 0,    color: '#2a3a5a' },
    { id: 'none',    name: 'NO HAT',    price: 0,    color: null },
    { id: 'visor',   name: 'VISOR',     price: 100,  color: '#ffffff' },
    { id: 'bucket',  name: 'BUCKET',    price: 150,  color: '#c8b48a' },
    { id: 'beanie',  name: 'BEANIE',    price: 150,  color: '#e05a8a' },
    { id: 'cowboy',  name: 'COWBOY',    price: 250,  color: '#8a5a32' },
    { id: 'crown',   name: 'CROWN',     price: 1500, color: '#ffd23f' },
  ],
  SKINS: [
    { id: 'steel',  name: 'STEEL',  price: 0,   shaft: '#c8ccd4', head: '#8a9099' },
    { id: 'black',  name: 'STEALTH',price: 150, shaft: '#3a3a44', head: '#1a1a22' },
    { id: 'neon',   name: 'NEON',   price: 400, shaft: '#39ff9f', head: '#ff3ad0' },
    { id: 'gold',   name: 'GOLD',   price: 600, shaft: '#ffd75a', head: '#e0a020' },
  ],

  /* --------------------------------------------------------- ACHIEVEMENTS */
  ACHIEVEMENTS: [
    { id: 'firstRound', name: 'FIRST ROUND',  desc: 'FINISH A ROUND',             coins: 25 },
    { id: 'firstBirdie',name: 'BIRDIE!',      desc: 'MAKE A BIRDIE',              coins: 30 },
    { id: 'firstEagle', name: 'EAGLE EYE',    desc: 'MAKE AN EAGLE',              coins: 80 },
    { id: 'holeInOne',  name: 'ACE',          desc: 'MAKE A HOLE IN ONE',         coins: 300 },
    { id: 'drive300',   name: 'BOMBER',       desc: 'HIT A 300 YARD DRIVE',       coins: 100 },
    { id: 'underPar',   name: 'RED NUMBERS',  desc: 'FINISH A ROUND UNDER PAR',   coins: 100 },
    { id: 'chipIn',     name: 'CHIP IN',      desc: 'HOLE OUT FROM OFF THE GREEN',coins: 50 },
    { id: 'longPutt',   name: 'DRAINED IT',   desc: 'SINK A 30 FT PUTT',          coins: 50 },
    { id: 'sandHole',   name: 'BEACH BUM',    desc: 'HOLE OUT FROM A BUNKER',     coins: 100 },
    { id: 'perfect5',   name: 'METRONOME',    desc: '5 PERFECT SWINGS IN A ROW',  coins: 60 },
    { id: 'parade',     name: 'PAR PARADE',   desc: 'PAR OR BETTER ON 3 HOLES IN A ROW', coins: 40 },
    { id: 'daily',      name: 'DAILY GRIND',  desc: 'FINISH A DAILY CHALLENGE',   coins: 40 },
    { id: 'full18',     name: 'MARATHON',     desc: 'FINISH 18 HOLES',            coins: 120 },
    { id: 'shopper',    name: 'GEARED UP',    desc: 'BUY 5 ITEMS',                coins: 50 },
    { id: 'allThemes',  name: 'GLOBETROTTER', desc: 'UNLOCK EVERY COURSE',        coins: 200 },
  ],

  /* --------------------------------------------------------------- THEMES */
  // ground colours by surface id:
  // [oob, rough, fairway, fringe, green, sand, water, tee, deep, dirt, void, beach]
  THEMES: [
    {
      id: 'coastal', name: 'COASTAL LINKS', unlockRounds: 0, price: 0,
      wind: [4, 17], water: 0.35, elevation: [-4, 4], undulation: 1.6, greenSlope: [0.8, 2.2],
      treeDensity: 0.28, tuftDensity: 1.0, fairwayMul: 1.1, ocean: true,
      sprites: { trees: ['pine', 'bush', 'bush', 'rock'], tufts: ['tuft', 'tuft', 'grass'] },
      sky: ['#3d78c8', '#8cc3ec', '#e4f4f0'], fog: '#d6ecea', fogStart: 70, fogEnd: 700,
      hillsFar: '#97b9c0', hillsNear: '#7ea880', hillStyle: 'dunes', clouds: '#ffffff', cloudCount: 9,
      ground: ['#7d8f55', '#5f9142', '#86bb4e', '#77b04a', '#93d062', '#ead9a2', '#2f73ad', '#80b84c', '#b2a866', '#6e4f33', '#000000', '#f1e2b4'],
      waterLight: '#9ad8ee',
      tree: { dark: '#24503a', mid: '#3a7446', light: '#62a35a', trunk: '#6a4a32' },
      flag: '#ff4a4a', accent: '#ffe066',
    },
    {
      id: 'forest', name: 'FOREST', unlockRounds: 1, price: 300,
      wind: [0, 9], water: 0.4, elevation: [-6, 6], undulation: 1.4, greenSlope: [1.0, 2.6],
      treeDensity: 0.85, tuftDensity: 0.6, fairwayMul: 0.95,
      sprites: { trees: ['oak', 'oak', 'pine', 'birch', 'bush'], tufts: ['tuft', 'bush', 'flower'] },
      sky: ['#4f86c4', '#a6cde4', '#eaf2dc'], fog: '#d4e4cc', fogStart: 60, fogEnd: 600,
      hillsFar: '#7aa58a', hillsNear: '#3f7048', hillStyle: 'treeline', clouds: '#ffffff', cloudCount: 7,
      ground: ['#3d6a36', '#477f39', '#6daf48', '#64a645', '#80c75a', '#e6d9aa', '#2c6a8a', '#69a947', '#35602f', '#5e4630', '#000000', '#e6d9aa'],
      waterLight: '#86c8de',
      tree: { dark: '#1f4428', mid: '#2f6a36', light: '#5c9e48', trunk: '#5a3e2a' },
      flag: '#ffd23f', accent: '#b8f06a',
    },
    {
      id: 'desert', name: 'DESERT', unlockRounds: 3, price: 500,
      wind: [0, 12], water: 0.22, elevation: [-5, 5], undulation: 1.8, greenSlope: [1.0, 2.6],
      treeDensity: 0.4, tuftDensity: 0.7, fairwayMul: 0.9, waste: true,
      sprites: { trees: ['cactus', 'cactus', 'rock', 'palm', 'rock'], tufts: ['scrub', 'rock', 'scrub'] },
      sky: ['#2f6cc4', '#93c4ec', '#f7dfb2'], fog: '#f0dab4', fogStart: 90, fogEnd: 800,
      hillsFar: '#d8a272', hillsNear: '#b8744a', hillStyle: 'mesa', clouds: '#fff8ee', cloudCount: 4,
      ground: ['#cfa572', '#93a050', '#8fbd4e', '#84b54c', '#9bd160', '#efcf92', '#2f8fae', '#8ab94c', '#dbb57e', '#8a5a3a', '#000000', '#efcf92'],
      waterLight: '#8fe4ea',
      tree: { dark: '#2e6a3a', mid: '#4a8c4a', light: '#7cbc5c', trunk: '#7a5232' },
      flag: '#3a6aff', accent: '#ffb347',
    },
    {
      id: 'mountain', name: 'MOUNTAIN', unlockRounds: 5, price: 800,
      wind: [3, 15], water: 0.3, elevation: [-14, 12], undulation: 2.6, greenSlope: [1.2, 3.0],
      treeDensity: 0.75, tuftDensity: 0.7, fairwayMul: 0.95,
      sprites: { trees: ['pine', 'pine', 'pine', 'rock'], tufts: ['tuft', 'rock', 'flower'] },
      sky: ['#2c60ae', '#80aee2', '#e6f0f8'], fog: '#dce8f0', fogStart: 80, fogEnd: 900,
      hillsFar: '#9cb0d0', hillsNear: '#4b7658', hillStyle: 'peaks', clouds: '#ffffff', cloudCount: 8,
      ground: ['#5f7f4a', '#4f8240', '#72aa4c', '#68a248', '#82c35a', '#e3d8b6', '#2b6c9e', '#6ea64a', '#3f6e3d', '#6a4c34', '#000000', '#e3d8b6'],
      waterLight: '#84cce8',
      tree: { dark: '#1a3e2c', mid: '#2a5c3a', light: '#4a8a52', trunk: '#5a3e2a' },
      flag: '#ff6a2a', accent: '#8fd8ff',
    },
    {
      id: 'night', name: 'NIGHT COURSE', unlockRounds: 8, price: 1200, night: true,
      wind: [0, 10], water: 0.35, elevation: [-5, 5], undulation: 1.5, greenSlope: [1.0, 2.6],
      treeDensity: 0.55, tuftDensity: 0.5, fairwayMul: 1.0,
      sprites: { trees: ['oak', 'pine', 'lamp', 'bush'], tufts: ['tuft', 'firefly'] },
      sky: ['#05081c', '#121a44', '#2b2a5e'], fog: '#1f2250', fogStart: 50, fogEnd: 520,
      hillsFar: '#1c2048', hillsNear: '#0e1230', hillStyle: 'dunes', clouds: '#3a3e78', cloudCount: 4,
      ground: ['#16302c', '#1d3e38', '#2b6150', '#28594a', '#36806a', '#66667e', '#0f1f4a', '#2a5e4e', '#152f2c', '#2a2a30', '#000000', '#66667e'],
      waterLight: '#4a74d0',
      tree: { dark: '#0a1c1c', mid: '#14302c', light: '#24504a', trunk: '#2a2026' },
      flag: '#ff3a9a', accent: '#5affd8',
    },
    {
      id: 'fantasy', name: 'SKY ISLES', unlockRounds: 12, price: 2000, fantasy: true,
      wind: [3, 15], water: 0.55, elevation: [-8, 8], undulation: 1.8, greenSlope: [1.0, 2.6],
      treeDensity: 0.45, tuftDensity: 0.9, fairwayMul: 1.0,
      sprites: { trees: ['mushroom', 'crystal', 'mushroom', 'pine'], tufts: ['flower', 'crystal', 'tuft'] },
      sky: ['#4a2f9a', '#b878d4', '#ffd2e2'], fog: '#f2c8e2', fogStart: 80, fogEnd: 800,
      hillsFar: '#c890d8', hillsNear: '#9a6ac0', hillStyle: 'islands', clouds: '#fff0fa', cloudCount: 10,
      ground: ['#6a4ab8', '#4fa77e', '#73d692', '#69cc8a', '#93ecaa', '#f3dcf2', '#6a4ab8', '#6fd08e', '#3f8f6c', '#8a5a7a', '#6a4ab8', '#f3dcf2'],
      waterLight: '#d0b0ff',
      tree: { dark: '#7a2a6a', mid: '#c84a8a', light: '#ff9ac8', trunk: '#f0e0d0' },
      flag: '#ffe14a', accent: '#ff9ff3',
    },
  ],
};
