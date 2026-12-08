// app shell: menu, campaign map, battle screen, input and the frame loop
import { rules, buildings, effects, factionColors, factionNames, colorNames, troopStyles, buildingStyles, neutralColor, themeNames, themes, traits, testing } from './config.js?v=177';
import { generateMap, rng, spreadStarts, equalizeStarts } from './mapgen.js?v=177';
import { initAnalytics, track } from './analytics.js?v=177';
import { makeBand, drawBand, dressBand } from './foglets.js?v=177';
import { Battle } from './battle.js?v=177';
import { personalities } from './ai.js?v=177';
import { Campaign } from './campaign.js?v=177';
import { Expedition, stages, perks, scoring, islandShape } from './expedition.js?v=177';
import { Idle, fmtBig, upgrades, upgradeById, branches, bridgeColor, displayScale, generals, generalById, council, idleCfg, stageSpec, heldFoglets, archerYear } from './idle.js?v=177';
import { drawGeneral } from './generals.js?v=177';
import { initAudio, sfx, setSfx, setMusic, setVolume, setTrack, audioPrefs, audioState, audioFiles } from './audio.js?v=177';
import { MapView, mapScale, hexToRgb, shade, label, pill, unitSprite, pagePoint, pageRect, cloudTexture, setFigureStyle } from './render.js?v=177';
import { previewBuildings, capitalObelisk } from './structures.js?v=177';
import { initTune, tuneChanges } from './tune.js?v=177';
import { initFogNoise } from './fogui.js?v=177';
import { outlineLoops } from './outline.js?v=177';
initFogNoise();   // wisp texture for the fog panels (pc.css)

const $ = (id) => document.getElementById(id);

// ---------- sitelock ----------
// the game only runs where it's published: its own site, itch.io's game hosting, the portals it may
// go to, and local / home-network addresses for testing. a re-uploaded copy, or the game framed
// inside someone else's page, shows a link to the original instead (and is counted, so copies show
// up on the dashboard). stops honest-lazy copies, not a determined one
const home = 'https://kalpokasaugustinas.github.io/fogtide/';
const hostOk = (h) => /^(kalpokasaugustinas\.github\.io|localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(h)
  || /(^|\.)(itch\.zone|itch\.io|hwcdn\.net|crazygames\.com|poki\.com|poki-gdn\.com)$/.test(h);
function parentHost() {
  if (window.top === window) return null;
  const a = location.ancestorOrigins?.[location.ancestorOrigins.length - 1] ?? document.referrer;
  try { return new URL(a).hostname; } catch { return ''; }
}
const framedBy = parentHost();
// windows desktop build (electron, desktop/main.js) serves the game from its own app:// scheme
const desktop = location.protocol === 'app:';
if (!desktop && !hostOk(location.hostname) || (framedBy !== null && !hostOk(framedBy))) {
  initAnalytics();
  track(`sitelock-${location.hostname}${framedBy ? '-in-' + framedBy : ''}`);
  document.documentElement.classList.remove('booting');
  document.body.innerHTML = `<div class="sitelock"><div class="card end-card"><div class="end-ribbon"><h2>Fogtide</h2></div>
    <p>This copy of Fogtide isn't the original.</p><p><a class="mode pink big-btn" href="${home}" target="_top" rel="noopener">▶ Play the original</a></p>
    <p class="credits">${home}</p></div></div>`;
  throw new Error('sitelock: not an approved host');
}

const params = new URLSearchParams(location.search);
// ui zoom (1 = designed size 1280x720, 1.5 at 1080p), kept in sync by syncRotation; map labels use it
let uiK = 1;
// settings saved in the browser: uiSize = interface size multiplier (0.85 / 1 / 1.2),
// figures = foglet look (polished = classic default, faces, worn = battle-worn)
const settings_key = 'frontlines.settings';
const settings = (() => { try { return { uiSize: 1, ...JSON.parse(localStorage.getItem(settings_key)) }; } catch { return { uiSize: 1 }; } })();
function saveSettings() { try { localStorage.setItem(settings_key, JSON.stringify(settings)); } catch { /* not saved */ } }
setFigureStyle(settings.figures);   // apply the saved foglet look before anything is drawn
const autoplay = params.has('autoplay');   // test mode: the player side is played by a bot too

const colors = factionColors.map(hexToRgb);
const neutral = hexToRgb(neutralColor);

// ---------- screens ----------
function show(id) {
  document.querySelector('.fog-flood')?.remove();   // campaign-lost flood (fogFlood)
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('hidden', s.id !== id);
  screen = id;
  setTrack(id === 'battle' ? 'battle' : 'menu');   // aphelion on menus, rotating war tracks in battle
  if (id === 'menu') { renderMenuStats(); requestAnimationFrame(() => mv?.resize()); }
  requestAnimationFrame(() => { if (id === 'battle' && bv) { bv.resize(); key = ''; } if (id === 'campaign') cv.resize(), paintCampaign(); });
}
let screen = 'menu';
// menu buttons drop their focus once clicked, so coming back from settings / how to play / a mode
// leaves no focus mark (the hover dash) on the button that opened it
document.addEventListener('click', (e) => { const b = e.target.closest?.('#menu button'); if (b) setTimeout(() => b.blur(), 0); });

// ---------- campaign screen ----------
const campaign = new Campaign();
const cv = new MapView($('campaign-canvas'), campaign.map, 'summer', campaign.regions.map((r) => r.climate));
let pickedRegion = -1;

function paintCampaign() {
  cv.paint((id) => {
    // light tints so each region's climate (snow, autumn, moor, summer) still shows through
    if (campaign.owned.has(id)) return { color: colors[0], fill: 0.2 };
    const c = colors[campaign.regions[id].empire];
    return { color: campaign.attackable(id) ? c : shade(c, -0.2), fill: campaign.attackable(id) ? 0.1 : 0.04 };
  });
  renderRegionInfo();
}

function drawCampaign() {
  const ctx = cv.drawBase();
  const time = performance.now() / 1000;
  // sea routes between islands: moving dashed lines
  ctx.save();
  ctx.setLineDash([5, 5]);
  ctx.lineDashOffset = -time * 14;
  ctx.lineCap = 'round';
  for (const b of campaign.map.bridges) {
    const x1 = cv.sx(b.ax), y1 = cv.sy(b.ay), x2 = cv.sx(b.bx), y2 = cv.sy(b.by);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(60,80,90,0.25)';
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo((x1 + x2) / 2, (y1 + y2) / 2 + 10, x2, y2); ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.stroke();
  }
  ctx.restore();
  // picked region: glowing outline; regions you can attack: dashed outlines
  const open = campaign.regions.filter((r) => campaign.attackable(r.id)).map((r) => r.id);
  if (pickedRegion >= 0) cv.highlight(ctx, pickedRegion, colors[campaign.owned.has(pickedRegion) ? 0 : campaign.regions[pickedRegion].empire], open, time);
  else if (open.length) cv.highlight(ctx, open[0], colors[campaign.regions[open[0]].empire], open, time, true);
  const fs = Math.max(9, Math.min(13, cv.size / 48));
  for (const r of campaign.regions) {
    const s = campaign.map.segs[r.id], x = cv.sx(s.x), y = cv.sy(s.y);
    const owned = campaign.owned.has(r.id), open = campaign.attackable(r.id);
    label(ctx, owned ? '🏳️' : open ? '⚔️' : r.capital ? '👑' : '🔒', x, y - fs * 0.9, fs * 1.1);
    label(ctx, r.name, x, y + fs * 0.4, fs * 0.85, owned || open ? '#fff' : '#eef1f0', 700);
    if (!owned) label(ctx, 'Lv ' + r.level, x, y + fs * 1.4, fs * 0.75, '#ffd76a', 700);
  }
}

function renderRegionInfo() {
  const box = $('region-info');
  $('campaign-progress').textContent = `${campaign.owned.size} / ${campaign.regions.length} regions`;
  if (pickedRegion < 0) {
    box.innerHTML = campaign.done()
      ? '<p class="big">🏆 World conquered!</p><p>Reset the campaign to play again.</p>'
      : '<p>Tap a region marked ⚔️ next to your territory to attack it.</p>';
    return;
  }
  const r = campaign.regions[pickedRegion], open = campaign.attackable(r.id);
  box.innerHTML = `
    <p class="big">${r.capital ? '👑 ' : ''}${r.name}</p>
    <p>Held by <b style="color:${factionColors[r.empire]}">${factionNames[r.empire]}</b> · level ${r.level}</p>
    <p>${r.segments} segments · ${r.bots} enem${r.bots > 1 ? 'ies' : 'y'} · neutral garrisons ${Math.round(r.neutral[0] * 100)}–${Math.round(r.neutral[1] * 100)}% of tile size</p>
    ${open ? '<button id="attack-btn" class="primary">⚔️ Attack</button>'
           : campaign.owned.has(r.id) ? '<p>✅ Yours</p>' : '<p>🔒 Conquer a neighbouring region first</p>'}`;
  if (open) $('attack-btn').onclick = () => withLoading(() => startBattle(campaign.battleSetup(r.id), 'campaign', r.id));
}

$('campaign-canvas').addEventListener('pointerdown', (e) => {
  const id = cv.segAt(e.clientX, e.clientY);
  pickedRegion = id;
  paintCampaign();
});

// ---------- battle screen ----------
let battle = null, bv = null, mode = 'skirmish', regionId = -1;
let zoomHolding = false;   // zoom-out: snapshot on screen while the next map is built / awaited
let zooming = false;   // whole zoom-out (the upgrade tree can't open meanwhile)
let cmap = null, idleTideCard = false;   // campaign screen open: { hid, loops, home: Path2D cache }; idleTideCard = the end card is the Fog Tide's
let countdown = 0, goFlash = 0;   // 3-2-1 before a battle starts (s left), 'Conquer!' banner after
let selected = -1, pct = 0.5, drag = null, hover = -1, speed = 1, paused = false, key = '';
let userPaused = false;   // paused by the player (pause button, space, leave dialog), not by a transition
// numbers on screen: sim foglets x numScale (idle mode grows it every stage: 1.2K, 3.4M ...; 1 elsewhere)
let numScale = 1;
const num = (v) => (numScale === 1 ? Math.floor(v) : fmtBig(v * numScale));

// ---------- commander profile: your colour, troop style and building style ----------
const profileKey = 'frontlines.profile';
let profile = { color: 0, troops: 'soldier', buildings: 'classic' };
try { profile = { ...profile, ...JSON.parse(localStorage.getItem(profileKey) || '{}') }; } catch { /* private mode: defaults */ }
function saveProfile() { try { localStorage.setItem(profileKey, JSON.stringify(profile)); } catch { /* not saved */ } syncBands(); }

// give every side its look: the player gets the profile (and swaps colours with the bot that had
// it), bots get a random troop / building style, different from each other where possible
function dress(factions, seed, withPlayer = true) {
  const r = rng(seed ^ 0x5eed);
  if (withPlayer) wearProfile(factions);
  const shuffle = (a) => a.map((v) => [r(), v]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  const pick = (all, taken) => { const free = shuffle(all.filter((v) => !taken.includes(v))); return free.length ? free : shuffle(all); };
  const tPool = pick(Object.keys(troopStyles), withPlayer ? [profile.troops] : []), bPool = pick(Object.keys(buildingStyles), withPlayer ? [profile.buildings] : []);
  factions.forEach((f, i) => {
    if (f.skin) return;
    f.skin = { troops: tPool[i % tPool.length], buildings: bPool[(i + 1) % bPool.length] };
  });
  return factions;
}

// the player's side (faction 0, not a bot) takes the commander profile's colour and styles; a bot
// that had that colour gets the player's old one. also used on a resumed battle, whose save still
// has the look from before a change in the commander panel
function wearProfile(factions) {
  const me = factions[0];
  if (!me || me.ai) return;
  const other = factions.find((f, i) => i > 0 && f.color === profile.color);
  if (other) other.color = me.color;
  me.color = profile.color;
  // a bot already wearing the new troop / building style takes the player's old one instead
  const old = me.skin;
  if (old) for (const f of factions.slice(1)) {
    if (!f.skin) continue;
    if (f.skin.troops === profile.troops) f.skin = { ...f.skin, troops: old.troops };
    if (f.skin.buildings === profile.buildings) f.skin = { ...f.skin, buildings: old.buildings };
  }
  me.skin = { troops: profile.troops, buildings: profile.buildings };
}

// next conquest map, built in a worker while the perk card is up; startBattle takes it when it
// matches (else, or without worker support, it generates the map itself as before)
let nextMap = null;   // { key, map | null, ready: promise that settles when the worker is done }
const mapOpts = (setup) => ({ seed: setup.seed, cells: setup.cells, grid: rules.grid, shape: setup.shape ?? 'random', obstacles: true, detail: setup.detail ?? 1, stamp: setup.stamp ?? null });
const mapKey = (o) => `${o.seed}|${o.cells}|${o.detail}|${o.shape}`;
// one worker for the whole session (its modules load once, not on every stage); jobs are matched
// by key, so a late answer for an older stage is ignored
let mapWorker = null, mapWorkerFailed = false;
const mapJobs = new Map();   // key -> resolve
// paint jobs (idle prep: the next map view's layers and sprites drawn in the worker), id -> resolve
const paintJobs = new Map();
let paintId = 0;
// resolves with the worker's paint result, or null (no worker, no OffscreenCanvas, error): the
// caller then draws on the main thread in slices as before
function workerPaint(key, theme, v, colors, fill) {
  const w = getMapWorker();
  if (!w || typeof OffscreenCanvas === 'undefined') return Promise.resolve(null);
  const id = ++paintId;
  const st = v.st.map((s) => ({ building: s.building, color: s.color, fill: s.fill, skin: s.skin, huts: s.huts }));
  return new Promise((res) => {
    paintJobs.set(id, (d) => { if (d.error) console.warn('worker paint failed:', d.error); res(d.res ?? null); });
    w.postMessage({ paint: id, key, theme, size: v.size, dpr: v.dpr, st, colors, fill });
  });
}
function getMapWorker() {
  if (mapWorker || mapWorkerFailed) return mapWorker;
  try {
    // same ?v= build stamp as this module, so the worker never mixes old and new files
    mapWorker = new Worker(new URL('./mapworker.js' + new URL(import.meta.url).search, import.meta.url), { type: 'module' });
    mapWorker.onmessage = (e) => {
      if (e.data.paint) { paintJobs.get(e.data.paint)?.(e.data); paintJobs.delete(e.data.paint); return; }
      const { key, map } = e.data; mapJobs.get(key)?.(map); mapJobs.delete(key);
    };
    mapWorker.onerror = (e) => {
      console.warn('map worker failed:', e.message); mapWorkerFailed = true; mapWorker = null;
      for (const r of mapJobs.values()) r(null);
      mapJobs.clear();
      for (const r of paintJobs.values()) r({ error: 'worker failed' });
      paintJobs.clear();
    };
  } catch { mapWorkerFailed = true; }   // no module workers: the stage generates its map on start
  return mapWorker;
}
function preloadMap(setup) {
  const opts = mapOpts(setup), key = mapKey(opts), w = getMapWorker();
  const job = { key, map: null };
  job.ready = w ? new Promise((res) => mapJobs.set(key, (map) => { job.map = map; res(); })) : Promise.resolve();
  nextMap = job;
  // the fair-start reshaping runs in the worker too (Battle uses map.starts when the count matches)
  const starts = setup.equalStarts === false ? null : { k: setup.factions.length, capital: !!setup.factions[0]?.capital, seed: setup.seed };
  w?.postMessage({ key, opts, starts, theme: themeOf(setup) });   // + the map view's prep for its climate
}
// the zoom-out waits (behind its snapshot) for a map the worker is still building, at most 7 s
function mapReady(setup) {
  const key = mapKey(mapOpts(setup));
  if (nextMap?.key !== key || nextMap.map) return Promise.resolve();
  return Promise.race([nextMap.ready, new Promise((r) => setTimeout(r, 7000))]);
}

let lastStart = null;   // tuning panel: 'restart round' replays the last battle setup
// the battle for a setup: its map (the worker's if it built this one, else generated now; random
// island shape + lakes/mountains, setup.shape can force a shape), every side dressed
function makeBattle(setup) {
  const opts = mapOpts(setup), pre = nextMap?.key === mapKey(opts) ? nextMap.map : null;
  const map = pre ?? generateMap(opts);
  nextMap = null;
  if (autoplay) setup.factions[0] = { ai: true, color: 0, think: 1.5, personality: personalities.aggressive };
  dress(setup.factions, setup.seed);
  return new Battle(map, setup);
}
const themeOf = (setup) => setup.theme ?? themeNames[setup.seed % themeNames.length];
// made = a battle already built by makeBattle (idle zoom-out: built and its map view set up in
// slices behind the animation, so starting it here costs no frame)
function startBattle(setup, m, rid = -1, made = null) {
  document.querySelector('.fog-flood')?.remove();   // campaign-lost flood (fogFlood)
  lastStart = [setup, m, rid];
  battle = made ?? makeBattle(setup);
  const map = battle.map;
  zoomMax = 5 / mapScale(map);
  mode = m; regionId = rid; selected = -1; hover = -1; drag = null; paused = false; userPaused = false; key = '';
  endTutor(false);
  tutorWanted = false;   // startTutorial sets it after this
  // idle: only the first stage of a run counts down; later stages roll straight on after the zoom-out
  countdown = autoOn() || (m === 'idle' && idle.stage > 1) ? 0 : 3; goFlash = 0;
  numScale = m === 'idle' ? idle.scale : 1;
  idleKilled = 0; idleEarned = 0; fogLog = []; idleBT = 0; closeCmap();
  const theme = themeOf(setup);
  if (!bv) { bv = new MapView($('battle-canvas'), map, theme); bv.fitIsland = true; bv.size = 0; bv.resize(); } else if (bv.map !== map) bv.setMap(map, theme);   // fitIsland: the island fills the screen
  bv.prewarm(battle.factions.map((f) => colors[f.color]), 0.16);
  // boss stage: the fog darkens into a storm (rolls in gradually); any other battle starts clear
  if (m === 'idle' && setup.boss) bv.setStorm(true); else bv.setStorm(false, true);
  $('stage').classList.toggle('hidden', m !== 'expedition' && m !== 'idle');
  if (m === 'expedition') $('stage').textContent = `Stage ${expedition.stage + 1}`;
  if (m === 'idle') $('stage').textContent = `${setup.boss ? 'Boss · ' : setup.ghost ? 'Rival · ' : ''}Year ${idle.stage}`;   // campaign levels are called years
  for (const id of ['idle-fogs', 'idle-shop-btn', 'idle-auto']) $(id).classList.toggle('hidden', m !== 'idle');
  $('idle-mist').classList.toggle('hidden', m !== 'idle' || !idle?.mistTotal);
  if (m === 'idle') syncIdleButtons();
  wheelOn = false;
  setCam(1, 0, 0);
  $('end').classList.add('hidden');
  renderWheel();
  show('battle');
  if (m === 'idle') preloadIdleNext();   // next stage's map builds in the worker during this stage
  // tree dom ready before the first open (it is hidden until then); never during a zoom-out (a long
  // dom build would stall its animation), so it waits for the zoom to end
  if (m === 'idle') setTimeout(function prebuild() { if (zooming) { setTimeout(prebuild, 400); return; } const go = () => { if (mode === 'idle' && !shopOpen()) renderShop(); }; if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 4000 }); else go(); }, 2500);
}

function startSkirmish() {
  track('play-quick-battle');
  const seed = Math.floor(Math.random() * 1e9), r = rng(seed), types = Object.keys(personalities);
  startBattle({
    seed, cells: 22, neutral: [0.15, 0.35],
    factions: [{ ai: false, color: 0 }, ...[1, 2, 3].map((color) => ({
      ai: true, color, think: 3, personality: personalities[types[Math.floor(r() * types.length)]],
    }))],
  }, 'skirmish');
}

const colorOfFaction = (f) => (f < 0 ? neutral : colors[battle.factions[f].color]);
const isMine = (sid) => sid >= 0 && battle.segs[sid].owner === 0;
const canTarget = (from, to) => from >= 0 && to >= 0 && from !== to && battle.segs[from].adj.includes(to);

// repaint the map raster when ownership, buildings or the selection changed
function paintBattle() {
  const k = `${battle.version}:${selected}:${wheelOn}`;
  if (k === key) return;
  key = k;
  if (selected >= 0 && !isMine(selected)) selected = -1;
  bv.paint(styleFor(battle));
  renderWheel();
}
// how battle b's tiles look on the map (owner colour, building / shrine / camp / huts)
function styleFor(b) {
  return (id) => {
    const s = b.segs[id], o = s.owner;
    let building = s.obelisk ? 'obelisk' : s.building ?? (s.relic ? 'relic' : s.home ? 'home' : s.camp ? 'camp' + s.camp : null);   // shrine shows until something is built
    // campaign obelisks: a Fogbound keep's obelisk stays grey, even once you take it (the Fogbound
    // left on the map still worship the Fog), until the stage is cleared (b.lit): then every obelisk
    // shines. your own keep: lit after stage 1 (homeLit), grey on stage 1 until you clear it
    if (building === 'capital' && b.capObelisks && s.capital) building = b.lit || (id === b.factions[0].capitalSeg && b.homeLit) ? 'capital-lit' : 'capital-fog';
    if (o < 0) return { color: null, fill: 0, building, huts: !building };   // neutral: shacks show people live there
    return { color: colors[b.factions[o].color], fill: 0.16, building, skin: b.factions[o].skin?.buildings };
  };
}

