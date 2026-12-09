// battle input and camera: zoom (wheel, pinch), pan, the render-resolution boost that follows the zoom,
// tap / drag / right-click to select and send troops. main.js hands in what it owns through initBattleInput
import { pagePoint, pageRect } from './render.js?v=200';
import { getCmap, cmapGo } from './campaignui.js?v=200';

const $ = (id) => document.getElementById(id);
// main.js state and actions (battle, bv, selected, hover, drag, pct, countdown, flash, tutorial hooks ...)
let M = null;
export function initBattleInput(deps) { M = deps; }

// battle input:
// - tap a neighbour of the selected segment = send troops there (attack, or move if it's yours)
// - tap your segment that isn't a neighbour = select it; tap the selected one again = deselect
// - drag from your segment to any neighbour = send troops
function localPos(e) {
  // canvas css px, undoing the zoom transform
  const r = pageRect(M.bv.canvas), p = pagePoint(e.clientX, e.clientY);
  return { x: ((p.x - r.left) * M.bv.size) / r.width, y: ((p.y - r.top) * M.bv.cssH) / r.height };
}

// ---------- zoom + pan ----------
// the map sits in #cam, which is scaled / moved with a css transform (cheap, no redraw). pinch or
// mouse wheel zooms (1x-5x) around the fingers / cursor; one finger on empty ground pans. when
// zooming settles, the view re-renders at a higher resolution so it stays sharp
let zoomMax = 5;   // 5x, more on big conquest maps (5 / mapScale, set in startBattle)
export function setZoomMax(v) { zoomMax = v; }
export const cam = { z: 1, x: 0, y: 0 };
const pointers = new Map();
let pinch = null, boostTimer = 0, boostLock = false;   // lock: the zoom-out has set the boost itself
let boostPin = false;   // trailer capture: render resolution pinned for a whole shot (pinBoost)
export const isBoostLocked = () => boostLock;
export function setBoostLock(v) { boostLock = v; }
export function cancelBoostTimer() { clearTimeout(boostTimer); }
// render resolution for zoom z (MapView.resize caps the pixels), so zoomed-in maps stay sharp
export const boostFor = (z) => (z >= 4.4 ? 5 : z >= 3.6 ? 4 : z >= 2.6 ? 3 : z >= 1.9 ? 2 : z >= 1.4 ? 1.5 : 1);
export function setCam(z, x, y) {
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
    if (M.bv && M.bv.boost !== boost && boostWant !== boost) reboost(boost);
  }, 300);
}
// re-render at a new zoom boost in time slices (MapView.reboostSteps), the old layers stay on screen
// until the sharper ones are ready; a newer zoom or a new map cancels a running one
let boostWant = null, boostRun = 0;
function reboost(boost) {
  const my = ++boostRun, view = M.bv, gen = view.reboostSteps(boost);
  boostWant = boost;
  M.sliced((function* () {
    for (;;) {
      if (my !== boostRun || view !== M.bv || boostLock) return;
      const r = gen.next();
      if (r.done) { if (r.value) M.key = ''; break; }   // key = '': repaint, patches tiles that changed meanwhile
      yield r.value;
    }
  })()).finally(() => { if (my === boostRun) boostWant = null; });
}
// trailer capture (tools/trailer): render once at the boost for the shot's highest zoom and keep it,
// so a moving camera never triggers a re-render mid-shot. pinBoost(null) gives control back to setCam
export async function pinBoost(z) {
  boostPin = z != null;
  if (!M.bv) return;
  if (!boostPin) {
    // unpinned: bring the render back in line with the current zoom
    const b = boostFor(cam.z);
    if (M.bv.boost !== b && !boostLock) reboost(b);
    return;
  }
  const boost = boostFor(z), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // a stage zoom-out holds boostLock and cancels re-renders: wait for it; a reboost can also be
  // cancelled by a map change, so check the boost really landed and retry a few times
  for (let tries = 0; tries < 5 && M.bv.boost !== boost; tries++) {
    while (boostLock) await wait(50);
    reboost(boost);
    while (boostWant != null) await wait(50);
  }
}
// glide the camera to zoom z centred on your capital (big conquest maps start zoomed in)
export function focusHome(z) {
  if (z <= 1.01) return;
  const { battle, bv } = M;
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
    if (k < 1 && M.screen === 'battle') requestAnimationFrame(tick);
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
// forget every finger and gesture (the idle zoom-out puts the camera back first)
export function resetInput() { pointers.clear(); pinch = gesture = null; }
// map canvas input: the handlers are kept and attached to every canvas that becomes the live map
// (the idle zoom-out swaps in the prepared stage's own canvas instead of copying it)
const canvasHandlers = [];
function canvasOn(type, h) { canvasHandlers.push([type, h]); $('battle-canvas').addEventListener(type, h); }
export function bindCanvas(el) { for (const [t, h] of canvasHandlers) el.addEventListener(t, h); }
canvasOn('pointerdown', (e) => {
  if (!M.battle || e.button === 2) return;   // right click is a send (below), not a gesture: else its pointerup deselects the tile
  M.bv.canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, wrapPos(e));
  if (pointers.size === 2) {
    gesture = M.drag = null;
    pinch = { ...pinchInfo(), z0: cam.z, x0: cam.x, y0: cam.y };
    return;
  }
  if (pointers.size > 2) return;
  const sid = M.bv.segAt(e.clientX, e.clientY);
  M.hover = sid;
  gesture = { sid, ...wrapPos(e), x0: cam.x, y0: cam.y, mode: null };
});
// mouse over the map (hover highlight + cursor). cursor: grab hand over your own tiles (drag to
// send), pointer over others (tap for info), grabbing while dragging / panning
let mouseOver = false, cursorNow = '';
export const isMouseOver = () => mouseOver;
function setCursor() {
  const on = mouseOver && M.hover >= 0 && !!M.battle?.segs[M.hover];   // a hover from the previous map can point past this one
  const c = gesture?.mode ? 'grabbing' : !on ? '' : M.isMine(M.hover) ? 'grab' : 'pointer';
  if (c !== cursorNow) { cursorNow = c; M.bv.canvas.style.cursor = c; }
}
canvasOn('pointerleave', (e) => {
  if (e.pointerType !== 'mouse' || gesture) return;
  mouseOver = false; M.hover = -1; setCursor();
});
canvasOn('pointermove', (e) => {
  if (!M.battle) return;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, wrapPos(e));
  if (pinch && pointers.size === 2) {
    // keep the map point under the pinch centre under the fingers while scaling
    const p = pinchInfo(), nz = Math.min(zoomMax, Math.max(1, pinch.z0 * (p.d / Math.max(1, pinch.d))));
    const wx = (pinch.x - pinch.x0) / pinch.z0, wy = (pinch.y - pinch.y0) / pinch.z0;
    setCam(nz, p.x - wx * nz, p.y - wy * nz);
    return;
  }
  M.hover = M.bv.segAt(e.clientX, e.clientY);
  mouseOver = e.pointerType === 'mouse';
  setCursor();
  if (!gesture) return;
  const p = wrapPos(e);
  if (!gesture.mode && Math.hypot(p.x - gesture.x, p.y - gesture.y) > 8) {
    const troopDrag = !getCmap() && M.isMine(gesture.sid) && M.battle.state === 'running' && M.countdown <= 0;
    gesture.mode = troopDrag ? 'drag' : 'pan';
    if (troopDrag) M.drag = { from: gesture.sid, moved: true, ...localPos(e) };
  }
  if (gesture.mode === 'pan') setCam(cam.z, gesture.x0 + p.x - gesture.x, gesture.y0 + p.y - gesture.y);
  else if (gesture.mode === 'drag') Object.assign(M.drag, localPos(e));
});
function pointerEnd(e) {
  pointers.delete(e.pointerId);
  if (pinch && pointers.size < 2) pinch = null;
}
canvasOn('pointercancel', (e) => { pointerEnd(e); gesture = M.drag = null; });
canvasOn('pointerup', (e) => {
  const wasPinch = !!pinch, g = gesture;
  pointerEnd(e);
  gesture = null;
  if (wasPinch || !g) { M.drag = null; return; }
  if (getCmap()) { if (!g.mode && g.sid === getCmap().hid) cmapGo(); M.drag = null; return; }   // campaign screen: your tile starts
  const { battle } = M, playing = battle.state === 'running' && M.countdown <= 0;
  if (g.mode === 'drag') {
    const to = M.bv.segAt(e.clientX, e.clientY);
    if (playing && M.canTarget(g.sid, to)) sendFrom(g.sid, to);
    // dragged back onto the same tile: stop its sending (the standing route)
    else if (playing && to === g.sid && M.isMine(to)) {
      if (battle.routes.has(to)) { battle.clearRoute(to); M.flash('✋ Route removed: this tile keeps its foglets'); }
      else M.flash('Cancelled');
    }
  } else if (!g.mode && playing) tapAt(g.sid);
  M.drag = null;
});

