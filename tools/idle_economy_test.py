# idle economy ui test (headless): land depletion, faith fade (dry Fogbound land), boss + obelisk Mist,
# Mist upgrades, the menu after a run (no fog horn: nothing is earned offline; old horn levels refunded).
# usage: python tools/idle_economy_test.py [screenshot_dir]
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8")
root = Path(__file__).resolve().parent.parent
out = Path(sys.argv[1] if len(sys.argv) > 1 else root / "tools" / "shots")
out.mkdir(parents=True, exist_ok=True)

with socket.socket() as s:
    s.bind(("localhost", 0))
    port = s.getsockname()[1]
server = subprocess.Popen([sys.executable, "-m", "http.server", str(port)], cwd=root,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
errors, fails = [], []


def check(ok, what):
    # collect failures instead of stopping at the first one
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        fails.append(what)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        page.add_init_script("localStorage.setItem('frontlines.tutorial', '1'); localStorage.setItem('fogtide.campaignTutorial', '1')")
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text else None)  # offline analytics is fine
        page.goto(f"http://localhost:{port}/index.html?test")
        page.evaluate("localStorage.removeItem('frontlines.idle')")
        page.reload()
        page.wait_for_timeout(1500)
        check(not page.is_visible("#idle-hub"), "hub hidden before idle was ever played")
        page.click("#btn-idle")
        page.wait_for_timeout(2500)
        page.click("#cm-go")   # the campaign screen comes first; its button starts the year
        page.wait_for_timeout(500)
        page.evaluate("__fl.skipCountdown()")

        # land depletion: a tile that already raised (limit - 1) grows by 1 at most, then stops
        r = page.evaluate("""(() => { const b = __fl.battle, s = b.segs[b.factions[0].capitalSeg];
          s.troops = 0; s.raised = b.landLimit(s) - 1; const t0 = s.troops;
          for (let i = 0; i < 50; i++) b.step(0.1);
          return { grew: s.troops - t0, share: b.landShare(s), limit: b.landLimit(s), cap: s.cap }; })()""")
        check(r["grew"] <= 1.0001 and r["share"] == 0 and abs(r["limit"] - 5 * r["cap"]) < 1e-6, f"land runs dry at 5x cap ({r})")
        page.wait_for_timeout(400)
        page.screenshot(path=str(out / "eco-land.png"))

        # faith fade (replaced the old quiet rule): a Fogbound tile whose land ran dry loses 1% of its
        # foglets per game second; one with land left keeps them
        r = page.evaluate("""(() => { const b = __fl.battle; for (const f of b.factions) if (f.ai) f.think = 1e9, f.timer = 1e9;
          const [dry, fresh] = b.segs.filter((s) => s.owner > 0);
          dry.troops = 1000; dry.raised = b.landLimit(dry);
          if (fresh) { fresh.troops = fresh.cap; fresh.raised = 0; }
          for (let i = 0; i < 10; i++) { b.armies = []; b.step(0.1); }
          return { dry: dry.troops, fresh: fresh ? fresh.troops / fresh.cap : 1, quietEnd: b.quietEnd }; })()""")
        check(abs(r["dry"] - 1000 * (1 - 0.01 * 0.1) ** 10) < 1 and r["fresh"] >= 1 - 1e-9 and r["quietEnd"] == 0, f"dry Fogbound land fades 1%/s, fresh land does not, no quiet rule ({r})")

        # boss: jump to stage 10, win -> Mist: 1 for the boss + 3 per Fogbound chief's obelisk (2 rivals) on the first clear
        page.evaluate("(() => { __fl.idle.stage = 10; })()")
        page.evaluate("__fl.startIdle(false)")
        page.wait_for_timeout(2500)
        page.evaluate("__fl.skipCountdown()")
        badge = page.text_content("#stage")
        bots = page.evaluate("__fl.battle.factions.length - 1")
        page.click("#test-win")
        page.wait_for_timeout(600)
        r = page.evaluate("({ mist: __fl.idle.mist, stage: __fl.idle.stage, band: document.querySelector('.year-band')?.textContent ?? '', puffs: document.querySelectorAll('.fog-puff').length })")
        check(badge.startswith("Boss") and bots == 2 and r["mist"] == 1 + 3 * bots and r["stage"] == 11 and "Mist" in r["band"] and "Boss defeated" in r["band"], f"boss year 10 pays 1 Mist + 3 per obelisk ({badge} {r})")
        check(r["puffs"] > 0, f"fog puffs fly into the upgrade button ({r['puffs']})")
        page.screenshot(path=str(out / "eco-boss.png"))
        page.wait_for_function("!__fl.zooming && __fl.battle.state === 'running' && !document.querySelector('.year-band')", timeout=30000)   # Mist pour + zoom-out done

        # Mist upgrade: open the requirements of mist blades, buy it with Mist, attack x1.1 more
        r = page.evaluate("""(() => { const id = __fl.idle; Object.assign(id.levels, { atk: 6, march: 2, conscription: 1, def: 2, walls: 1, archers: 2, plunder: 1 });
          id.mist = 5; id.mistTotal = 5; const before = id.mods().atk; const ok = id.buy('mistblades');
          return { ok, ratio: id.mods().atk / before, mist: id.mist }; })()""")
        check(r["ok"] and abs(r["ratio"] - 1.1) < 1e-9 and r["mist"] == 4, f"mist blades costs 1 Mist, attack x1.1 ({r})")
        page.click("#idle-shop-btn", force=True)
        page.wait_for_timeout(400)
        page.click(".shop-tabs button[data-tab='lg']")   # Mist nodes live in the Legacy tab
        page.wait_for_timeout(300)
        page.click(".node[data-id='mistveil']")
        page.screenshot(path=str(out / "eco-tree-mist.png"))
        check(page.is_visible(".node.mist") and "Mist" in page.text_content("#shop-fogs"), "mist nodes and Mist balance shown in the tree")
        page.keyboard.press("Escape")   # close the shop (Esc = its Close button)
        page.wait_for_timeout(500)

        # fog horn removed (no offline Fog): back on the menu there is no horn, and the Wisp / Mist
        # hub stays hidden (the counters live in the campaign now)
        page.click("#battle-quit")
        page.wait_for_timeout(300)
        if page.is_visible("#leave-go"):
            page.click("#leave-go")
        page.wait_for_timeout(1200)
        check(page.is_visible("#btn-idle") and not page.is_visible("#idle-hub") and page.query_selector("#hub-horn") is None, "menu: no fog horn, no Wisp / Mist hub")
        # an old save that owned horn 2 + deep horn 1 gets their Fog back (600 + 1500 + 7500) and loses the levels
        r = page.evaluate("""(() => { const I = __fl.idle.constructor, a = new I({ fogs: 100, levels: { fog: 2, wells: 1, horn: 2, deephorn: 1 }, hornAt: 1, hornStored: 5 });
          return { fogs: a.fogs, horn: a.lvl('horn'), deep: a.lvl('deephorn') }; })()""")
        check(r["fogs"] == 100 + 600 + 1500 + 7500 and r["horn"] == 0 and r["deep"] == 0, f"old horn levels refunded ({r})")
        page.screenshot(path=str(out / "eco-menu-after.png"))
        check(page.query_selector("#hub-shop") is None, "no upgrade button on the menu (Fog is spent during a run)")
        page.close()
        # phone landscape menu layout with the hub
        ph = browser.new_page(viewport={"width": 844, "height": 390})
        ph.add_init_script("localStorage.setItem('frontlines.tutorial', '1'); localStorage.setItem('frontlines.idle', JSON.stringify({ fogs: 12345, total: 99999, mist: 3, mistTotal: 3, runs: 2, best: 12, levels: { horn: 2, wells: 1, fog: 2 } }))")
        ph.on("pageerror", lambda e: errors.append(str(e)))
        ph.goto(f"http://localhost:{port}/index.html")
        ph.wait_for_timeout(4000)   # past the loading screen
        ph.screenshot(path=str(out / "eco-phone-menu.png"))
        ph.close()
        browser.close()
finally:
    server.terminate()

print("errors:", errors or "none")
print("FAILED:" if fails or errors else "all passed", fails or "")
sys.exit(1 if fails or errors else 0)
