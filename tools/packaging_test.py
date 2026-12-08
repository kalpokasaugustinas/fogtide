# packaging test: every file the game loads at runtime must be (1) committed, (2) in the desktop build's
# file set (build_desktop.py rules: git ls-files minus tools/, desktop/, sw.js, ...), (3) covered by the
# offline cache (sw.js caches what the page reports: its own resource entries + map worker + sfx).
# also: every sound file named in audio.js exists. nothing is built.
# usage: python tools/packaging_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
import re
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
src = (root / "tools" / "build_desktop.py").read_text(encoding="utf-8")
# read the build's skip rules from its source (no import: it would run nothing, but keep it dependency-free)
skip_dirs = tuple(eval(re.search(r"skip_dirs = (\(.*?\))", src).group(1)))
skip_files = eval(re.search(r"skip_files = (\{.*?\})", src).group(1))
tracked = set(subprocess.run(["git", "ls-files"], cwd=root, capture_output=True, text=True, check=True).stdout.split())
desktop = {f for f in tracked if not f.startswith(skip_dirs) and f not in skip_files}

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


def rel(url):
    p = urlparse(url)
    return p.path.lstrip("/") if p.netloc == f"localhost:{port}" else None


try:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-angle=d3d11"] if sys.platform == "win32" else [])
        page = browser.new_page()
        requested = set()
        page.context.on("request", lambda r: requested.add(rel(r.url)))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        # touch the lazy parts: skirmish battle, idle battle, expedition, campaign map
        for js in ("__fl.startSkirmish()", "__fl.skipCountdown()"):
            page.evaluate(js)
        page.wait_for_timeout(1500)
        page.reload()
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        page.evaluate("__fl.startIdle()")
        page.wait_for_timeout(2500)
        audio = page.evaluate("__fl.audioFiles()")
        # what initOffline would hand to the service worker (resource entries; worker + sfx are added by it)
        entries = page.evaluate("performance.getEntriesByType('resource').map(e => e.name)")
        browser.close()

    cached = {rel(u) for u in entries} | {rel(u) for u in audio["sfx"]}
    cached.add("js/mapworker.js")
    requested.discard(None)
    clean = {r.split("?")[0] for r in requested if r}
    clean.discard("")
    loaded = {c for c in clean if not c.endswith("/")}
    check("page loaded files", len(loaded) > 20, f"{len(loaded)} files")
    check("all loaded files are committed", not (loaded - tracked), sorted(loaded - tracked))
    runtime = {f for f in loaded if f != "favicon.ico"}
    check("all loaded files are in the desktop build", not (runtime - desktop), sorted(runtime - desktop))
    # offline cache: everything but music (streamed, network only) must be covered
    entries_clean = {c.split("?")[0] for c in cached if c}
    gap = {f for f in loaded if f not in entries_clean and "/music/" not in f and f != "index.html"}   # the page itself: cached by the worker install
    check("all loaded files are covered by the offline cache list", not gap, sorted(gap))
    # sound files named in audio.js exist and ship
    rels = [rel(u) for u in audio["sfx"] + audio["music"]]
    check("sound files exist and ship in the desktop build", all(r in desktop for r in rels), [r for r in rels if r not in desktop])
    # every committed js module the game imports statically is shipped (no stray tools/ imports)
    bad = [f for f in desktop if f.startswith("js/") and f.endswith(".js")
           and re.search(r"(import|from|fetch)\s*\(?\s*['\"][^'\"]*tools/", (root / f).read_text(encoding="utf-8"))]
    check("no js module reaches into tools/", not bad, bad)
    # the desktop entry files exist
    check("desktop entry files exist", all((root / "desktop" / f).exists() for f in ("main.js", "preload.js", "package.json")))
finally:
    server.terminate()

print("\nFAILED: " + ", ".join(fails) if fails else "\nall packaging checks passed")
sys.exit(1 if fails else 0)
