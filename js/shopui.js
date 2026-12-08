// idle shop: the upgrade tree (Wisp), the Legacy tab (Mist) and the War Council tab in one panel on the
// right. main.js hands in the state it owns (screen, mode, battle, numScale ...) through initShopUi
import { track } from './analytics.js?v=184';
import { idle } from './idleui.js?v=184';
import { fmtBig, upgrades, upgradeById, branches, displayScale, generals, generalById, council, archerYear } from './idle.js?v=184';
import { drawGeneral } from './generals.js?v=184';
import { sfx } from './audio.js?v=184';
import { factionColors } from './config.js?v=184';

const $ = (id) => document.getElementById(id);
const shown = (id) => !$(id).classList.contains('hidden');
let M = null;
export function initShopUi(deps) { M = deps; }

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
export const shopOpen = () => !$('idle-shop').classList.contains('hidden') && !$('idle-shop').classList.contains('closing');
export function openShop(tab = shopTab) {
  if (M.screen !== 'battle' || M.mode !== 'idle' || shown('end') || M.zooming || document.querySelector('.year-band')) return;   // not over the year-won band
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
export function closeShop() {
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
export function toggleShop(tab = 'up') {
  if (shopOpen() && shopTab === tab) closeShop();
  else if (shopOpen()) { shopTab = tab; genPick = null; renderShop(); }
  else openShop(tab);
}
export function renderShop() {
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
// card under the tree: what the selected upgrade does now and next, what it needs, buy button
export function renderShopDetail() {
  // numbers at the running stage's scale (from the menu: the stage the next run starts at)
  const u = upgradeById[shopSel], l = idle.lvl(u.id), sc = M.mode === 'idle' && M.screen === 'battle' ? M.numScale : displayScale(idle.stage), maxed = idle.maxed(u.id);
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
  const el = $('council'), sc = M.mode === 'idle' && M.screen === 'battle' ? M.numScale : displayScale(idle.stage);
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
  if (M.mode === 'idle' && M.battle && M.screen === 'battle') { M.battle.factions[0].mods = idle.mods(); M.battle.updateGrowth(); }
  M.syncIdleButtons();
}

export function buyUpgrade(id) {
  if (!idle.buy(id)) return;
  sfx.build();
  if (idle.lvl(id) === 1) track(`campaign-buy-${id}`);
  // live: the running battle gets the new modifiers straight away (auto-play reads the levels itself)
  if (M.mode === 'idle' && M.battle && M.screen === 'battle') {
    M.battle.factions[0].mods = idle.mods();
    M.battle.updateGrowth();
  }
  // upgrades this purchase opened: their fog clears with a pop
  const opened = upgrades.filter((u) => (u.needs ?? []).some(([n]) => n === id) && !idle.locked(u.id) && !idle.lvl(u.id)).map((u) => u.id);
  idle.save();
  M.syncIdleButtons();
  renderShop();
  M.renderHub();
  for (const o of opened) $('shop-tree').querySelector(`.node[data-id="${o}"]`)?.classList.add('reveal');
}

// ---------- wiring ----------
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
