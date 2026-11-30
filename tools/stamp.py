#!/usr/bin/env python3
"""发版前跑一次：给前端模块引用加 ?v=<APP_VERSION>。

浏览器（尤其 Edge）会按完整 URL 缓存 ES module，普通刷新甚至 Ctrl+F5
有时也不会重新下载。URL 里带版本号后，每个版本的地址都是新的，
不可能命中旧缓存。

用法：
    python tools/stamp.py
"""
import re
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"

m = re.search(r"APP_VERSION\s*=\s*'([^']+)'", (STATIC / "common.js").read_text(encoding="utf-8"))
if not m:
    raise SystemExit("static/common.js 里找不到 APP_VERSION")
VER = m.group(1)

changed = []

imp = re.compile(r"(from\s+')(\./[^'?]+\.js)(?:\?v=[^']*)?(')")
for p in sorted(STATIC.glob("*.js")):
    s = p.read_text(encoding="utf-8")
    t = imp.sub(lambda x: f"{x.group(1)}{x.group(2)}?v={VER}{x.group(3)}", s)
    if t != s:
        p.write_text(t, encoding="utf-8")
        changed.append(p.name)

html = STATIC / "index.html"
s = html.read_text(encoding="utf-8")
t = re.sub(r'(href|src)="(/static/[^"?]+\.(?:css|js))(?:\?v=[^"]*)?"',
           lambda x: f'{x.group(1)}="{x.group(2)}?v={VER}"', s)
t = re.sub(r"import\('(/static/[^'?]+\.js)(?:\?v=[^']*)?'\)",
           lambda x: f"import('{x.group(1)}?v={VER}')", t)
if t != s:
    html.write_text(t, encoding="utf-8")
    changed.append("index.html")

print(f"stamp {VER}: {', '.join(changed) if changed else 'already up to date'}")