// troop figures in tiles, tile numbers, sea routes and armies (marching / fighting) for battle b
// drawn on view v; ac = not-yet-simulated time (smooth motion); numbers = draw the number badges
// big conquest maps (continent, world): badges, labels and figures shrink by mapScale (render.js)
// and the camera glides in by 1 / mapScale after the zoom-out
// troop figures: one soldier per troopsPerDot troops (battalions of x5 on zoomed-out maps); z =
// figure scale (small but visible), sp = spacing of the figures on a tile
function unitLook(v, b) {
  const z = Math.max(1, Math.min(1.9, v.size / 480)) * mapScale(b.map);
  const kind = (b.map.detail ?? 1) < 0.7 ? 'battalion' : 'soldier';
  return { z, kind, per: rules.troopsPerDot * (kind === 'battalion' ? 5 : 1), sp: (kind === 'battalion' ? 12 : 4.6) * z };
}
function drawUnits(ctx, v, b, ac, numbers) {
  // battle camera zoom: badges grow only with zoom^0.35 on screen (else they'd fill the view at 5x)
  // in 4% steps: badges / labels are cached per font size, and a smooth zoom (camera glide, pinch)
  // made every frame a new size, so every badge was re-rendered each frame (~30 ms frames)
  const lk = v === bv ? 1.04 ** Math.round(Math.log(cam.z ** 0.65) / Math.log(1.04)) : 1;
  const fs = Math.max(11, Math.min(18 * uiK, v.size / 30)) * mapScale(b.map) / lk;
  const { z, kind, per, sp } = unitLook(v, b), dpr = v.dpr;
  // relic mausoleums (tile without a building): a slow pulsing candle glow in the doorway and a
  // faint light pool at its foot, added on top of the cached sprite so the special tiles catch the eye
  const glow = 0.5 + 0.5 * Math.sin(performance.now() / 650);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const s of b.segs) {
    if (!s.relic || s.building) continue;
    const [p] = v.spots(s.id, 1, 0), u = v.u;
    if (!p) continue;
    const gx = p[0], gy = p[1] - u * 1.5, r = u * (2.2 + 0.7 * glow);
    const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
    g.addColorStop(0, `rgba(255, 220, 120, ${0.32 + 0.2 * glow})`); g.addColorStop(0.4, `rgba(255, 200, 90, ${0.12 + 0.1 * glow})`); g.addColorStop(1, 'rgba(255, 190, 80, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(gx, gy, r, 0, Math.PI * 2); ctx.fill();
    const f = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], u * 4.5);
    f.addColorStop(0, `rgba(255, 210, 110, ${0.08 + 0.07 * glow})`); f.addColorStop(1, 'rgba(255, 210, 110, 0)');
    ctx.fillStyle = f;
    ctx.save(); ctx.translate(p[0], p[1]); ctx.scale(1, 0.55); ctx.translate(-p[0], -p[1]);
    ctx.beginPath(); ctx.arc(p[0], p[1], u * 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  for (const s of b.segs) {
    if (!s.obelisk) continue;
    const [p] = v.spots(s.id, 1, 0), u = v.u;
    if (!p) continue;
    // drain: 0 before the win, then a flare for ~0.4 s that settles to a dim glow (spent)
    const d = s.drainAt ? (performance.now() - s.drainAt) / 1000 : -1;
    const flare = d < 0 ? 0 : d < 0.4 ? d / 0.4 : Math.max(0, 1 - (d - 0.4) / 0.8);
    const k = d > 1.2 ? 0.35 : 1, gx = p[0], gy = p[1] - u * 9.4, r = u * (3.6 + 1.1 * glow + 5 * flare);
    const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
    g.addColorStop(0, `rgba(190, 200, 255, ${(0.38 + 0.2 * glow) * k + 0.5 * flare})`); g.addColorStop(0.45, `rgba(130, 145, 255, ${(0.14 + 0.1 * glow) * k + 0.25 * flare})`); g.addColorStop(1, 'rgba(120, 130, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(gx, gy, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
  for (const s of b.segs) {
    const spots = v.troopSpots(s.id, sp);
    // neutral tiles on battalion maps (later conquest stages) show one battalion at most: their big
    // garrisons filled the map with grey figures; the number badge still tells the real count
    const n = Math.min(spots.length, s.owner < 0 && kind === 'battalion' ? 1 : Infinity, Math.ceil(s.troops / per - 0.01));
    const u = unitSprite(kind, s.owner < 0 ? '#8a8f86' : factionColors[b.factions[s.owner].color], z, dpr, s.owner < 0 ? 'soldier' : b.factions[s.owner].skin?.troops);
    for (let i = 0; i < n; i++) ctx.drawImage(u.c, spots[i][0] - u.w / 2, spots[i][1] - u.h, u.w, u.h);
  }
  // segment numbers, with the relic perk above (terrain shows in the ground itself)
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 300);
  if (numbers) for (const s of b.segs) {
    const x = v.sx(s.x), y = v.sy(s.y);
    if (s.relic) {
      ctx.fillStyle = `rgba(255, 215, 106, ${0.25 + 0.25 * pulse})`;
      ctx.beginPath(); ctx.arc(x, y - fs * 1.35, fs * (0.75 + 0.12 * pulse), 0, Math.PI * 2); ctx.fill();
      label(ctx, perks.find((p) => p.id === s.relic).icon, x, y - fs * 1.35, fs * 0.9);
    }
    const own = s.owner >= 0 ? factionColors[b.factions[s.owner].color] : null;
    pill(ctx, num(s.troops), x, y, fs * 0.85, own ?? 'rgba(90,100,95,.55)', own ?? '#4b5552');
    // idle: land left (green -> amber -> red; a red dot once dry)
    if (b.deplete && s.owner >= 0) {
      const k = b.landShare(s), w = fs * 1.5, h = Math.max(2.5, fs * 0.17), bx = x - w / 2, by = y + fs * 0.78;
      ctx.fillStyle = 'rgba(20,30,35,0.45)';
      ctx.fillRect(bx - 1, by - 1, w + 2, h + 2);
      ctx.fillStyle = k > 0.5 ? '#5bd18f' : k > 0.2 ? '#f0b43c' : '#e0533f';
      if (k > 0) ctx.fillRect(bx, by, w * k, h);
      else { ctx.beginPath(); ctx.arc(x, by + h / 2, h, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  // sea routes (world-style maps): dashed lines between islands
  if (b.map.bridges?.length) {
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.lineDashOffset = -(b.time + ac) * 14;
    for (const br of b.map.bridges) {
      const x1 = v.sx(br.ax), y1 = v.sy(br.ay), x2 = v.sx(br.bx), y2 = v.sy(br.by);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo((x1 + x2) / 2, (y1 + y2) / 2 + 10, x2, y2);
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(60,80,90,0.25)'; ctx.stroke();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.stroke();
    }
    ctx.restore();
  }
  // archers (idle): one arrow at a time arcs from each tile of a side with archers into every enemy
  // tile next to it, in the shooter's colour; each pair has its own timing so volleys don't sync
  if (numbers) {
    const tnow = (b.time + ac) / rules.timeScale;   // battle time: arrows stop while paused, smooth between steps
    ctx.save();
    ctx.lineCap = 'round';
    for (const s of b.segs) {
      if (s.owner < 0 || !b.mods(s.owner).archers) continue;
      const col = factionColors[b.factions[s.owner].color];
      for (const id of s.adj) {
        const t = b.segs[id];
        if (t.owner < 0 || t.owner === s.owner) continue;
        for (const off of [0, 0.5]) {   // two arrows per pair, half a flight apart, side by side
          const k = (tnow * 0.8 + off + ((s.id * 7 + id * 13) % 10) / 10) % 1;   // flight progress 0..1
          const x1 = v.sx(s.x), y1 = v.sy(s.y), x2 = v.sx(t.x), y2 = v.sy(t.y), hgt = fs * 0.9, along = 0.2 + 0.6 * k;
          const side = (off ? 1 : -1) * fs * 0.35, nx = -(y2 - y1), ny = x2 - x1, nl = Math.hypot(nx, ny) || 1;
          const x = x1 + (x2 - x1) * along + (nx / nl) * side, y = y1 + (y2 - y1) * along + (ny / nl) * side - Math.sin(Math.PI * k) * hgt;
          // flight direction = derivative of the arc, so the arrow tilts up, then down
          const dx = (x2 - x1) * 0.6, dy = (y2 - y1) * 0.6 - Math.cos(Math.PI * k) * Math.PI * hgt, d = Math.hypot(dx, dy) || 1;
          const ux = dx / d, uy = dy / d, len = fs * 0.85, w = fs * 0.15;
          ctx.globalAlpha = Math.min(1, Math.sin(Math.PI * k) * 3);   // fades in / out at the ends
          ctx.strokeStyle = 'rgba(255,255,255,0.75)';   // light rim so the shaft shows on dark ground
          ctx.lineWidth = Math.max(1.6, fs * 0.12);
          ctx.beginPath(); ctx.moveTo(x - ux * len, y - uy * len); ctx.lineTo(x, y); ctx.stroke();
          ctx.strokeStyle = 'rgba(60,44,28,0.95)';
          ctx.lineWidth = Math.max(0.9, fs * 0.06);
          ctx.stroke();
          ctx.fillStyle = col;   // head in the shooter's colour, fletching at the tail
          ctx.beginPath();
          ctx.moveTo(x + ux * w * 1.6, y + uy * w * 1.6);
          ctx.lineTo(x - uy * w, y + ux * w);
          ctx.lineTo(x + uy * w, y - ux * w);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.fillRect(x - ux * len - w * 0.4, y - uy * len - w * 0.4, w * 0.8, w * 0.8);
        }
      }
    }
    ctx.restore();
  }
  // armies: marching formations; at the border they jostle and clash for the fight's 1-3 s
  const now = performance.now() / 1000;
  for (const a of b.armies) {
    const f = b.segs[a.from], t = b.segs[a.to];
    // progress between sim steps: add the not-yet-simulated time, so movement is smooth at any fps
    const fighting = a.fight || a.clash, tt = fighting ? a.t : Math.min(a.stopAt, a.t + ac / a.dur);
    const x = v.sx(f.x + (t.x - f.x) * tt), y = v.sy(f.y + (t.y - f.y) * tt);
    const ang = Math.atan2(v.sy(t.y) - v.sy(f.y), v.sx(t.x) - v.sx(f.x)), ca = Math.cos(ang), sa = Math.sin(ang);
    const col = factionColors[b.factions[a.owner].color], u = unitSprite(kind, col, z, dpr, b.factions[a.owner].skin?.troops);
    const m = Math.max(1, Math.min(kind === 'battalion' ? 12 : 30, Math.ceil(a.n / per - 0.01)));
    const cols = Math.ceil(Math.sqrt(m)), seed = a.from * 31 + a.to;
    for (let i = 0; i < m; i++) {
      // rows behind the leader, ranks across the direction of travel
      const r = Math.floor(i / cols), c = i % cols, along = -r * sp * 0.9, across = (c - (cols - 1) / 2) * sp * 0.8;
      let px = x + ca * along - sa * across, py = y + sa * along + ca * across;
      if (fighting) { px += Math.sin(now * 23 + i * 1.7 + seed) * z * 1.2; py += Math.cos(now * 19 + i) * z * 0.8; }
      else py += Math.sin(now * 14 + i) * z * 0.5;   // marching bob
      ctx.drawImage(u.c, px - u.w / 2, py - u.h, u.w, u.h);
    }
    if (fighting) {
      // clash sparks just ahead of the formation
      const fx = x + ca * sp * 1.3, fy = y + sa * sp * 1.3 - 3 * z;
      ctx.lineWidth = 1.4;
      for (let k = 0; k < 4; k++) {
        const ph = now * 9 + k * 2.1 + seed, a2 = ph * 2.3;
        if (Math.sin(ph * 3.1) < 0.2) continue;
        const sx = fx + Math.sin(ph) * sp * 0.9, sy = fy + Math.cos(ph * 1.3) * sp * 0.6, len = 2.5 * z;
        ctx.strokeStyle = k % 2 ? '#fff6c8' : '#ffd76a';
        ctx.beginPath(); ctx.moveTo(sx - Math.cos(a2) * len, sy - Math.sin(a2) * len); ctx.lineTo(sx + Math.cos(a2) * len, sy + Math.sin(a2) * len); ctx.stroke();
      }
    }
    // small number above the formation (gold rim = barracks bonus)
    if (numbers) pill(ctx, num(a.n), x, y - u.h - 7 * z, fs * 0.62, a.atk > 1 ? '#e0a020' : col, col);
  }
}

function drawBattle() {
  paintBattle();
  // zoomed in: tell the view which canvas box (device px) is on screen, so it draws only that
  const c = bv.canvas;
  if (cam.z > 1.01) {
    const wrap = $('battle-wrap'), d = bv.dpr, m = 8;
    const x0 = -cam.x / cam.z - c.offsetLeft, y0 = -cam.y / cam.z - c.offsetTop;
    bv.viewRect = [(x0 - m) * d, (y0 - m) * d, (x0 + wrap.clientWidth / cam.z + m) * d, (y0 + wrap.clientHeight / cam.z + m) * d];
  } else bv.viewRect = null;
  const ctx = bv.drawBase();
  bv.drawAmbient(ctx, performance.now() / 1000);   // water sparkles + drifting cloud shadows
  // selected segment: glowing outline; its neighbours: dashed outlines
  // highlight: the tile you're dragging from (with its neighbours), else the selected tile
  const hl = drag ? drag.from : selected;
  if (hl >= 0) bv.highlight(ctx, hl, colors[battle.factions[0].color], battle.segs[hl].adj, performance.now() / 1000);
  // mouse hover: the tile under the cursor lights up; while dragging, the tile that would get the
  // troops (gold = attack, white = move to your own); touch has no hover, so it skips this
  if (mouseOver && hover >= 0 && battle.segs[hover]) {
    if (drag) { if (hover !== drag.from && canTarget(drag.from, hover)) bv.hoverTile(ctx, hover, isMine(hover) ? [255, 255, 255] : [240, 170, 40], true); }
    else if (hover !== selected) bv.hoverTile(ctx, hover);
  }
  const fs = Math.max(11, Math.min(18 * uiK, bv.size / 30)) * mapScale(battle.map);
  drawUnits(ctx, bv, battle, acc, true);
  drawFx(ctx, fs);
  drawTutor(ctx, fs);
  updateWheel();   // follows zoom / pan
  updateBuildBar();
  // player routes: dashed arrows with a moving dash
  ctx.save();
  for (const [a, r] of battle.routes) {
    const s = battle.segs[a], t = battle.segs[r.to];
    if (s.owner !== 0) continue;
    const x1 = bv.sx(s.x), y1 = bv.sy(s.y), x2 = bv.sx(t.x), y2 = bv.sy(t.y);
    const ang = Math.atan2(y2 - y1, x2 - x1), len = Math.hypot(x2 - x1, y2 - y1);
    const sx = x1 + Math.cos(ang) * fs * 1.2, sy = y1 + Math.sin(ang) * fs * 1.2;
    const ex = x1 + Math.cos(ang) * (len - fs * 1.3), ey = y1 + Math.sin(ang) * (len - fs * 1.3);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.85)';
    ctx.setLineDash([6, 5]); ctx.lineDashOffset = -(battle.time + acc) * 20;
    ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath();   // arrow head
    ctx.moveTo(ex + Math.cos(ang) * 6, ey + Math.sin(ang) * 6);
    ctx.lineTo(ex + Math.cos(ang + 2.5) * 8, ey + Math.sin(ang + 2.5) * 8);
    ctx.lineTo(ex + Math.cos(ang - 2.5) * 8, ey + Math.sin(ang - 2.5) * 8);
    ctx.fillStyle = '#fff'; ctx.fill();
  }
  ctx.restore();
  // drag arrow from the selected segment to the pointer
  if (drag && drag.moved) {
    const f = battle.segs[drag.from], fx = bv.sx(f.x), fy = bv.sy(f.y);
    const ok = canTarget(drag.from, hover);
    const tx = ok ? bv.sx(battle.segs[hover].x) : drag.x, ty = ok ? bv.sy(battle.segs[hover].y) : drag.y;
    ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty);
    ctx.lineWidth = 4; ctx.setLineDash([8, 6]);
    ctx.strokeStyle = ok ? '#fff' : 'rgba(255,255,255,.4)';
    ctx.stroke(); ctx.setLineDash([]);
    if (ok) label(ctx, '→ ' + num(battle.segs[drag.from].troops * pct), (fx + tx) / 2, (fy + ty) / 2 - fs, fs * 0.8, '#ffd76a');
  }
  drawCmap(ctx);
  if (!cmap && ((countdown > 0 && (!paused || userPaused)) || goFlash > 0)) drawCountdown(ctx);
  bv.endFrame();
}

// 3-2-1 countdown: a thin ink number that pops in and settles,
// in a drifting fog blob with a draining ring; then 'CONQUER' in spaced ink capitals that fades
function drawCountdown(ctx) {
  const w = bv.canvas.width / bv.dpr, h = bv.canvas.height / bv.dpr, cx = w / 2, cy = h * 0.46, R = Math.min(w, h) * 0.13;
  const now = performance.now() / 1000, ink = '#232a2c';
  ctx.save();
  // fog blob: a few soft pale puffs drifting slowly around the centre (rx, ry stretch it)
  const fog = (alpha, rx, ry) => {
    for (let i = 0; i < 5; i++) {
      const a = i * 1.26 + now * 0.35, d = i ? 0.38 : 0;
      const x = cx + Math.cos(a) * R * d * rx, y = cy + Math.sin(a * 1.3) * R * d * ry * 0.7, r = R * (i ? 0.95 : 1.35) * Math.max(rx, ry) * 0.75;
      const g = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
      g.addColorStop(0, `rgba(238,239,233,${alpha})`);
      g.addColorStop(0.6, `rgba(238,239,233,${alpha * 0.7})`);
      g.addColorStop(1, 'rgba(238,239,233,0)');
      ctx.fillStyle = g;
      ctx.save(); ctx.translate(x, y); ctx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry)); ctx.translate(-x, -y);
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (countdown > 0) {
    const n = Math.ceil(countdown), f = n - countdown;   // f: 0 -> 1 within each second
    // paused: the number holds still at full size
    const pop = userPaused ? 1 : 1 + 0.18 * Math.max(0, 1 - f * 5) ** 2;
    const alpha = f > 0.85 && !userPaused ? (1 - f) / 0.15 : 1;
    fog(0.85, 1.1, 1);
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.scale(pop, pop);
    // draining ring: faint full circle + the part of this second that is left
    ctx.lineWidth = Math.max(1.2, R * 0.018);
    ctx.strokeStyle = 'rgba(35,42,44,0.14)';
    ctx.beginPath(); ctx.arc(0, 0, R * 0.92, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(35,42,44,0.7)';
    ctx.beginPath(); ctx.arc(0, 0, R * 0.92, -Math.PI / 2, -Math.PI / 2 + (userPaused ? 1 : 1 - f) * Math.PI * 2); ctx.stroke();
    ctx.font = `300 ${R * 1.2}px 'Josefin Sans', system-ui, sans-serif`;
    ctx.fillStyle = ink;
    ctx.fillText(n, 0, R * 0.1);   // josefin sits a little high: nudge to the optical centre
  } else {
    // 'CONQUER': spaced ink capitals on a fog band; letters drift apart as it fades and rises
    const k = goFlash, spread = 1 - k;
    ctx.globalAlpha = Math.min(1, k * 1.6);
    fog(0.8, 2.6, 0.7);
    ctx.translate(cx, cy - spread * R * 0.3);
    ctx.font = `400 ${R * 0.5}px 'Josefin Sans', system-ui, sans-serif`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${R * (0.22 + spread * 0.25)}px`;
    ctx.fillStyle = ink;
    ctx.fillText('CONQUER', R * (0.11 + spread * 0.12), R * 0.05);   // shift by half a spacing: letterSpacing pads the right side
  }
  ctx.restore();
}

// battle input:
// - tap a neighbour of the selected segment = send troops there (attack, or move if it's yours)
// - tap your segment that isn't a neighbour = select it; tap the selected one again = deselect
// - drag from your segment to any neighbour = send troops
function localPos(e) {
  // canvas css px, undoing the zoom transform
  const r = pageRect(bv.canvas), p = pagePoint(e.clientX, e.clientY);
  return { x: ((p.x - r.left) * bv.size) / r.width, y: ((p.y - r.top) * bv.cssH) / r.height };
}

// ---------- zoom + pan ----------
// the map sits in #cam, which is scaled / moved with a css transform (cheap, no redraw). pinch or
// mouse wheel zooms (1x-5x) around the fingers / cursor; one finger on empty ground pans. when
// zooming settles, the view re-renders at a higher resolution so it stays sharp
let zoomMax = 5;   // 5x, more on big conquest maps (5 / mapScale, set in startBattle)
const cam = { z: 1, x: 0, y: 0 }, pointers = new Map();
let pinch = null, boostTimer = 0, boostLock = false;   // lock: the zoom-out has set the boost itself
let boostPin = false;   // trailer capture: render resolution pinned for a whole shot (pinBoost)
// render resolution for zoom z (MapView.resize caps the pixels), so zoomed-in maps stay sharp
const boostFor = (z) => (z >= 4.4 ? 5 : z >= 3.6 ? 4 : z >= 2.6 ? 3 : z >= 1.9 ? 2 : z >= 1.4 ? 1.5 : 1);
function setCam(z, x, y) {
  const w = $('battle-wrap').clientWidth, h = $('battle-wrap').clientHeight;
  cam.z = Math.min(zoomMax, Math.max(1, z));
  cam.x = Math.min(0, Math.max(w - w * cam.z, x));
  cam.y = Math.min(0, Math.max(h - h * cam.z, y));
  $('cam').style.transform = cam.z === 1 ? '' : `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
  clearTimeout(boostTimer);
  boostTimer = setTimeout(() => {
    // render resolution follows the zoom (a change rebuilds every layer, so it waits for the zoom to settle)
    if (boostLock || boostPin) return;
    const boost = boostFor(cam.z);
    if (bv && bv.boost !== boost && boostWant !== boost) reboost(boost);
  }, 300);
}
// re-render at a new zoom boost in time slices (MapView.reboostSteps), the old layers stay on screen
// until the sharper ones are ready; a newer zoom or a new map cancels a running one
let boostWant = null, boostRun = 0;
function reboost(boost) {
  const my = ++boostRun, view = bv, gen = bv.reboostSteps(boost);
  boostWant = boost;
  sliced((function* () {
    for (;;) {
      if (my !== boostRun || view !== bv || boostLock) return;
      const r = gen.next();
      if (r.done) { if (r.value) key = ''; break; }   // key = '': repaint, patches tiles that changed meanwhile
      yield r.value;
    }
  })()).finally(() => { if (my === boostRun) boostWant = null; });
}
// trailer capture (tools/trailer): render once at the boost for the shot's highest zoom and keep it,
// so a moving camera never triggers a re-render mid-shot. pinBoost(null) gives control back to setCam
async function pinBoost(z) {
  boostPin = z != null;
  if (!bv) return;
  if (!boostPin) {
    // unpinned: bring the render back in line with the current zoom
    const b = boostFor(cam.z);
    if (bv.boost !== b && !boostLock) reboost(b);
    return;
  }
  const boost = boostFor(z), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // a stage zoom-out holds boostLock and cancels re-renders: wait for it; a reboost can also be
  // cancelled by a map change, so check the boost really landed and retry a few times
  for (let tries = 0; tries < 5 && bv.boost !== boost; tries++) {
    while (boostLock) await wait(50);
    reboost(boost);
    while (boostWant != null) await wait(50);
  }
}
// glide the camera to zoom z centred on your capital (big conquest maps start zoomed in)
function focusHome(z) {
  if (z <= 1.01) return;
  const s = battle.segs[battle.factions[0].capitalSeg] ?? battle.segs.find((q) => q.owner === 0);
  if (!s) return;
  const c = bv.canvas, w = $('battle-wrap').clientWidth, h = $('battle-wrap').clientHeight;
  const px = c.offsetLeft + bv.sx(s.x), py = c.offsetTop + bv.sy(s.y), t0 = performance.now(), z0 = cam.z, x0 = cam.x, y0 = cam.y;
  // during the glide the camera layer is only moved by the compositor (will-change): else the big
  // fog layers inside it were re-rasterised at every new scale (~35 ms frames). one re-raster at the end
  $('cam').style.willChange = 'transform';
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / 700), e = 1 - (1 - k) ** 3, zz = z0 + (z - z0) * e;
    // target: capital in the middle of the screen (setCam clamps at the map edges)
    setCam(zz, x0 + (w / 2 - px * z - x0) * e, y0 + (h / 2 - py * z - y0) * e);
    if (k < 1 && screen === 'battle') requestAnimationFrame(tick);
    else { $('cam').style.willChange = ''; window.__mk?.('glided'); }
  };
  requestAnimationFrame(tick);
}
// zoom to nz keeping the screen point (px, py) (relative to the map area) fixed
function zoomAt(px, py, nz) {
  nz = Math.min(zoomMax, Math.max(1, nz));
  const wx = (px - cam.x) / cam.z, wy = (py - cam.y) / cam.z;
  setCam(nz, px - wx * nz, py - wy * nz);
}
function wrapPos(e) {
  const r = pageRect($('battle-wrap')), p = pagePoint(e.clientX, e.clientY);
  return { x: p.x - r.left, y: p.y - r.top };
}
$('battle-wrap').addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = wrapPos(e);
  zoomAt(p.x, p.y, cam.z * Math.exp(-e.deltaY * 0.0015));
}, { passive: false });
const pinchInfo = () => {
  const [a, b] = [...pointers.values()];
  return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
};
// one finger = a gesture, decided when it moves or ends:
// - drag from your tile to a neighbour = send troops there (attack, or move to your own tile;
//   a move also sets a standing route). released anywhere else = nothing sent
// - drag starting anywhere else = pan the map
// - tap your tile = select it and open its build wheel; tap anything else = close / deselect
// two fingers = pinch zoom
let gesture = null;
// map canvas input: the handlers are kept and attached to every canvas that becomes the live map
// (the idle zoom-out swaps in the prepared stage's own canvas instead of copying it)
const canvasHandlers = [];
function canvasOn(type, h) { canvasHandlers.push([type, h]); $('battle-canvas').addEventListener(type, h); }
function bindCanvas(el) { for (const [t, h] of canvasHandlers) el.addEventListener(t, h); }
canvasOn('pointerdown', (e) => {
  if (!battle) return;
  bv.canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, wrapPos(e));
  if (pointers.size === 2) {
    gesture = drag = null;
    pinch = { ...pinchInfo(), z0: cam.z, x0: cam.x, y0: cam.y };
    return;
  }
  if (pointers.size > 2) return;
  const sid = bv.segAt(e.clientX, e.clientY);
  hover = sid;
  gesture = { sid, ...wrapPos(e), x0: cam.x, y0: cam.y, mode: null };
});
// mouse over the map (hover highlight + cursor). cursor: grab hand over your own tiles (drag to
// send), pointer over others (tap for info), grabbing while dragging / panning
let mouseOver = false, cursorNow = '';
function setCursor() {
  const on = mouseOver && hover >= 0 && !!battle?.segs[hover];   // a hover from the previous map can point past this one
  const c = gesture?.mode ? 'grabbing' : !on ? '' : isMine(hover) ? 'grab' : 'pointer';
  if (c !== cursorNow) { cursorNow = c; bv.canvas.style.cursor = c; }
}
canvasOn('pointerleave', (e) => {
  if (e.pointerType !== 'mouse' || gesture) return;
  mouseOver = false; hover = -1; setCursor();
});
canvasOn('pointermove', (e) => {
  if (!battle) return;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, wrapPos(e));
  if (pinch && pointers.size === 2) {
    // keep the map point under the pinch centre under the fingers while scaling
    const p = pinchInfo(), nz = Math.min(zoomMax, Math.max(1, pinch.z0 * (p.d / Math.max(1, pinch.d))));
    const wx = (pinch.x - pinch.x0) / pinch.z0, wy = (pinch.y - pinch.y0) / pinch.z0;
    setCam(nz, p.x - wx * nz, p.y - wy * nz);
    return;
  }
  hover = bv.segAt(e.clientX, e.clientY);
  mouseOver = e.pointerType === 'mouse';
  setCursor();
  if (!gesture) return;
  const p = wrapPos(e);
  if (!gesture.mode && Math.hypot(p.x - gesture.x, p.y - gesture.y) > 8) {
    const troopDrag = !cmap && isMine(gesture.sid) && battle.state === 'running' && countdown <= 0;
    gesture.mode = troopDrag ? 'drag' : 'pan';
    if (troopDrag) drag = { from: gesture.sid, moved: true, ...localPos(e) };
  }
  if (gesture.mode === 'pan') setCam(cam.z, gesture.x0 + p.x - gesture.x, gesture.y0 + p.y - gesture.y);
  else if (gesture.mode === 'drag') Object.assign(drag, localPos(e));
});
function pointerEnd(e) {
  pointers.delete(e.pointerId);
  if (pinch && pointers.size < 2) pinch = null;
}
canvasOn('pointercancel', (e) => { pointerEnd(e); gesture = drag = null; });
canvasOn('pointerup', (e) => {
  const wasPinch = !!pinch, g = gesture;
  pointerEnd(e);
  gesture = null;
  if (wasPinch || !g) { drag = null; return; }
  if (cmap) { if (!g.mode && g.sid === cmap.hid) cmapGo(); drag = null; return; }   // campaign screen: your tile starts
  const playing = battle.state === 'running' && countdown <= 0;
  if (g.mode === 'drag') {
    const to = bv.segAt(e.clientX, e.clientY);
    if (playing && canTarget(g.sid, to)) sendFrom(g.sid, to);
    // dragged back onto the same tile: stop its sending (the standing route)
    else if (playing && to === g.sid && isMine(to)) {
      if (battle.routes.has(to)) { battle.clearRoute(to); flash('✋ Route removed: this tile keeps its foglets'); }
      else flash('Cancelled');
    }
  } else if (!g.mode && playing) tapAt(g.sid);
  drag = null;
});

// a tap on tile sid (or -1 = off the map): your tile = select it + build wheel (tiles with a
// structure or capitals just show their info / route); the same tile again or anything else = close
function tapAt(sid) {
  if (isMine(sid) && sid !== selected) selected = sid;
  else selected = -1;
}

function sendFrom(from, to) {
  const n = Math.floor(battle.segs[from].troops * pct);
  if (!tutorAllows(from, to)) { flash('👆 Follow the tutorial: drag along the glowing path'); return; }
  const sent = battle.send(0, from, to, n);
  if (sent && !isMine(to)) tutorEvent('attack');
  // own target: also set a standing route that keeps (1 - pct) of the cap (always on)
  if (isMine(to) && battle.setRoute(0, from, to, 1 - pct)) {
    flash(`🔁 Route set: keeps ${Math.round((1 - pct) * 100)}% of cap, forwards the rest`);
    tutorEvent('route');
  } else if (!sent) flash('Not enough foglets');
}

$('route-stop').onclick = () => { if (selected >= 0) battle.clearRoute(selected); };

