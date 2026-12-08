// campaign screens: the world campaign map (regions, attack) and the idle campaign's start screen
// (cmap: frozen map with light fog, your tile pulses, the chronicle column). state lives here;
// main.js hands in what it owns through initCampaignUi
import { factionColors, factionNames } from './config.js?v=183';
import { Campaign } from './campaign.js?v=183';
import { MapView, hexToRgb, shade, label } from './render.js?v=183';
import { capitalObelisk } from './structures.js?v=183';
import { outlineLoops } from './outline.js?v=183';
import { stageSpec, idleCfg } from './idle.js?v=183';
import { sfx } from './audio.js?v=183';
import { track } from './analytics.js?v=183';

const $ = (id) => document.getElementById(id);
const colors = factionColors.map(hexToRgb);
// main.js state and actions: getBattle, getBv, getIdle, startBattle, withLoading, tideLeft, flash, idleIntro,
// closeShop, clearIdleBattle, trackIdleRun, startIdle
let d = null;
export function initCampaignUi(deps) { d = deps; }
const battleOf = () => d.getBattle(), bvOf = () => d.getBv(), idleOf = () => d.getIdle();

// ---------- campaign screen ----------
export const campaign = new Campaign();
export const cv = new MapView($('campaign-canvas'), campaign.map, 'summer', campaign.regions.map((r) => r.climate));
let pickedRegion = -1;
export const setPicked = (id) => { pickedRegion = id; };
export const getCmap = () => cmap;

export function paintCampaign() {
  cv.paint((id) => {
    // light tints so each region's climate (snow, autumn, moor, summer) still shows through
    if (campaign.owned.has(id)) return { color: colors[0], fill: 0.2 };
    const c = colors[campaign.regions[id].empire];
    return { color: campaign.attackable(id) ? c : shade(c, -0.2), fill: campaign.attackable(id) ? 0.1 : 0.04 };
  });
  renderRegionInfo();
}

export function drawCampaign() {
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
  if (open) $('attack-btn').onclick = () => d.withLoading(() => d.startBattle(campaign.battleSetup(r.id), 'campaign', r.id));
}

$('campaign-canvas').addEventListener('pointerdown', (e) => {
  const id = cv.segAt(e.clientX, e.clientY);
  pickedRegion = id;
  paintCampaign();
});

