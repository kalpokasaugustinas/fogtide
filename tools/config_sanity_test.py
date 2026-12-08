# config sanity test: static checks on the balance / content data, no battle is played.
#   config.js numbers are finite and not negative, buildings / traits / themes are complete, idle upgrade
#   tree (ids, branches, prerequisites exist, no cycles, price numbers, value(l) finite at every level,
#   text(v) is a clean string), generals (orders defaults inside range / options, text and sum clean),
#   expedition perks and stages, retired upgrade ids are not in the tree.
# usage: python tools/config_sanity_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
import json
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
with socket.socket() as s:
    s.bind(("localhost", 0))
    port = s.getsockname()[1]
server = subprocess.Popen([sys.executable, "-m", "http.server", str(port)], cwd=root,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)

JS = r"""
async () => {
  const cfg = await import('/js/config.js');
  const idle = await import('/js/idle.js');
  const exp = await import('/js/expedition.js');
  const bad = [];
  const add = (m) => bad.push(m);
  const okNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const okText = (t) => typeof t === 'string' && t.length > 0 && !/NaN|undefined|null|Infinity|\[object/.test(t);
  // every number found anywhere inside an object: finite and not negative
  const walk = (o, path) => {
    if (typeof o === 'number') { if (!Number.isFinite(o) || o < 0) add(`${path} = ${o}`); }
    else if (Array.isArray(o)) o.forEach((v, i) => walk(v, `${path}[${i}]`));
    else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
  };
  for (const k of ['rules', 'testing', 'effects', 'relicGarrison', 'fogTwirl']) walk(cfg[k], `config.${k}`);
  walk(idle.idleCfg, 'idleCfg');
  walk(idle.council, 'council');
  walk(exp.scoring, 'scoring');
  if (!(cfg.rules.step > 0 && cfg.rules.grid > 0 && cfg.rules.timeScale > 0)) add('rules step / grid / timeScale must be > 0');

  // buildings, traits
  for (const [id, b] of Object.entries(cfg.buildings)) {
    if (!(okNum(b.cost) && b.cost > 0)) add(`building ${id}: cost`);
    if (!b.name || !b.icon) add(`building ${id}: name / icon`);
    if (!okText(b.desc)) add(`building ${id}: desc ${b.desc}`);
  }
  for (const [id, t] of Object.entries(cfg.traits)) {
    if (!t.name || !t.icon || !okText(t.desc)) add(`trait ${id}: name / icon / desc`);
    if (!okNum(t.def ?? t.growth)) add(`trait ${id}: needs def or growth`);
  }
  // colours / names
  const n = cfg.factionColors.length;
  if (cfg.factionNames.length !== n || cfg.colorNames.length !== n) add('factionColors / factionNames / colorNames differ in length');
  for (const c of [...cfg.factionColors, cfg.neutralColor]) if (!/^#[0-9a-f]{6}$/i.test(c)) add(`colour ${c}`);
  // themes: all themes carry the same keys (the renderer reads them without checks); rgb triples in 0-255
  const ref = new Set(); for (const t of Object.values(cfg.themes)) for (const k of Object.keys(t)) ref.add(k);
  const optional = new Set(['treeSnow']);
  for (const [id, t] of Object.entries(cfg.themes)) {
    for (const k of ref) if (!(k in t) && !optional.has(k)) add(`theme ${id}: missing ${k}`);
    for (const [k, v] of Object.entries(t)) {
      if (Array.isArray(v) && !(v.length === 3 && v.every((x) => okNum(x) && x >= 0 && x <= 255))) add(`theme ${id}.${k}: bad rgb ${v}`);
    }
  }
  // idle: climates used by stageSpec must be real themes
  for (let st = 1; st <= 120; st++) {
    const sp = idle.stageSpec(st);
    if (!cfg.themes[sp.climate ?? sp.theme]) add(`stageSpec(${st}): unknown climate ${sp.climate ?? sp.theme}`);
  }

  // upgrade tree
  const ids = new Set(); const byId = idle.upgradeById;
  const branchIds = new Set(idle.branches.map((b) => b.id)); branchIds.add('legacy'); branchIds.add('bridge');
  const slots = new Set();
  for (const u of idle.upgrades) {
    if (ids.has(u.id)) add(`upgrade ${u.id}: duplicate id`);
    ids.add(u.id);
    if (!branchIds.has(u.branch)) add(`upgrade ${u.id}: unknown branch ${u.branch}`);
    if (!(okNum(u.base) && u.base > 0)) add(`upgrade ${u.id}: base ${u.base}`);
    if (!(okNum(u.grow) && u.grow >= 1)) add(`upgrade ${u.id}: grow ${u.grow}`);
    if (u.max !== undefined && !(Number.isInteger(u.max) && u.max > 0)) add(`upgrade ${u.id}: max ${u.max}`);
    if (!u.icon || !u.name) add(`upgrade ${u.id}: icon / name`);
    if (u.branch === 'legacy') {
      if (u.cur !== 'mist') add(`upgrade ${u.id}: legacy needs cur mist`);
      if (slots.has(u.slot)) add(`upgrade ${u.id}: legacy slot ${u.slot} used twice`);
      slots.add(u.slot);
      if (u.needs) add(`upgrade ${u.id}: legacy has prerequisites`);
    } else if (u.cur === 'mist') add(`upgrade ${u.id}: mist currency outside legacy`);
    for (const [pid, lv] of u.needs || []) {
      if (!byId[pid]) add(`upgrade ${u.id}: needs unknown ${pid}`);
      else if (byId[pid].branch === 'legacy') add(`upgrade ${u.id}: needs legacy upgrade ${pid}`);
      else if (!(Number.isInteger(lv) && lv >= 1 && (byId[pid].max === undefined || lv <= byId[pid].max))) add(`upgrade ${u.id}: needs ${pid} level ${lv} out of range`);
    }
    // value(l) and text(v) at every reachable level (uncapped ones: first 12)
    const top = u.max ?? 12;
    for (let l = 0; l <= top; l++) {
      let v;
      try { v = u.value(l); } catch (e) { add(`upgrade ${u.id}: value(${l}) throws ${e.message}`); break; }
      if (!okNum(v)) { add(`upgrade ${u.id}: value(${l}) = ${v}`); continue; }
      let t; try { t = u.text(v, 1); } catch (e) { add(`upgrade ${u.id}: text(${l}) throws ${e.message}`); continue; }
      if (!okText(t)) add(`upgrade ${u.id}: text(${l}) = ${t}`);
    }
  }
  // cycles: depth-first over needs
  const state = {};
  const visit = (id, chain) => {
    if (state[id] === 2) return;
    if (state[id] === 1) { add(`upgrade cycle: ${[...chain, id].join(' -> ')}`); return; }
    state[id] = 1;
    for (const [pid] of byId[id]?.needs || []) if (byId[pid]) visit(pid, [...chain, id]);
    state[id] = 2;
  };
  for (const u of idle.upgrades) visit(u.id, []);
  // every non-legacy upgrade must be reachable from a root (no prerequisites) following needs backwards
  const reach = new Set(idle.upgrades.filter((u) => !u.needs).map((u) => u.id));
  for (let changed = true; changed;) {
    changed = false;
    for (const u of idle.upgrades) {
      if (reach.has(u.id)) continue;
      const hit = (u.needs || []).map(([p]) => reach.has(p));
      if (u.or ? hit.some(Boolean) : hit.every(Boolean)) { reach.add(u.id); changed = true; }
    }
  }
  for (const u of idle.upgrades) if (!reach.has(u.id)) add(`upgrade ${u.id}: can never be unlocked`);

  // generals
  const gids = new Set();
  for (const g of idle.generals) {
    if (gids.has(g.id)) add(`general ${g.id}: duplicate`);
    gids.add(g.id);
    if (!g.name || !g.role || !g.quote) add(`general ${g.id}: name / role / quote`);
    const o = {};
    for (const ord of g.orders) {
      if (!ord.key || !ord.label) add(`general ${g.id}: order without key / label`);
      if (ord.type === 'range') {
        if (!(ord.min < ord.max && ord.step > 0 && ord.def >= ord.min && ord.def <= ord.max && (ord.def - ord.min) % ord.step === 0)) add(`general ${g.id}.${ord.key}: range / default`);
      } else if (ord.type === 'pick') {
        if (!(Number.isInteger(ord.def) && ord.def >= 0 && ord.def < ord.opts.length)) add(`general ${g.id}.${ord.key}: default outside opts`);
      } else add(`general ${g.id}.${ord.key}: unknown type ${ord.type}`);
      o[ord.key] = ord.def;
    }
    for (let l = 1; l <= idle.council.maxLv; l++) {
      for (const [what, f] of [['text', () => g.text(l, o, 1, 1)], ['sum', () => g.sum(o)]]) {
        let t; try { t = f(); } catch (e) { add(`general ${g.id}: ${what}(${l}) throws ${e.message}`); continue; }
        if (!okText(t)) add(`general ${g.id}: ${what}(${l}) = ${t}`);
      }
    }
  }
  if (idle.generals.length !== Object.keys(idle.generalById).length) add('generalById size differs');
  const need = idle.council.mistCosts.length;
  if (need < idle.generals.length) add(`council.mistCosts has ${need} prices for ${idle.generals.length} generals`);
  if (idle.council.seatStage.length !== 4) add('council.seatStage must have 4 seats');
  if (idle.idleCfg.autoWait.length <= idle.council.maxLv) add('idleCfg.autoWait shorter than council.maxLv + 1');

  // expedition
  const pids = new Set();
  for (const p of exp.perks) {
    if (pids.has(p.id)) add(`perk ${p.id}: duplicate`);
    pids.add(p.id);
    if (!p.icon || !p.name || !okText(p.desc)) add(`perk ${p.id}: icon / name / desc`);
    const keys = Object.keys(p.mods || {});
    if (!keys.length) add(`perk ${p.id}: no mods`);
    for (const k of keys) if (!(okNum(p.mods[k]) && p.mods[k] > 0)) add(`perk ${p.id}.${k} = ${p.mods[k]}`);
  }
  const m = exp.combineMods(exp.perks.map((p) => p.mods));
  for (const [k, v] of Object.entries(m)) if (!okNum(v)) add(`combineMods ${k} = ${v}`);
  for (const [i, s] of exp.stages.entries()) {
    if (!s.name || !(s.cells > 0) || !(s.bots >= 1) || !(s.detail > 0)) add(`expedition stage ${i}: name / cells / bots / detail`);
    if (!(s.neutral[0] >= 0 && s.neutral[0] <= s.neutral[1] && s.neutral[1] < 1)) add(`expedition stage ${i}: neutral range ${s.neutral}`);
    if (s.bots + 1 > cfg.factionColors.length) add(`expedition stage ${i}: more sides than faction colours`);
  }
  const sc = exp.stageScore(0, { won: true, stars: 3, secs: 100, killed: 50 });
  if (!okNum(sc.total) || sc.total <= 0) add(`stageScore = ${JSON.stringify(sc)}`);

  // retired ids must not be live in the tree (old saves refund them)
  for (const id of ['auto', 'autoneutral', 'signals', 'reinforce', 'autobuild', 'sharpeye', 'archers', 'patrols', 'blitz', 'horn', 'deephorn', 'drift', 'headstart'])
    if (byId[id]) add(`retired upgrade ${id} is back in the tree`);
  return { bad, upgrades: idle.upgrades.length, generals: idle.generals.length, perks: exp.perks.length };
}
"""

errors = []
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        res = page.evaluate(JS)
        browser.close()
finally:
    server.terminate()

print(f"checked {res['upgrades']} upgrades, {res['generals']} generals, {res['perks']} perks")
for b in res["bad"]:
    print("FAIL " + b)
for e in errors:
    print("FAIL page error: " + e)
ok = not res["bad"] and not errors
print("PASS config sanity" if ok else f"FAIL {len(res['bad']) + len(errors)} problems")
sys.exit(0 if ok else 1)
