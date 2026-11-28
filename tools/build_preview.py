"""Bundle the real app (docs/) + the in-browser mock backend into one
self-contained HTML file for the clickable preview.

The preview runs the exact same app.js and styles.css as the live site,
so UI tweaks made for the preview carry straight over.

Usage: python3 tools/build_preview.py  ->  build/preview.html
"""
import base64, pathlib, re

ROOT = pathlib.Path(__file__).resolve().parent.parent
docs = ROOT / "docs"

css = (docs / "styles.css").read_text()
icon = base64.b64encode((docs / "icons/icon-192.png").read_bytes()).decode()
css = css.replace("url('icons/icon-192.png')", f"url('data:image/png;base64,{icon}')")

app = (docs / "app.js").read_text()
config = (docs / "config.js").read_text()
config_obj = re.search(r"export const CONFIG = (\{.*?\});", config, re.S).group(1)
app, n = re.subn(r"^import \{ CONFIG \} from './config\.js';", f"const CONFIG = {config_obj};", app, flags=re.M)
assert n == 1, "config import not found"

app = app.replace("'icons/icon-192.png'", f"'data:image/png;base64,{icon}'")
mock = (ROOT / "tests/mock-backend.js").read_text()

bar_css = """
#preview-bar {
  position: sticky; top: 0; z-index: 40; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: calc(env(safe-area-inset-top) + 8px) 12px 8px; background: #3A2630; color: #FFF6EC; font-size: 13px; font-family: var(--sans);
}
#preview-bar .pv-label { font-weight: 700; letter-spacing: .02em; opacity: .7; margin-right: 4px; }
#preview-bar .pv-who { display: flex; align-items: center; gap: 6px; margin: 0; color: #fff; font-weight: 500; font-size: .85rem; }
#preview-bar select, #preview-bar button {
  width: auto; display: inline-block; margin: 0; font: inherit; font-size: .85rem; padding: 6px 10px; min-height: 34px;
  border-radius: 8px; border: 1px solid rgba(255,255,255,.25); background: rgba(255,255,255,.1); color: #fff; cursor: pointer;
}
#preview-bar select option { color: #2E1A1F; }
#preview-bar ~ #app .topbar { padding-top: 12px; }
#preview-bar ~ #app .center-card { padding-top: 40px; }
"""

html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Wrapped preview</title>
<meta name="theme-color" content="#9B2D42">
<meta name="color-scheme" content="light dark">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600;9..40,700&display=swap">
<style>
{css}
{bar_css}
</style>
</head>
<body>
<div id="preview-bar"></div>
<div id="app"><div class="splash">Loading…</div></div>
<div id="toast" role="status" aria-live="polite"></div>
<script>
{mock}
</script>
<script type="module">
{app}
</script>
</body>
</html>
"""
out = ROOT / "build/preview.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html)
print(f"wrote {out} ({len(html)//1024} KB)")