// right click on a neighbour of the selected tile = send there (pc). the browser menu stays off
canvasOn('contextmenu', (e) => e.preventDefault());
canvasOn('pointerdown', (e) => {
  if (e.button !== 2 || !battle) return;
  e.stopImmediatePropagation();   // not a pan / drag gesture
  if (battle.state !== 'running' || countdown > 0) return;
  const to = bv.segAt(e.clientX, e.clientY);
  if (canTarget(selected, to)) sendFrom(selected, to);
  else if (isMine(to)) selected = to;   // own tile that isn't a neighbour: select it instead
});

// white line icons (24x24, stroked) per building
const wheelIcons = {
  farm: '<path d="M12 22V9"/><path d="M12 9c-2.5 0-4-1.8-4-4 2.5 0 4 1.8 4 4zM12 9c2.5 0 4-1.8 4-4-2.5 0-4 1.8-4 4z"/><path d="M12 14c-2.5 0-4-1.8-4-4 2.5 0 4 1.8 4 4zM12 14c2.5 0 4-1.8 4-4-2.5 0-4 1.8-4 4z"/><path d="M12 19c-2.5 0-4-1.8-4-4 2.5 0 4 1.8 4 4zM12 19c2.5 0 4-1.8 4-4-2.5 0-4 1.8-4 4z"/>',
  barracks: '<path d="M4 4l11 11M4 4v3l10 10M4 4h3l10 10"/><path d="M20 4L9 15M20 4v3L10 17M20 4h-3L7 14"/><path d="M13 17l4 4M11 17l-4 4"/>',
  fort: '<path d="M4 21V9h3V6h2v3h2V6h2v3h2V6h2v3h3v12z"/><path d="M10 21v-5a2 2 0 0 1 4 0v5"/>',
  hospital: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  lab: '<path d="M9 3h6M10 3v6l-5.5 9.5A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.5L14 9V3"/><path d="M7.5 15h9"/><circle cx="10.5" cy="17.5" r=".6"/><circle cx="13.5" cy="18" r=".6"/>',
};
// ---------- build bar (bottom centre): the 5 buildings for the selected tile ----------
// a slot is live when the selected tile is yours, has no structure and is not a capital / obelisk;
// greyed when the tile lacks the foglets. click or keys 1-5 build; hover shows what it does
const buildTypes = Object.keys(buildings);
$('buildbar').innerHTML = buildTypes.map((t, i) => `<button class="bslot" data-type="${t}">
  <span class="key">${i + 1}</span><svg viewBox="0 0 24 24" class="bi">${wheelIcons[t]}</svg><span class="cost"></span></button>`).join('');
const buildable = (s) => s && s.owner === 0 && !s.building && !s.capital && !s.obelisk;
function buildOn(type) {
  const s = selected >= 0 ? battle?.segs[selected] : null;
  if (!battle || battle.state !== 'running') return;
  if (!buildable(s)) { flash(s && s.owner === 0 ? 'This tile already has a structure' : 'Select one of your tiles first'); return; }
  if (battle.build(0, selected, type)) { sfx.build(); tutorEvent('build'); }
  else flash(`${buildings[type].name} needs ${num(battle.costOf(0, type))} foglets in this tile`);
}
let barKey = '';
function updateBuildBar() {
  const s = selected >= 0 ? battle.segs[selected] : null, live = buildable(s);
  const hint = !!tutor && tutorSteps[tutor.step]?.id === 'build';
  const k = `${live}:${hint}:` + buildTypes.map((t) => `${battle.costOf(0, t)}${live && s.troops >= battle.costOf(0, t) ? 'y' : 'n'}`).join();
  if (k === barKey) return;
  barKey = k;
  $('buildbar').classList.toggle('off', !live);
  for (const b of $('buildbar').children) {
    const c = battle.costOf(0, b.dataset.type);
    b.querySelector('.cost').textContent = num(c);
    b.classList.toggle('dim', !live || s.troops < c);
    b.classList.toggle('hint', hint && b.dataset.type === 'farm');
  }
}
let tipFor = null;
function showBuildTip(b) {
  tipFor = b;
  const t = b.dataset.type, i = buildTypes.indexOf(t), c = battle ? battle.costOf(0, t) : buildings[t].cost;
  const s = selected >= 0 && battle ? battle.segs[selected] : null;
  const state = !buildable(s) ? 'Select one of your empty tiles' : s.troops < c ? `Needs ${num(c)} foglets here (has ${num(s.troops)})` : 'Click to build';
  const d = buildings[t].desc;
  $('build-tip').innerHTML = `<h5><span>${buildings[t].name}</span><span class="muted">Key ${i + 1} · ${num(c)}</span></h5>
    <p>${d[0].toUpperCase() + d.slice(1)}.</p><div class="stat"><span class="muted">${state}</span></div>`;
  // centre the tooltip over its slot (the hud is zoomed by --ui, so divide screen px by it)
  const bar = $('buildbar').getBoundingClientRect(), r = b.getBoundingClientRect(), k = uiK || 1;
  $('build-tip').style.left = `${(r.left + r.width / 2 - bar.left) / k}px`;
  $('build-tip').classList.remove('hidden');
}
for (const b of $('buildbar').children) {
  b.onclick = () => { buildOn(b.dataset.type); if (tipFor === b) showBuildTip(b); };
  b.onpointerenter = () => showBuildTip(b);
  b.onpointerleave = () => { tipFor = null; $('build-tip').classList.add('hidden'); };
}

// build wheel: tapping your tile that has no structure opens a ring of the 5 buildings around it.
// tap a sector to build (paid with that tile's troops); the hole in the middle and everything
// outside the ring stay tappable, so sending troops works as usual (and closes the wheel)
let wheelOn = false, wheelFor = -1, wheelPos = '';
function renderWheel() {
  const box = $('wheel'), s = battle && selected >= 0 ? battle.segs[selected] : null;
  const want = wheelOn && s && s.owner === 0 && !s.building && !s.capital && !s.obelisk ? selected : -1;
  if (want === wheelFor) return;
  wheelFor = want;
  wheelPos = '';
  box.classList.toggle('hidden', want < 0);
  if (want < 0) { box.innerHTML = ''; return; }
  // ring of wedges between r0 and R, thin gaps, tick marks on the outer rim (like a game hud dial)
  const R = 100, r0 = 46, types = Object.keys(buildings), n = types.length, gap = 0.025;
  const pt = (rad, a) => [Math.cos(a) * rad, Math.sin(a) * rad].map((v) => v.toFixed(1));
  let svg = `<svg width="${(R + 8) * 2}" height="${(R + 8) * 2}" viewBox="${-R - 8} ${-R - 8} ${(R + 8) * 2} ${(R + 8) * 2}" style="left:${-R - 8}px;top:${-R - 8}px">
    <defs><radialGradient id="wheel-hot" cx="0" cy="0" r="${R}" gradientUnits="userSpaceOnUse"><stop offset="0.45" stop-color="#e0961a" stop-opacity="0.35"/><stop offset="1" stop-color="#ffd76a" stop-opacity="0.95"/></radialGradient></defs>
    <circle class="glass" r="${R}"/><circle class="hole" r="${r0}"/>`;
  for (let i = 0; i < 60; i++) {   // tick marks
    const a = (i / 60) * Math.PI * 2, [x1, y1] = pt(R + 2, a), [x2, y2] = pt(R + (i % 5 ? 4 : 7), a);
    svg += `<line class="tick" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  }
  types.forEach((t, i) => {
    const a0 = -Math.PI / 2 - Math.PI / n + (i / n) * Math.PI * 2 + gap, a1 = a0 + (Math.PI * 2) / n - gap * 2, am = (a0 + a1) / 2;
    const [ax, ay] = pt(r0 + 2, a0), [bx, by] = pt(R - 2, a0), [cx, cy] = pt(R - 2, a1), [dx, dy] = pt(r0 + 2, a1);
    const d = `M${ax},${ay} L${bx},${by} A${R - 2},${R - 2} 0 0 1 ${cx},${cy} L${dx},${dy} A${r0 + 2},${r0 + 2} 0 0 0 ${ax},${ay} Z`;
    const [ix, iy] = pt(72, am);
    svg += `<g class="sector" data-type="${t}"><path class="bg" d="${d}"/>
      <g class="ico" transform="translate(${ix},${iy - 7}) scale(1.3) translate(-12,-12)">${wheelIcons[t]}</g>
      <text class="cost" x="${ix}" y="${+iy + 17}">${num(battle.costOf(0, t))}</text></g>`;
  });
  svg += `<circle class="rim" r="${R}"/><circle class="rim inner" r="${r0}"/></svg>`;
  box.innerHTML = svg;
  // small screens (phone landscape): shrink the wheel to fit around the tile
  const k = Math.max(0.62, Math.min(1, $('battle-wrap').clientHeight / 560));
  box.firstElementChild.style.setProperty('--k', k);
  box.firstElementChild.style.transformOrigin = `${R + 8}px ${R + 8}px`;
  for (const g of box.querySelectorAll('.sector')) {
    g.addEventListener('pointerdown', (e) => e.stopPropagation());
    g.addEventListener('click', () => {
      if (battle.build(0, selected, g.dataset.type)) { sfx.build(); tutorEvent('build'); }
      else flash(`${buildings[g.dataset.type].name} needs ${num(battle.costOf(0, g.dataset.type))} foglets in this tile`);
    });
  }
  updateWheel();
}
// sector states (enough troops?) and position over the tile, following zoom / pan
function updateWheel() {
  if (wheelFor < 0) return;
  const s = battle.segs[wheelFor];
  for (const g of $('wheel').querySelectorAll('.sector')) {
    g.classList.toggle('off', s.troops < battle.costOf(0, g.dataset.type));
    g.classList.toggle('hint', !!tutor && tutorSteps[tutor.step].id === 'build' && g.dataset.type === 'farm');   // tutorial: build this
  }
  const r = pageRect(bv.canvas), wr = pageRect($('battle-wrap'));
  const left = Math.round(r.left - wr.left + (bv.sx(s.x) * r.width) / bv.size), top = Math.round(r.top - wr.top + (bv.sy(s.y) * r.height) / bv.cssH);
  const pos = `${left}px,${top}px`;
  if (pos !== wheelPos) { wheelPos = pos; $('wheel').style.transform = `translate(${pos})`; }
}

// capital: nothing can be built; its carried-over bonuses ('' when there are none: the idle
// campaign carries no buildings over, so its capital would only list +0%)
function capitalInfo(s) {
  const b = s.bonus, pc = (v) => `+${Math.round(v * 100)}%`;
  if (!b || !(b.growth || b.hosp || b.lab || b.def || b.atk)) return '';
  return `Bonuses: ${pc(b.growth)} growth here · ${pc(b.hosp)} in neighbours · ${pc(b.lab)} everywhere · defense ${pc(b.def)} · attack ${pc(b.atk)}`;
}

// what a tile's building does, with its owner's perks (granary, healers, scholars, stonemasons)
function buildingEffect(s) {
  const m = battle.mods(s.owner), pc = (v) => `+${Math.round(v * 100)}%`;
  switch (s.building) {
    case 'farm': return `${pc(effects.farmGrowth * (m.farm ?? 1))} growth here`;
    case 'hospital': return `${pc(effects.hospitalGrowth * (m.hospital ?? 1))} growth on the owner's tiles next to it`;
    case 'lab': return `${pc(effects.labGrowth * (m.lab ?? 1))} growth on all the owner's tiles`;
    case 'barracks': return `foglets sent from here attack x${effects.barracksAttack}`;
    case 'fort': return `defenders count x${m.fort ?? effects.fortDefense}`;
    default: return '';
  }
}
function updatePanel() {
  // segment info line: selected segment, or the hovered one
  // (a hover / selection from the previous map can point past this map's tiles: no card then)
  const sid = selected >= 0 ? selected : hover;
  if (sid >= 0 && battle.segs[sid]) {
    // rivals are named after their colour (idle: a boss or another player's profile has its own name)
    const s = battle.segs[sid], who = s.owner < 0 ? 'Neutral' : s.owner === 0 ? 'You' : battle.factions[s.owner].name ?? colorNames[battle.factions[s.owner].color];
    const col = s.owner < 0 ? neutralColor : factionColors[battle.factions[s.owner].color];
    // card: owner ribbon (+ tile kind), troops / cap and growth, then chips for terrain, structure, relic
    const relic = s.relic ? perks.find((p) => p.id === s.relic) : null;
    const kind = s.capital ? 'Capital' : s.home ? 'Homeland' : s.camp ? 'Camp' : s.owner < 0 ? 'Village' : 'Territory';
    const r1 = (v) => (numScale === 1 ? Math.round(v * 10) / 10 : fmtBig(v * numScale));   // per-second rates
    const rate = s.owner < 0 ? `regrows to ${num(s.garrison)} · +${r1(s.baseGrowth * rules.neutralRegrow)}/s` : `+${r1(s.growth)}/s`;
    const chips = [
      s.trait && `<span>${traits[s.trait].name}: ${traits[s.trait].desc}</span>`,
      s.building && !s.capital && `<span>${buildings[s.building].icon} ${buildings[s.building].name}: ${buildingEffect(s)}</span>`,
      relic && `<span class="gold">✨ ${relic.name}: ${relic.desc}</span>`,
      s.obelisk && `<span class="gold">💠 Mist obelisk: win the boss stage and it pours out Mist</span>`,
      s.capital && s.owner === 0 && capitalInfo(s) && `<span class="gold">${capitalInfo(s)}</span>`,
      battle.deplete && s.owner >= 0 && `<span>🌾 Land: ${battle.landShare(s) > 0 ? `${Math.round(battle.landShare(s) * 100)}% left (raises ${num(battle.landLimit(s))} in all)` : 'dry, no more growth'}</span>`,
    ].filter(Boolean).join('');
    // panel: title (kind) + owner, foglets / cap with a fill bar, growth, then one row per fact
    const cap = s.owner < 0 ? s.garrison : s.cap, fill = Math.max(0, Math.min(1, s.troops / Math.max(1, cap)));
    const rows = [
      ['Growth', rate],
      s.trait && ['Terrain', `${traits[s.trait].name}: ${traits[s.trait].desc}`],
      s.building && !s.capital && ['Building', `${buildings[s.building].name}: ${buildingEffect(s)}`],
      relic && ['Relic', `${relic.name}: ${relic.desc}`, 'gold'],
      s.obelisk && ['Obelisk', mode === 'idle' ? 'win the boss year and it pours out Mist' : 'win the boss stage and it pours out Mist', 'gold'],
      s.capital && s.owner === 0 && capitalInfo(s) && ['Capital', capitalInfo(s).replace('Bonuses: ', ''), 'gold'],
      battle.deplete && s.owner >= 0 && ['Land', battle.landShare(s) > 0 ? `${Math.round(battle.landShare(s) * 100)}% left (raises ${num(battle.landLimit(s))} in all)` : 'dry, no more growth'],
    ].filter(Boolean).map(([k, v, c]) => `<div class="row${c ? ' ' + c : ''}"><span class="muted">${k}</span><span>${v}</span></div>`).join('');
    $('seg-info').innerHTML = `<h3><span>${kind}</span><span class="who"><i style="background:${col}"></i>${who}</span></h3>
      <div class="row big"><span>Foglets</span><b>${num(s.troops)} / ${num(cap)}</b></div>
      <div class="meter"><span style="width:${(fill * 100).toFixed(1)}%"></span></div>${rows}`;
  } else $('seg-info').textContent = '';
  // selected tile's route (if any) with a stop button
  const route = selected >= 0 ? battle.routes.get(selected) : null;
  $('route-info').classList.toggle('hidden', !route);
  if (route) $('route-info').firstElementChild.textContent = `Route: keeps ${Math.round(route.keep * 100)}% of cap, forwards the rest`;
  const res = battle.factions[0].reserve;
  $('clock').textContent = (mode === 'idle' ? (innerWidth < 1000 ? tideLeft() : `Fog Tide ${tideLeft()}`) : fmtTime(battle.time)) + (res >= 1 ? ` · reserve ${num(res)}` : '');
  $('clock').title = res >= 1 ? 'Reserve: flows into your capital when it has room' : mode === 'idle' ? `The Fog Tide comes in ${tideLeft()} (minutes of play) and ends the campaign` : '';
  // top bar: tiles held / all tiles, all your foglets and their growth per second
  let held = 0, men = 0, grow = 0;
  for (const q of battle.segs) if (q.owner === 0) { held++; men += q.troops; grow += q.growth; }
  $('hud-land').textContent = `${held} / ${battle.segs.length}`;
  $('hud-troops').textContent = num(men);
  $('hud-rate').textContent = `+${numScale === 1 ? Math.round(grow * 10) / 10 : fmtBig(grow * numScale)}/s`;
  renderPerks();
  if (mode === 'idle') updateIdleHud();
}

// conquest perk column (left, under the top-left hud): the perks picked so far, then the relic
// perks of tiles you hold (gold ring, gone when the tile is lost). rebuilt only when the list changes
let perkKey = '';
function renderPerks() {
  const on = mode === 'expedition' && expedition;
  const picked = on ? expedition.perks : [];
  const relics = on ? [...new Set(battle.segs.filter((s) => s.owner === 0 && s.relic).map((s) => s.relic))] : [];
  const k = picked.join() + '|' + relics.join();
  if (k === perkKey) return;
  perkKey = k;
  const bar = $('perk-bar');
  bar.innerHTML = '';
  for (const [id, relic] of [...picked.map((id) => [id, false]), ...relics.map((id) => [id, true])]) {
    const p = perks.find((x) => x.id === id), b = document.createElement('button');
    b.className = 'perk-chip' + (relic ? ' relic' : '');
    b.textContent = p.icon;
    b.title = `${p.name}: ${p.desc}`;
    b.onclick = () => flash(`${p.icon} ${p.name}${relic ? ' (relic)' : ''}: ${p.desc}`, 2600);
    bar.appendChild(b);
  }
  bar.classList.toggle('hidden', !bar.children.length);
}

$('pct').oninput = () => setPct(+$('pct').value / 100);
function setPct(p) {
  pct = Math.round(Math.min(1, Math.max(0.1, p)) * 20) / 20;   // 10-100% in steps of 5
  $('pct').value = Math.round(pct * 100);
  $('pct-v').textContent = `${Math.round(pct * 100)}%`;
  $('pct').style.setProperty('--v', `${((pct - 0.1) / 0.9) * 100}%`);   // filled part of the track
}

$('speed').onclick = () => setSpeed(paused ? speed : 0);   // one button: pause <-> play
function setSpeed(s) {
  // during the 3-2-1 the drum stops on pause and picks up where the count is on resume
  if (screen === 'battle' && countdown > 0 && countdown < 3 && (s === 0) !== paused) { if (s === 0) sfx.drumStop(); else sfx.drumFrom(3 - countdown); }
  paused = s === 0;
  userPaused = paused;
  if (s > 0) speed = s;
  $('speed').textContent = paused ? 'Play' : 'Pause';
  $('speed').classList.toggle('paused', paused);
}

// stats grid for end screens: fights, economy, territory, buildings by type
// conquest score box: this stage's points by part, the run total; at the end of a run (saved =
// saveRun result) the rank and the top 5 runs with this one highlighted
function scoreHtml(gain, saved = null) {
  const part = (label, v) => (v ? `<span>${label} <b>+${v.toLocaleString()}</b></span>` : '');
  let h = `<div class="score-box"><div class="score-total">🏅 <b data-n="${expedition.points}">0</b> points`
    + (saved?.rank ? ` · <b>#${saved.rank}</b> of your runs` : '') + `</div><div class="score-parts">`
    + part('clear', gain.clear) + part('★ stars', gain.stars) + part('⏱️ speed', gain.speed) + part('🗡️ kills', gain.kills) + '</div>';
  if (saved) h += boardHtml(saved.runs.slice(0, 5), saved.run.id);
  return h + '</div>';
}
// table of runs (rank, points, stage reached, time, date); mark = id of the row to highlight
function boardHtml(runs, mark = null) {
  if (!runs.length) return '<p class="hint">No runs yet: play a conquest to get on the board.</p>';
  const rows = runs.map((r, i) => `<tr class="${r.id === mark ? 'me' : ''}"><td>#${i + 1}</td><td><b>${r.points.toLocaleString()}</b></td>`
    + `<td>${r.won ? '🌍 World' : `stage ${r.reached}`}</td><td>${fmtTime(r.secs * rules.timeScale)}</td><td>${r.date}</td></tr>`).join('');
  return `<table class="board"><tr><th></th><th>Points</th><th>Reached</th><th>Time</th><th>Date</th></tr>${rows}</table>`;
}

function statsHtml(b) {
  const st = b.stats;
  const mine = b.segs.filter((s) => s.owner === 0);
  const blds = Object.entries(buildings).map(([k, v]) => [v.icon, mine.filter((s) => s.building === k).length]).filter(([, c]) => c);
  const cells = [
    ['⏱️', fmtTime(b.time), 'time'], ['🗡️', st.killed, 'killed'], ['💀', st.deaths, 'foglets lost'],
    ['🌱', st.made, 'foglets raised'], ['🏳️', st.captured, 'tiles taken'], ['🏚️', st.lost, 'tiles lost'],
    ['🗺️', `${mine.length} / ${Math.max(st.peak, mine.length)}`, 'tiles held / peak'], ['🏗️', st.built, 'built'], ['📣', st.sent, 'orders'],
  ];
  // numbers count up when the card opens (data-n = final value); tiles pop in one after another
  const val = (v) => (typeof v === 'number' ? `<b data-n="${Math.round(v)}">0</b>` : `<b>${v}</b>`);
  return `<div class="stats">${cells.map(([i, v, l], k) => `<div style="animation-delay:${0.25 + k * 0.05}s"><span>${i}</span>${val(v)}<small>${l}</small></div>`).join('')}</div>`
    + (blds.length ? `<p class="blds">Standing buildings: ${blds.map(([i, c]) => `${i} ${c}`).join(' · ')}</p>` : '');
}

// the whole campaign's stats (lost card, Fog Tide card): run.stats = every year's battle summed
// (idle.addYearStats), foglet counts already at each year's display scale. same tiles as statsHtml
function campaignStatsHtml(run) {
  const st = run.stats ?? {}, n = (k) => st[k] ?? 0;
  const cells = [
    ['⏱️', fmtTime(run.secs * rules.timeScale), 'time'], ['🏆', run.cleared, 'years won'], ['🗡️', fmtBig(n('killed')), 'killed'],
    ['💀', fmtBig(n('deaths')), 'foglets lost'], ['🌱', fmtBig(n('made')), 'foglets raised'], ['🏳️', n('captured'), 'tiles taken'],
    ['🏚️', n('lost'), 'tiles lost'], ['🏗️', n('built'), 'built'], ['📣', n('sent'), 'orders'],
  ];
  const val = (v) => (typeof v === 'number' ? `<b data-n="${Math.round(v)}">0</b>` : `<b>${v}</b>`);
  return `<div class="stats">${cells.map(([i, v, l], k) => `<div style="animation-delay:${0.25 + k * 0.05}s"><span>${i}</span>${val(v)}<small>${l}</small></div>`).join('')}</div>`;
}

// end card chrome: win/lose look, stars (1 for the win, +1 no tile lost, +1 under 6 minutes),
// then count the stat numbers up
// stars of a won battle: the win, no tile lost, under 6:00 (real time)
function starsOf(b) { return [true, b.stats.lost === 0, b.time / rules.timeScale < 360]; }

function showEnd(won, starsFor) {
  autoAdvance();   // full auto: the card moves on by itself
  $('end').classList.toggle('win', won);
  $('end').classList.toggle('lose', !won);
  $('end').classList.remove('fog-lost');   // only the lost-campaign card adds it back (lossCard)
  if (won && starsFor) {
    const got = starsOf(starsFor);
    $('end-stars').innerHTML = got.map((on) => `<span class="${on ? 'on' : ''}">★</span>`).join('');
    $('end-why').textContent = '★ victory · ★ no tile lost · ★ under 6:00';
  } else $('end-stars').innerHTML = $('end-why').textContent = '';
  $('end').classList.remove('hidden');
  const nums = [...$('end').querySelectorAll('[data-n]')], t0 = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - t0 - 300) / 900), e = k <= 0 ? 0 : 1 - (1 - k) ** 3;
    for (const el of nums) el.textContent = Math.round(+el.dataset.n * e).toLocaleString();
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// the end card's second button is red when it reads 'Withdraw', green otherwise
function withdrawLook() {
  const w = $('end-continue').textContent === 'Withdraw';
  $('end-continue').classList.toggle('red', w);
  $('end-continue').classList.toggle('green', !w);
}
function endBattle() {
  const won = battle.state === 'won';
  if (mode === 'expedition') return endStage(won);
  if (mode === 'idle') return endIdleStage(won);
  // regular end card: undo the expedition variants
  $('end-perks').innerHTML = '';
  $('end-retry').textContent = '↻ Retry';
  $('end-continue').classList.remove('hidden');
  if (won && mode === 'campaign') { campaign.conquer(regionId); pickedRegion = -1; }
  if (won && mode === 'skirmish') addQuickWin();
  track(`${mode}-${won ? 'won' : 'lost'}`);
  if (mode === 'tutorial') markTutorSeen();
  const st = battle.stats;
  $('end-title').textContent = won ? (mode === 'campaign' ? 'Region conquered!' : mode === 'tutorial' ? 'Tutorial complete!' : 'Victory!') : 'Defeated';
  $('end-stats').innerHTML = statsHtml(battle);
  // quick battle: always offer a fresh map; campaign: retry only after a loss
  $('end-retry').textContent = mode === 'skirmish' ? '▶ Play again' : '↻ Retry';
  $('end-retry').classList.toggle('hidden', won && mode !== 'skirmish');
  // quick battle: play again or withdraw to the menu (no 'continue': there is nothing to continue)
  $('end-continue').textContent = mode === 'skirmish' ? 'Withdraw' : won ? 'Continue' : 'Menu';
  if (mode === 'tutorial') $('end-continue').textContent = afterTutor === startExpedition ? '▶ Conquest' : afterTutor === startIdle ? '▶ Campaign' : afterTutor ? '▶ Quick battle' : 'Menu';
  withdrawLook();
  showEnd(won, won ? battle : null);
  setTrack(won ? 'victory' : 'defeat');
}
$('end-continue').onclick = () => {
  if (mode === 'campaign') show('campaign');
  else if (mode === 'tutorial' && afterTutor) withLoading(afterTutor);
  else withLoading(() => show('menu'));   // loading screen covers the menu's first frame
};
$('end-retry').onclick = () => {
  if (mode === 'campaign') withLoading(() => startBattle(campaign.battleSetup(regionId), 'campaign', regionId));
  else if (mode === 'expedition') withLoading(startExpedition);
  else if (mode === 'idle') { closeShop(); const fresh = idleTideCard; idleTideCard = false; withLoading(() => startIdle(fresh)); }
  else if (mode === 'tutorial') withLoading(() => startTutorial(afterTutor));
  else withLoading(startSkirmish);
};

