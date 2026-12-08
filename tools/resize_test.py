# map view resize test (js/render.js keepSize): a 1 px window change (the fullscreen exe shrinks 1 px
# when it loses focus and grows back on focus) keeps the menu map's built layers, a real resize
# rebuilds them.
# usage: python tools/resize_test.py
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
time.sleep(1.2)
fails, errors = [], []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({info})" if info else ""))
    if not ok:
        fails.append(name)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1920, "height": 1080})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text and errors.append(m.text))  # offline analytics is fine
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => window.__fl?.menuView?.under", timeout=20000)
        # tag the current base layer, so we can tell whether it was rebuilt
        size0 = page.evaluate("() => { const v = __fl.menuView; v.under.__tag = 1; return v.size; }")

        page.set_viewport_size({"width": 1920, "height": 1079})   # focus lost: 1 px shorter
        page.wait_for_timeout(400)
        kept = page.evaluate("() => [__fl.menuView.under?.__tag === 1, __fl.menuView.size]")
        check("1 px resize keeps the layers", kept[0] and kept[1] == size0, f"size {size0} -> {kept[1]}")

        page.set_viewport_size({"width": 1920, "height": 1080})   # focus back
        page.wait_for_timeout(400)
        kept = page.evaluate("() => __fl.menuView.under?.__tag === 1")
        check("1 px back keeps the layers", kept)

        page.set_viewport_size({"width": 1280, "height": 720})    # real resize
        page.wait_for_timeout(600)
        r = page.evaluate("() => [__fl.menuView.under?.__tag === 1, __fl.menuView.size]")
        check("real resize rebuilds at the new size", not r[0] and r[1] < size0 * 0.8, f"size {size0} -> {r[1]}")
        check("no page errors", not errors, "; ".join(errors[:3]))
        browser.close()
finally:
    server.terminate()

print("ALL PASS" if not fails else f"{len(fails)} FAILED")
sys.exit(1 if fails else 0)
