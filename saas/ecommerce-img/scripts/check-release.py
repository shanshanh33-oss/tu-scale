#!/usr/bin/env python3
"""部署后检查：逐页 HTML 及其引用的 JS/CSS/chunk 必须 200 且 MIME 正确。
用法: python3 scripts/check-release.py [base_url]   默认 https://www.tu-scale.cn
任一失败退出码 1。不要只看首页 200 或健康接口就宣布发布成功。"""
import re
import sys
import urllib.request
import urllib.error

BASE = (sys.argv[1] if len(sys.argv) > 1 else 'https://www.tu-scale.cn').rstrip('/')
ROUTES = ['/', '/image-compress', '/product-image', '/pdf-tools', '/contact', '/member', '/login', '/privacy']
MIME = {'.js': ('javascript', 'ecmascript'), '.mjs': ('javascript', 'ecmascript'), '.css': ('text/css',), '.wasm': ('application/wasm',)}

def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'tu-scale-release-check'})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, resp.headers.get_content_type(), resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get_content_type() if e.headers else '', e.read() if e.fp else b''
    except Exception as e:  # 网络错误也算失败
        return 0, '', str(e).encode()

failures = []
assets = set()
for route in ROUTES:
    status, ctype, body = fetch(BASE + route)
    ok = status == 200 and ctype == 'text/html'
    print(f"{'OK ' if ok else 'FAIL'} {route} -> {status} {ctype}")
    if not ok:
        failures.append(route)
        continue
    html = body.decode('utf-8', 'replace')
    for ref in re.findall(r'(?:src|href)="(/assets/[^"]+|/site-footer\.css)"', html):
        assets.add(ref)
    # 动态 chunk 在入口 JS 里引用，稍后从 JS 内容提取

queue = sorted(assets)
checked = set()
while queue:
    ref = queue.pop(0)
    if ref in checked:
        continue
    checked.add(ref)
    status, ctype, body = fetch(BASE + ref)
    ext = '.' + ref.rsplit('.', 1)[-1].split('?')[0]
    expected = MIME.get(ext, ())
    ok = status == 200 and (not expected or any(m in ctype for m in expected)) and ctype != 'text/html'
    print(f"{'OK ' if ok else 'FAIL'} {ref} -> {status} {ctype} ({len(body)} bytes)")
    if not ok:
        failures.append(ref)
        continue
    if ext in ('.js', '.mjs'):
        for chunk in re.findall(r'["\'](?:\./|/?assets/)([A-Za-z0-9_.-]+-[A-Za-z0-9_-]{6,}\.(?:js|mjs|css|wasm))["\']', body.decode('utf-8', 'replace')):
            path = '/assets/' + chunk
            if path not in checked and path not in queue:
                queue.append(path)

# 未知路径应 404，不能跳首页假 200
status, _, _ = fetch(BASE + '/tu-scale-release-check-not-found')
print(f"{'OK ' if status == 404 else 'FAIL'} unknown path -> {status} (expect 404)")
if status != 404:
    failures.append('unknown-path')

if failures:
    print(f"\n发布检查失败 {len(failures)} 项: {', '.join(failures)}")
    sys.exit(1)
print(f"\n发布检查通过：{len(ROUTES)} 个页面、{len(checked)} 个资源全部 200 且 MIME 正确。")