// ---------- campaign screen (mockup v3, layout A) ----------
// the real map of the stage you're on, frozen, light fog over everything but your tile, which
// pulses: click it (or the button) to start. the chronicle column on the left tells the year, the
// years left before the Fog Tide, stage, obelisks lit and Mist. it also lets you abandon the run
export const ordinal = (n) => ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'][n - 1] ?? `${n}th`;
// obelisks lit this campaign: one per Fogbound chief of every stage cleared
export function obelisksLit() { let n = 0; for (let k = 1; k <= idleOf().cleared; k++) n += stageSpec(k).bots; return n; }
export function openCmap() {
  const m = battleOf().map, g = m.grid, ids = m.ids, terrain = m.terrain, hid = battleOf().factions[0].capitalSeg;
  const lab = (c) => (ids[c] >= 0 ? ids[c] : -1 - (terrain ? terrain[c] : 0));
  // loops = your tile's outline, land = every other land tile (the fog lies only on those)
  cmap = { hid, loops: hid >= 0 ? outlineLoops((c) => ids[c] === hid, lab, g) : [], landLoops: outlineLoops((c) => ids[c] >= 0 && ids[c] !== hid, lab, g) };
  const fresh = idleOf().clock === 0 && idleOf().cleared === 0, n = idleOf().stage, bots = battleOf().factions.length - 1, lit = obelisksLit();
  $('cm-year').textContent = `Year ${idleOf().stage}`;
  $('cm-tide').textContent = `Before the ${ordinal(idleOf().campaign)} Fog Tide`;
  $('cm-lore').textContent = fresh
    ? (idleOf().campaign === 1
      ? '112 years ago the last obelisk faded and the Fog came back. It took the minds of the Foglets around your village: they are Fogbound now. Light their obelisks before the Fog Tide swallows everything.'
      : `The last Fog Tide swallowed everything beyond your old obelisk. The Fog has taken the Foglets again. Light as many obelisks as you can before the next tide.`)
    : `${lit ? (lit === 1 ? 'One obelisk shines by your home. ' : `${lit} obelisks shine around your home. `) : ''}${bots === 1 ? 'A Fogbound chief still holds' : `${bots} Fogbound chiefs still hold`} the land beyond.`;
  $('cm-years').textContent = d.tideLeft();
  $('cm-bar').style.width = `${(idleOf().secsLeft / (idleCfg.years * 60)) * 100}%`;
  $('cm-stats').innerHTML = `<div><b>${n}</b>Year</div><div><b>${lit}</b>Obelisks lit</div><div><b>${idleOf().mist}</b>Mist</div>`;
  $('cm-go').textContent = fresh ? (idleOf().campaign === 1 ? 'Defend the village' : 'Begin the campaign') : `Continue year ${n}`;
  $('cm-abandon').classList.toggle('hidden', fresh);
  $('cm-abandon').textContent = 'Abandon campaign';
  $('cm-abandon').classList.remove('sure');
  $('cmap').classList.remove('hidden');
  $('battle').classList.add('cmap-open');   // css slides the map right of the column
}
// close the campaign screen (the map slides back)
export function closeCmap() {
  if (!cmap) return;
  cmap = null;
  $('cmap').classList.add('hidden');
  $('battle').classList.remove('cmap-open');   // the map slides back (canvas transition)
}
export function cmapGo() {
  if (!cmap) return;
  closeCmap();
  sfx.perk();
  d.flash(`🌫️ Year ${idleOf().stage} · the Fog Tide comes in ${d.tideLeft()}`, 2200);
  d.idleIntro();
}
$('cm-go').onclick = cmapGo;
// abandon: a second click confirms. the run ends like at the tide (Wisp side fades, Mist side stays)
// and a new campaign starts on its campaign screen
$('cm-abandon').onclick = () => {
  const b = $('cm-abandon');
  if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Click again: Wisp and upgrades fade'; return; }
  d.closeShop();
  d.clearIdleBattle();
  const run = idleOf().endCampaign();
  idleOf().save();
  d.trackIdleRun(run);
  track(`campaign-abandon-${run.campaign}`);
  d.flash('The campaign is over. Year 1: the Fog is back', 2600);
  d.withLoading(() => d.startIdle(true));
};

// the campaign screen's light fog: soft noise, built once at low resolution and drawn stretched
let cmFogCv = null;
let cmap = null;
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
export function drawCmap(ctx) {
  if (!cmap) return;
  const now = performance.now() / 1000, W = bvOf().size, H = bvOf().cssH;
  // grid outlines -> canvas paths (built once per screen)
  const toPath = (loops) => { const pa = new Path2D(); for (const f of loops) { pa.moveTo(bvOf().sx(f[0]), bvOf().sy(f[1])); for (let i = 2; i < f.length; i += 2) pa.lineTo(bvOf().sx(f[i]), bvOf().sy(f[i + 1])); pa.closePath(); } return pa; };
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
  const fs = Math.max(11, Math.min(15, bvOf().size / 70)), u = bvOf().u;
  const tag = (id, text, col) => { const o = capitalObelisk(bvOf(), id); if (o) label(ctx, text, o.p[0], o.p[1] - u * 7.5, fs, col, 700); };
  for (const f of battleOf().factions.slice(1)) if (f.capitalSeg >= 0 && battleOf().segs[f.capitalSeg].owner === f.id) tag(f.capitalSeg, 'Fogbound chief', '#d8d2e4');
  const lit = cmap.lit ?? (cmap.lit = obelisksLit());
  if (lit && cmap.hid >= 0) tag(cmap.hid, lit === 1 ? '1 obelisk lit' : `${lit} obelisks lit`, '#ffd76a');
}
