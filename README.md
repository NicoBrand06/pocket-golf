# Pocket Tour

**A retro pixel-art golf game with a real swing: swipe down, flick up, and your tempo and path shape every shot. A 3-hole round takes about three minutes.**

### [▶ Play it here](https://nicobrand06.github.io/pocket-golf/)

Works on phones (touch) and laptops (mouse, or hold and release Space). No install, no account. Progress saves in your browser.

---

## The problem

Most casual browser golf games use a **slingshot**: drag back, let go. It's easy to learn, but every shot feels the same, and skill comes down to judging one drag distance.

Console golf (PGA 2K-style swing sticks) gets the feeling right. **Tempo and swing path** decide the shot, so a smooth swing feels different from a rushed one, and a hook is something *you* did. That depth usually comes with 18-hole rounds, menus and downloads.

**The goal:** bring that swing feel to the browser in a format that fits the gaps in a student's day: open a tab, play 3 holes in about 3 minutes in class, close it.

## Who it's for

College students on phones and laptops: short sessions, often one-handed, sometimes with the sound off.

## Key product decisions & trade-offs

| Decision | Why | Trade-off |
|---|---|---|
| **Swipe swing instead of slingshot** | Pull down = backswing (power), flick up = downswing. Downswing speed sets **tempo**; the flick's sideways drift sets **path**. One gesture carries three skills. | Harder to learn than a slingshot. A one-time hint overlay and forgiving tempo windows cover the first few swings. |
| **Path → curve mapping with a dead zone** | Like a real swing path, a flick that drifts left (out-to-in) fades or slices, and one that drifts right (in-to-out) draws or hooks. Only a tiny wobble (under 2.5°) is ignored, so a clean swipe goes straight but a lazy one already bends. Past that, curve ramps in quickly and is capped, so a bad swing slices instead of leaving the course. All tunable in `data.js` (`pathDeadzone`, `pathRampDeg`, `curvePerDeg`). | A small dead zone is harsher on new players. Club sets (below) soften it as you progress, and the earlier 5° zone was too forgiving. |
| **Two continuous shot controls instead of preset shot types** | A mini-joystick **shape pad** (draw ↔ fade, high ↔ low, anywhere in between) and a **spin ball** (drag up for topspin, down for backspin). One collapsible panel replaces a row of DRAW/FADE/HIGH/LOW buttons, and the aim preview updates live while dragging. | Every setting has a cost: high shots carry shorter and catch more wind, low shots roll out, heavy shaping widens dispersion, and how much of the spin ball you can use is capped by your club set's Spin Control. Swipe path error still adds on top. |
| **Club tiers: start with weak Rental clubs** | Everyone starts with a Rental set (shorter, less forgiving, Spin Control 15%). Club, Pro and Tour sets cost more and add distance, forgiveness and Spin Control (up to 100%). Better gear gives a clear reason to earn coins, and spin becomes something you unlock rather than a separate upgrade. | Gear that is too strong would beat skill, so the gaps are small (-6% to +2% distance) and a clean swipe still matters most. The old Spin Grooves upgrade was removed and refunded. |
| **Retro pseudo-3D (mode-7) view** | A behind-the-golfer view sells "real golf" far better than top-down, while running at 60 fps in plain JavaScript on a mid-range phone, with no engine or build step. | No true 3D terrain. Slopes on the green are shown with flowing dots instead. A bird's-eye map handles aiming around hazards. |
| **3-hole rounds by default** | Matches the length of a session in class. Front 9 and Full 18 are there for longer breaks. | Fewer holes per round means each hole has to be varied and readable. Courses are generated with par 3/4/5 mixes and themed hazards. |
| **Automatic tap-ins (≤ 2 ft)** | Putting out a 1-foot putt is busywork. The golfer walks up and knocks it in, and it still counts as a stroke. | Removes a (tiny) chance to miss. The distance is configurable (`PUTT.tapInFt`). |
| **Swing Rank progression** | XP from playing unlocks 5 swing tiers (Weekend Hacker → Elite). Each one *looks* better and adds a modest perk (slightly wider tempo window, +1–4% distance). Progress you can see gives a reason to come back. | Perks have to stay small so skill still matters more than grinding. |
| **One consistent pixel style** | Every sprite, the golfer, the ball and the UI share one pixel grid and palette rules, so the game reads as one world. A written style guide sits at the top of `render.js`. | The world, golfer and ball are drawn on that one grid; nothing is scaled. The golfer's swing runs on a 2D joint rig, with a `?swingsheet=1` debug page for checking every frame. |

## Metrics I'd track

- **Rounds per session**: is the 3-hole format the right length?
- **% of started rounds that finish**: where do people quit (which hole, which shot type)?
- **D1 / D7 retention**: does it become a habit between classes?
- **Swing Rank progression**: time to each tier, and the share of players reaching tier 3+. Is progression motivating, or too slow?
- Supporting: tempo/path distribution of swings (is the swing learnable?), the share of swings that use the keyboard vs. touch, shop purchases per round.

## Playtest learnings

A running log, newest last.

- **Playtest 1 (2026-12-08, 1 friend):** found it fun and engaging, said the UI is easy to use. Issue: chips stopped dead instead of rolling out. Fixed by scaling spin with swing power and landing angle.
- **Playtest 2 (2026-12-08):** the sounds didn't feel like golf. Rebuilt them all with Web Audio synthesis (no audio files): a ringing "tink" for the driver, a crisp click and turf thump for irons, a softer click for wedges, a low "tock" for the putter that gets louder with putt strength. Mishits sound duller. Also added landing thuds per surface, a sand "poof", a splash, a leaf rustle, a cup rattle, and a small cheer for birdie or better. Sound stays off by default, with a one-time hint on first launch.
- **Playtest 3 (2026-12-08):** the short game was hard to judge. Added a gap wedge and a lob wedge. Short pulls now use a power curve (pull^1.5) for finer control. The blue line on the meter now means "this pull stops the ball at the target, roll included". Added a shot preview: a dotted 3D arc with landing ring, bounces, roll-out and a ghost ball for shots under 60 yd and every wedge, plus a roll-out line on the aim map. Measured on the range at the blue line: 10/20/40 yd chips with LW, SW and PW all finished within 2 yd of the target. A 20 yd LW chip needs a 37% pull.

## Roadmap

**Now**
- Run playtests and fill in the learnings above
- Tune tempo windows and the path dead zone from real swing data

**Next**
- Lightweight analytics for the metrics above
- Daily challenge leaderboard (shareable score card)
- More course themes and hole layouts

**Later**
- Async head-to-head: play the same 3 holes as a friend
- Installable PWA with offline play
- Accessibility pass: one-button swing mode, colour-blind-safe UI

## How it was built

Built with **[Claude Code](https://claude.com/claude-code)**. I acted as the PM: I wrote the specs, playtested every build, and made the design calls (the swing model, round length, progression, art direction). Claude Code wrote the implementation.

**Tech:** vanilla JavaScript + `<canvas>`, no frameworks, no build step. It runs from `index.html` directly or from GitHub Pages.

```
index.html   page shell
data.js      every tuning value (swing feel, clubs, physics, XP, shop, style constants)
physics.js   ball flight, spin, bounce and roll
course.js    procedural holes and themes
render.js    pixel renderer (style guide at the top), golfer rig, UI primitives
game.js      game flow, swing input, HUD, menus, saves
```

**Run locally:** open `index.html` in a browser. Add `?debug=1` for the tuning overlay, or `?swingsheet=1` to see every swing frame.

**Saves:** stored in `localStorage` (`arcade_pockettour`, with a coin wallet `arcade_wallet` shared with my other arcade games).