// ---------- expedition (zoom-out roguelite) ----------
let expedition = null;

function startExpedition() {
  track('play-conquest');
  expedition = new Expedition(Math.floor(Math.random() * 1e9));
  expedition.save();
  startBattle(expedition.setup(), 'expedition');
  flash(`🧭 Stage 1: ${expedition.current.name}`);
}
// a saved run (closed tab, reload, left during the perk card): its current stage starts over
function resumeExpedition(run) {
  track('conquest-resume');
  expedition = Expedition.load(run);
  startBattle(expedition.setup(), 'expedition');
  flash(`🧭 Stage ${expedition.stage + 1}: ${expedition.current.name}`);
}
// menu: conquest asks first when a run is saved on this device
function conquestEntry() {
  const run = Expedition.saved();
  if (!run || run.stage >= stages.length) { viaTutor(startExpedition)(); return; }
  const pts = (run.scores ?? []).reduce((v, s) => v + s.total, 0);
  $('resume-text').textContent = `Your run is saved at stage ${run.stage + 1}/${stages.length} (${stages[run.stage].name})`
    + ` with ${run.perks?.length ?? 0} perk${run.perks?.length === 1 ? '' : 's'} and ${pts.toLocaleString()} points. That stage starts over.`;
  $('resume').classList.remove('hidden');
  $('resume-go').onclick = () => { $('resume').classList.add('hidden'); withLoading(() => resumeExpedition(run)); };
  $('resume-new').onclick = () => { $('resume').classList.add('hidden'); Expedition.clearSave(); viaTutor(startExpedition)(); };
}

// stage over: run lost / world won / collapse into the next capital and pick a perk
function endStage(won) {
  $('end-perks').innerHTML = '';
  track(`conquest-stage-${expedition.stage + 1}-${won ? 'won' : 'lost'}`);
  const last = expedition.stage === stages.length - 1;
  const gain = expedition.record({ won, stars: won ? starsOf(battle).filter(Boolean).length : 0, secs: battle.time / rules.timeScale, killed: battle.stats.killed });
  if (!won || last) {
    Expedition.clearSave();   // run over
    if (won) expedition.collapse(battle);
    const reached = won ? stages.length : expedition.stage + 1;
    const record = expedition.saveBest(reached);
    $('end-title').textContent = won ? 'The world is yours!' : 'Conquest over';
    const total = expedition.time + (won ? 0 : battle.time), saved = expedition.saveRun(reached, won, total / rules.timeScale);
    $('end-stats').innerHTML = `<p class="next-up">Reached stage ${reached} · total time ${fmtTime(total)}${record ? ' · 🏆 new best' : ''}</p>`
      + scoreHtml(gain, saved) + statsHtml(battle);
    $('end-retry').textContent = '▶ New conquest';
    $('end-retry').classList.remove('hidden');
    $('end-continue').textContent = 'Withdraw';
    withdrawLook();
    $('end-continue').classList.remove('hidden');
    showEnd(won, won ? battle : null);
    setTrack(won ? 'victory' : 'defeat');
    return;
  }
  const from = expedition.current, sum = expedition.collapse(battle), b = sum.bonus, pc = (v) => `+${Math.round(v * 100)}%`;
  const share = (k, label, eff) => (k ? `<li>${label}: ${k}/${sum.segments} → ${eff}</li>` : '');
  $('end-title').textContent = `${from.name} conquered!`;
  $('end-stats').innerHTML = statsHtml(battle) + `<div class="carry-box">Your ${sum.segments} tiles become one capital with <b>${sum.troops.toLocaleString()}</b> people.
    <ul class="carry">
      ${share(sum.farms, '🌾 Farms', pc(b.growth) + ' growth')}${share(sum.hosp, '➕ Hospitals', pc(b.hosp) + ' neighbour growth')}
      ${share(sum.labs, '🔬 Labs', pc(b.lab) + ' growth everywhere')}${share(sum.forts, '🛡️ Forts', pc(b.def) + ' defense')}
      ${share(sum.barracks, '⚔️ Barracks', pc(b.atk) + ' attack')}
    </ul></div>${scoreHtml(gain)}<p class="next-up">Next: ${expedition.current.name} · pick a perk</p>`;
  for (const p of expedition.choices()) {
    const btn = document.createElement('button');
    btn.className = 'perk';
    btn.innerHTML = `<span class="ico">${p.icon}</span><span><b>${p.name}</b><br><small>${p.desc}</small></span>`;
    btn.onclick = () => {
      if ($('end-perks').classList.contains('chosen')) return;   // one pick only
      expedition.perks.push(p.id);
      sfx.perk();
      $('end-perks').classList.add('chosen');
      for (const b of $('end-perks').children) b.classList.add(b === btn ? 'picked' : 'dropped');
      // sparks fly out of the picked card in a ring
      for (let i = 0; i < 16; i++) {
        const sp = document.createElement('i');
        sp.className = 'perk-spark';
        sp.style.setProperty('--a', `${(i / 16) * 360 + Math.random() * 12}deg`);
        sp.style.setProperty('--d', `${70 + Math.random() * 50}px`);
        btn.appendChild(sp);
      }
      setTimeout(() => { $('end').classList.add('hidden'); $('end-perks').classList.remove('chosen'); zoomOut(); }, 750);
    };
    $('end-perks').appendChild(btn);
  }
  $('end-retry').classList.add('hidden');
  $('end-continue').classList.add('hidden');
  showEnd(true, battle);
  setTrack('victory');
  preloadMap(expedition.setup());
}

