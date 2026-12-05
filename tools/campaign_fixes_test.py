# campaign fixes test (tasks #133-#138):
#   - a won year closes an open upgrade pane, and it can't reopen over the year-won band (#133)
#   - volley shows a warning while the marksman isn't seated (#134)
#   - a war council slider released on its starting value doesn't freeze the panel (#135)
#   - the campaign-lost card shows foglet counts at the year's display scale (#138)
# usage: python tools/campaign_fixes_test.py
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
fails, errors = [], []
sys.stdout.reconfigure(encoding="utf-8")   # card text has emoji


def check(name, ok, info=""):
    # print one result line and remember failures
    print(("PASS " if ok else "FAIL ") + name + (f" ({info})" if info else ""))
    if not ok:
        fails.append(name)


def start(page):
    # open the game and go straight into a campaign battle
    page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
    page.wait_for_function("() => !!window.__fl", timeout=20000)
    page.evaluate("localStorage.clear()")
    page.reload()
    page.wait_for_function("() => !!window.__fl", timeout=20000)
    page.evaluate("__fl.startIdle(false)")
    page.wait_for_function("() => __fl.battle && !__fl.cmap", timeout=20000)
    page.evaluate("__fl.skipCountdown()")
    page.wait_for_timeout(800)


hidden = "document.getElementById('idle-shop').classList.contains('hidden')"

try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1920, "height": 1080})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        start(page)

        # #134: volley card warns while no marksman is seated
        page.keyboard.press("u")
        page.wait_for_timeout(700)
        page.evaluate("document.querySelector('.node[data-id=\"volley\"]').click()")
        page.wait_for_timeout(100)
        check("volley warns without a marksman", page.evaluate("!!document.querySelector('#shop-detail .warn')"))

        # #135: drag a council slider back to where it started (no 'change' event), then the
        # roster must still respond
        page.keyboard.press("c")
        page.wait_for_timeout(500)
        page.evaluate("__fl.idle.gens.warlord = 1; __fl.idle.seats[0] = 'warlord'")
        page.evaluate("document.querySelector('#council .rg[data-gen=\"warlord\"]').click()")
        page.wait_for_timeout(100)
        rng = page.query_selector("#council input[data-ord]")
        check("warlord has a slider", rng is not None)
        if rng:
            page.evaluate("""() => { const r = document.querySelector('#council input[data-ord]');
                r.value = +r.value + +r.step; r.dispatchEvent(new Event('input'));
                r.value = +r.value - +r.step; r.dispatchEvent(new Event('input')); }""")
            page.dispatch_event("#council", "pointerup")
            page.wait_for_timeout(100)
            page.evaluate("document.querySelector('#council .rg[data-gen=\"marksman\"]').click()")
            page.wait_for_timeout(100)
            title = page.evaluate("document.querySelector('#council .gen-card h4 span').textContent")
            check("roster still responds after a no-change slider drag", title == "Marksman", f"card shows {title}")

        # #133: win the year with the pane open -> it closes and stays closed during the band
        page.keyboard.press("u")
        page.wait_for_timeout(700)
        check("pane open before the win", not page.evaluate(hidden))
        page.evaluate("__fl.testWin()")
        page.wait_for_timeout(900)
        check("won year closes the pane", page.evaluate(hidden))
        check("year band shows", page.evaluate("!!document.querySelector('.year-band')"))
        page.keyboard.press("u")
        page.wait_for_timeout(300)
        check("pane can't reopen over the year band", page.evaluate(hidden))

        # #138: lose a battle in year 23: foglets lost = sim deaths x 1.45^22
        start(page)
        page.evaluate("""() => { const i = __fl.idle; i.stage = 23; i.save(); }""")
        page.evaluate("__fl.startIdle(false)")
        page.wait_for_function("() => __fl.battle && !__fl.cmap", timeout=20000)
        page.evaluate("__fl.skipCountdown()")
        page.wait_for_timeout(500)
        page.evaluate("""() => { const b = __fl.battle; b.stats.deaths = 6150; b.stats.killed = 5252;
            for (const s of b.segs) if (s.owner === 0) s.owner = 1; b.version++; b.step(0.05); }""")
        page.wait_for_timeout(500)
        page.evaluate("__fl.skipFlood()")
        page.wait_for_function("() => !document.getElementById('end').classList.contains('hidden')", timeout=15000)
        page.wait_for_timeout(1500)
        txt = page.inner_text("#end-stats")
        check("loss card names the year's battle", "YEAR 23 BATTLE" in txt.upper(), txt[:80])
        check("foglets lost shown at display scale", "21.8M" in txt, txt.replace("\n", " ")[-200:])
        page.screenshot(path=str(Path(sys.argv[1]) / "loss_card.png") if len(sys.argv) > 1 else "loss_card.png")

        check("no page errors", not errors, "; ".join(errors[:3]))
        browser.close()
finally:
    server.terminate()

print("ALL PASS" if not fails else f"{len(fails)} FAILED")
sys.exit(1 if fails else 0)
