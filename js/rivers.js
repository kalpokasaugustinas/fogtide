// rivers of a MapView: footprint index (for keeping details off the water) and the drawing.
// reads the view's map / theme / size / scale; the index is cached per size, reset by the view on setMap
import { hexToRgb, shade, css } from './colors.js?v=201';

// plain functions over a view (the index is cached on the view as v.rivIdx, so views that are
// copied or adopted carry it along)
// river footprint for placing details: every river point with the half-width of its drawn band
// (water + foam + shore, same formula as drawRivers) in grid units at the current size, in a
// coarse bucket grid. rebuilt when the size changes (rivers are drawn wider on small screens)
export function riverIndex(v) {
  if (v.rivIdx && v.rivIdx.size === v.size) return v.rivIdx;
  const dt = v.map.detail ?? 1, f = Math.max(1, v.size / 700) / v.scale, bs = 8, b = new Map();
  let maxH = 0;
  for (const pts of v.map.rivers ?? []) {
    const len = pts.length;
    pts.forEach(([x, y], j) => {
      const piece = Math.min(5, Math.floor((j * 6) / len));   // drawRivers' 6 widening pieces
      const h = (((3.4 + 6.5 * ((piece + 1) / 6)) * (0.65 + 0.35 * dt) + 5) * f) / 2;
      if (h > maxH) maxH = h;
      const key = Math.floor(y / bs) * 4096 + Math.floor(x / bs);
      (b.get(key) ?? b.set(key, []).get(key)).push([x, y, h]);
    });
  }
  return (v.rivIdx = { size: v.size, b, bs, maxH });
}

// is grid point (x, y) on a river? true when it lies within the band's half-width * k + pad
// (grid units). k < 1 allows the outer bank (reeds), pad > 0 keeps a margin (buildings, crowns)
export function nearRiver(v, x, y, pad = 0, k = 1) {
  const { b, bs, maxH } = riverIndex(v);
  if (!b.size) return false;
  const reach = maxH * k + pad;
  if (reach <= 0) return false;
  for (let by = Math.floor((y - reach) / bs); by <= Math.floor((y + reach) / bs); by++) {
    for (let bx = Math.floor((x - reach) / bs); bx <= Math.floor((x + reach) / bs); bx++) {
      for (const [rx, ry, h] of b.get(by * 4096 + bx) ?? []) {
        const r = h * k + pad;
        if ((rx - x) ** 2 + (ry - y) ** 2 < r * r) return true;
      }
    }
  }
  return false;
}

// could any point of grid box [x0, y0, x1, y1] (cells, inclusive) be near a river with margin pad?
// false = none is (nearRiver can be skipped for the whole box)
export function riverInBox(v, [x0, y0, x1, y1], pad = 0) {
  const { b, bs, maxH } = riverIndex(v);
  if (!b.size) return false;
  const r = maxH + pad;
  for (let by = Math.floor((y0 - r) / bs); by <= Math.floor((y1 + 1 + r) / bs); by++) {
    for (let bx = Math.floor((x0 - r) / bs); bx <= Math.floor((x1 + 1 + r) / bs); bx++) if (b.has(by * 4096 + bx)) return true;
  }
  return false;
}

// rivers (visual only): smoothed polylines, drawn in pieces so they widen toward the mouth
export function drawRivers(v, x, px) {
  // same water as the lakes: lake colour, foam rim along the banks, light ripple in the middle
  const t = v.theme, water = shade(hexToRgb(t.sea), -0.08), dt = v.map.detail ?? 1;
  x.lineCap = 'round';
  x.lineJoin = 'round';
  for (const raw of v.map.rivers ?? []) {
    const pts = raw;   // already smooth and dense (mapgen smoothCourse)
    const pieces = 6, len = pts.length;
    for (const [col, extra, alpha, thin] of [[t.shore, 5, 0.6, 1], [t.foam, 2.6, 0.95, 1], [water, 0, 1, 1], [t.seaLight, 0, 0.6, 0.3]]) {
      x.strokeStyle = css(col, alpha);
      for (let k = 0; k < pieces; k++) {
        const a = Math.floor((k / pieces) * len), b = Math.min(len - 1, Math.floor(((k + 1) / pieces) * len) + 1);
        if (b - a < 2) continue;
        x.lineWidth = ((3.4 + 6.5 * ((k + 1) / pieces)) * (0.65 + 0.35 * dt) * thin + extra) * Math.max(1, v.size / 700) * px;
        x.beginPath();
        x.moveTo(pts[a][0], pts[a][1]);
        for (let i = a + 1; i <= b; i++) x.lineTo(pts[i][0], pts[i][1]);
        x.stroke();
      }
    }
  }
}