// zoom-out: the old map shrinks into the new capital while the bigger map fades in around it
// expedition stage change, told without words in three steps:
// 1. shrink: only the won island (a snapshot) is left over the fog and shrinks smoothly to the size
//    and place of the new capital tile (the capital has the old island's outline)
// 2. glow: the little island pulses gold: it has become one tile
// 3. reveal: the new map grows outward from that tile in a widening circle, and the little island
//    fades into the capital tile underneath
const zoomSteps = { hold: 0.5, shrink: 2.2, glow: 0.7, reveal: 1.8 };   // seconds
// run a generator a few ms per frame (after each paint), so long work never blocks an animation
// frame; resolves when it is done
// a step that yields 'gpu ...' handed the gpu a piece of work: the slice ends there (one per frame)
// a step yielding 'wait' waits for the worker: the slice ends there too
const gpuStep = (v) => typeof v === 'string' && (v.startsWith('gpu') || v === 'wait');
async function sliced(gen, budget = 6) {
  for (;;) {
    const t0 = performance.now();
    while (performance.now() - t0 < budget) { const r = gen.next(); if (r.done) return; if (gpuStep(r.value)) break; }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
}
// bounding box of a map's tiles in grid cells (cached on the map; idle works it out at the stage's
// start so the zoom-out doesn't loop over the whole grid in its first frame)
function tileBox(m) {
  if (m.tileBox) return m.tileBox;
  const g = m.grid;
  let x0 = g, y0 = g, x1 = 0, y1 = 0;
  for (let c = 0; c < g * g; c++) {
    if (m.ids[c] < 0) continue;
    const x = c % g, y = Math.floor(c / g);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return (m.tileBox = [x0, y0, x1, y1]);
}
// next = the stage to zoom out to: conquest by default, idle passes its own setup / save
function zoomOut(next = { save: () => expedition.save(), setup: () => expedition.setup(), mode: 'expedition' }) {
  const wrap = bv.canvas.parentElement, old = bv.canvas;
  // the player may be zoomed in / panned (pinch, drag) or mid-gesture: put the camera back to the
  // whole map first, so the snapshot and the new map line up. the render boost stays as it is (the
  // snapshot doesn't need a rebuild) and is locked until the new map's camera has glided in
  window.__mk?.('zoom');
  pointers.clear(); pinch = gesture = null;
  boostLock = true;
  setCam(1, 0, 0);
  clearTimeout(boostTimer);
  // old island: bounding box of its tiles, in canvas css px
  const om = bv.map, g = om.grid, [x0, y0, x1, y1] = tileBox(om);
  const oc = { x: bv.sx((x0 + x1 + 1) / 2), y: bv.sy((y0 + y1 + 1) / 2), w: (x1 - x0 + 1) * bv.scale };
  // redraw the old map clean (no selection, drag arrow or banner) and keep a snapshot of it
  // (the map canvas has no fog of its own, so no frozen picture of fog shrinks along with it)
  selected = -1; drag = null; goFlash = 0; wheelOn = false;
  drawBattle();
  // idle with the next stage prepared: the live canvas itself becomes the snapshot and the prepared
  // stage's canvas (already sized, layers ready) moves in under it, so nothing is copied or
  // reallocated at the win. else: a copy of the canvas is the snapshot and the canvas is reused
  const job = next.ready?.(), swap = !!job;
  const snap = swap ? old : document.createElement('canvas');
  if (!swap) { snap.width = old.width; snap.height = old.height; snap.getContext('2d').drawImage(old, 0, 0); }
  let live = old;   // the canvas that shows the new map
  // layout px (offset*/client*): unaffected by the page rotation on phones and the camera
  const so = { x: old.offsetLeft, y: old.offsetTop };   // snapshot's place in the wrap
  // idle upgrade tree open: the map is shown shrunk (css transform). the snapshot starts at that
  // visible size and place, then the tree closes and the map snaps back to full size unseen
  const or = old.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
  const s0 = old.clientWidth ? or.width / old.clientWidth : 1;   // 1 unless the tree is open
  const sd = { x: or.left - wr.left - wrap.clientLeft - so.x, y: or.top - wr.top - wrap.clientTop - so.y };   // visible offset from layout place
  Object.assign(snap.style, { position: 'absolute', left: so.x + 'px', top: so.y + 'px', width: old.clientWidth + 'px', height: old.clientHeight + 'px', transformOrigin: '0 0', transform: `translate(${sd.x}px, ${sd.y}px) scale(${s0})` });
  if (swap) {
    // no id: the css transform transition / shop scale of #battle-canvas would fight the animation
    old.removeAttribute('id');
    Object.assign(old.style, { transition: 'none', cursor: '', flex: 'none', opacity: '' });
  }
  snap.className = 'zoom-snap';
  if (!swap) wrap.appendChild(snap);
  if (!swap) old.style.opacity = '0';
  zooming = true;
  if (shown('idle-shop') && swap) closeShop();
  else if (shown('idle-shop')) {
    old.style.transition = 'none';   // back to full size at once, under the snapshot
    closeShop();
    requestAnimationFrame(() => requestAnimationFrame(() => { old.style.transition = ''; }));
  }
  paused = true;
  const w0 = performance.now();
  // the snapshot goes on screen first; the heavy part (new battle, map view, first draw of every
  // layer, ~0.5-1 s on big maps) runs behind it and counts as the hold, instead of adding to it
  requestAnimationFrame(() => setTimeout(async () => {
    window.__mk?.('work');
    next.save();   // the new stage is where a reload picks up
    zoomHolding = true;   // no map drawing until the new view is ready (it is built in slices)
    // prepared stage: save, swap and start each get their own frame (together ~20 ms in one)
    const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    if (swap) await nextFrame();
    // idle: the next stage was prepared during this one (battle + hidden map view with every layer):
    // swap it in. else: the battle, then the map view a few ms per frame, then the stage starts
    const pre = await next.pre?.();
    let setup, made;
    if (pre) {
      setup = pre.setup; made = pre.battle;
      next.refresh?.(made);   // upgrades bought since it was prepared
      // the old map's canvases are emptied a few per frame once the zoom-out is over (left to the
      // garbage collector, freeing ~100 canvases at once was a 100+ ms pause right after the reveal)
      window.__mk?.('pre');
      let trash;
      if (swap && pre === job) {
        // the prepared canvas into the map layer under the snapshot, hidden until the reveal; it
        // becomes #battle-canvas (input handlers bound to it), its own resize() placed it already
        live = pre.view.canvas;
        live.style.opacity = '0';
        live.style.transition = 'none';
        live.id = 'battle-canvas';
        bindCanvas(live);
        wrap.insertBefore(live, snap);
        trash = bv.adopt(pre.view, true);
        trash.push(old);   // the snapshot canvas, once it is removed
        requestAnimationFrame(() => requestAnimationFrame(() => { live.style.transition = ''; }));
      } else trash = bv.adopt(pre.view);
      window.__mk?.('adopted');
      if (swap) await nextFrame();
      const free = () => { if (zooming || snap.isConnected) { setTimeout(free, 300); return; } for (let i = 0; i < 6 && trash.length; i++) { const c = trash.pop(); if (c.close) c.close(); else c.width = c.height = 0; } if (trash.length) requestAnimationFrame(free); };
      setTimeout(free, 300);
    } else {
      setup = next.setup();
      await mapReady(setup);   // map still in the worker: wait for it instead of building it again here
      // the new map renders straight away at the resolution of the zoom its camera glides to, so its
      // layers are built once (not again when the glide ends)
      bv.boost = boostFor(1 / mapScale({ detail: setup.detail }));
      made = makeBattle(setup);
      await sliced(bv.setMapSteps(made.map, themeOf(setup)));
    }
    startBattle(setup, next.mode, -1, made);
    window.__mk?.('started');
    paused = true;
    live.style.opacity = '0';
    // layers and tile sprites keep building in slices while the island shrinks; the reveal waits for
    // them. once ready the map draws again (still hidden), so the reveal's first frame is cheap
    paintBattle();
    window.__mk?.('painted');
    let ready = false;
    sliced(bv.prepSteps()).then(() => { ready = true; window.__mk?.('ready'); });
    // the new map stays hidden until the reveal: drawn once when its layers are ready, then not again
    // (the battle is paused; a redraw per frame was gpu work behind the shrink). zoomHolding ends at the reveal
    let drawn = false;
    const capId = battle.factions[0].capitalSeg, nr = { width: live.clientWidth, height: live.clientHeight }, no = { x: live.offsetLeft, y: live.offsetTop };
    const box = bv.boxes[capId] ?? [0, 0, g - 1, g - 1];
    const cc = { x: bv.sx((box[0] + box[2] + 1) / 2), y: bv.sy((box[1] + box[3] + 1) / 2), w: (box[2] - box[0] + 1) * bv.scale };
    const ratio = Math.min(1, cc.w / Math.max(1, oc.w));   // old island -> capital tile size
    const from = { x: so.x + sd.x + s0 * oc.x, y: so.y + sd.y + s0 * oc.y }, to = { x: no.x + cc.x, y: no.y + cc.y };   // island centre on screen
    const farthest = Math.hypot(Math.max(cc.x, nr.width - cc.x), Math.max(cc.y, nr.height - cc.y));   // reveal radius at the end
    // the glow: a soft gold disc behind the little island (a css drop-shadow filter on the full-size
    // snapshot cost a 50-70 ms gpu frame when it started)
    const halo = document.createElement('i');
    halo.className = 'zoom-halo';
    Object.assign(halo.style, { left: to.x + 'px', top: to.y + 'px', width: Math.max(24, cc.w * 1.7) + 'px', height: Math.max(24, cc.w * 1.7 * 0.8) + 'px' });
    wrap.insertBefore(halo, snap);
    const { hold, shrink, glow, reveal } = zoomSteps, total = hold + shrink + glow + reveal;
    const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
    const phase = (t, a, d) => Math.min(1, Math.max(0, (t - a) / d));
    let t0 = performance.now() - Math.min(hold * 1000, performance.now() - w0), prev = 0;   // work done = hold used up
    const tick = (now) => {
      // layers not built yet at the end of the shrink: the clock stands there until they are
      // (the fog keeps turning), so the reveal never starts on a map that still has to render
      if (!ready && prev && (prev - t0) / 1000 >= hold + shrink) t0 += now - prev;
      prev = now;
      const t = (now - t0) / 1000;
      // 1. shrink (scale falls off exponentially, so it reads as a steady pull-back)
      const k = ease(phase(t, hold, shrink)), s = s0 * (ratio / s0) ** k;   // s0 (shown size) -> ratio
      const px = from.x + (to.x - from.x) * k, py = from.y + (to.y - from.y) * k;
      snap.style.transform = `translate(${px - so.x - s * oc.x}px, ${py - so.y - s * oc.y}px) scale(${s})`;
      // the fog background stays as it is: it turns on its own (css animation on the compositor),
      // separate from the island, so main-thread work during the stage change can't make it jump
      // 2. glow: a gold pulse around the little island
      const gk = phase(t, hold + shrink, glow), pulse = Math.sin(gk * Math.PI);
      halo.style.opacity = pulse > 0.01 ? String(pulse) : '0';
      halo.style.scale = String(0.8 + 0.4 * pulse);
      // 3. reveal: the new map in a growing soft-edged circle around the capital; the island fades
      const rk = ease(phase(t, hold + shrink + glow * 0.5, reveal)), rad = 6 + rk * (farthest + 60);
      if (ready && !drawn && t >= hold + 0.3) { drawn = true; drawBattle(); }   // a quiet frame mid-shrink
      if (rk > 0 && zoomHolding) zoomHolding = false;
      const mask = `radial-gradient(circle at ${cc.x}px ${cc.y}px, #000 ${Math.max(0, rad - 50)}px, transparent ${rad}px)`;
      live.style.opacity = rk > 0 ? '1' : drawn ? '0.001' : '0';   // 0.001: the mask layer exists before the reveal
      live.style.webkitMaskImage = live.style.maskImage = rk >= 1 ? '' : mask;
      snap.style.opacity = String(1 - phase(t, hold + shrink + glow * 0.6, reveal * 0.5));
      if (t < total) { requestAnimationFrame(tick); return; }
      window.__mk?.('end');
      snap.remove();
      halo.remove();
      live.style.opacity = live.style.webkitMaskImage = live.style.maskImage = '';
      zooming = false;
      paused = false;
      setSpeed(speed);
      boostLock = false;
      focusHome(1 / mapScale(battle.map));
      prepCalm = performance.now() + 2500;   // glide (0.7 s) and the battle settling in first
    };
    requestAnimationFrame(tick);
  }, 0));
}

// ---------- idle mode (js/idle.js): endless zoom-out, Fog from defeated foglets buys upgrades ----------
let idle = null, idleKilled = 0, idleSaveT = 0, idleBT = 0;   // idleBT = battle time already on the campaign clock
// Fog rate for the top bar (like the foglets' +/s): Fog earned in this battle from beaten foglets and
// fog wells, sampled every 0.5 game s; the rate is the average over the last 10 game s
let idleEarned = 0, fogLog = [];
const idleMilestones = new Set([2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200]);   // analytics: stage reached

// menu / new run. a run saved mid-way (closed tab) picks up at the start of its stage
// idle: as soon as a stage's battle exists, the next stage's map starts building in the worker. the
// outline stamp only depends on this map, so it is known now; the win reuses seed + stamp
let idleNext = null;   // { stage, seed }
function preloadIdleNext() {
  if (mode !== 'idle' || !battle) return;
  idleNext = { stage: idle.stage + 1, seed: Math.floor(Math.random() * 1e9) };
  const m = battle.map;
  setTimeout(() => tileBox(m), 4000);   // for this stage's zoom-out, after its start-up frames
  const setup = idle.setup(islandShape(battle), idleNext.seed, idleNext.stage);
  preloadMap(setup);
  // a new climate's fog texture (cached per climate) is made now, not during the zoom-out
  setTimeout(() => cloudTexture(themes[setup.theme] ?? themes.summer), 3000);
  prepareNext(setup, nextMap.ready);
}

// the next idle stage, prepared while this one is played: its battle and a hidden map view with
// every outline, layer and tile sprite, built ~2 ms per frame. the zoom-out then only swaps it in
// (MapView.adopt). a stage won before it is done finishes the rest at a faster pace behind the
// zoom-out. nextPrep = { stage, seed, setup, battle, view, gen, done, budget, onDone }
let nextPrep = null, prepBox = null;
// no background prep before this time (performance.now ms): set at a stage change, so the prep never
// competes with the zoom-out, the camera glide or the battle's first seconds for the gpu
let prepCalm = 0;
function prepareNext(setup, mapReadyP) {
  if (nextPrep) nextPrep.cancelled = true;
  const job = nextPrep = { stage: idleNext.stage, seed: idleNext.seed, setup, battle: null, view: null, done: false, cancelled: false, pumping: false, budget: 2, onDone: null, mapReady: mapReadyP };
  job.gen = prepSteps(job);
  mapReadyP.then(() => setTimeout(() => pumpPrep(job), 1500));   // after the stage's own start-up work
}
function* prepSteps(job) {
  const { setup } = job;
  job.mapKey = mapKey(mapOpts(setup));   // the worker keeps this map for the paint job
  job.battle = makeBattle(setup);   // takes the worker's map (fair starts + outlines done there)
  yield 'battle';
  // hidden container the size of the camera layer, so the view sizes itself like the live one
  if (!prepBox) { prepBox = document.createElement('div'); prepBox.setAttribute('aria-hidden', 'true'); Object.assign(prepBox.style, { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none' }); document.body.appendChild(prepBox); }
  prepBox.style.width = $('cam').clientWidth + 'px'; prepBox.style.height = $('cam').clientHeight + 'px';
  prepBox.textContent = '';
  const c = document.createElement('canvas');
  prepBox.appendChild(c);
  const v = new MapView(c, job.battle.map, themeOf(setup), null, { headless: true });
  v.fitIsland = true;
  v.boost = boostFor(1 / mapScale({ detail: setup.detail }));   // the resolution the new map is shown at
  yield* v.setMapSteps(job.battle.map, themeOf(setup));
  yield 'resized';
  v.paint(styleFor(job.battle));
  // the drawing itself (static layers, every tile sprite) runs in the map worker; here its bitmaps
  // are only uploaded, ~1 M px per frame. no worker / an error: drawn here in slices instead
  const cols = job.battle.factions.map((f) => colors[f.color]);
  let res;
  // (the worker's copy of the map must be the one shown: not when the battle reshaped it)
  (job.battle.map.outlines ? workerPaint(job.mapKey, themeOf(setup), v, cols, 0.16) : Promise.resolve(null)).then((r) => { res = r; });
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
  const { sp } = unitLook(v, job.battle);
  for (const s of job.battle.segs) { v.troopSpots(s.id, sp); yield 'troops'; }
  const scratch = document.createElement('canvas').getContext('2d');
  drawUnits(scratch, v, job.battle, 0, true);   // numbers too: their badges are cached per size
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
    if (job.cancelled || mode !== 'idle') { job.pumping = false; job.cancelled = true; return; }
    // stage change running: wait (unless the zoom-out itself is waiting for this job)
    if (!job.onDone && (zooming || performance.now() < prepCalm)) { tick(); return; }
    const t0 = performance.now();
    while (performance.now() - t0 < job.budget) { const r = job.gen.next(); if (r.done) { job.done = true; break; } if (gpuStep(r.value)) break; }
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
function startIdle(screen = true) {
  track('play-campaign');
  idle = idle ?? Idle.load();
  idle.cheatPower = cheatsOn ? cheats.power : 1;   // desktop tune panel
  const saved = resumeIdleBattle();
  if (!saved) clearIdleBattle();
  startBattle(saved?.setup ?? idle.setup(), 'idle', -1, saved?.made ?? null);
  if (saved) { idleKilled = battle.stats.killed; idleBT = battle.time; countdown = 0; }   // kills / years already counted
  if (screen) { openCmap(); return; }
  if (idle.stage > 1) flash(`🌫️ Year ${idle.stage}`, 1800);
  idleIntro();
}

// ---------- exact battle save (campaign) ----------
// withdraw, closing the window (or the exe) and every 5 s keep the running stage exactly as it is;
// back in the campaign it continues from there (same map, foglets, armies, buildings, clock)
const battleKey = 'fogtide.battle';
function saveIdleBattle() {
  if (mode !== 'idle' || !battle || battle.state !== 'running' || zooming || !lastStart) return;
  const setup = lastStart[0], st = setup.stamp;
  const packed = { ...setup, stamp: st ? { n: st.n, bits: Array.from(st.data).join('') } : null };
  try { localStorage.setItem(battleKey, JSON.stringify({ v: 1, campaign: idle.campaign, stage: idle.stage, pre: battle.preStarts, setup: packed, snap: battle.snapshot() })); } catch { /* storage full or blocked: the stage starts over */ }
}
function clearIdleBattle() { try { localStorage.removeItem(battleKey); } catch { /* blocked */ } }
// the saved battle for this campaign stage, rebuilt (null = none, or it doesn't fit any more)
function resumeIdleBattle() {
  let sv = null;
  try { sv = JSON.parse(localStorage.getItem(battleKey)); } catch { /* broken save */ }
  if (!sv || sv.v !== 1 || sv.campaign !== idle.campaign || sv.stage !== idle.stage) return null;
  try {
    const setup = sv.setup;
    if (setup.stamp) setup.stamp = { n: setup.stamp.n, data: Uint8Array.from(setup.stamp.bits, (c) => +c) };
    const map = generateMap(mapOpts(setup));
    if (sv.pre) {   // the worker picked the starts: pick them the same way
      const first = setup.factions[0]?.capital && map.stampSeg >= 0 ? map.stampSeg : -1;
      map.starts = spreadStarts(map, setup.factions.length, rng(setup.seed ^ 0x51a7), first);
      equalizeStarts(map, map.starts, first);
    }
    dress(setup.factions, setup.seed);
    const b = new Battle(map, setup);
    if (!b.restore(sv.snap)) return null;
    b.factions[0].mods = idle.mods(); b.updateGrowth();   // upgrades bought since
    wearProfile(b.factions); wearProfile(setup.factions);   // the commander look may have changed since
    return { setup, made: b };
  } catch (e) { console.warn('battle save not restored', e); return null; }
}
addEventListener('pagehide', () => { if (mode === 'idle' && screen === 'battle' && idle) { saveIdleBattle(); idle.save(); } });
addEventListener('beforeunload', () => { if (mode === 'idle' && screen === 'battle' && idle) { saveIdleBattle(); idle.save(); } });

// ---------- campaign screen (mockup v3, layout A) ----------
// the real map of the stage you're on, frozen, light fog over everything but your tile, which
// pulses: click it (or the button) to start. the chronicle column on the left tells the year, the
// years left before the Fog Tide, stage, obelisks lit and Mist. it also lets you abandon the run
const ordinal = (n) => ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'][n - 1] ?? `${n}th`;
// obelisks lit this campaign: one per Fogbound chief of every stage cleared
function obelisksLit() { let n = 0; for (let k = 1; k <= idle.cleared; k++) n += stageSpec(k).bots; return n; }
function openCmap() {
  const m = battle.map, g = m.grid, ids = m.ids, terrain = m.terrain, hid = battle.factions[0].capitalSeg;
  const lab = (c) => (ids[c] >= 0 ? ids[c] : -1 - (terrain ? terrain[c] : 0));
  // loops = your tile's outline, land = every other land tile (the fog lies only on those)
  cmap = { hid, loops: hid >= 0 ? outlineLoops((c) => ids[c] === hid, lab, g) : [], landLoops: outlineLoops((c) => ids[c] >= 0 && ids[c] !== hid, lab, g) };
  const fresh = idle.clock === 0 && idle.cleared === 0, n = idle.stage, bots = battle.factions.length - 1, lit = obelisksLit();
  $('cm-year').textContent = `Year ${idle.stage}`;
  $('cm-tide').textContent = `Before the ${ordinal(idle.campaign)} Fog Tide`;
  $('cm-lore').textContent = fresh
    ? (idle.campaign === 1
      ? '112 years ago the last obelisk faded and the Fog came back. It took the minds of the Foglets around your village: they are Fogbound now. Light their obelisks before the Fog Tide swallows everything.'
      : `The last Fog Tide swallowed everything beyond your old obelisk. The Fog has taken the Foglets again. Light as many obelisks as you can before the next tide.`)
    : `${lit ? (lit === 1 ? 'One obelisk shines by your home. ' : `${lit} obelisks shine around your home. `) : ''}${bots === 1 ? 'A Fogbound chief still holds' : `${bots} Fogbound chiefs still hold`} the land beyond.`;
  $('cm-years').textContent = tideLeft();
  $('cm-bar').style.width = `${(idle.secsLeft / (idleCfg.years * 60)) * 100}%`;
  $('cm-stats').innerHTML = `<div><b>${n}</b>Year</div><div><b>${lit}</b>Obelisks lit</div><div><b>${idle.mist}</b>Mist</div>`;
  $('cm-go').textContent = fresh ? (idle.campaign === 1 ? 'Defend the village' : 'Begin the campaign') : `Continue year ${n}`;
  $('cm-abandon').classList.toggle('hidden', fresh);
  $('cm-abandon').textContent = 'Abandon campaign';
  $('cm-abandon').classList.remove('sure');
  $('cmap').classList.remove('hidden');
  $('battle').classList.add('cmap-open');   // css slides the map right of the column
}
// close the campaign screen (the map slides back)
function closeCmap() {
  if (!cmap) return;
  cmap = null;
  $('cmap').classList.add('hidden');
  $('battle').classList.remove('cmap-open');   // the map slides back (canvas transition)
}
function cmapGo() {
  if (!cmap) return;
  closeCmap();
  sfx.perk();
  flash(`🌫️ Year ${idle.stage} · the Fog Tide comes in ${tideLeft()}`, 2200);
  idleIntro();
}
$('cm-go').onclick = cmapGo;
// abandon: a second click confirms. the run ends like at the tide (Wisp side fades, Mist side stays)
// and a new campaign starts on its campaign screen
$('cm-abandon').onclick = () => {
  const b = $('cm-abandon');
  if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Click again: Wisp and upgrades fade'; return; }
  closeShop();
  clearIdleBattle();
  const run = idle.endCampaign();
  idle.save();
  trackIdleRun(run);
  track(`campaign-abandon-${run.campaign}`);
  flash('The campaign is over. Year 1: the Fog is back', 2600);
  withLoading(() => startIdle(true));
};

// the campaign screen's light fog: soft noise, built once at low resolution and drawn stretched
let cmFogCv = null;
function cmFog() {
  if (cmFogCv) return cmFogCv;
  const w = 320, h = 180, c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), im = g.createImageData(w, h), d = im.data;
  const hash = (x, y) => { let k = (x * 374761393 + y * 668265263 + 911) | 0; k = (k ^ (k >>> 13)) * 1274126177 | 0; return ((k ^ (k >>> 16)) >>> 0) / 4294967295; };
  const vn = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), cc = hash(xi, yi + 1), e = hash(xi + 1, yi + 1); return a + (b - a) * u + (cc - a) * v + (a - b - cc + e) * u * v; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let n = 0, a = 0.5, f = 1, t = 0;
    for (let i = 0; i < 5; i++) { n += a * vn((x / 26) * f, (y / 26) * f); t += a; a *= 0.5; f *= 2.03; }
    const o = (y * w + x) * 4; d[o] = 236; d[o + 1] = 238; d[o + 2] = 232; d[o + 3] = (0.14 + 0.42 * (n / t)) * 255;
  }
  g.putImageData(im, 0, 0);
  return (cmFogCv = c);
}
function drawCmap(ctx) {
  if (!cmap) return;
  const now = performance.now() / 1000, W = bv.size, H = bv.cssH;
  // grid outlines -> canvas paths (built once per screen)
  const toPath = (loops) => { const pa = new Path2D(); for (const f of loops) { pa.moveTo(bv.sx(f[0]), bv.sy(f[1])); for (let i = 2; i < f.length; i += 2) pa.lineTo(bv.sx(f[i]), bv.sy(f[i + 1])); pa.closePath(); } return pa; };
  if (!cmap.home) { cmap.home = toPath(cmap.loops); cmap.land = toPath(cmap.landLoops); }
  // fog over the land beyond your tile, drifting slowly
  ctx.save();
  ctx.clip(cmap.land, 'evenodd');
  const dx = Math.sin(now * 0.12) * W * 0.012, dy = Math.cos(now * 0.09) * H * 0.01;
  ctx.drawImage(cmFog(), -W * 0.04 + dx, -H * 0.04 + dy, W * 1.08, H * 1.08);
  ctx.restore();
  // your tile pulses
  const k = 0.5 - 0.5 * Math.cos(now * 3.4);
  ctx.save();
  ctx.fillStyle = `rgba(255, 246, 214, ${0.06 + 0.24 * k})`; ctx.fill(cmap.home, 'evenodd');
  ctx.strokeStyle = `rgba(255, 250, 230, ${0.5 + 0.5 * k})`; ctx.lineWidth = 2 + 2.5 * k; ctx.lineJoin = 'round'; ctx.stroke(cmap.home);
  ctx.restore();
  // tags over the obelisks: Fogbound chiefs (grey), your lit ones (gold, how many)
  const fs = Math.max(11, Math.min(15, bv.size / 70)), u = bv.u;
  const tag = (id, text, col) => { const o = capitalObelisk(bv, id); if (o) label(ctx, text, o.p[0], o.p[1] - u * 7.5, fs, col, 700); };
  for (const f of battle.factions.slice(1)) if (f.capitalSeg >= 0 && battle.segs[f.capitalSeg].owner === f.id) tag(f.capitalSeg, 'Fogbound chief', '#d8d2e4');
  const lit = cmap.lit ?? (cmap.lit = obelisksLit());
  if (lit && cmap.hid >= 0) tag(cmap.hid, lit === 1 ? '1 obelisk lit' : `${lit} obelisks lit`, '#ffd76a');
}

// ---------- desktop tune panel (exe, or ?cheats): stronger foglets, instant / auto win, faster years ----------
const cheatsOn = desktop || /[?&]cheats(=|&|$)/.test(location.search);
const cheatKey = 'fogtide.cheats';
const cheats = (() => { try { return { power: 1, clock: 1, autoWin: false, ...JSON.parse(localStorage.getItem(cheatKey) ?? '{}') }; } catch { return { power: 1, clock: 1, autoWin: false }; } })();
function saveCheats() { try { localStorage.setItem(cheatKey, JSON.stringify(cheats)); } catch { /* not saved */ } }
function applyCheats() {
  if (!idle) return;
  idle.cheatPower = cheatsOn ? cheats.power : 1;
  if (mode === 'idle' && battle) { battle.factions[0].mods = idle.mods(); battle.updateGrowth(); }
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
  $('ch-win').onclick = () => testWin();
  $('ch-years').onclick = () => { if (idle) { idle.clock = Math.min(idleCfg.years * 60 - 1, idle.clock + 600); idle.save(); flash(`⏳ Fog Tide in ${tideLeft()}`); } };
  $('ch-power').value = cheats.power;
  $('ch-clock').value = Math.max(0, [1, 2, 5, 10, 30, 60].indexOf(cheats.clock));
}

// boss / other player's army: say so when the stage starts
function idleIntro() {
  const f = battle.factions.find((x) => x.boss || x.ghost);
  if (f?.boss) flash('👑 Boss year: one rival is much stronger · year bonus x3', 2600);
  else if (f?.ghost) flash(`👤 ${f.name}'s army (sample profile) · Wisp x2 this year`, 2600);
}

// every frame of a running idle battle: Fog for newly defeated foglets (fights and arrows) and
// for the foglets on your tiles (wisp wells), a save every 5 s
function idleTick(dt) {
  if (dt > 0) {
    const d = battle.time - idleBT;
    idleBT = battle.time;
    if (d > 0) idle.clock += d * (cheatsOn ? cheats.clock : 1);
    if (idle.secsLeft <= 0 && battle.state === 'running') { tideComes(); return; }
    if (cheatsOn && cheats.autoWin && battle.time > 2 && battle.state === 'running') testWin();
  }
  const k = battle.stats.killed, f0 = idle.fogs;
  if (k > idleKilled) { idle.earn(idle.fogsFor(k - idleKilled)); idleKilled = k; }
  if (dt > 0 && idle.lvl('wells')) idle.earn(idle.wellFogs(heldFoglets(battle), dt * rules.timeScale));
  idleEarned += idle.fogs - f0;
  const last = fogLog[fogLog.length - 1];
  if (!last || battle.time - last[0] >= 0.5) {
    fogLog.push([battle.time, idleEarned]);
    while (fogLog.length > 2 && battle.time - fogLog[1][0] >= 10) fogLog.shift();
  }
  idleSaveT -= dt;
  if (idleSaveT <= 0) { idle.save(); saveIdleBattle(); idleSaveT = 5; }
}

// ---------- full auto (tuning panel: testing.autoPlay, or ?autoplay) ----------
// a bot plays your side (your idle upgrades / perks still apply), idle buys the cheapest upgrades,
// and end cards move on by themselves (perk pick, play again, new run), so a test runs hands-off
let autoBuyT = 0;
function autoOn() { return autoplay || testing.autoPlay === 1; }   // hoisted: startBattle uses it
function fullAuto(dt) {
  const me = battle.factions[0], on = autoOn() && mode !== 'tutorial';
  if (on && !me.ai) Object.assign(me, { ai: true, think: me.think ?? 1.5, personality: me.personality ?? personalities.aggressive, timer: 0 });
  else if (!on && me.ai && !autoplay) me.ai = false;   // switched off: your side is yours again
  if (on && mode === 'idle' && (autoBuyT -= dt) <= 0) { autoBuyT = 1; autoBuy(); }
}
// idle: buy the cheapest affordable upgrade until nothing is affordable (fog and mist alike)
function autoBuy() {
  for (let n = 0; n < 100; n++) {
    const open = upgrades.filter((u) => idle.canBuy(u.id)).sort((a, b) => idle.cost(a.id) / (idle.wallet(a.id) || 1) - idle.cost(b.id) / (idle.wallet(b.id) || 1));
    if (!open.length || !idle.buy(open[0].id)) break;
  }
  if (battle && screen === 'battle') { battle.factions[0].mods = idle.mods(); battle.updateGrowth(); }
  idle.save();
  syncIdleButtons();
}
// end card shown while full auto is on: pick a perk / play again / start a new run after a short look
function autoAdvance() {
  if (!autoOn() || mode === 'tutorial') return;
  setTimeout(() => {
    if (!autoOn() || screen !== 'battle' || $('end').classList.contains('hidden')) return;
    const perk = $('end-perks').querySelector('.perk');
    if (perk) { perk.click(); return; }
    if (mode === 'idle') { autoBuy(); closeShop(); }
    if (!$('end-retry').classList.contains('hidden')) $('end-retry').click();
  }, 2500);
}
// growth slider moved: running battle picks up the new growth at once
addEventListener('tune', () => { if (battle) battle.updateGrowth(); });

let mistShown = null;
// page position of a point (css px) on the battle canvas, with the camera zoom / pan applied
function mapToPage(px, py) {
  const w = $('battle-wrap'), o = layoutCenter(w), c = bv.canvas;
  return { x: o.x - w.offsetWidth / 2 + cam.x + cam.z * (c.offsetLeft + px), y: o.y - w.offsetHeight / 2 + cam.y + cam.z * (c.offsetTop + py) };
}
// boss win: the boss's obelisks flare one by one, each pours its share of the Mist (sparks fly into
// the Mist badge, which counts up as they land) and shows "+n 💠" above it. returns the time it takes
// the stage is cleared: the obelisks light up (your own first, then the Fogbound chiefs' ones), each
// with a beam of light and a ring on the ground. returns the ms the sequence takes
function lightObelisks() {
  if (!battle.capObelisks) return 0;
  const home = battle.factions[0].capitalSeg;
  const ids = battle.segs.filter((sg) => sg.capital && sg.building === 'capital').map((sg) => sg.id).sort((a, b) => (b === home) - (a === home));
  const now = performance.now(), step = 380;
  battle.lit = true; battle.version++; key = '';   // the keeps repaint with lit obelisks
  ids.forEach((id, i) => fxs.push({ kind: 'lit', id, born: now + i * step, life: 1.8 }));
  if (ids.length) setTimeout(() => sfx.perk(), 120);
  // then a wave of gold light runs out from your obelisk over the whole island and its coast glows:
  // the land is safe. outline = every land cell (tiles, lakes, mountains)
  const m = battle.map, g = m.grid, lab = (c) => (m.ids[c] >= 0 || m.terrain?.[c] ? 1 : 0);
  const loops = outlineLoops((c) => lab(c) === 1, lab, g);
  fxs.push({ kind: 'island', id: home >= 0 ? home : 0, born: now + 300 + ids.length * step * 0.6, life: 3.6, loops });
  return 600 + ids.length * step + 2800;
}

function obeliskMist(mist) {
  const obs = battle.segs.filter((s) => s.obelisk), target = $('idle-mist');
  mistShown = idle.mist - mist;
  updateIdleHud();   // badge visible (first boss) and showing the Mist before this win
  const land = (n) => { if (mistShown === null) return; mistShown += n; if (mistShown >= idle.mist) mistShown = null; updateIdleHud(); };
  if (!obs.length) { fogFlow($('toast'), target, 0, 4, () => land(mist)); return 900; }
  const step = 550;
  obs.forEach((s, i) => {
    const share = Math.floor(mist / obs.length) + (i < mist % obs.length ? 1 : 0);
    setTimeout(() => {
      if (screen !== 'battle' || !bv) { land(share); return; }
      s.drainAt = performance.now();
      const [p] = bv.spots(s.id, 1, 0);
      if (!p) { land(share); return; }
      const at = mapToPage(p[0], p[1] - bv.u * 9.4);
      floatText(`+${share} 💠`, at);
      sfx.perk();
      fogFlow(at, target, 0, Math.min(8, 2 + share), () => land(share));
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
let floodSkip = null;
function fogFlood(done) {
  const wrap = bv.canvas.parentElement, src = bv.twirl?.[0], cap = battle.factions[0].capitalSeg, box = bv.boxes[cap];
  if (!src || !box) { done(); return; }
  document.querySelector('.fog-flood')?.remove();
  wrap.style.setProperty('--storm-in', '2.5s');
  bv.setStorm(true);
  // the keep on screen, in wrap px (the canvas may be shifted / scaled by the camera)
  const cr = bv.canvas.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), k = cr.width / Math.max(1, bv.canvas.clientWidth);
  const kx = cr.left - wr.left + bv.sx((box[0] + box[2] + 1) / 2) * k, ky = cr.top - wr.top + bv.sy((box[1] + box[3] + 1) / 2) * k;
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
  const lw = Math.max(80, (box[2] - box[0] + 1) * bv.scale * k * 1.6);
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
function endIdleStage(won) {
  idleTick(0);
  const secs = battle.time / rules.timeScale;
  if (won) {
    clearIdleBattle();   // the stage is over: nothing to resume
    closeShop();   // an open upgrade pane would hide the year-won band (#133)
    idle.addYearStats(battle.stats);   // campaign totals (before win() moves to the next year)
    const { bonus, mist, obelisks, boss } = idle.win(secs), stamp = islandShape(battle);
    const litFor = lightObelisks();   // ms the light-up needs
    if (idleMilestones.has(idle.stage)) track(`campaign-stage-${idle.stage}`);
    if (boss) track(`campaign-boss-${idle.stage - 1}`);
    idle.save();
    const why = battle.closedIn;
    yearBand(boss ? 'Boss defeated' : `Year ${idle.stage - 1} won`, [
      { v: `+${fmtBig(bonus)}`, label: 'Wisp', cls: 'gold' },
      mist && { v: `+${mist}`, label: 'Mist', cls: 'mist' },
      obelisks && { v: obelisks, label: obelisks === 1 ? 'Obelisk lit' : 'Obelisks lit' },
    ], why ? 'The fog closed in: your bigger army takes the land' : '');
    sfx.perk();
    bv.setStorm(false);   // the storm clears as the boss falls
    const pour = mist ? obeliskMist(mist) : 0;   // ms the obelisks need to pour out the Mist
    // the next stage's map has been building in the worker since this stage began (idleNext); the
    // zoom-out uses the same seed, so startBattle finds it ready instead of generating it here
    const seed = idleNext?.stage === idle.stage ? idleNext.seed : Math.floor(Math.random() * 1e9);
    setTimeout(() => {
      if (mode !== 'idle' || screen !== 'battle' || battle.state !== 'won') return;   // left meanwhile
      zoomOut({ save: () => idle.save(), setup: () => idle.setup(stamp, seed), mode: 'idle', pre: () => takePrep(idle.stage, seed), ready: () => (nextPrep?.done && !nextPrep.cancelled && nextPrep.stage === idle.stage && nextPrep.seed === seed ? nextPrep : null), refresh: refreshIdlePlayer });
      setTimeout(idleIntro, 5200);   // after the zoom-out
    }, Math.max(1000 + pour, litFor));
    return;
  }
  closeShop();
  clearIdleBattle();
  // a lost stage loses the campaign: the Fog takes the land and a new campaign begins at once.
  // like the tide, Wisp and its upgrades fade; Mist, the Legacy tree and your generals stay
  idle.addYearStats(battle.stats);
  idle.runTime += secs;   // the lost year's time counts too
  const n = idle.stage, run = idle.endCampaign();
  idle.runTime = 0;
  idle.save();
  trackIdleRun(run);
  track(`campaign-lost-${n}`);
  idleTideCard = true;   // the button opens the new campaign's screen
  fogFlood(() => lossCard(n, run));
}
// the campaign-lost card (after the fog flood)
function lossCard(n, run) {
  $('end-title').textContent = 'The Fog wins';
  $('end-stats').innerHTML = `<p class="next-up">Your army falls in year <b>${n}</b>. The Fog takes the land and the campaign is lost.</p>`
    + `<div class="score-box"><div class="score-total">🌫️ <b>${fmtBig(run.fogs)}</b> Wisp this campaign · <b>${idle.mist}</b> 💠 Mist kept</div></div>`
    + `<p class="next-up">Wisp and its upgrades fade; Mist, the Legacy tree and your generals stay. The fight against the Fog begins again in year 1.</p>`
    + `<p class="stats-h">This campaign</p>` + campaignStatsHtml(run);
  $('end-perks').innerHTML = '';
  $('end-retry').textContent = `▶ Begin year ${run.next}`;
  $('end-retry').classList.remove('hidden');
  $('end-continue').textContent = 'Menu';
  $('end-continue').classList.remove('hidden');
  withdrawLook();
  showEnd(false, null);
  $('end').classList.add('fog-lost');   // dark backdrop: the Fog has the land (pc.css)
  setTrack('defeat');
}

// the 33 years are up mid-stage: the battle stops where it is and the Fog Tide card shows
function tideComes() {
  clearIdleBattle();
  battle.state = 'tide'; battle.endShown = true;   // not a win or a loss: endBattle never runs
  idle.runTime += battle.time / rules.timeScale;
  idle.addYearStats(battle.stats);
  endCampaignCard(0);
}
// the campaign is over (the 33-year clock ran out): Wisp, the Wisp tree and general promotions
// reset, Mist, the Legacy tree and unlocked generals stay. the obelisk saves your land
function endCampaignCard(secs) {
  closeShop();
  const run = idle.endCampaign();
  idle.save();
  trackIdleRun(run);
  track(`campaign-tide-${run.campaign}`);
  idleTideCard = true;
  $('end-title').textContent = 'The Fog Tide';
  $('end-stats').innerHTML = `<p class="next-up">The ${ordinal(run.campaign)} Fog Tide comes. Your obelisk holds it back from your land: ${run.cleared} year${run.cleared === 1 ? '' : 's'} won. Everything beyond is lost to the Fog again. For now.</p>`
    + `<div class="score-box"><div class="score-total">🌫️ <b>${fmtBig(run.fogs)}</b> Wisp this campaign`
    + ` · <b>${idle.mist}</b> 💠 Mist kept</div></div>`
    + `<p class="next-up">Wisp and its upgrades fade with the old campaign; Mist, the Legacy tree and your generals stay. The fight goes on at once.</p>`
    + `<p class="stats-h">This campaign</p>` + campaignStatsHtml(run);
  $('end-perks').innerHTML = '';
  $('end-retry').textContent = `▶ Begin year ${run.next}`;
  $('end-retry').classList.remove('hidden');
  $('end-continue').textContent = 'Menu';
  $('end-continue').classList.remove('hidden');
  withdrawLook();
  showEnd(true, null);
  setTrack('victory');
}

// analytics for an ended run: how far (stage buckets) and how long (minute buckets)
function trackIdleRun(run) {
  const stage = [1, 2, 3, 5, 10, 15, 20, 30, 50, 100].filter((s) => run.reached >= s).pop();
  const mins = [0, 1, 3, 5, 10, 20, 30, 60].filter((m) => run.secs / 60 >= m).pop();
  track(`campaign-run-stage-${stage}plus`);
  track(`campaign-run-${mins}min-plus`);
}

// upgrades + war council in one panel on the right: the island slides left, shrinks and keeps
// running; tabs switch between the upgrade tree (4 branch columns) and the war council (4 seats,
// generals). opened at any time during an idle battle, purchases apply at once
let shopKey = '', shopSel = 'atk', legacySel = 'mistblades', shopTab = 'up', genSel = 'warlord', genPick = null, ordDrag = false;
// tree layout (panel logical px): one column per branch, rows = rings 0-4 going down; bridges on
// the bottom row between the two columns they join
const colOrder = ['offense', 'defense', 'growth', 'fog'], treeY0 = 166, treeRow = 50;
const colX = (b) => 130 + 140 * colOrder.indexOf(b);
function rootPos(u) {
  if (u.branch === 'legacy') return [130 + 190 * (u.slot % 3), treeY0 + 30 + Math.floor(u.slot / 3) * 120];   // Legacy tab: 2 rows of 3
  if (u.branch !== 'bridge') return [colX(u.branch) + u.off * 1.6, treeY0 + u.ring * treeRow];
  const xs = u.needs.map(([n]) => colX(upgradeById[n].branch));
  return [(Math.min(...xs) + Math.max(...xs)) / 2, treeY0 + 5 * treeRow];
}
const glyphOf = (u) => (u.cur === 'mist' ? 'g-mist' : u.branch === 'bridge' ? 'g-bridge' : 'g-' + u.branch);
// the panel only opens during a running idle battle (Fog is spent while playing)
let shopCloseT = 0;
const shopOpen = () => !$('idle-shop').classList.contains('hidden') && !$('idle-shop').classList.contains('closing');
function openShop(tab = shopTab) {
  if (screen !== 'battle' || mode !== 'idle' || shown('end') || zooming || document.querySelector('.year-band')) return;   // not over the year-won band
  clearTimeout(shopCloseT);
  shopTab = tab; shopKey = '';
  const el = $('idle-shop');
  el.classList.remove('closing', 'backdrop');
  el.inert = false;
  // build the panel first, start the glide on the next frames, so the dom work doesn't eat the
  // first frames of the animation
  renderShop();
  el.classList.remove('hidden');
  requestAnimationFrame(() => requestAnimationFrame(() => { if (shopOpen()) { $('battle').classList.add('shop-open'); hudInert(true); } }));
}
// faded bottom hud can't be clicked while the panel is open. inert on the 3 panels instead of a css
// "panel *" rule: that restyled every hud element on the first glide frame (~70 ms freeze)
const hudInert = (on) => { for (const e of document.querySelectorAll('#battle .hud.bl, #battle .hud.bc, #battle .hud.br')) e.inert = on; };
function closeShop() {
  $('battle').classList.remove('shop-open');
  hudInert(false);
  genPick = null;
  const el = $('idle-shop');
  if (el.classList.contains('hidden')) return;
  el.classList.add('closing');   // the panel plays its opening animation in reverse (0.6 s, pc.css) with the glide back
  el.inert = true;
  clearTimeout(shopCloseT);
  shopCloseT = setTimeout(() => el.classList.replace('closing', 'hidden'), 650);
}
// U / Upgrade button: upgrades tab (closes when it is already showing); C: the council tab
function toggleShop(tab = 'up') {
  if (shopOpen() && shopTab === tab) closeShop();
  else if (shopOpen()) { shopTab = tab; genPick = null; renderShop(); }
  else openShop(tab);
}
function renderShop() {
  const key = shopTab + upgrades.map((u) => `${idle.lvl(u.id)}${idle.canBuy(u.id) ? 1 : 0}`).join('') + idle.stage + shopSel + idle.best + genSel + genPick
    + JSON.stringify([idle.gens, idle.seats, idle.orders, idle.mist, generals.map((g) => idle.canPromote(g.id))]);
  $('shop-fogs').innerHTML = `Wisp <b>${fmtBig(idle.fogs)}</b>` + (idle.mistTotal ? ` · Mist <b>${idle.mist}</b>` : '');
  if (key === shopKey || ordDrag) return;
  shopKey = key;
  $('shop-title').textContent = shopTab === 'up' ? 'Upgrades' : shopTab === 'lg' ? 'Legacy' : 'War Council';
  for (const b of document.querySelectorAll('.shop-tabs button')) b.classList.toggle('on', b.dataset.tab === shopTab);
  $('shop-tree').classList.toggle('hidden', shopTab === 'wc');
  $('shop-detail').classList.toggle('hidden', shopTab === 'wc');
  $('council').classList.toggle('hidden', shopTab !== 'wc');
  if (shopTab === 'wc') { renderCouncil(); return; }
  const tree = $('shop-tree'), lg = shopTab === 'lg';
  // upgrades tab = the Wisp tree, legacy tab = the permanent Mist nodes (each tab keeps its pick)
  const list = upgrades.filter((u) => (u.branch === 'legacy') === lg);
  if (!list.some((u) => u.id === shopSel)) shopSel = lg ? legacySel : list[0].id;
  // requirement links (solid when met, faint dashes while unmet)
  const curve = (x1, y1, x2, y2) => { const my = (y1 + y2) / 2; return `M${x1},${y1 + 18} C${x1},${my} ${x2},${my} ${x2},${y2 - 18}`; };
  let lines = '';
  for (const u of list) {
    if (!u.needs?.length) continue;
    const [x2, y2] = rootPos(u);
    for (const [n, l] of u.needs) { const [x1, y1] = rootPos(upgradeById[n]); lines += `<path class="${idle.lvl(n) >= l ? 'met' : 'dim'}" d="${curve(x1, y1, x2, y2)}"/>`; }
  }
  let h = `<svg class="root-links" viewBox="0 0 640 480" width="640" height="480">${lines}</svg>`;
  if (lg) h += `<span class="root-label" style="left:320px;top:${treeY0 - 64}px">Kept forever<small>bought with Mist · no prerequisites</small></span>`;
  else for (const b of colOrder) {
    const lv = upgrades.filter((u) => u.branch === b).reduce((v, u) => v + idle.lvl(u.id), 0);
    h += `<span class="root-label" style="left:${colX(b)}px;top:${treeY0 - 64}px">${branches.find((x) => x.id === b).name}<small>${lv} level${lv === 1 ? '' : 's'}</small></span>`;
  }
  for (const u of list) {
    const l = idle.lvl(u.id), locked = idle.locked(u.id), maxed = idle.maxed(u.id), [x, y] = rootPos(u);
    const cls = ['node', u.cur === 'mist' && 'mist', u.branch === 'bridge' && 'bridge', locked && 'veiled', !locked && idle.canBuy(u.id) && 'buyable', l > 0 && 'owned', maxed && 'maxed', u.id === shopSel && 'sel'].filter(Boolean).join(' ');
    const lv = maxed ? '★' : l ? `${l}` : '';
    h += `<button class="${cls}" data-id="${u.id}" style="left:${x}px;top:${y}px" title="${u.name}"><svg class="i"><use href="#${glyphOf(u)}"/></svg>${lv ? `<span class="n-lv">${lv}</span>` : ''}</button>`;
    // legacy nodes all share the Mist glyph: name + level under each
    if (lg) h += `<span class="root-label" style="left:${x}px;top:${y + 34}px;font-size:12px">${u.name}<small>${u.max ? `level ${l}/${u.max}` : `level ${l}`}</small></span>`;
  }
  tree.innerHTML = h;
  for (const b of tree.querySelectorAll('.node')) b.onclick = () => { shopSel = b.dataset.id; if (lg) legacySel = shopSel; sfx.click(); renderShop(); };
  renderShopDetail();
}
function fitShop() { /* the panel has a fixed logical size and follows the --ui zoom */ }
// card under the tree: what the selected upgrade does now and next, what it needs, buy button
function renderShopDetail() {
  // numbers at the running stage's scale (from the menu: the stage the next run starts at)
  const u = upgradeById[shopSel], l = idle.lvl(u.id), sc = mode === 'idle' && screen === 'battle' ? numScale : displayScale(idle.stage), maxed = idle.maxed(u.id);
  const now = l ? u.text(u.value(l), sc, idle) : '', next = u.text(u.value(l + 1), sc, idle);
  const needs = (u.needs ?? []).map(([n, lv]) => `<span class="${idle.lvl(n) >= lv ? 'ok' : ''}">${upgradeById[n].name} ${lv}</span>`).join(', ');
  const what = maxed ? `${now} · <b>max</b>` : l ? `${now} → <b>${next}</b>` : `<b>${next}</b>`;
  const br = branches.find((b) => b.id === u.branch), cur = u.cur === 'mist' ? 'Mist' : 'Wisp';
  const btn = maxed ? '<button class="up-buy" disabled>Max level</button>'
    : idle.locked(u.id) ? '<button class="up-buy" disabled>Locked</button>'
    : `<button class="up-buy" id="shop-buy" ${idle.canBuy(u.id) ? '' : 'disabled'}>Buy · ${fmtBig(idle.cost(u.id))} ${cur}</button>`;
  $('shop-detail').innerHTML = `<div><span class="d-tag">${u.branch === 'legacy' ? 'Legacy · kept forever' : br ? br.name : 'Bridge'}</span>`
    + `<h4><span>${u.name}</span><span>Lv ${u.max ? `${l}/${u.max}` : l}</span></h4><p>${what}</p>`
    + (needs ? `<p class="d-needs">${u.or && u.needs.length > 1 ? 'Needs one of' : 'Needs'}: ${needs}</p>` : '')
    // volley only boosts the Marksman's arrows: say so when he is not seated (#134)
    + (u.id === 'volley' && !idle.on('marksman') ? '<p class="warn">No effect yet: unlock and seat the Marksman in the War Council</p>' : '') + `</div><div class="d-act">${btn}</div>`;
  if ($('shop-buy')) $('shop-buy').onclick = () => buyUpgrade(u.id);
}

// ---------- war council tab: seats, roster (unlock with Mist), the selected general's card ----------
const seatNames = ['I', 'II', 'III', 'IV'];
function renderCouncil() {
  const el = $('council'), sc = mode === 'idle' && screen === 'battle' ? numScale : displayScale(idle.stage);
  let h = '<div class="seats">';
  idle.seats.forEach((id, i) => {
    const open = idle.seatOpen(i), g = id && generalById[id];
    const ord = !open ? `<svg class="i"><use href="#g-lock"/></svg> Opens in year ${council.seatStage[i]}` : g ? `${g.role}<br>${g.sum(idle.ord(id))}` : 'Empty seat<br>pick a general';
    h += `<button class="seat${g ? '' : ' empty'}${open ? '' : ' locked'}${genSel === id && id ? ' sel' : ''}${genPick && open ? ' drop' : ''}" data-seat="${i}">
      <span class="num">${seatNames[i]}</span><canvas data-g="${id || 'empty'}" data-sc="10" data-ban="1"></canvas>
      <span class="nm">${g ? g.name : open ? '—' : 'Locked'}</span><span class="ord">${ord}</span></button>`;
  });
  h += '</div>';
  h += `<p class="roster-h">Generals · ${Object.keys(idle.gens).length} of ${generals.length} unlocked</p><div class="roster">`;
  for (const g of generals) {
    const at = idle.seats.indexOf(g.id), lv = idle.genLvl(g.id);
    h += `<button class="rg${at >= 0 ? ' on' : ''}${lv ? '' : ' lock'}${genPick === g.id || genSel === g.id ? ' pick' : ''}" data-gen="${g.id}" title="${g.role}">
      ${at >= 0 ? `<span class="tag">${seatNames[at]}</span>` : ''}<canvas data-g="${g.id}" data-sc="5.6"></canvas>${g.name}${lv ? '' : `<span class="cost">${idle.unlockCost()} Mist</span>`}</button>`;
  }
  h += '</div>';
  // card
  const g = generalById[genSel], lv = idle.genLvl(g.id), at = idle.seats.indexOf(g.id), o = idle.ord(g.id);
  const orders = g.orders.map((d) => d.type === 'range'
    ? `<label>${d.label}: <b data-ov="${d.key}">${o[d.key]}${d.unit}</b><input type="range" min="${d.min}" max="${d.max}" step="${d.step}" value="${o[d.key]}" data-ord="${d.key}"></label>`
    : `<label>${d.label}</label><div class="chips">${d.opts.map((t, k) => `<button class="${k === o[d.key] ? 'on' : ''}" data-ord="${d.key}" data-v="${k}">${t}</button>`).join('')}</div>`).join('');
  const text = g.text(Math.max(1, lv), o, sc, idle.val('volley') * archerYear(idle.stage));   // marksman: rate at this year's scale
  let act;
  if (!lv) act = `<p class="d-needs">Every general you unlock raises the price of the next.</p><div class="d-act"><button class="up-buy mist" id="gen-unlock" ${idle.canUnlock(g.id) ? '' : 'disabled'}>Unlock · ${idle.unlockCost()} Mist</button></div>`;
  else {
    const maxed = lv >= council.maxLv;
    act = (orders ? `<p class="ordh">Orders</p>${orders}` : '')
      + `<p class="d-needs">${maxed ? 'Max level' : `Next level: acts every ${(1 / (1 + 0.25 * lv)).toFixed(2).replace(/0$/, '')} s${g.id === 'marksman' || g.id === 'drummer' || g.id === 'houndmaster' || g.id === 'surgeon' ? ', stronger' : ''}`}</p>`
      + `<div class="d-act">${maxed ? '' : `<button class="up-buy" id="gen-promote" ${idle.canPromote(g.id) ? '' : 'disabled'}>Promote · ${fmtBig(idle.promoteCost(g.id))} Wisp</button>`}`
      + `<button class="lnk" id="gen-seat">${at >= 0 ? 'Dismiss' : 'Give a seat'}</button></div>`;
  }
  h += `<div class="gen-card"><span class="d-tag">${g.role}${at >= 0 ? ` · seat ${seatNames[at]}` : ''}</span>
    <h4><span>${g.name}</span><span>${lv ? `Lv ${lv}` : ''}</span></h4><p class="q">“${g.quote}”</p><p>${text}</p>${act}</div>`;
  h += `<p class="council-hint">${genPick ? `Pick a seat for the ${generalById[genPick].name}` : idle.auto ? 'Generals give orders while auto is on (A); your own orders still work.' : 'Auto is off (A): only the Marksman, Drummer, Houndmaster and Surgeon work.'}</p>`;
  el.innerHTML = h;
  for (const cv of el.querySelectorAll('canvas[data-g]')) drawGeneral(cv, cv.dataset.g, { sc: +cv.dataset.sc, level: cv.dataset.ban ? idle.genLvl(cv.dataset.g) : 0, banner: !!cv.dataset.ban, color: factionColors[0] });
  // events
  for (const b of el.querySelectorAll('.rg')) b.onclick = () => {
    sfx.click();
    const id = b.dataset.gen;
    genSel = id;
    genPick = idle.genLvl(id) && !idle.seated(id) ? id : null;
    renderShop();
  };
  for (const b of el.querySelectorAll('.seat')) b.onclick = () => {
    const i = +b.dataset.seat;
    if (!idle.seatOpen(i)) return;
    sfx.click();
    if (genPick) { idle.seat(i, genPick); genSel = genPick; genPick = null; councilChanged(); }
    else if (idle.seats[i]) genSel = idle.seats[i];
    renderShop();
  };
  for (const r of el.querySelectorAll('input[data-ord]')) {
    r.oninput = () => {
      ordDrag = true;   // no re-render while the slider is held
      idle.setOrder(genSel, r.dataset.ord, +r.value);
      const d = g.orders.find((x) => x.key === r.dataset.ord);
      el.querySelector(`[data-ov="${d.key}"]`).textContent = r.value + d.unit;
      const s = el.querySelector(`.seat[data-seat="${idle.seats.indexOf(genSel)}"] .ord`);
      if (s) s.innerHTML = `${g.role}<br>${g.sum(idle.ord(genSel))}`;
    };
    r.onchange = () => { ordDrag = false; idle.save(); renderShop(); };
  }
  for (const c of el.querySelectorAll('.chips button')) c.onclick = () => { sfx.click(); idle.setOrder(genSel, c.dataset.ord, +c.dataset.v); idle.save(); renderShop(); };
  if ($('gen-unlock')) $('gen-unlock').onclick = () => {
    if (!idle.unlock(genSel)) return;
    sfx.build(); track(`campaign-general-${genSel}`);
    // straight into an empty open seat if there is one, else pick a seat
    const free = idle.seats.findIndex((x, i) => !x && idle.seatOpen(i));
    if (free >= 0) idle.seat(free, genSel); else genPick = genSel;
    councilChanged();
    renderShop();
  };
  if ($('gen-promote')) $('gen-promote').onclick = () => { if (idle.promote(genSel)) { sfx.build(); councilChanged(); renderShop(); } };
  if ($('gen-seat')) $('gen-seat').onclick = () => {
    sfx.click();
    const at = idle.seats.indexOf(genSel);
    if (at >= 0) { idle.seat(at, null); councilChanged(); }
    else genPick = genSel;
    renderShop();
  };
}
// a seat, level or unlock changed: the running battle gets the new modifiers (marksman, drummer)
function councilChanged() {
  idle.save();
  if (mode === 'idle' && battle && screen === 'battle') { battle.factions[0].mods = idle.mods(); battle.updateGrowth(); }
  syncIdleButtons();
}

function buyUpgrade(id) {
  if (!idle.buy(id)) return;
  sfx.build();
  if (idle.lvl(id) === 1) track(`campaign-buy-${id}`);
  // live: the running battle gets the new modifiers straight away (auto-play reads the levels itself)
  if (mode === 'idle' && battle && screen === 'battle') {
    battle.factions[0].mods = idle.mods();
    battle.updateGrowth();
  }
  // upgrades this purchase opened: their fog clears with a pop
  const opened = upgrades.filter((u) => (u.needs ?? []).some(([n]) => n === id) && !idle.locked(u.id) && !idle.lvl(u.id)).map((u) => u.id);
  idle.save();
  syncIdleButtons();
  renderShop();
  renderHub();
  for (const o of opened) $('shop-tree').querySelector(`.node[data-id="${o}"]`)?.classList.add('reveal');
}

// hud: fog counter, the shop button glows when something is affordable, auto-battle toggle
function updateIdleHud() {
  $('idle-fogs').querySelector('b').textContent = fmtBig(idle.fogs);
  // Fog per game second over the last 10 s (blank for the first 2 s of a stage)
  const a = fogLog[0], z = fogLog[fogLog.length - 1], span = a && z ? z[0] - a[0] : 0;
  const rate = span >= 2 ? (z[1] - a[1]) / span : null;
  $('idle-fog-rate').textContent = rate === null ? '' : `+${rate < 10 ? Math.round(rate * 10) / 10 : fmtBig(rate)}/s`;
  $('idle-mist').lastElementChild.textContent = mistShown ?? idle.mist;   // mistShown: counting up while obelisks pour
  $('idle-mist').classList.toggle('hidden', !idle.mistTotal);
  $('idle-shop-btn').classList.toggle('ready', upgrades.some((u) => idle.canBuy(u.id)) || generals.some((g) => idle.canUnlock(g.id)));
  if (!$('idle-shop').classList.contains('hidden')) renderShop();
}
function syncIdleButtons() {
  if (!idle) return;
  $('idle-auto').classList.toggle('off', !idle.autoOn);
  const has = idle.autoOn || ['warlord', 'pathfinder', 'warden', 'quartermaster', 'marshal'].some((g) => idle.on(g));
  $('idle-auto').classList.toggle('locked', !has);
  $('idle-auto').title = has ? `Generals' orders ${idle.auto ? 'on' : 'off'} (A)` : 'Auto: seat a general in the War Council (C)';
}
$('idle-shop-btn').onclick = () => (shopOpen() ? closeShop() : openShop('up'));   // second press closes it (the panel has no close button)
// a slider drag that ends on its starting value (or outside the window) fires no 'change': ordDrag
// stayed on and every later renderShop returned early, so seats, roster and tabs looked dead until
// the slider was moved again (#135). any pointer release ends the drag
const endOrdDrag = () => setTimeout(() => { if (ordDrag) { ordDrag = false; idle.save(); renderShop(); } });
window.addEventListener('pointerup', endOrdDrag);
window.addEventListener('pointercancel', endOrdDrag);
window.addEventListener('blur', endOrdDrag);
for (const b of document.querySelectorAll('.shop-tabs button')) b.onclick = () => { sfx.click(); shopTab = b.dataset.tab; genPick = null; renderShop(); };
$('shop-close').onclick = closeShop;
$('idle-auto').onclick = () => {
  if ($('idle-auto').classList.contains('locked')) { flash('Seat a general in the War Council first (C)', 2200); return; }
  idle.auto = !idle.auto;
  idle.save();
  syncIdleButtons();
  flash(idle.auto ? 'Generals give orders' : 'You have control', 1400);
  if (shopOpen()) renderShop();
};

// ---------- idle hub on the menu: Fog / Mist bank ----------
function renderHub() {
  $('idle-hub').classList.add('hidden');   // the menu shows no Wisp / Mist counters (they live in the campaign)
}
// layout position of an element's centre in page (body) coordinates. offsets ignore transforms, so
// this stays right when phones turn the whole page by css
function layoutCenter(el) {
  let x = el.offsetWidth / 2, y = el.offsetHeight / 2;
  for (let e = el; e; e = e.offsetParent) { x += e.offsetLeft - (e.scrollLeft || 0); y += e.offsetTop - (e.scrollTop || 0); }
  return { x, y };
}
// fog flow: n soft fog puffs (and m Mist sparks) fly on curved paths from one element (or a page
// point { x, y }) into another;
// the target gulps as each lands. done() runs when the last one arrives
function fogFlow(from, to, n, m = 0, done = null) {
  if (!from || !to || to.offsetParent === null) { done?.(); return; }
  const a = from.nodeType ? layoutCenter(from) : from, b = layoutCenter(to), t0 = performance.now(), total = n + m;
  let left = total;
  for (let i = 0; i < total; i++) {
    const mist = i >= n, el = document.createElement('i');
    el.className = mist ? 'fog-puff mist' : 'fog-puff';
    document.body.appendChild(el);
    const delay = i * 55, dur = 750 + Math.random() * 300;
    const sx = a.x + (Math.random() - 0.5) * 40, sy = a.y + (Math.random() - 0.5) * 24;
    const cx = (sx + b.x) / 2 + (Math.random() - 0.5) * 160, cy = Math.min(sy, b.y) - 60 - Math.random() * 80;   // arc up and over
    const size = mist ? 14 : 18 + Math.random() * 16;
    const tick = (now) => {
      const k = Math.min(1, Math.max(0, (now - t0 - delay) / dur)), e = k * k * (3 - 2 * k), u = 1 - e;
      const x = u * u * sx + 2 * u * e * cx + e * e * b.x, y = u * u * sy + 2 * u * e * cy + e * e * b.y;
      const sc = (k < 0.15 ? k / 0.15 : 1) * (1 - 0.55 * e);
      el.style.cssText = `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px;opacity:${k <= 0 ? 0 : 0.95 - 0.35 * e};transform:scale(${sc})`;
      if (k < 1) { requestAnimationFrame(tick); return; }
      el.remove();
      to.classList.remove('gulp'); void to.offsetWidth; to.classList.add('gulp');
      if (--left === 0) done?.();
    };
    requestAnimationFrame(tick);
  }
}

// stage won: the Fog lifts off the player's own tiles as soft wisps that drift up, curl and stream
// together into the target (the Upgrade button). each wisp is a few blurred blobs on the same path
// with a small lag, so it reads as a trailing ribbon of fog. transform / opacity only (composited)
function fogRise(to, streams = 22) {
  if (!to || to.offsetParent === null || !battle) return;
  const cr = bv.canvas.getBoundingClientRect(), k = cr.width / Math.max(1, bv.canvas.clientWidth);   // map may be shown shrunk
  const mine = battle.segs.filter((s) => s.owner === 0);
  if (!mine.length) return;
  const tr = to.getBoundingClientRect(), bx = tr.left + tr.width / 2, by = tr.top + tr.height / 2;
  const t0 = performance.now();
  // all wisps on one overlay canvas, stamped from one pre-rendered blob: no dom element per wisp
  // (moving ~90 elements cost style work every frame of the zoom-out start; web animations for them
  // cost a 100-270 ms frame to set up)
  const dpr = window.devicePixelRatio || 1, layer = document.createElement('canvas');
  layer.className = 'fog-rise';
  layer.width = Math.round(innerWidth * dpr); layer.height = Math.round(innerHeight * dpr);
  Object.assign(layer.style, { width: innerWidth + 'px', height: innerHeight + 'px' });
  document.body.appendChild(layer);
  const lx = layer.getContext('2d'), blob = fogBlob();
  const parts = [];
  for (let i = 0; i < streams; i++) {
    const s = mine[Math.floor(Math.random() * mine.length)];
    const sx = cr.left + bv.sx(s.x) * k + (Math.random() - 0.5) * 110 * k, sy = cr.top + bv.sy(s.y) * k + (Math.random() - 0.5) * 70 * k;   // anywhere over the tile
    // control points: first straight up off the land, then a sideways curl, then into the button
    const c1 = { x: sx + (Math.random() - 0.5) * 120, y: sy - 90 - Math.random() * 120 };
    const c2 = { x: bx + (Math.random() - 0.5) * 260, y: by + 60 + Math.random() * 140 };
    const delay = i * 70 + Math.random() * 120, dur = 1500 + Math.random() * 500, curl = (Math.random() - 0.5) * 70;
    for (let j = 0; j < 4; j++) {   // head + 3 trailing blobs, each smaller and fainter
      const size = (110 - j * 18) * (0.8 + Math.random() * 0.4);
      parts.push({ sx, sy, c1, c2, delay: delay + j * 90, dur, curl, size, a: 0.95 - j * 0.17, last: j === 0 });
    }
  }
  let left = parts.length;
  const tick = (now) => {
    lx.setTransform(1, 0, 0, 1, 0, 0);
    lx.clearRect(0, 0, layer.width, layer.height);
    lx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const p of parts) {
      if (p.done) continue;
      const q = Math.min(1, Math.max(0, (now - t0 - p.delay) / p.dur)), e = q < 0.5 ? 2 * q * q : 1 - (-2 * q + 2) ** 2 / 2, u = 1 - e;
      // cubic bezier + a sideways curl that dies out on arrival
      const x = u ** 3 * p.sx + 3 * u * u * e * p.c1.x + 3 * u * e * e * p.c2.x + e ** 3 * bx + p.curl * Math.sin(e * Math.PI * 2) * u;
      const y = u ** 3 * p.sy + 3 * u * u * e * p.c1.y + 3 * u * e * e * p.c2.y + e ** 3 * by;
      // grows as it lifts and spreads, gathers small into the button
      const sc = (q < 0.2 ? 0.3 + 3.5 * q : 1) * (1.15 - 0.85 * e ** 2);
      const op = q <= 0 ? 0 : p.a * Math.min(1, q / 0.15) * (q > 0.85 ? (1 - q) / 0.15 : 1);
      if (op > 0) { const d = p.size * sc; lx.globalAlpha = op; lx.drawImage(blob, x - d / 2, y - d / 2, d, d); }
      if (q >= 1) {
        p.done = true;
        if (p.last) { to.classList.remove('gulp'); void to.offsetWidth; to.classList.add('gulp'); }
        left--;
      }
    }
    lx.globalAlpha = 1;
    if (left > 0) requestAnimationFrame(tick); else layer.remove();
  };
  requestAnimationFrame(tick);
}
// one fog wisp: bright core, faint ink halo (reads against the pale fog), soft by its gradient alone
let fogBlobC = null;
function fogBlob() {
  if (fogBlobC) return fogBlobC;
  const n = 128, c = document.createElement('canvas'), x = c.getContext('2d'), cx = n * 0.45, r = n * 0.778;
  c.width = c.height = n;
  const g = x.createRadialGradient(cx, cx, 0, cx, cx, r);
  for (const [o, col] of [[0, 'rgba(255,255,252,1)'], [0.22, 'rgba(248,249,245,0.9)'], [0.38, 'rgba(220,224,222,0.62)'], [0.54, 'rgba(140,150,153,0.32)'], [0.64, 'rgba(118,128,131,0.12)'], [0.72, 'rgba(108,118,121,0)']]) g.addColorStop(o, col);
  x.beginPath(); x.arc(n / 2, n / 2, n / 2, 0, Math.PI * 2); x.clip();
  x.fillStyle = g; x.fillRect(0, 0, n, n);
  return (fogBlobC = c);
}

let flashTimer = 0;
function flash(msg, ms = 1200) {
  $('toast').textContent = msg;
  $('toast').classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => $('toast').classList.remove('show'), ms);
}

// game time shown as real minutes:seconds at speed x1 (the sim runs at rules.timeScale)
// campaign: time left before the Fog Tide as m:ss of real play at x1 (the campaign clock counts game seconds)
const tideLeft = () => { const t = Math.max(0, Math.ceil(idle.secsLeft / rules.timeScale)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const fmtTime = (g) => { const t = g / rules.timeScale; return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };

// ---------- menu: live demo battle in the background ----------
// four bots fight on a decorative island behind the menu (attract mode); a new island when it ends
let demo = null, mv = null, demoAcc = 0, demoN = 0;
function newDemo() {
  const seed = 4242 + demoN * 977, r = rng(seed), types = Object.keys(personalities);
  const map = generateMap({ seed, cells: 18, grid: rules.grid, shape: 'random', obstacles: true });
  demo = new Battle(map, {
    seed, neutral: [0.1, 0.25],
    factions: dress([0, 1, 2, 3].map((color) => ({ ai: true, color, think: 1.4, personality: personalities[types[Math.floor(r() * types.length)]] })), seed, false),
  });
  // a few ready-made buildings so the island looks lived in
  const blds = Object.keys(buildings);
  demo.segs.forEach((s, i) => { if (r() < 0.3 && !s.capital) s.building = blds[i % blds.length]; });
  const theme = themeNames[demoN % themeNames.length];
  if (!mv) mv = new MapView($('menu-canvas'), map, theme); else mv.setMap(map, theme);
  demoN++;
}
// menu mascots: your band on the left (commander profile colour + troop kit), a rival band on the
// right (red, or blue if you are red) in the three other kits
const bands = [makeBand($('foglets-l'), factionColors[0], ['soldier', 'soldier', 'soldier'], 1, 0), makeBand($('foglets-r'), factionColors[1], ['viking', 'knight', 'archer'], -1, 1)];
window.__bands = bands;   // tests read the hop state
function syncBands() {
  const mine = profile.troops, others = Object.keys(troopStyles).filter((k) => k !== mine);
  dressBand(bands[0], factionColors[profile.color], [mine, mine, mine]);
  dressBand(bands[1], factionColors[profile.color === 1 ? 0 : 1], others.slice(0, 3));
}
syncBands();
function drawMenu(dt) {
  for (const b of bands) drawBand(b, performance.now() / 1000);
  if (!demo || demo.state !== 'running' || demo.time > 240) newDemo();
  demoAcc += dt * rules.timeScale;
  while (demoAcc >= rules.step) { demo.step(rules.step); demoAcc -= rules.step; }
  demo.events.length = 0;   // demo is silent
  mv.paint((id) => {
    const s = demo.segs[id];
    const building = s.building ?? (s.relic ? 'relic' : s.home ? 'home' : null);
    return { color: s.owner < 0 ? null : colors[demo.factions[s.owner].color], fill: s.owner < 0 ? 0 : 0.16, building, huts: s.owner < 0 && !building, skin: s.owner < 0 ? null : demo.factions[s.owner].skin?.buildings };
  });
  const mctx = mv.drawBase();
  mv.drawAmbient(mctx, performance.now() / 1000);
  drawUnits(mctx, mv, demo, demoAcc, false);
}

// menu badges: campaign progress, best expedition, quick battle wins
function renderMenuStats() {
  const best = Expedition.best();
  $('m-regions').textContent = `🏳️ ${campaign.owned.size}/${campaign.regions.length}`;
  $('m-campaign').textContent = `${campaign.owned.size}/${campaign.regions.length} regions conquered`;
  const run = Expedition.saved();
  $('m-expedition').textContent = run ? `Continue: stage ${run.stage + 1}/5` : best ? `Best: stage ${best.stage}/5` : 'Valley → World roguelite';
  const id = idle ?? Idle.load();
  renderHub();
  $('m-idle').textContent = id.stage > 1 ? `Continue: year ${id.stage}` : 'Light the obelisks · drive back the Fog';
}
const wins_key = 'frontlines.quickwins';
function quickWins() { try { return +localStorage.getItem(wins_key) || 0; } catch { return 0; } }
function addQuickWin() { try { localStorage.setItem(wins_key, quickWins() + 1); } catch { /* storage blocked */ } }

// ---------- offline play + install ----------
// service worker (sw.js, one cache per build): the game starts without internet once it has been
// opened online. off on localhost (development would get stale files) unless the url has ?sw
function initOffline() {
  const local = /^(localhost|127\.)/.test(location.hostname);
  // the desktop app ships every file, so it never needs the offline cache
  if (desktop || !('serviceWorker' in navigator) || (local && !/[?&]sw(=|&|$)/.test(location.search))) return;
  const v = new URL(import.meta.url).search;   // same ?v=N build stamp as this module
  navigator.serviceWorker.register('sw.js' + v).then(() => navigator.serviceWorker.ready).then((reg) => {
    // everything this page loaded (modules, css, fonts, icons), the map worker and the sound
    // effects: cached now, so a first visit is enough for offline play
    const own = (u) => u.startsWith(location.origin) || /\/\/fonts\.(googleapis|gstatic)\.com\//.test(u);
    const urls = performance.getEntriesByType('resource').map((e) => e.name).filter(own);
    urls.push(new URL('./mapworker.js' + v, import.meta.url).href, ...audioFiles().sfx);
    reg.active?.postMessage({ cache: [...new Set(urls)] });
  }).catch(() => { /* no offline play */ });
}

// install button (menu): chrome / android offer an install prompt, saved here until tapped;
// iphone safari has none, so the button explains share -> add to home screen. hidden when the
// game already runs as an installed app
let installEvt = null;
const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;
const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('btn-install').classList.remove('hidden'); });
addEventListener('appinstalled', () => { installEvt = null; $('btn-install').classList.add('hidden'); track('app-installed'); });
if (ios && !installed()) $('btn-install').classList.remove('hidden');
$('btn-install').onclick = () => {
  if (installEvt) {
    track('install-prompt');
    installEvt.prompt();
    installEvt.userChoice.finally(() => { installEvt = null; $('btn-install').classList.add('hidden'); });
  } else if (ios) flash('📲 Tap Share ⬆️, then "Add to Home Screen"', 4000);
};

// ---------- menu, help, keyboard ----------
$('btn-campaign').onclick = () => show('campaign');
$('btn-skirmish').onclick = viaTutor(startSkirmish);
$('btn-expedition').onclick = conquestEntry;
$('btn-idle').onclick = () => {
  idle = idle ?? Idle.load();
  const first = idle.campaign === 1 && idle.cleared === 0 && idle.stage === 1 && !campTutorSeen();
  withLoading(first || !tutorSeen() ? () => startTutorial(startIdle) : startIdle);
};
$('btn-help').onclick = $('m-help').onclick = () => $('help').classList.remove('hidden');

// intro cutscene (js/intro.js, loaded only when it plays): on first launch and from the menu.
// the web version asks for a click first (sound needs a user gesture); the exe autoplays.
// automated tests (navigator.webdriver) and ?nointro skip the first-launch intro, ?intro forces it
const introKey = 'fogtide.introSeen';
function playIntro() {
  track('intro');
  return import('./intro.js?v=177').then((m) => m.playIntro({ click: !desktop })).then(() => { try { localStorage.setItem(introKey, '1'); } catch { /* storage blocked */ } });
}
$('m-intro').onclick = playIntro;
{
  const q = new URLSearchParams(location.search);
  let seen = false; try { seen = !!localStorage.getItem(introKey); } catch { /* storage blocked */ }
  if (q.has('intro') || (!seen && !navigator.webdriver && !q.has('nointro'))) playIntro();
}

// commander panel: colour swatches, troop and building style cards with live previews
function renderProfile() {
  const col = factionColors[profile.color];
  $('pf-colors').innerHTML = factionColors.map((c, i) => `<button class="pf-swatch ${i === profile.color ? 'on' : ''}" data-i="${i}" title="${colorNames[i]}" style="background:${c}"></button>`).join('');
  const cards = (box, list, cur, key) => {
    $(box).innerHTML = Object.entries(list).map(([id, name]) => `<button class="pf-card ${id === cur ? 'on' : ''}" data-id="${id}"><canvas width="192" height="112"></canvas>${name}</button>`).join('');
    for (const b of $(box).querySelectorAll('.pf-card')) b.onclick = () => { profile[key] = b.dataset.id; saveProfile(); renderProfile(); sfx.click(); };
  };
  cards('pf-troops', troopStyles, profile.troops, 'troops');
  cards('pf-buildings', buildingStyles, profile.buildings, 'buildings');
  // previews: a small squad per troop style, a house + tower per building style
  for (const b of $('pf-troops').querySelectorAll('.pf-card')) {
    const x = b.firstElementChild.getContext('2d'), u = unitSprite('soldier', col, 2.6, 2, b.dataset.id);
    x.scale(2, 2);   // canvas is 2x its css size
    for (const [px, py] of [[26, 24], [48, 21], [70, 24], [37, 36], [59, 36]]) x.drawImage(u.c, px - u.w / 2, py - u.h / 2, u.w, u.h);
  }
  for (const b of $('pf-buildings').querySelectorAll('.pf-card')) {
    const x = b.firstElementChild.getContext('2d');
    x.scale(2, 2);
    previewBuildings(x, 96, 56, b.dataset.id, hexToRgb(col));
  }
  for (const s of $('pf-colors').querySelectorAll('.pf-swatch')) s.onclick = () => { profile.color = +s.dataset.i; saveProfile(); renderProfile(); sfx.click(); };
}
$('btn-profile').onclick = $('m-profile').onclick = () => { renderProfile(); $('profile').classList.remove('hidden'); };
$('pf-done').onclick = () => $('profile').classList.add('hidden');
$('help-close').onclick = () => $('help').classList.add('hidden');
// leaderboard: your best conquest runs
$('btn-board').onclick = $('m-board').onclick = () => { $('board-list').innerHTML = boardHtml(Expedition.runs()); $('board').classList.remove('hidden'); };
$('board-close').onclick = () => $('board').classList.add('hidden');
$('campaign-back').onclick = () => show('menu');
$('campaign-reset').onclick = () => {
  if (confirm('Reset campaign progress?')) { campaign.reset(); pickedRegion = -1; paintCampaign(); }
};
// testing aid: fill every tile you own to its cap (capital too)
// test buttons (🧪 fill, 🏆 win): hidden unless the url has ?test, or on localhost
if (!/[?&]test(=|&|$)/.test(location.search) && !/^(localhost|127\.)/.test(location.hostname)) for (const id of ['test-fill', 'test-win']) $(id).classList.add('hidden');
$('test-fill').onclick = () => {
  if (!battle) return;
  for (const s of battle.segs) if (s.owner === 0) s.troops = s.cap;
  flash('🧪 Your tiles are full');
};
// test: instant win. every bot tile (with its foglets) becomes yours and bot armies vanish; the
// next sim step sees no bots left and ends the battle as won (conquest goes on to the perk card)
$('test-win').onclick = () => testWin();
function testWin() {
  if (!battle || battle.state !== 'running') return;
  for (const s of battle.segs) if (s.owner > 0) s.owner = 0;
  battle.armies = battle.armies.filter((a) => a.owner === 0);
  for (const f of battle.factions) if (f.id > 0) f.reserve = 0;
  battle.version++;
  battle.updateGrowth();
  battle.step(rules.step);   // ends it now, even while paused
}
// leave: a finished battle goes straight back; a running one asks first (and pauses meanwhile)
let pausedBeforeLeave = false;
const leaveBattle = () => { $('leave').classList.add('hidden'); if (mode === 'campaign') show('campaign'); else withLoading(() => show('menu')); };
// withdrawing from a running conquest battle ends the run (as the dialog says)
// campaign: withdrawing keeps your stage (it starts over when you come back), Wisp, Mist and upgrades
const withdraw = () => {
  if (mode === 'expedition' && battle.state === 'running') Expedition.clearSave();
  if (mode === 'idle' && battle.state === 'running') { idleTick(0); idle.save(); saveIdleBattle(); track(`campaign-withdraw-${idle.stage}`); }   // the battle is saved exactly as it is
  closeShop();
  leaveBattle();
};
$('battle-quit').onclick = () => {
  if (battle.state !== 'running' || cmap) { if (cmap) saveIdleBattle(); closeShop(); leaveBattle(); return; }
  $('leave-text').textContent = mode === 'expedition'
    ? 'Are you sure you want to withdraw? Your conquest will end and its progress will not be saved.'
    : mode === 'idle' ? `Withdraw? The battle for year ${idle.stage} is saved exactly as it is; continue it from the campaign.`
    : 'Are you sure you want to withdraw? Your progress in this battle will not be saved.';
  pausedBeforeLeave = paused;
  setSpeed(0);
  $('leave').classList.remove('hidden');
};
$('leave-go').onclick = withdraw;
$('leave-stay').onclick = () => { $('leave').classList.add('hidden'); if (!pausedBeforeLeave) setSpeed(speed); };
// submenus close on a tap outside their card (on the dimmed backdrop), same as their close button;
// leave = 'keep fighting'. end-of-battle and resume screens need a real choice, so they don't.
for (const [id, btn] of [['help', 'help-close'], ['board', 'board-close'], ['profile', 'pf-done'], ['leave', 'leave-stay'], ['settings', 'set-done']]) {
  $(id).addEventListener('click', (e) => { if (e.target === e.currentTarget) $(btn).click(); });
}
$('help-buildings').innerHTML = Object.values(buildings).map((b) => `<li>${b.icon} <b>${b.name}</b> (cost ${b.cost}): ${b.desc}</li>`).join('');

// cards that esc closes, each with the button that closes it (same as clicking it)
const escClose = { settings: 'set-done', 'idle-shop': 'shop-close', help: 'help-close', board: 'board-close', profile: 'pf-done', leave: 'leave-stay' };
const shown = (id) => !$(id).classList.contains('hidden');
addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  // esc: close the top card first, anywhere
  if (e.key === 'Escape') {
    const open = Object.keys(escClose).find(shown);
    if (open) { $(escClose[open]).click(); return; }
    // menu with nothing open: esc opens settings (pc games' usual pause/options key)
    if (screen === 'menu' && !document.documentElement.classList.contains('booting')) { openSettings(); return; }
  }
  if (screen !== 'battle') return;
  if (e.key === ' ') { setSpeed(paused ? speed : 0); e.preventDefault(); }
  const bt = Object.keys(buildings)[+e.key - 1];
  if (bt && /^[1-5]$/.test(e.key)) buildOn(bt);
  if (e.key.toLowerCase() === 'q') setPct(pct - 0.1);
  if (e.key.toLowerCase() === 'e') setPct(pct + 0.1);
  // esc in battle: deselect, or with nothing selected open the leave card (like the back button)
  if (e.key === 'Escape') { if (selected >= 0) selected = -1; else if (!shown('end')) $('battle-quit').click(); }
  // idle mode: u = upgrades, c = war council (open / switch / close), a = generals' orders on/off
  const k = e.key.toLowerCase();
  if (k === 'u' && shown('idle-shop-btn')) toggleShop('up');
  if (k === 'c' && shown('idle-shop-btn')) toggleShop('wc');
  if (k === 'l' && shown('idle-shop-btn')) toggleShop('lg');   // legacy (permanent Mist tree)
  if (k === 'a' && shown('idle-auto')) $('idle-auto').click();
});
addEventListener('resize', () => { if (screen === 'battle' && bv) { bv.resize(); key = ''; } if (screen === 'campaign') cv.resize(), paintCampaign(); });

// ---------- battle effects: alert rings on attacked tiles, capture confetti ----------
// effects live in map coordinates (they follow pan / zoom) and are animated from their birth
// time, so they need no per-frame update
let fxs = [];
function celebrate(id) {
  // the tile lights up: warm glow, a light sweep across it, a gold rim, twinkling stars
  const now = performance.now(), pts = bv.troopSpots(id, 8);
  fxs.push({ kind: 'shine', id, born: now, life: 1.3 });
  for (let i = 0; i < 9 && pts.length; i++) {
    const [x, y] = pts[Math.floor(Math.random() * pts.length)];
    fxs.push({ kind: 'star', id, x, y, born: now + 120 + Math.random() * 520, life: 0.75, size: 0.5 + Math.random() * 0.6 });
  }
}
// four-point twinkle star
function star(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x, y - r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y); ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fill();
}
// small text drawn on the map with a pale halo (fx numbers)
function fxText(ctx, text, x, y, fs, color) {
  ctx.font = `600 ${Math.round(fs * 0.85)}px 'Josefin Sans', sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(2, fs * 0.22); ctx.strokeStyle = 'rgba(238,239,233,0.9)'; ctx.lineJoin = 'round';
  ctx.strokeText(text, x, y); ctx.fillStyle = color; ctx.fillText(text, x, y);
}
// running hound silhouette (side view, faces dir), size ~ body length
function houndMark(ctx, x, y, r, dir, a) {
  ctx.save(); ctx.translate(x, y); ctx.scale(dir, 1); ctx.globalAlpha = a;
  ctx.fillStyle = '#6e604f';
  ctx.fillRect(-r, -r * 0.45, r * 1.6, r * 0.5);                  // body
  ctx.fillRect(r * 0.45, -r * 0.85, r * 0.55, r * 0.5);           // head
  ctx.fillRect(r * 0.9, -r * 0.7, r * 0.35, r * 0.25);            // snout
  ctx.fillRect(r * 0.45, -r * 1.0, r * 0.18, r * 0.25);           // ear
  ctx.strokeStyle = '#6e604f'; ctx.lineWidth = r * 0.16; ctx.lineCap = 'round';
  const sw = Math.sin(performance.now() / 40) * r * 0.3;
  for (const lx of [-r * 0.8, r * 0.4]) { ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx + sw, r * 0.45); ctx.moveTo(lx + r * 0.2, 0); ctx.lineTo(lx + r * 0.2 - sw, r * 0.45); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(-r, -r * 0.35); ctx.lineTo(-r * 1.4, -r * 0.75); ctx.stroke();   // tail
  ctx.restore();
}
function drawFx(ctx, fs) {
  const now = performance.now();
  fxs = fxs.filter((f) => now - f.born < (f.life ?? 1.2) * 1000 + 100);
  if (!fxs.length) return;
  ctx.save();
  for (const f of fxs) {
    const age = (now - f.born) / 1000;
    if (age < 0) continue;
    const s = battle.segs[f.id], x = bv.sx(s.x), y = bv.sy(s.y);
    if (f.kind === 'alert') {
      // two red rings shrinking onto the tile
      for (const d of [0, 0.35]) {
        const k = (age - d) / 0.7;
        if (k < 0 || k > 1) continue;
        ctx.globalAlpha = 0.9 * (1 - k);
        ctx.lineWidth = 3.5; ctx.strokeStyle = '#ff3b30';
        ctx.beginPath(); ctx.arc(x, y, fs * (2.8 - 1.4 * k), 0, Math.PI * 2); ctx.stroke();
      }
    } else if (f.kind === 'island') {
      // the island lights up: a gold wave from your obelisk across the land, then a glowing coast
      if (!f.p) { f.p = new Path2D(); for (const l of f.loops) { f.p.moveTo(bv.sx(l[0]), bv.sy(l[1])); for (let i = 2; i < l.length; i += 2) f.p.lineTo(bv.sx(l[i]), bv.sy(l[i + 1])); f.p.closePath(); } }
      const u = bv.u, k = Math.min(1, age / f.life), env = Math.min(1, age / 0.5) * (k < 0.7 ? 1 : (1 - k) / 0.3);   // holds, then fades
      const o = capitalObelisk(bv, f.id), ox = o ? o.p[0] : x, oy = o ? o.p[1] - u * 4 : y;
      const R = Math.hypot(bv.size, bv.cssH) * Math.min(1, age / 1.4);
      ctx.save();
      ctx.clip(f.p, 'evenodd');
      ctx.globalCompositeOperation = 'lighter';
      const wave = ctx.createRadialGradient(ox, oy, R * 0.55, ox, oy, Math.max(1, R));
      wave.addColorStop(0, `rgba(255, 214, 110, ${0.16 * env})`); wave.addColorStop(0.85, `rgba(255, 222, 130, ${0.45 * env})`); wave.addColorStop(1, 'rgba(255, 222, 130, 0)');
      ctx.fillStyle = wave; ctx.fillRect(0, 0, bv.size, bv.cssH);
      ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.shadowColor = 'rgba(255, 210, 100, 0.95)'; ctx.shadowBlur = u * 5;
      ctx.strokeStyle = `rgba(255, 226, 140, ${0.8 * env})`; ctx.lineWidth = u * (0.5 + 0.9 * env); ctx.lineJoin = 'round';
      ctx.stroke(f.p);
      ctx.restore();
    } else if (f.kind === 'lit') {
      // obelisk light-up: a gold beam rising from the obelisk, a glow at its gem, a ring on the ground
      const o = capitalObelisk(bv, f.id);
      if (!o) continue;
      const u = bv.u, [ox, oy] = o.p, gy = oy - u * 6.2, k = Math.min(1, age / f.life);
      const rise = Math.min(1, age / 0.35), fade = (1 - k) ** 1.4;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const top = gy - u * 22 * rise, bw = u * 1.5 * (1 - 0.5 * k);
      const beam = ctx.createLinearGradient(0, oy, 0, top);
      beam.addColorStop(0, `rgba(255, 222, 120, ${0.75 * fade})`); beam.addColorStop(1, 'rgba(255, 222, 120, 0)');
      ctx.fillStyle = beam; ctx.fillRect(ox - bw, top, bw * 2, oy - top);
      const r = u * (3 + 7 * Math.min(1, age / 0.6));
      const glow = ctx.createRadialGradient(ox, gy, 0, ox, gy, r);
      glow.addColorStop(0, `rgba(255, 240, 170, ${0.9 * fade})`); glow.addColorStop(0.4, `rgba(255, 210, 90, ${0.4 * fade})`); glow.addColorStop(1, 'rgba(255, 210, 90, 0)');
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(ox, gy, r, 0, Math.PI * 2); ctx.fill();
      const rk = Math.min(1, age / 1.1);
      ctx.globalAlpha = (1 - rk) * 0.9; ctx.strokeStyle = '#ffd76a'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.ellipse(ox, oy, u * (1.5 + 9 * rk), u * (0.8 + 4.5 * rk), 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    } else if (f.kind === 'shine') {
      const k = Math.min(1, age / f.life), fade = (1 - k) ** 1.5, p = bv.segP[f.id], [x0, y0, x1, y1] = bv.boxes[f.id];
      ctx.save();
      bv.gridT(ctx);
      ctx.clip(p);
      ctx.globalCompositeOperation = 'lighter';
      // warm glow over the whole tile, quick rise then a slow fade
      ctx.globalAlpha = Math.min(1, age / 0.12) * fade;
      ctx.fillStyle = 'rgba(255, 206, 110, 0.42)';
      ctx.fill(p);
      // a band of light sweeping across, left to right
      const w = x1 - x0 + 1, c = x0 - w * 0.3 + w * 1.6 * Math.min(1, age / 0.8), bw = Math.max(8, w * 0.22);
      const g = ctx.createLinearGradient(c - bw, y0, c + bw, y0 + bw * 0.8);
      g.addColorStop(0, 'rgba(255, 248, 220, 0)'); g.addColorStop(0.5, 'rgba(255, 248, 220, 0.75)'); g.addColorStop(1, 'rgba(255, 248, 220, 0)');
      ctx.globalAlpha = 1 - Math.min(1, age / 0.9);
      ctx.fillStyle = g;
      ctx.fillRect(x0, y0, w, y1 - y0 + 1);
      // gold rim just inside the border
      ctx.globalAlpha = fade;
      ctx.lineJoin = 'round';
      ctx.lineWidth = (5 / bv.scale) * (1 - 0.5 * k);
      ctx.strokeStyle = 'rgba(255, 220, 130, 0.9)';
      ctx.stroke(p);
      ctx.restore();
    } else if (f.kind === 'hound') {
      // a hound dashes from the target tile to the army (0.45 s), then three claw marks and the
      // foglets it bit off float up
      const fr = battle.segs[f.from], ax = bv.sx(s.x + (fr.x - s.x) * (1 - f.t)), ay = bv.sy(s.y + (fr.y - s.y) * (1 - f.t));
      const run = Math.min(1, age / 0.45), hx = x + (ax - x) * run, hy = y + (ay - y) * run - Math.abs(Math.sin(age * 22)) * fs * 0.25;
      if (age < 0.65) houndMark(ctx, hx, hy, fs * 0.95, ax >= x ? 1 : -1, Math.min(1, (0.65 - age) / 0.15));
      if (age > 0.4) {
        const k = Math.min(1, (age - 0.4) / 1.2);
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = '#8e2a22'; ctx.lineWidth = Math.max(2.5, fs * 0.2); ctx.lineCap = 'round';
        for (let i = -1; i <= 1; i++) { ctx.beginPath(); ctx.moveTo(ax - fs * 0.8 + i * fs * 0.5, ay - fs * 0.9); ctx.quadraticCurveTo(ax + i * fs * 0.5, ay - fs * 0.2, ax + fs * 0.6 + i * fs * 0.5, ay + fs * 0.8); ctx.stroke(); }
        fxText(ctx, `−${num(f.n)}`, ax, ay - fs * (1.6 + 1.2 * k), fs * 1.3, '#8e2a22');
      }
    } else if (f.kind === 'drum') {
      // drum roll: soft ink rings beat out from every tile you hold, two beats a second, fading out
      const k = age / f.life;
      ctx.lineWidth = Math.max(2, fs * 0.16); ctx.strokeStyle = '#232a2c';
      const beat = (age * 2) % 1;
      for (const t of battle.segs) {
        if (t.owner !== 0) continue;
        ctx.globalAlpha = 0.6 * (1 - beat) * (1 - k * 0.5);
        ctx.beginPath(); ctx.ellipse(bv.sx(t.x), bv.sy(t.y), fs * (1.2 + 2.4 * beat), fs * (0.65 + 1.3 * beat), 0, 0, Math.PI * 2); ctx.stroke();
      }
      // label over the island while the roll lasts
      ctx.globalAlpha = Math.min(1, age / 0.2, (f.life - age) / 0.4);
      fxText(ctx, `War drums · march and growth +${Math.round(15 + 5 * idle.on('drummer'))}% · ${Math.ceil(f.life - age)} s`, bv.canvas.clientWidth / 2, 96, fs * 1.25, '#232a2c');   // just under the top bar
    } else if (f.kind === 'revive') {
      // revived foglets: a small white cross with a red heart rises from the tile, + count
      const k = age / f.life, cy = y - fs * (1.2 + 1.8 * k), r = fs * 0.55;
      ctx.globalAlpha = Math.min(1, age / 0.15) * (1 - k);
      ctx.fillStyle = '#f2efe4'; ctx.fillRect(x - r * 0.35, cy - r, r * 0.7, r * 2); ctx.fillRect(x - r, cy - r * 0.35, r * 2, r * 0.7);
      ctx.fillStyle = '#c03030'; ctx.fillRect(x - r * 0.18, cy - r * 0.8, r * 0.36, r * 1.6); ctx.fillRect(x - r * 0.8, cy - r * 0.18, r * 1.6, r * 0.36);
      fxText(ctx, `+${num(f.n)}`, x + fs * 1.5, cy, fs * 1.25, '#2f6a35');
    } else if (f.kind === 'star') {
      // twinkle: grows and shrinks while drifting up a little
      const k = age / f.life, r = fs * 0.55 * f.size * Math.sin(Math.PI * Math.min(1, k));
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(255, 236, 170, 0.95)';
      star(ctx, f.x, f.y - fs * 1.2 * k - fs * 0.6, r);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      star(ctx, f.x, f.y - fs * 1.2 * k - fs * 0.6, r * 0.45);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  ctx.restore();
}

// ---------- tutorial: a scripted battle on a fixed map ----------
// shown before the first quick battle / conquest (and from the help). each step tells the player
// one move; hold steps stop time until it's made (only that move is allowed), the 'time' step lets
// it run to show growth and the speed buttons. the rival bot sleeps until the last step.
const tutorKey = 'frontlines.tutorial';
let tutor = null, tutorWanted = false, afterTutor = null;   // tutor = { step, t, home, target, rival }
function tutorSeen() { try { return localStorage.getItem(tutorKey) === '1'; } catch { return false; } }
// the first campaign offers the tutorial once, even after a quick battle's tutorial
const campTutorKey = 'fogtide.campaignTutorial';
function campTutorSeen() { try { return localStorage.getItem(campTutorKey) === '1'; } catch { return false; } }
function markTutorSeen() { if (!tutorSeen()) track('tutorial-done'); try { localStorage.setItem(tutorKey, '1'); } catch { /* not saved */ } }

function startTutorial(next = null) {
  afterTutor = next;
  if (next === startIdle) try { localStorage.setItem(campTutorKey, '1'); } catch { /* not saved */ }   // offered once
  startBattle({
    seed: 20261103, cells: 9, shape: 'blob', neutral: [0.2, 0.3], relics: 0, theme: 'summer',
    factions: [{ ai: false, color: 0 }, { ai: true, color: 1, think: 1e9, personality: personalities.turtle }],
  }, 'tutorial');
  battle.factions[1].timer = 1e9;   // asleep: no first move either
  tutorWanted = true;
}
// menu: the first quick battle / conquest goes through the tutorial first
function viaTutor(start) { return () => withLoading(tutorSeen() ? start : () => startTutorial(start)); }

const tseg = (id) => battle.segs[id];
const pair = (from, to) => (f, t2) => f === from && t2 === to;
const tutorSteps = [
  { id: 'intro', hold: true, ok: 'Start', ring: () => [tutor.home],
    text: () => (afterTutor === startIdle
      ? 'Young chief, the Fog has taken the minds of the Foglets around your village. 🏰 This is your castle. Grey tiles are neutral; the other castle is Fogbound.'
      : 'Welcome, commander! 🏰 This is your castle. Grey tiles are neutral; the other castle belongs to your rival.') },
  { id: 'attack', hold: true, finger: () => [tutor.home, tutor.target], allow: () => pair(tutor.home, tutor.target),
    enter() { tseg(tutor.home).troops = 40; tseg(tutor.target).troops = 8; },
    text: () => `👆 Drag from your castle to the glowing tile. ${Math.round(pct * 100)}% of your 40 foglets = ${Math.floor(40 * pct)} attack its 8 defenders.` },
  { id: 'capture', ring: () => [tutor.target],
    text: () => 'Your foglets march to the border and fight. The bigger number wins and keeps the difference.' },
  { id: 'build', hold: true, ring: () => [tutor.target],
    enter() { tseg(tutor.target).troops = battle.costOf(0, 'farm'); },
    text: () => `🌾 Your new tile has ${battle.costOf(0, 'farm')} foglets. A Farm costs ${battle.costOf(0, 'farm')} and adds +${Math.round(effects.farmGrowth * 100)}% growth to its tile. Click the tile, then the glowing Farm in the build bar (or press 1).` },
  { id: 'time', ok: 'Got it', okAfter: 3, pulse: ['speed', 'clock'],
    text: () => '⏱️ Time runs now: every tile grows foglets each second (watch the numbers). Pause (bottom right) or Space stops time.' },
  // zoom lesson: a mouse-wheel hint in the middle of the screen; the step ends when the camera
  // actually zooms (Next shows after 8 s)
  { id: 'zoomin', hold: true, ok: 'Next', okAfter: 8, pinch: 1,
    text: () => '🔍 Zoom in: scroll the mouse wheel up over the map. Drag empty ground to look around.' },
  { id: 'zoomout', hold: true, ok: 'Next', okAfter: 8, pinch: -1,
    text: () => '🔭 Now zoom back out: scroll the mouse wheel down to see the whole island.' },
  { id: 'route', hold: true, finger: () => [tutor.home, tutor.target], allow: () => pair(tutor.home, tutor.target),
    enter() { tseg(tutor.home).troops = Math.max(tseg(tutor.home).troops, 20); },
    text: () => '🔁 Drag from your castle to your farm tile. This sets a route: spare foglets keep flowing there.' },
  { id: 'goal', hold: true, ok: "Let's go", ring: () => [tutor.rival],
    text: () => '🏆 Take every enemy tile to win. Your rival wakes up now. Good luck!' },
];

function startTutor() {
  // the tiles the script points at: your start, its weakest neutral neighbour, the rival's start
  const home = battle.segs.find((s) => s.owner === 0), rival = battle.segs.find((s) => s.owner === 1);
  const opts = home.adj.map(tseg).filter((s) => s.owner < 0).sort((x, y) => x.troops - y.troops);
  tutor = { step: -1, t: 0, home: home.id, target: (opts[0] ?? tseg(home.adj[0])).id, rival: rival?.id ?? -1 };
  nextTutor();
}
function tutorHold() { return !!tutor && !!tutorSteps[tutor.step].hold; }
// may the player send from -> to right now? (hold steps only allow the move they ask for)
function tutorAllows(from, to) {
  if (!tutor) return true;
  const st = tutorSteps[tutor.step];
  return st.allow ? st.allow()(from, to) : !st.hold;
}
function nextTutor() {
  tutor.step++; tutor.t = 0; tutor.advanceAt = 0;
  if (tutor.step >= tutorSteps.length) { endTutor(true); return; }
  const st = tutorSteps[tutor.step];
  st.enter?.();
  $('tutor-step').textContent = `TUTORIAL ${tutor.step + 1}/${tutorSteps.length} · ${st.hold ? '⏸ time stopped' : '▶ time running'}`;
  $('tutor-step').classList.toggle('run', !st.hold);
  $('tutor-text').textContent = st.text();
  $('tutor-ok').textContent = st.ok ?? 'Next';
  $('tutor-ok').classList.toggle('hidden', !st.ok || !!st.okAfter);
  for (const id of ['speed', 'clock']) $(id).classList.toggle('tutor-pulse', !!st.pulse?.includes(id));
  $('tutor').classList.remove('hidden');
  wheelFor = -2;   // re-render the build wheel (farm hint on / off)
  renderWheel();
}
function endTutor(done) {
  if (done) markTutorSeen();
  if (tutor && battle?.factions[1]) { battle.factions[1].think = 3; battle.factions[1].timer = 2; }   // the rival wakes up
  tutor = null;
  $('tutor').classList.add('hidden');
  for (const id of ['speed', 'clock']) $(id).classList.remove('tutor-pulse');
}
// player actions that finish a step: 'attack' (sent troops at the target), 'capture', 'build', 'route'
function tutorEvent(type) {
  if (!tutor || tutorSteps[tutor.step].id !== type) return;
  if (type === 'capture') tutor.advanceAt = tutor.t + 1.2;   // let the celebration play first
  else nextTutor();
}
function tutorTick(dt) {
  if (screen !== 'battle' || battle.state !== 'running') { endTutor(false); return; }
  const st = tutorSteps[tutor.step];
  tutor.t += dt;
  if (tutor.advanceAt && tutor.t >= tutor.advanceAt) { nextTutor(); return; }
  if (st.okAfter && tutor.t > st.okAfter) $('tutor-ok').classList.remove('hidden');
  // zoom steps: done once the camera is in (x1.8) / back out (x1.15)
  if (!tutor.advanceAt && ((st.id === 'zoomin' && cam.z >= 1.8) || (st.id === 'zoomout' && cam.z <= 1.15))) tutor.advanceAt = tutor.t + 0.4;
  // a step that waits for something that may not happen (lost fight ...) gets a way on
  if (!st.ok && !st.hold && tutor.t > 12) $('tutor-ok').classList.remove('hidden');
}
$('tutor-ok').onclick = () => { if (tutor) nextTutor(); };
// skip: the campaign's tutorial goes straight on to the campaign screen; elsewhere the battle goes on
$('tutor-skip').onclick = () => { const next = afterTutor; endTutor(true); if (next === startIdle) withLoading(startIdle); };
// feedback: opens the feedback form in a new tab
const feedbackUrl = 'https://forms.gle/KGM6LjwJGkVtBx3r5';
$('help-feedback').onclick = () => { track('feedback-open'); window.open(feedbackUrl, '_blank', 'noopener'); };
$('help-tutor').onclick = () => { $('help').classList.add('hidden'); withLoading(() => startTutorial(null)); };

// on-map hints: a finger sliding along the move to make, pulsing rings on the tiles to watch
function drawTutor(ctx, fs) {
  const fs0 = fs;
  if (!tutor) return;
  const st = tutorSteps[tutor.step], now = performance.now() / 1000;
  const ring = (sid, col) => {
    if (sid < 0) return;
    const s = tseg(sid), x = bv.sx(s.x), y = bv.sy(s.y), p = (now * 1.4) % 1;
    ctx.globalAlpha = 1 - p; ctx.lineWidth = 3; ctx.strokeStyle = col;
    ctx.beginPath(); ctx.arc(x, y, fs * (1.3 + 1.4 * p), 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
  };
  ctx.save();
  if (st.pinch) {
    // a mouse in the middle of the screen whose wheel rolls up (zoom in) or down (zoom out), with a
    // chevron trail showing the direction. the canvas sits under the camera transform, so the
    // screen centre is mapped back into canvas px and sizes divided by the zoom
    const c = bv.canvas, wrap = $('battle-wrap'), fs = fs0 / cam.z, lw = 2.5 / cam.z;
    const x = (wrap.clientWidth / 2 - cam.x) / cam.z - c.offsetLeft, y = (wrap.clientHeight / 2 - cam.y) / cam.z - c.offsetTop;
    const mw = fs * 3.2, mh = fs * 4.8, top = y - mh / 2, dir = st.pinch > 0 ? -1 : 1;   // -1 = wheel rolls up
    const rr = (x0, y0, w, h, r) => { ctx.beginPath(); ctx.roundRect(x0, y0, w, h, r); };
    // body: soft shadow, light shell, button split line
    ctx.fillStyle = 'rgba(20,28,32,0.25)'; rr(x - mw / 2 + fs * 0.25, top + fs * 0.35, mw, mh, mw / 2); ctx.fill();
    ctx.fillStyle = '#f2f1ea'; ctx.strokeStyle = '#2a3236'; ctx.lineWidth = lw;
    rr(x - mw / 2, top, mw, mh, mw / 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - mw / 2, top + mh * 0.42); ctx.lineTo(x + mw / 2, top + mh * 0.42); ctx.moveTo(x, top); ctx.lineTo(x, top + mh * 0.42); ctx.stroke();
    // wheel: a slot with ridges that slide in the scroll direction
    const ww = fs * 0.75, wh = fs * 1.5, wy = top + mh * 0.12;
    ctx.fillStyle = '#ffd76a'; rr(x - ww / 2, wy, ww, wh, ww / 2); ctx.fill(); ctx.stroke();
    ctx.save(); rr(x - ww / 2, wy, ww, wh, ww / 2); ctx.clip();
    ctx.strokeStyle = 'rgba(42,50,54,0.6)'; ctx.lineWidth = lw * 0.7;
    const ph = ((now * 2.2) % 1) * (wh / 3) * dir;
    for (let i = -1; i <= 4; i++) { const ly = wy + i * (wh / 3) + ph; ctx.beginPath(); ctx.moveTo(x - ww / 2, ly); ctx.lineTo(x + ww / 2, ly); ctx.stroke(); }
    ctx.restore();
    // chevrons beside the mouse, lighting up one after another in the scroll direction
    ctx.strokeStyle = '#ffd76a'; ctx.lineWidth = lw * 1.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const cx = x + mw / 2 + fs * 1.6, cw = fs * 0.8;
    for (let i = 0; i < 3; i++) {
      const j = dir < 0 ? 2 - i : i, cy = y - fs * 1.3 + j * fs * 1.3;
      ctx.globalAlpha = 0.25 + 0.75 * Math.max(0, Math.sin((now * 3 - i * 0.9) % (Math.PI * 2)));
      ctx.beginPath(); ctx.moveTo(cx - cw, cy - dir * cw * 0.55); ctx.lineTo(cx, cy + dir * cw * 0.55); ctx.lineTo(cx + cw, cy - dir * cw * 0.55);
      ctx.strokeStyle = '#2a3236'; ctx.lineWidth = lw * 3; ctx.stroke();   // dark outline: readable on grass
      ctx.strokeStyle = '#ffd76a'; ctx.lineWidth = lw * 1.6; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  for (const id of st.ring?.() ?? []) ring(id, st.id === 'goal' ? `rgb(${colors[battle.factions[1].color]})` : '#ffd76a');
  if (st.finger) {
    const [from, to] = st.finger();
    ring(to, '#ffd76a');
    const a = tseg(from), b = tseg(to), x1 = bv.sx(a.x), y1 = bv.sy(a.y), x2 = bv.sx(b.x), y2 = bv.sy(b.y);
    const k = Math.min(1, ((now * 0.8) % 1) / 0.75), e = k * k * (3 - 2 * k);
    ctx.setLineDash([7, 6]); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,215,106,0.8)';
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 + (x2 - x1) * e, y1 + (y2 - y1) * e); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `${Math.round(fs * 1.8)}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('👆', x1 + (x2 - x1) * e + fs * 0.3, y1 + (y2 - y1) * e + fs * 0.9);
  }
  ctx.restore();
}

// ---------- frame loop: fixed-step simulation, draw every frame ----------
let last = performance.now(), acc = 0, uiTimer = 0;
// battle sounds: war cry when a fight starts, horns on captures that involve you, a marching beat
// while armies walk (louder for bigger armies), random sword clashes while fights last
let marchTimer = 0, clashTimer = 0, shoutCool = 0, alarmCool = 0;
function playBattleSounds(dt) {
  shoutCool -= dt; alarmCool -= dt;
  for (const e of battle.events.splice(0)) {
    if (e.type === 'fight' && shoutCool <= 0) { sfx.shout(Math.min(1, e.size / 150)); shoutCool = 0.35; }
    if (e.type === 'capture') { if (e.owner === 0 || e.prev === 0) sfx.capture(e.owner === 0); else sfx.captureFar(); }
    // one of your tiles is attacked: alarm bell + red rings on it
    if (e.type === 'fight' && e.prev === 0 && e.owner !== 0 && e.id !== undefined) {
      fxs.push({ kind: 'alert', id: e.id, born: performance.now() });
      if (alarmCool <= 0) { sfx.alarm(); alarmCool = 1.5; }
    }
    // you took a tile: cheer + confetti
    if (e.type === 'capture' && e.owner === 0 && e.id !== undefined) { sfx.cheer(); celebrate(e.id); tutorEvent('capture'); }
    // war council: a hound runs out from the target tile and bites the army; the drummer's roll
    // pulses rings from your tiles; a revived foglet rises as a small cross over its tile
    const now = performance.now();
    if (e.type === 'hounds') { fxs.push({ kind: 'hound', id: e.to, from: e.from, t: e.t, n: e.n, born: now, life: 1.6 }); if (shoutCool <= 0) { sfx.bark(); shoutCool = 0.25; } }
    if (e.type === 'drum') { sfx.warDrum(); fxs.push({ kind: 'drum', id: 0, born: now, life: council.drumFor / rules.timeScale }); }
    if (e.type === 'revive' && !fxs.some((f) => f.kind === 'revive' && f.id === e.id && now - f.born < 600)) { fxs.push({ kind: 'revive', id: e.id, n: e.n, born: now, life: 1.4 }); sfx.revive(); }
  }
  if (paused || battle.state !== 'running') return;
  const marching = battle.armies.filter((a) => !a.fight && !a.clash), fights = battle.armies.filter((a) => a.fight || a.clash).length;
  marchTimer -= dt;
  if (marching.length && marchTimer <= 0) {
    sfx.march(Math.min(1, marching.reduce((v, a) => v + a.n, 0) / 200));
    marchTimer = 0.42 / Math.sqrt(speed * rules.timeScale);
  }
  clashTimer -= dt;
  if (fights && clashTimer <= 0) { sfx.clash(); clashTimer = (0.09 + Math.random() * 0.25) / Math.min(3, fights); }
}

// runs at the monitor's refresh rate (60, 144 Hz ...): the sim advances in fixed steps,
// drawing interpolates between them (see acc in drawBattle)
// loading screen while a mode starts: show it at once (with a fresh tip), let it paint, then
// build the battle (map generation blocks for a moment); it stays at least loadMin seconds so
// the tip can be read, and the 3-2-1 countdown waits until it's gone
const loadMin = 1.1;
let loading = false;
function withLoading(start) {
  const tips = window.__tips ?? [];
  if (tips.length) $('ld-tip').textContent = tips[Math.floor(Math.random() * tips.length)];
  $('loading').classList.add('on');
  loading = true;
  const t0 = performance.now();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    start();
    // hide after the first battle frame is drawn
    requestAnimationFrame(() => setTimeout(() => { $('loading').classList.remove('on'); loading = false; }, Math.max(0, loadMin * 1000 - (performance.now() - t0))));
  }));
}

