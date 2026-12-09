// map preparation: the map worker (next stage's map + painted layers), preload / wait helpers and
// the sliced generator runner. no dom except requestAnimationFrame; main.js owns the battle itself
import { rules, themeNames } from './config.js?v=201';

// next conquest map, built in a worker while the perk card is up; startBattle takes it when it
// matches (else, or without worker support, it generates the map itself as before)
let nextMap = null;   // { key, map | null, ready: promise that settles when the worker is done }
export const mapOpts = (setup) => ({ seed: setup.seed, cells: setup.cells, grid: rules.grid, shape: setup.shape ?? 'random', obstacles: true, detail: setup.detail ?? 1, stamp: setup.stamp ?? null });
export const mapKey = (o) => `${o.seed}|${o.cells}|${o.detail}|${o.shape}`;
// one worker for the whole session (its modules load once, not on every stage); jobs are matched
// by key, so a late answer for an older stage is ignored
let mapWorker = null, mapWorkerFailed = false;
const mapJobs = new Map();   // key -> resolve
// paint jobs (idle prep: the next map view's layers and sprites drawn in the worker), id -> resolve
const paintJobs = new Map();
let paintId = 0;
// resolves with the worker's paint result, or null (no worker, no OffscreenCanvas, error): the
// caller then draws on the main thread in slices as before
export function workerPaint(key, theme, v, colors, fill) {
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
export function preloadMap(setup) {
  const opts = mapOpts(setup), key = mapKey(opts), w = getMapWorker();
  const job = { key, map: null };
  job.ready = w ? new Promise((res) => mapJobs.set(key, (map) => { job.map = map; res(); })) : Promise.resolve();
  nextMap = job;
  // the fair-start reshaping runs in the worker too (Battle uses map.starts when the count matches)
  const starts = setup.equalStarts === false ? null : { k: setup.factions.length, capital: !!setup.factions[0]?.capital, seed: setup.seed };
  w?.postMessage({ key, opts, starts, theme: themeOf(setup) });   // + the map view's prep for its climate
}
// the zoom-out waits (behind its snapshot) for a map the worker is still building, at most 7 s
export function mapReady(setup) {
  const key = mapKey(mapOpts(setup));
  if (nextMap?.key !== key || nextMap.map) return Promise.resolve();
  return Promise.race([nextMap.ready, new Promise((r) => setTimeout(r, 7000))]);
}


export const themeOf = (setup) => setup.theme ?? themeNames[setup.seed % themeNames.length];

// run a generator a few ms per frame (after each paint), so long work never blocks an animation
// frame; resolves when it is done
// a step that yields 'gpu ...' handed the gpu a piece of work: the slice ends there (one per frame)
// a step yielding 'wait' waits for the worker: the slice ends there too
export const gpuStep = (v) => typeof v === 'string' && (v.startsWith('gpu') || v === 'wait');
export async function sliced(gen, budget = 6) {
  for (;;) {
    const t0 = performance.now();
    while (performance.now() - t0 < budget) { const r = gen.next(); if (r.done) return; if (gpuStep(r.value)) break; }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
}

// main.js (makeBattle) and idleui read / clear the preloaded map through these
export const getNextMap = () => nextMap;
export const nextMapFor = (key) => (nextMap?.key === key ? nextMap.map : null);
export const takeNextMap = () => { nextMap = null; };
export const workerInfo = () => ({ failed: mapWorkerFailed, live: !!mapWorker, jobs: [...mapJobs.keys()] });
