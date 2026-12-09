# right click send test: right click on a neighbour of the selected tile sends troops there and
# keeps the tile selected (it used to start a tap gesture whose pointerup deselected it).
# a right click on another own tile selects it. usage: python tools/right_click_test.py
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
fails = []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({info})" if info else ""))
    if not ok:
        fails.append(name)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        page.evaluate("__fl.startSkirmish()")
        page.wait_for_timeout(2500)
        page.evaluate("__fl.skipCountdown()")
        page.wait_for_timeout(500)
        info = page.evaluate("""() => { const b = __fl.battle, v = __fl.view, me = b.segs.find(s => s.owner === 0);
          const r = v.canvas.getBoundingClientRect(), pt = (s) => [r.left + v.sx(s.x), r.top + v.sy(s.y)];
          return { me: me.id, nb: me.adj[0], a: pt(me), c: pt(b.segs[me.adj[0]]) }; }""")
        page.mouse.click(*info["a"])
        page.wait_for_timeout(200)
        check("left click selects your tile", page.evaluate("__fl.selected") == info["me"])
        armies = page.evaluate("__fl.battle.armies.length")
        page.mouse.click(*info["c"], button="right")
        page.wait_for_timeout(300)
        check("right click on a neighbour sends troops", page.evaluate("__fl.battle.armies.length") == armies + 1)
        check("the tile stays selected after the send", page.evaluate("__fl.selected") == info["me"], page.evaluate("__fl.selected"))
        check("no page errors", not errors, errors)
        browser.close()
finally:
    server.kill()
sys.exit(1 if fails else 0)