// boot: the menu stays hidden behind the loading screen until its background battle has drawn
// its first frame and the game font is ready, so everything appears at once
let booting = document.documentElement.classList.contains('booting');
function bootDone() {
  if (!booting) return;
  booting = false;
  const fonts = document.fonts?.ready ?? Promise.resolve();
  Promise.race([fonts, new Promise((r) => setTimeout(r, 1500))])
    .then(() => requestAnimationFrame(() => document.documentElement.classList.remove('booting')));
}

// sharp zoom costs pixels: if frames get slow while the map renders above the screen's own
// density, lower the pixel budget (and re-render) until it keeps up; it never goes below native
let slowEma = 1 / 60, fpsCool = 0;
function guardFps(dt) {
  // not during the conquest zoom-out: its one-off load would read as slow frames and trigger a
  // full re-render (another stall) right as the new map appears
  if (boostLock) { slowEma = 1 / 60; return; }
  slowEma += (dt - slowEma) * 0.05;
  fpsCool -= dt;
  const base = window.devicePixelRatio || 1;
  if (fpsCool > 0 || slowEma < 0.024 || bv.dpr <= base * 1.01) return;
  bv.pxCap = (bv.pxCap ?? (bv.W * bv.H)) * 0.7;
  bv.resize(); key = '';
  fpsCool = 2; slowEma = 1 / 60;
}

