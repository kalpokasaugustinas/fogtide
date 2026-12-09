// idle mode (the campaign): endless zoom-out, Fog from defeated foglets buys upgrades. state, the stage
// end / year-won / loss / Fog Tide cards, the saved battle, background preparation of the next stage,
// full auto (tests) and the desktop tune panel. main.js hands in what it owns through initIdleUi
import { rules, themes, testing, factionColors } from './config.js?v=200';
import { generateMap, rng, spreadStarts, equalizeStarts } from './mapgen.js?v=200';
import { track } from './analytics.js?v=200';
import { Battle } from './battle.js?v=200';
import { personalities } from './ai.js?v=200';
import { openCmap, ordinal } from './campaignui.js?v=200';
import { islandShape } from './expedition.js?v=200';
import { Idle, fmtBig, upgrades, idleCfg, heldFoglets } from './idle.js?v=200';
import { sfx, setTrack } from './audio.js?v=200';
import { MapView, mapScale, cloudTexture, hexToRgb } from './render.js?v=200';
import { cheats, saveCheats } from './profile.js?v=200';
import { outlineLoops } from './outline.js?v=200';

const $ = (id) => document.getElementById(id);
const colors = factionColors.map(hexToRgb);
const desktop = location.protocol === 'app:';
const autoplay = new URLSearchParams(location.search).has('autoplay');   // test mode: the player side is played by a bot too
// main.js state and actions (battle, bv, mode, screen, key, countdown, startBattle, zoomOut, flash ...)
let M = null;
export function initIdleUi(deps) { M = deps; }

// ---------- idle mode (js/idle.js): endless zoom-out, Fog from defeated foglets buys upgrades ----------
export let idle = null;
let idleBT = 0;
let idleKilled = 0, idleSaveT = 0;   // idleBT = battle time already on the campaign clock
// Fog rate for the top bar (like the foglets' +/s): Fog earned in this battle from beaten foglets and
// fog wells, sampled every 0.5 game s; the rate is the average over the last 10 game s
let idleEarned = 0;
export let fogLog = [];
// startBattle: a new battle starts the Fog counters over
export function resetIdleCounters() { idleKilled = 0; idleEarned = 0; fogLog = []; idleBT = 0; }
// the saved campaign (or a new one), kept for the session
export function loadIdle() { idle = idle ?? Idle.load(); return idle; }
const idleMilestones = new Set([2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200]);   // analytics: stage reached

// menu / new run. a run saved mid-way (closed tab) picks up at the start of its stage
// idle: as soon as a stage's battle exists, the next stage's map starts building in the worker. the
// outline stamp only depends on this map, so it is known now; the win reuses seed + stamp
let idleNext = null;   // { stage, seed }
export function preloadIdleNext() {
  if (M.mode !== 'idle' || !M.battle) return;
  idleNext = { stage: idle.stage + 1, seed: Math.floor(Math.random() * 1e9) };
  const m = M.battle.map;
  setTimeout(() => M.tileBox(m), 4000);   // for this stage's zoom-out, after its start-up frames
  const setup = idle.setup(islandShape(M.battle), idleNext.seed, idleNext.stage);
  M.preloadMap(setup);
  // a new climate's fog texture (cached per climate) is made now, not during the zoom-out
  setTimeout(() => cloudTexture(themes[setup.theme] ?? themes.summer), 3000);
  prepareNext(setup, M.nextMap.ready);
}