// a tap on tile sid (or -1 = off the map): your tile = select it + build wheel (tiles with a
// structure or capitals just show their info / route); the same tile again or anything else = close
function tapAt(sid) {
  if (M.isMine(sid) && sid !== M.selected) M.selected = sid;
  else M.selected = -1;
}

function sendFrom(from, to) {
  const { battle } = M, n = Math.floor(battle.segs[from].troops * M.pct);
  if (!M.tutorAllows(from, to)) { M.flash('👆 Follow the tutorial: drag along the glowing path'); return; }
  const sent = battle.send(0, from, to, n);
  if (sent && !M.isMine(to)) M.tutorEvent('attack');
  // own target: also set a standing route that keeps (1 - pct) of the cap (always on)
  if (M.isMine(to) && battle.setRoute(0, from, to, 1 - M.pct)) {
    M.flash(`🔁 Route set: keeps ${Math.round((1 - M.pct) * 100)}% of cap, forwards the rest`);
    M.tutorEvent('route');
  } else if (!sent) M.flash('Not enough foglets');
}

// right click on a neighbour of the selected tile = send there (pc). the browser menu stays off
canvasOn('contextmenu', (e) => e.preventDefault());
canvasOn('pointerdown', (e) => {
  if (e.button !== 2 || !M.battle) return;
  e.stopImmediatePropagation();   // not a pan / drag gesture
  if (M.battle.state !== 'running' || M.countdown > 0) return;
  const to = M.bv.segAt(e.clientX, e.clientY);
  if (M.canTarget(M.selected, to)) sendFrom(M.selected, to);
  else if (M.isMine(to)) M.selected = to;   // own tile that isn't a neighbour: select it instead
});