function frame(now) {
  requestAnimationFrame(frame);   // schedule first, so an error in one frame never stops the loop
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (screen === 'battle' && bv) guardFps(dt);
  if (screen === 'battle' && battle) {
    if (cmap) { /* campaign screen: the map is shown, nothing moves until your tile is clicked */ }
    else if (countdown > 0) {
      // 3-2-1: the map is live to look at, but nothing moves until it's over. it waits while
      // paused (e.g. the expedition zoom-out), so the first drum hits when the numbers appear
      if (!paused && !loading) {
        if (countdown === 3) sfx.drum(0);
        const before = Math.ceil(countdown);
        countdown = Math.max(0, countdown - dt);
        if (Math.ceil(countdown) !== before) {
          if (countdown > 0) sfx.drum(3 - Math.ceil(countdown));
          else goFlash = 1;
        }
      }
    } else if (!paused && battle.state === 'running' && !tutorHold()) {
      goFlash = Math.max(0, goFlash - dt * 1.1);
      fullAuto(dt);
      acc += dt * speed * rules.timeScale;
      while (acc >= rules.step) { battle.step(rules.step); if (mode === 'idle') idle.autoTick(battle, rules.step); acc -= rules.step; }
      if (mode === 'idle') idleTick(dt);
    }
    // show the result card once, however the battle ended
    if (battle.state !== 'running' && !battle.endShown) { battle.endShown = true; endBattle(); }
    if (tutorWanted && countdown <= 0 && !loading) { tutorWanted = false; startTutor(); }
    if (tutor) tutorTick(dt);
    playBattleSounds(dt);
    if (!zoomHolding) drawBattle();   // zoom-out hold: the snapshot covers the map, no need to redraw it
    uiTimer -= dt;
    if (uiTimer <= 0 && !zoomHolding) { updatePanel(); uiTimer = 0.15; }   // zoom-out: the view may be mid-swap
  } else if (screen === 'campaign') drawCampaign();
  else if (screen === 'menu') { drawMenu(dt); bootDone(); }
  else bootDone();
}
requestAnimationFrame(frame);
setPct(0.5);
setSpeed(1);

