# perf test: cpu cost of the game's frame callback (sim step + draw) in headless chromium, for a fixed-seed
# big battle (5 bots, x3 speed) and an idle campaign battle. the numbers are per machine, so the baseline
# (tools/perf_baseline.json) is local: --update writes it, a normal run fails if avg or p95 is >25% slower.
# not part of run_tests.py (a baseline from one machine means nothing on another, e.g. CI).
# usage: python tools/perf_test.py [--update] [--frames N]
import json
import socket
import statistics
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
base_file = root / "tools" / "perf_baseline.json"
update = "--update" in sys.argv
frames = int(sys.argv[sys.argv.index("--frames") + 1]) if "--frames" in sys.argv else 600
warm = 60
limit = 1.25

# time every call of the game's `frame` callback (what runs per animation frame); runs before the page scripts
hook = """
window.__ft = [];
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) => raf(cb.name === 'frame' ? (t) => { const a = performance.now(); cb(t); window.__ft.push(performance.now() - a); } : cb);
"""
pers = "{ build: 0, risk: 2, actions: 0, grudge: 0 }"
scenarios = {
    "big_battle": "__fl.startBattle({ seed: 31337, cells: 40, shape: 'blob', theme: 'summer', neutral: [0.15, 0.3], factions: ["
                  + ",".join("{ ai: true, color: %d, think: 3, personality: %s }" % (c, pers) for c in range(5))
                  + "] }, 'skirmish'); __fl.skipCountdown(); __fl.setSpeed(3)",
    "idle": "__fl.startIdle(false); __fl.skipCountdown()",
}

with socket.socket() as s:
    s.bind(("localhost", 0))
    port = s.getsockname()[1]
server = subprocess.Popen([sys.executable, "-m", "http.server", str(port)], cwd=root,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)


def p95(v):
    v = sorted(v)
    return v[min(len(v) - 1, int(len(v) * 0.95))]


results = {}
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-angle=d3d11"] if sys.platform == "win32" else [])
        for name, js in scenarios.items():
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            page.add_init_script(hook)
            page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
            page.wait_for_function("() => !!window.__fl", timeout=20000)
            page.evaluate(js)
            page.wait_for_timeout(1500)
            page.evaluate("window.__ft.length = 0")
            page.wait_for_function(f"() => window.__ft.length >= {frames + warm}", timeout=120000)
            ft = page.evaluate("window.__ft")[warm:warm + frames]
            results[name] = {"avg_ms": round(statistics.fmean(ft), 3), "p95_ms": round(p95(ft), 3)}
            page.close()
        browser.close()
finally:
    server.terminate()

for name, r in results.items():
    print(f"{name}: avg {r['avg_ms']} ms, p95 {r['p95_ms']} ms")
if update or not base_file.exists():
    base_file.write_text(json.dumps(results, indent=2) + "\n")
    print("baseline written to", base_file.name)
    sys.exit(0)
base = json.loads(base_file.read_text())
bad = []
for name, r in results.items():
    for k in ("avg_ms", "p95_ms"):
        ratio = r[k] / base[name][k]
        print(f"  {name} {k}: {ratio:.2f}x baseline")
        if ratio > limit:
            bad.append(f"{name} {k} {ratio:.2f}x")
if bad:
    print("FAIL slower than baseline by >25%:", ", ".join(bad))
    sys.exit(1)
print("PASS")