// the next idle stage, prepared while this one is played: its battle and a hidden map view with
// every outline, layer and tile sprite, built ~2 ms per frame. the zoom-out then only swaps it in
// (MapView.adopt). a stage won before it is done finishes the rest at a faster pace behind the
// zoom-out. nextPrep = { stage, seed, setup, battle, view, gen, done, budget, onDone }
let nextPrep = null, prepBox = null;
export const getNextPrep = () => nextPrep;   // test hook (__fl.nextPrep)
// no background prep before this time (performance.now ms): set at a stage change, so the prep never
// competes with the zoom-out, the camera glide or the battle's first seconds for the gpu
let prepCalm = 0;
export const setPrepCalm = (t) => { prepCalm = t; };
function prepareNext(setup, mapReadyP) {
  if (nextPrep) nextPrep.cancelled = true;
  const job = nextPrep = { stage: idleNext.stage, seed: idleNext.seed, setup, battle: null, view: null, done: false, cancelled: false, pumping: false, budget: 2, onDone: null, mapReady: mapReadyP };
  job.gen = prepSteps(job);
  mapReadyP.then(() => setTimeout(() => pumpPrep(job), 1500));   // after the stage's own start-up work
}
function* prepSteps(job) {
  const { setup } = job;
  job.mapKey = M.mapKey(M.mapOpts(setup));   // the worker keeps this map for the paint job
  job.battle = M.makeBattle(setup);   // takes the worker's map (fair starts + outlines done there)
  yield 'battle';
  // hidden container the size of the camera layer, so the view sizes itself like the live one
  if (!prepBox) { prepBox = document.createElement('div'); prepBox.setAttribute('aria-hidden', 'true'); Object.assign(prepBox.style, { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none' }); document.body.appendChild(prepBox); }
  prepBox.style.width = $('cam').clientWidth + 'px'; prepBox.style.height = $('cam').clientHeight + 'px';
  prepBox.textContent = '';
  const c = document.createElement('canvas');
  prepBox.appendChild(c);
  const v = new MapView(c, job.battle.map, M.themeOf(setup), null, { headless: true });
  v.fitIsland = true;
  v.boost = M.boostFor(1 / mapScale({ detail: setup.detail }));   // the resolution the new map is shown at
  yield* v.setMapSteps(job.battle.map, M.themeOf(setup));
  yield 'resized';
  v.paint(M.styleFor(job.battle));
  // the drawing itself (static layers, every tile sprite) runs in the map worker; here its bitmaps
  // are only uploaded, ~1 M px per frame. no worker / an error: drawn here in slices instead
  const cols = job.battle.factions.map((f) => colors[f.color]);
  let res;
  // (the worker's copy of the map must be the one shown: not when the battle reshaped it)
  (job.battle.map.outlines ? M.workerPaint(job.mapKey, M.themeOf(setup), v, cols, 0.16) : Promise.resolve(null)).then((r) => { res = r; });
  while (res === undefined) yield 'wait';
  if (res && res.size === v.size && res.dpr === v.dpr) yield* v.takePaintSteps(res);
  yield* v.prepSteps();
  // gpu: each composite drawn once into a 1 px canvas, so the gpu rasterises it now (one per
  // frame), not all at once on the reveal's first frame
  const probe = document.createElement('canvas').getContext('2d');
  for (const L of [v.under, v.layerGround, v.layerOwner, v.layerObjects]) { if (L) probe.drawImage(L, 0, 0, 1, 1); yield 'gpu probe'; }
  // the sprites startBattle's prewarm would make right after the swap (all sides' overlays, trees)
  yield* v.warmSteps(job.battle.factions.map((f) => colors[f.color]), 0.16);
  // troop figures at the new map's scale: their places per tile (a tile per step), then one hidden
  // draw of the units makes their sprites
  const { sp } = M.unitLook(v, job.battle);
  for (const s of job.battle.segs) { v.troopSpots(s.id, sp); yield 'troops'; }
  const scratch = document.createElement('canvas').getContext('2d');
  M.drawUnits(scratch, v, job.battle, 0, true);   // numbers too: their badges are cached per size
  yield 'units';
  // the canvas itself drawn once (its gpu surface is made now, not on its first frame in the page)
  v.drawBase();
  yield 'gpu canvas';
  // the new climate's fog texture decoded now, not when the zoom-out puts it on the fog layers
  job.fogImg = new Image();
  job.fogImg.src = cloudTexture(v.theme);
  job.fogImg.decode?.().catch(() => {});
  job.view = v;
}
// run the job budget ms per frame (after each paint) until done; stops when cancelled or idle mode is left
function pumpPrep(job) {
  if (job.done || job.cancelled || job.pumping) return;
  job.pumping = true;
  const tick = () => requestAnimationFrame(() => setTimeout(() => {
    if (job.cancelled || M.mode !== 'idle') { job.pumping = false; job.cancelled = true; return; }
    // stage change running: wait (unless the zoom-out itself is waiting for this job)
    if (!job.onDone && (M.zooming || performance.now() < prepCalm)) { tick(); return; }
    const t0 = performance.now();
    while (performance.now() - t0 < job.budget) { const r = job.gen.next(); if (r.done) { job.done = true; break; } if (M.gpuStep(r.value)) break; }
    if (job.done) { job.pumping = false; job.onDone?.(); } else tick();
  }, 0));
  tick();
}
// a battle prepared during the last stage: your side gets the upgrades bought since (mods, camp size)
function refreshIdlePlayer(b) {
  const f = b.factions[0], s = b.segs[f.capitalSeg], troops = idle.val('start');
  f.mods = idle.mods();
  if (s?.capital) { s.troops = Math.min(s.cap, troops); f.reserve = Math.max(0, troops - s.cap); }
  b.updateGrowth();
}
// the prepared next stage for this seed, finished first if needed (null = not prepared: build anew)
function takePrep(stage, seed) {
  const job = nextPrep;
  if (!job || job.cancelled || job.stage !== stage || job.seed !== seed) return null;
  nextPrep = null;
  if (job.done) return Promise.resolve(job);
  return new Promise((res) => {
    job.budget = 6;   // behind the zoom-out: faster
    job.onDone = () => res(job);
    job.mapReady.then(() => pumpPrep(job));   // its first step needs the worker's map
  });
}

// screen = open the campaign screen first (from the menu, a new campaign); false = straight into
// the stage (retry after a loss)
export function startIdle(screen = true) {
  track('play-campaign');
  idle = idle ?? Idle.load();
  idle.cheatPower = cheatsOn ? cheats.power : 1;   // desktop tune panel
  const saved = resumeIdleBattle();
  if (!saved) clearIdleBattle();
  M.startBattle(saved?.setup ?? idle.setup(), 'idle', -1, saved?.made ?? null);
  if (saved) { idleKilled = M.battle.stats.killed; idleBT = M.battle.time; M.countdown = 0; }   // kills / years already counted
  if (screen) { openCmap(); return; }
  if (idle.stage > 1) M.flash(`🌫️ Year ${idle.stage}`, 1800);
  idleIntro();
}

// ---------- exact battle save (campaign) ----------
// withdraw, closing the window (or the exe) and every 5 s keep the running stage exactly as it is;
// back in the campaign it continues from there (same map, foglets, armies, buildings, clock)
const battleKey = 'fogtide.battle';
export function saveIdleBattle() {
  if (M.mode !== 'idle' || !M.battle || M.battle.state !== 'running' || M.zooming || !M.lastStart) return;
  const setup = M.lastStart[0], st = setup.stamp;
  const packed = { ...setup, stamp: st ? { n: st.n, bits: Array.from(st.data).join('') } : null };
  try { localStorage.setItem(battleKey, JSON.stringify({ v: 1, campaign: idle.campaign, stage: idle.stage, pre: M.battle.preStarts, setup: packed, snap: M.battle.snapshot() })); } catch { /* storage full or blocked: the stage starts over */ }
}
export function clearIdleBattle() { try { localStorage.removeItem(battleKey); } catch { /* blocked */ } }
// the saved battle for this campaign stage, rebuilt (null = none, or it doesn't fit any more)
function resumeIdleBattle() {
  let sv = null;
  try { sv = JSON.parse(localStorage.getItem(battleKey)); } catch { /* broken save */ }
  if (!sv || sv.v !== 1 || sv.campaign !== idle.campaign || sv.stage !== idle.stage) return null;
  try {
    const setup = sv.setup;
    if (setup.stamp) setup.stamp = { n: setup.stamp.n, data: Uint8Array.from(setup.stamp.bits, (c) => +c) };
    const map = generateMap(M.mapOpts(setup));
    if (sv.pre) {   // the worker picked the starts: pick them the same way
      const first = setup.factions[0]?.capital && map.stampSeg >= 0 ? map.stampSeg : -1;
      map.starts = spreadStarts(map, setup.factions.length, rng(setup.seed ^ 0x51a7), first);
      equalizeStarts(map, map.starts, first);
    }
    M.dress(setup.factions, setup.seed);
    const b = new Battle(map, setup);
    if (!b.restore(sv.snap)) return null;
    b.factions[0].mods = idle.mods(); b.updateGrowth();   // upgrades bought since
    M.wearProfile(b.factions); M.wearProfile(setup.factions);   // the commander look may have changed since
    return { setup, made: b };
  } catch (e) { console.warn('battle save not restored', e); return null; }
}
addEventListener('pagehide', () => { if (M.mode === 'idle' && M.screen === 'battle' && idle) { saveIdleBattle(); idle.save(); } });
addEventListener('beforeunload', () => { if (M.mode === 'idle' && M.screen === 'battle' && idle) { saveIdleBattle(); idle.save(); } });


// ---------- desktop tune panel (exe, or ?cheats): stronger foglets, instant / auto win, faster years ----------
const cheatsOn = desktop || /[?&]cheats(=|&|$)/.test(location.search);
export function applyCheats() {
  if (!idle) return;
  idle.cheatPower = cheatsOn ? cheats.power : 1;
  if (M.mode === 'idle' && M.battle) { M.battle.factions[0].mods = idle.mods(); M.battle.updateGrowth(); }
  $('ch-power-v').textContent = `x${cheats.power}`;
  $('ch-clock-v').textContent = `x${cheats.clock}`;
  $('ch-auto').checked = cheats.autoWin;
}
if (cheatsOn) {
  $('cheat-btn').classList.remove('hidden');
  $('cheat-btn').onclick = () => { $('cheats').classList.toggle('hidden'); applyCheats(); };
  $('ch-close').onclick = () => $('cheats').classList.add('hidden');
  $('ch-power').oninput = (e) => { cheats.power = +e.target.value; saveCheats(); applyCheats(); };
  $('ch-clock').oninput = (e) => { cheats.clock = [1, 2, 5, 10, 30, 60][+e.target.value]; saveCheats(); applyCheats(); };
  $('ch-auto').onchange = (e) => { cheats.autoWin = e.target.checked; saveCheats(); };
  $('ch-win').onclick = () => M.testWin();
  $('ch-years').onclick = () => { if (idle) { idle.clock = Math.min(idleCfg.years * 60 - 1, idle.clock + 600); idle.save(); M.flash(`⏳ Fog Tide in ${M.tideLeft()}`); } };
  $('ch-power').value = cheats.power;
  $('ch-clock').value = Math.max(0, [1, 2, 5, 10, 30, 60].indexOf(cheats.clock));
}

// boss / other player's army: say so when the stage starts
export function idleIntro() {
  const f = M.battle.factions.find((x) => x.boss || x.ghost);
  if (f?.boss) M.flash('👑 Boss year: one rival is much stronger · year bonus x3', 2600);
  else if (f?.ghost) M.flash(`👤 ${f.name}'s army (sample profile) · Wisp x2 this year`, 2600);
}

// every frame of a running idle battle: Fog for newly defeated foglets (fights and arrows) and
// for the foglets on your tiles (wisp wells), a save every 5 s
export function idleTick(dt) {
  if (dt > 0) {
    const d = M.battle.time - idleBT;
    idleBT = M.battle.time;
    if (d > 0) idle.clock += d * (cheatsOn ? cheats.clock : 1);
    if (idle.secsLeft <= 0 && M.battle.state === 'running') { tideComes(); return; }
    if (cheatsOn && cheats.autoWin && M.battle.time > 2 && M.battle.state === 'running') M.testWin();
  }
  const k = M.battle.stats.killed, f0 = idle.fogs;
  if (k > idleKilled) { idle.earn(idle.fogsFor(k - idleKilled)); idleKilled = k; }
  if (dt > 0 && idle.lvl('wells')) idle.earn(idle.wellFogs(heldFoglets(M.battle), dt * rules.timeScale));
  idleEarned += idle.fogs - f0;
  const last = fogLog[fogLog.length - 1];
  if (!last || M.battle.time - last[0] >= 0.5) {
    fogLog.push([M.battle.time, idleEarned]);
    while (fogLog.length > 2 && M.battle.time - fogLog[1][0] >= 10) fogLog.shift();
  }
  idleSaveT -= dt;
  if (idleSaveT <= 0) { idle.save(); saveIdleBattle(); idleSaveT = 5; }
}

// ---------- full auto (tuning panel: testing.autoPlay, or ?autoplay) ----------
// a bot plays your side (your idle upgrades / perks still apply), idle buys the cheapest upgrades,
// and end cards move on by themselves (perk pick, play again, new run), so a test runs hands-off
let autoBuyT = 0;
export function autoOn() { return autoplay || testing.autoPlay === 1; }   // hoisted: startBattle uses it
export function fullAuto(dt) {
  const me = M.battle.factions[0], on = autoOn() && M.mode !== 'tutorial';
  if (on && !me.ai) Object.assign(me, { ai: true, think: me.think ?? 1.5, personality: me.personality ?? personalities.aggressive, timer: 0 });
  else if (!on && me.ai && !autoplay) me.ai = false;   // switched off: your side is yours again
  if (on && M.mode === 'idle' && (autoBuyT -= dt) <= 0) { autoBuyT = 1; autoBuy(); }
}
// idle: buy the cheapest affordable upgrade until nothing is affordable (fog and mist alike)
function autoBuy() {
  for (let n = 0; n < 100; n++) {
    const open = upgrades.filter((u) => idle.canBuy(u.id)).sort((a, b) => idle.cost(a.id) / (idle.wallet(a.id) || 1) - idle.cost(b.id) / (idle.wallet(b.id) || 1));
    if (!open.length || !idle.buy(open[0].id)) break;
  }
  if (M.battle && M.screen === 'battle') { M.battle.factions[0].mods = idle.mods(); M.battle.updateGrowth(); }
  idle.save();
  M.syncIdleButtons();
}
// end card shown while full auto is on: pick a perk / play again / start a new run after a short look
export function autoAdvance() {
  if (!autoOn() || M.mode === 'tutorial') return;
  setTimeout(() => {
    if (!autoOn() || M.screen !== 'battle' || $('end').classList.contains('hidden')) return;
    const perk = $('end-perks').querySelector('.perk');
    if (perk) { perk.click(); return; }
    if (M.mode === 'idle') { autoBuy(); M.closeShop(); }
    if (!$('end-retry').classList.contains('hidden')) $('end-retry').click();
  }, 2500);
}
// growth slider moved: running battle picks up the new growth at once
addEventListener('tune', () => { if (M.battle) M.battle.updateGrowth(); });

export let mistShown = null;
// page position of a point (css px) on the battle canvas, with the camera zoom / pan applied
function mapToPage(px, py) {
  const w = $('battle-wrap'), o = M.layoutCenter(w), c = M.bv.canvas;
  return { x: o.x - w.offsetWidth / 2 + M.cam.x + M.cam.z * (c.offsetLeft + px), y: o.y - w.offsetHeight / 2 + M.cam.y + M.cam.z * (c.offsetTop + py) };
}
// boss win: the boss's obelisks flare one by one, each pours its share of the Mist (sparks fly into
// the Mist badge, which counts up as they land) and shows "+n 💠" above it. returns the time it takes
// the stage is cleared: the obelisks light up (your own first, then the Fogbound chiefs' ones), each
// with a beam of light and a ring on the ground. returns the ms the sequence takes
export function lightObelisks() {
  if (!M.battle.capObelisks) return 0;
  const home = M.battle.factions[0].capitalSeg;
  const ids = M.battle.segs.filter((sg) => sg.capital && sg.building === 'capital').map((sg) => sg.id).sort((a, b) => (b === home) - (a === home));
  const now = performance.now(), step = 380;
  M.battle.lit = true; M.battle.version++; M.key = '';   // the keeps repaint with lit obelisks
  ids.forEach((id, i) => M.fxs.push({ kind: 'lit', id, born: now + i * step, life: 1.8 }));
  if (ids.length) setTimeout(() => sfx.perk(), 120);
  // then a wave of gold light runs out from your obelisk over the whole island and its coast glows:
  // the land is safe. outline = every land cell (tiles, lakes, mountains)
  const m = M.battle.map, g = m.grid, lab = (c) => (m.ids[c] >= 0 || m.terrain?.[c] ? 1 : 0);
  const loops = outlineLoops((c) => lab(c) === 1, lab, g);
  M.fxs.push({ kind: 'island', id: home >= 0 ? home : 0, born: now + 300 + ids.length * step * 0.6, life: 3.6, loops });
  return 600 + ids.length * step + 2800;
}

function obeliskMist(mist) {
  const obs = M.battle.segs.filter((s) => s.obelisk), target = $('idle-mist');
  mistShown = idle.mist - mist;
  M.updateIdleHud();   // badge visible (first boss) and showing the Mist before this win
  const land = (n) => { if (mistShown === null) return; mistShown += n; if (mistShown >= idle.mist) mistShown = null; M.updateIdleHud(); };
  if (!obs.length) { M.fogFlow($('toast'), target, 0, 4, () => land(mist)); return 900; }
  const step = 550;
  obs.forEach((s, i) => {
    const share = Math.floor(mist / obs.length) + (i < mist % obs.length ? 1 : 0);
    setTimeout(() => {
      if (M.screen !== 'battle' || !M.bv) { land(share); return; }
      s.drainAt = performance.now();
      const [p] = M.bv.spots(s.id, 1, 0);
      if (!p) { land(share); return; }
      const at = mapToPage(p[0], p[1] - M.bv.u * 9.4);
      floatText(`+${share} 💠`, at);
      sfx.perk();
      M.fogFlow(at, target, 0, Math.min(8, 2 + share), () => land(share));
    }, 250 + i * step);
  });
  return 250 + obs.length * step + 1100;
}
// short rising "+n" label at a page point (css .float-text)
function floatText(text, at) {
  const el = document.createElement('b');
  el.className = 'float-text';
  el.textContent = text;
  el.style.left = `${at.x}px`; el.style.top = `${at.y}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1400);
}

// campaign lost (#119, like mockups/campaign-loss.html option C, with the game's own fog): the storm
// darkens the fog around the island, then a darker copy of the live fog layer, turning in step with it,
// closes over the island from the edges until only your old keep's light is left; the light goes out
// and done() shows the card. click / any key skips. the flood stays under the card until a new screen
export let floodSkip = null;
function fogFlood(done) {
  const wrap = M.bv.canvas.parentElement, src = M.bv.twirl?.[0], cap = M.battle.factions[0].capitalSeg, box = M.bv.boxes[cap];
  if (!src || !box) { done(); return; }
  document.querySelector('.fog-flood')?.remove();
  wrap.style.setProperty('--storm-in', '2.5s');
  M.bv.setStorm(true);
  // the keep on screen, in wrap px (the canvas may be shifted / scaled by the camera)
  const cr = M.bv.canvas.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), k = cr.width / Math.max(1, M.bv.canvas.clientWidth);
  const kx = cr.left - wr.left + M.bv.sx((box[0] + box[2] + 1) / 2) * k, ky = cr.top - wr.top + M.bv.sy((box[1] + box[3] + 1) / 2) * k;
  const far = Math.hypot(Math.max(kx, wr.width - kx), Math.max(ky, wr.height - ky)) + 300;
  // a still box holds the mask (the hole stays on the keep); the fog copy inside it turns like the original
  const flood = document.createElement('div');
  flood.className = 'fog-flood';
  const fog = src.cloneNode();
  fog.className = 'fog-twirl a';
  fog.style.backgroundColor = 'rgb(38, 44, 52)';
  flood.appendChild(fog);
  const light = document.createElement('i');
  light.className = 'zoom-halo';
  const lw = Math.max(80, (box[2] - box[0] + 1) * M.bv.scale * k * 1.6);
  Object.assign(light.style, { left: kx + 'px', top: ky + 'px', width: lw + 'px', height: lw * 0.8 + 'px', opacity: '0', transition: 'opacity 0.8s' });
  wrap.append(light, flood);
  const [a0] = src.getAnimations(), [a1] = fog.getAnimations();
  if (a0 && a1) a1.currentTime = a0.currentTime;   // same turn as the live layer
  const hole = (r) => { flood.style.webkitMaskImage = flood.style.maskImage = `radial-gradient(circle at ${kx}px ${ky}px, transparent ${Math.max(0, r)}px, #000 ${Math.max(0.1, r + 260)}px)`; };   // r <= -260: fully closed
  hole(far);
  let finished = false, raf = 0;
  const finish = () => {
    if (finished) return;
    finished = true; cancelAnimationFrame(raf); floodSkip = null;
    removeEventListener('pointerdown', finish, true); removeEventListener('keydown', finish, true);
    hole(-300); light.remove();
    done();
  };
  floodSkip = finish;
  addEventListener('pointerdown', finish, true); addEventListener('keydown', finish, true);
  requestAnimationFrame(() => { light.style.opacity = '1'; });
  const t0 = performance.now(), close = 3800, dark = 900;
  const tick = (now) => {
    const t = now - t0, q = Math.min(1, t / close), e = q * q * (3 - 2 * q);   // ease in-out
    hole(far - e * (far - 30));
    if (t > close) light.style.opacity = '0';
    if (t > close + 300) hole(30 - ((t - close - 300) / dark) * 330);
    if (t < close + 300 + dark) raf = requestAnimationFrame(tick); else finish();
  };
  raf = requestAnimationFrame(tick);
}

// year won (campaign): a dark ink band across the middle, like a line in a chronicle: the title,
// then the loot items one by one (mockups/year-loot.html, option C). it fades before the zoom-out
function yearBand(title, items, note = '') {
  document.querySelector('.year-band')?.remove();
  const band = document.createElement('div');
  band.className = 'year-band';
  band.innerHTML = `<div class="yb-in"><h2>${title}</h2><div class="yb-row">${items.filter(Boolean).map((it, i) =>
    `<div class="yb-it" style="animation-delay:${0.45 + i * 0.3}s"><b class="${it.cls ?? ''}">${it.v}</b><span>${it.label}</span></div>`).join('')}</div>${note ? `<p>${note}</p>` : ''}</div>`;
  $('battle').appendChild(band);
  setTimeout(() => band.classList.add('out'), 2700);
  setTimeout(() => band.remove(), 3300);
}

// stage over: a win zooms straight out to the next stage (no last stage: the clock ends a campaign); a loss
// pushes you back 3 stages (Wisp, Mist, upgrades kept)
export function endIdleStage(won) {
  idleTick(0);
  const secs = M.battle.time / rules.timeScale;
  if (won) {
    clearIdleBattle();   // the stage is over: nothing to resume
    M.closeShop();   // an open upgrade pane would hide the year-won band (#133)
    idle.addYearStats(M.battle.stats);   // campaign totals (before win() moves to the next year)
    const { bonus, mist, obelisks, boss } = idle.win(secs), stamp = islandShape(M.battle);
    const litFor = lightObelisks();   // ms the light-up needs
    if (idleMilestones.has(idle.stage)) track(`campaign-stage-${idle.stage}`);
    if (boss) track(`campaign-boss-${idle.stage - 1}`);
    idle.save();
    const why = M.battle.closedIn;
    yearBand(boss ? 'Boss defeated' : `Year ${idle.stage - 1} won`, [
      { v: `+${fmtBig(bonus)}`, label: 'Wisp', cls: 'gold' },
      mist && { v: `+${mist}`, label: 'Mist', cls: 'mist' },
      obelisks && { v: obelisks, label: obelisks === 1 ? 'Obelisk lit' : 'Obelisks lit' },
    ], why ? 'The fog closed in: your bigger army takes the land' : '');
    sfx.perk();
    M.bv.setStorm(false);   // the storm clears as the boss falls
    const pour = mist ? obeliskMist(mist) : 0;   // ms the obelisks need to pour out the Mist
    // the next stage's map has been building in the worker since this stage began (idleNext); the
    // zoom-out uses the same seed, so startBattle finds it ready instead of generating it here
    const seed = idleNext?.stage === idle.stage ? idleNext.seed : Math.floor(Math.random() * 1e9);
    setTimeout(() => {
      if (M.mode !== 'idle' || M.screen !== 'battle' || M.battle.state !== 'won') return;   // left meanwhile
      M.zoomOut({ save: () => idle.save(), setup: () => idle.setup(stamp, seed), mode: 'idle', pre: () => takePrep(idle.stage, seed), ready: () => (nextPrep?.done && !nextPrep.cancelled && nextPrep.stage === idle.stage && nextPrep.seed === seed ? nextPrep : null), refresh: refreshIdlePlayer });
      setTimeout(idleIntro, 5200);   // after the zoom-out
    }, Math.max(1000 + pour, litFor));
    return;
  }
  M.closeShop();
  clearIdleBattle();
  // a lost stage loses the campaign: the Fog takes the land and a new campaign begins at once.
  // like the tide, Wisp and its upgrades fade; Mist, the Legacy tree and your generals stay
  idle.addYearStats(M.battle.stats);
  idle.runTime += secs;   // the lost year's time counts too
  const n = idle.stage, run = idle.endCampaign();
  idle.runTime = 0;
  idle.save();
  trackIdleRun(run);
  track(`campaign-lost-${n}`);
  M.idleTideCard = true;   // the button opens the new campaign's screen
  fogFlood(() => lossCard(n, run));
}
// the campaign-lost card (after the fog flood)
function lossCard(n, run) {
  $('end-title').textContent = 'The Fog wins';
  $('end-stats').innerHTML = `<p class="next-up">Your army falls in year <b>${n}</b>. The Fog takes the land and the campaign is lost.</p>`
    + `<div class="score-box"><div class="score-total">🌫️ <b>${fmtBig(run.fogs)}</b> Wisp this campaign · <b>${idle.mist}</b> 💠 Mist kept</div></div>`
    + `<p class="next-up">Wisp and its upgrades fade; Mist, the Legacy tree and your generals stay. The fight against the Fog begins again in year 1.</p>`
    + `<p class="stats-h">This campaign</p>` + M.campaignStatsHtml(run);
  $('end-perks').innerHTML = '';
  $('end-retry').textContent = `▶ Begin year ${run.next}`;
  $('end-retry').classList.remove('hidden');
  $('end-continue').textContent = 'Menu';
  $('end-continue').classList.remove('hidden');
  M.withdrawLook();
  M.showEnd(false, null);
  $('end').classList.add('fog-lost');   // dark backdrop: the Fog has the land (pc.css)
  setTrack('defeat');
}

// the 33 years are up mid-stage: the battle stops where it is and the Fog Tide card shows
function tideComes() {
  clearIdleBattle();
  M.battle.state = 'tide'; M.battle.endShown = true;   // not a win or a loss: endBattle never runs
  idle.runTime += M.battle.time / rules.timeScale;
  idle.addYearStats(M.battle.stats);
  endCampaignCard(0);
}
// the campaign is over (the 33-year clock ran out): Wisp, the Wisp tree and general promotions
// reset, Mist, the Legacy tree and unlocked generals stay. the obelisk saves your land
function endCampaignCard(secs) {
  M.closeShop();
  const run = idle.endCampaign();
  idle.save();
  trackIdleRun(run);
  track(`campaign-tide-${run.campaign}`);
  M.idleTideCard = true;
  $('end-title').textContent = 'The Fog Tide';
  $('end-stats').innerHTML = `<p class="next-up">The ${ordinal(run.campaign)} Fog Tide comes. Your obelisk holds it back from your land: ${run.cleared} year${run.cleared === 1 ? '' : 's'} won. Everything beyond is lost to the Fog again. For now.</p>`
    + `<div class="score-box"><div class="score-total">🌫️ <b>${fmtBig(run.fogs)}</b> Wisp this campaign`
    + ` · <b>${idle.mist}</b> 💠 Mist kept</div></div>`
    + `<p class="next-up">Wisp and its upgrades fade with the old campaign; Mist, the Legacy tree and your generals stay. The fight goes on at once.</p>`
    + `<p class="stats-h">This campaign</p>` + M.campaignStatsHtml(run);
  $('end-perks').innerHTML = '';
  $('end-retry').textContent = `▶ Begin year ${run.next}`;
  $('end-retry').classList.remove('hidden');
  $('end-continue').textContent = 'Menu';
  $('end-continue').classList.remove('hidden');
  M.withdrawLook();
  M.showEnd(true, null);
  setTrack('victory');
}

// analytics for an ended run: how far (stage buckets) and how long (minute buckets)
export function trackIdleRun(run) {
  const stage = [1, 2, 3, 5, 10, 15, 20, 30, 50, 100].filter((s) => run.reached >= s).pop();
  const mins = [0, 1, 3, 5, 10, 20, 30, 60].filter((m) => run.secs / 60 >= m).pop();
  track(`campaign-run-stage-${stage}plus`);
  track(`campaign-run-${mins}min-plus`);
}