// audio: start on the first gesture, toggles remembered
addEventListener('pointerdown', initAudio, { capture: true });
// phones held upright: rotate the page by css (always landscape, no 'turn your phone' prompt).
// --sw / --sh = the real screen size, so the rotated page fills it exactly
function syncRotation() {
  const upright = matchMedia('(orientation: portrait) and (pointer: coarse)').matches;
  const root = document.documentElement;
  root.style.setProperty('--sw', innerWidth + 'px');
  root.style.setProperty('--sh', innerHeight + 'px');
  root.classList.toggle('rotated', upright);
  root.classList.toggle('compact', (upright ? innerWidth : innerHeight) < 500);   // short landscape: compact hud
  // pc first: the html ui (menu, hud, cards) is laid out for 1280x720 and zoomed up on bigger
  // windows (1920x1080 -> 1.5), so it keeps the same share of the screen. phones stay at 1
  uiK = +uiScale(upright);
  root.style.setProperty('--ui', uiK);
  // the idle panel (640 x 714 logical px incl. the top bar) must always fit: never zoomed past the window
  root.style.setProperty('--pz', Math.min(uiK, innerWidth / 1280, innerHeight / 714));
}
function uiScale(upright) {
  const w = upright ? innerHeight : innerWidth, h = upright ? innerWidth : innerHeight;
  return (Math.min(3, Math.max(1, Math.min(w / 1280, h / 720))) * settings.uiSize).toFixed(3);
}
syncRotation();
addEventListener('resize', syncRotation);
// phones: the first tap anywhere in the game goes fullscreen (browser bars hidden). browsers only
// allow this from a user gesture; unsupported (iphone safari) or refused requests are ignored
function goFullscreen() {
  const el = document.documentElement;
  if (!matchMedia('(pointer: coarse)').matches || document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' })
    .then(() => screen.orientation?.lock?.('landscape'))   // phones: landscape only
    .catch(() => {});
}
addEventListener('pointerup', goFullscreen, { capture: true });
addEventListener('keydown', initAudio, { capture: true });
function syncAudioButtons() {
  $('btn-sfx').classList.toggle('off', !audioPrefs.sfx);
  $('btn-music').classList.toggle('off', !audioPrefs.music);
  $('bar-music').classList.toggle('off', !audioPrefs.music);
}
$('btn-sfx').onclick = () => { setSfx(!audioPrefs.sfx); syncAudioButtons(); sfx.click(); };
$('btn-music').onclick = $('bar-music').onclick = () => { setMusic(!audioPrefs.music); syncAudioButtons(); };

// ---------- settings card ----------
// volumes (sliders; moving one also switches that sound back on), interface size, and in the
// desktop app fullscreen / window and quit (window.fogtideDesktop from desktop/preload.js)
const desk = window.fogtideDesktop ?? null;
for (const el of document.querySelectorAll('.desktop-only')) el.classList.toggle('hidden', !desk);
function paintSettings() {
  for (const [k, on, vol] of [['music', audioPrefs.music, audioPrefs.musicVol], ['sfx', audioPrefs.sfx, audioPrefs.sfxVol]]) {
    const v = on ? Math.round(vol * 100) : 0;
    $(`set-${k}`).value = v;
    $(`set-${k}-v`).textContent = v ? `${v}%` : 'off';
  }
  for (const b of $('set-ui').children) b.classList.toggle('on', +b.dataset.ui === settings.uiSize);
  for (const b of $('set-figs').children) b.classList.toggle('on', b.dataset.fig === (settings.figures || 'polished'));
}
function paintDisplay(full) { for (const b of $('set-display').children) b.classList.toggle('on', (b.dataset.full === '1') === full); }
function openSettings() {
  paintSettings();
  if (desk) desk.isFullscreen().then(paintDisplay);
  $('settings').classList.remove('hidden');
}
$('btn-settings').onclick = $('bar-settings').onclick = $('m-settings').onclick = openSettings;
$('set-done').onclick = () => $('settings').classList.add('hidden');
for (const k of ['music', 'sfx']) {
  $(`set-${k}`).oninput = (e) => {
    const v = +e.target.value / 100, on = v > 0;
    setVolume(k, on ? v : (k === 'music' ? audioPrefs.musicVol : audioPrefs.sfxVol));   // 0 = off, keeps the last level
    if (k === 'music' && on !== audioPrefs.music) setMusic(on);
    if (k === 'sfx' && on !== audioPrefs.sfx) setSfx(on);
    syncAudioButtons();
    paintSettings();
  };
}
$('set-sfx').onchange = () => sfx.click();   // sample of the new effect volume when the slider is let go
$('set-ui').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  settings.uiSize = +b.dataset.ui;
  saveSettings();
  syncRotation();
  dispatchEvent(new Event('resize'));   // map labels / layouts that size from the window
  paintSettings();
};
// foglet look: redraws map sprites (cache cleared) and the commander previews if open
$('set-figs').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  settings.figures = b.dataset.fig;
  saveSettings();
  setFigureStyle(settings.figures);
  paintSettings();
  sfx.click();
};
if (desk) {
  $('set-display').onclick = (e) => { const b = e.target.closest('button'); if (b) desk.setFullscreen(b.dataset.full === '1'); };
  desk.onFullscreen(paintDisplay);
  $('set-quit').onclick = $('m-quit').onclick = () => desk.quit();
}
syncAudioButtons();
renderMenuStats();

// hooks for headless tests
// ?tune=1: live balance sliders; restart replays the current battle with the tuned values
initTune(() => { if (lastStart && screen === 'battle') startBattle(...lastStart); });

window.__fl = { pinBoost, get cam() { return { ...cam }; }, get zooming() { return zooming; }, skipFlood: () => floodSkip?.(), get menuView() { return mv; }, finishCampaign: () => { clearIdleBattle(); const r = idle.endCampaign(); idle.save(); return r; }, saveIdleBattle, lightObelisks, get cmap() { return cmap; }, cmapGo, testWin, cheats, applyCheats, tuneChanges, fogRise: () => fogRise($('idle-shop-btn')), setSpeed, skipCountdown: () => { countdown = 0; goFlash = 0; }, setCam, get nextMap() { return nextMap; }, get mapWorkerInfo() { return { failed: mapWorkerFailed, live: !!mapWorker, jobs: [...mapJobs.keys()] }; }, get tutor() { return tutor; }, endTutor, nextTutor, campaign, startSkirmish, startBattle, startExpedition, get expedition() { return expedition; }, startIdle, get idle() { return idle; }, get nextPrep() { return nextPrep; }, buyUpgrade, get battle() { return battle; }, get view() { return bv; }, cview: cv, audioState, audioFiles };
initAnalytics();
initOffline();
