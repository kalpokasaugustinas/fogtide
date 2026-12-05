// fogtide adapter for the trailer kit (capture engine: trailer skill, scripts/capture.py).
// injected before the game loads; builds each shot from trailer/shots.json through the window.__fl
// test hook. shot fields used here:
//   seed, theme (summer | autumn | winter | desert | moor), cells (map size), factions (2-6),
//   prep (game s fast-forwarded before recording), speed (game speed while recording, default 1),
//   hud (true = keep the battle hud), focus ('clash' | 'center' | 'capital' | 'capital:<faction>'),
//   zmax (highest zoom in the shot: the map is rendered once at that sharpness),
//   mode 'campaign' + year, power, save (extra idle save fields: levels, gens, seats, fogs ...),
//   keys [{t, key}] (hotkeys pressed during the shot)
(() => {
  // first launch extras off: no tutorial, no intro cutscene, no music prompt
  try {
    localStorage.setItem('frontlines.tutorial', '1');
    localStorage.setItem('fogtide.introSeen', '1');
    localStorage.setItem('skipgc', 't');
  } catch { /* storage blocked */ }

  const pressed = new Set();   // keys already pressed (frame)
  let pinned = null;           // the map the boost was pinned for (a won year swaps in a new one)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // screen point (0..1 fractions of the map area) of a tile's centre at zoom 1
  function tilePoint(seg) {
    const f = window.__fl, v = f.view, c = v.canvas, wrap = document.getElementById('battle-wrap');
    return { x: (c.offsetLeft + v.sx(seg.x)) / wrap.clientWidth, y: (c.offsetTop + v.sy(seg.y)) / wrap.clientHeight };
  }

  // the busiest front: the enemy-held tile with the most armies marching at it, else the biggest army
  function clashPoint() {
    const b = window.__fl.battle, hits = new Map();
    for (const a of b.armies) {
      if (b.segs[a.to].owner === a.owner) continue;
      hits.set(a.to, (hits.get(a.to) || 0) + a.n);
    }
    let best = null, most = -1;
    for (const [seg, n] of hits) if (n > most) { most = n; best = seg; }
    if (best == null) return { x: 0.5, y: 0.5 };
    // aim between the target tile and where its attackers come from
    const from = b.armies.filter((a) => a.to === best).map((a) => b.segs[a.from]);
    const p = tilePoint(b.segs[best]);
    if (!from.length) return p;
    const q = from.map(tilePoint).reduce((s, v) => ({ x: s.x + v.x / from.length, y: s.y + v.y / from.length }), { x: 0, y: 0 });
    return { x: (p.x * 2 + q.x) / 3, y: (p.y * 2 + q.y) / 3 };
  }

  // the island's box in screen fractions: tile centres plus a margin for the tiles' own size
  function islandBox() {
    const f = window.__fl;
    if (!f.battle || !f.view) return null;
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (const seg of f.battle.segs) {
      if (seg.x == null) continue;
      const p = tilePoint(seg);
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    const m = 0.05;
    return x1 > x0 ? { x0: x0 - m, y0: y0 - m, x1: x1 + m, y1: y1 + m } : null;
  }

  window.__trailer = {
    ready: () => !!(window.__fl && window.__fl.startBattle && document.fonts.status === 'loaded'),

    async setup(s) {
      const f = window.__fl;
      const n = s.factions || 4;
      if (s.mode === 'campaign') {
        // campaign year s.year with a fresh save; the page needs ?autoplay so a bot plays your side.
        // power = your foglets' strength (the desktop cheat), so a year is won on screen in seconds
        localStorage.setItem('frontlines.idle', JSON.stringify({ stage: s.year || 5, best: s.year || 5, cleared: (s.year || 5) - 1, ...(s.save || {}) }));
        localStorage.removeItem('fogtide.battle');
        localStorage.setItem('fogtide.campaignTutorial', '1');
        f.startIdle(false);
        // the battle is built by now: refresh your side's mods so the power applies at once
        f.idle.cheatPower = s.power || 1;
        f.battle.factions[0].mods = f.idle.mods();
        f.battle.updateGrowth();
      } else {
      // every side is a bot (the player's too), so the island fights itself
      f.startBattle({
        seed: s.seed ?? 4242, theme: s.theme || 'summer', cells: s.cells || 22, neutral: [0.15, 0.35],
        factions: Array.from({ length: n }, (_, color) => ({
          ai: true, color, think: 2, personality: { build: 1, risk: 1, actions: 1, grudge: 0 },
        })),
      }, 'skirmish');
      }
      f.skipCountdown();
      f.setSpeed(0);                                 // hold still while we fast-forward
      if (s.prep) f.battle.simulate(s.prep);
      if (!s.hud) {
        // clean shot: only the map, the fog and the map's own labels
        const st = document.createElement('style');
        st.textContent = '#battle .hud, #wheel, #toast, .toast, #flash, #tutor, #cheats { display: none !important; }';
        document.head.appendChild(st);
      }
      await wait(1500);                              // layers built, fog settled
      await f.pinBoost(s.zmax || 1);                 // render once at the shot's sharpest zoom
      pinned = f.view.map;
      await wait(300);
      f.setSpeed(s.speed || 1);
      const fo = s.focus || 'center';
      if (fo === 'clash') return clashPoint();
      if (fo.startsWith('capital')) {
        const who = +(fo.split(':')[1] || 0), fa = f.battle.factions[who];
        const seg = fa && (f.battle.segs[fa.capitalSeg] ?? f.battle.segs.find((q) => q.owner === who));
        if (seg) return tilePoint(seg);
      }
      return { x: 0.5, y: 0.5 };
    },

    // per-frame actions: keys = [{t, key}] presses a game hotkey at time t (u = upgrades,
    // c = war council, esc = close), the way a player would
    frame(s, t) {
      // a won year swaps in the next map: pin it at the shot's zoom too (re-renders in the background)
      const f = window.__fl;
      if (f.view && f.view.map !== pinned && !f.zooming) { pinned = f.view.map; f.pinBoost(s.zmax || 1); }
      // the shot arrives as a fresh copy every frame, so remember pressed keys here
      (s.keys || []).forEach((k, i) => {
        const id = `${s.id}:${i}`;
        if (pressed.has(id) || t < k.t) return;
        pressed.add(id);
        const key = k.key === 'esc' ? 'Escape' : k.key;   // shot lists may say esc
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
    },

    camera(c) {
      // centre the screen on point (x, y) at zoom z, but keep the view on the island: a focus near
      // the coast would leave half the frame empty fog. setCam itself clamps at the map edges
      // the game's own year-change zoom-out drives the camera itself: don't fight it
      if (window.__fl.zooming) return;
      const wrap = document.getElementById('battle-wrap'), w = wrap.clientWidth, h = wrap.clientHeight;
      const b = islandBox(), hw = 0.5 / c.z, hh = 0.5 / c.z;
      const fit = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
      const x = b ? fit(c.x, b.x0 + hw, b.x1 - hw) : c.x, y = b ? fit(c.y, b.y0 + hh, b.y1 - hh) : c.y;
      window.__fl.setCam(c.z, w / 2 - x * w * c.z, h / 2 - y * h * c.z);
    },
  };
})();
