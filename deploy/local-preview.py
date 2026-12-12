#!/usr/bin/env python3
"""本地预览：提供 dist/ 静态网站，并把 /api 与 /media 请求转发给本机的 hub-api.py（行为与线上 Caddy 一致）。

用法（项目根目录）：
    npm run build
    HUB_ADMIN_PASS=随便一个测试口令 python deploy/hub-api/hub-api.py   # 终端 1
    python deploy/local-preview.py                                     # 终端 2，打开 http://localhost:4321
"""
import http.server
import os
import urllib.error
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "dist")
API = os.environ.get("HUB_API_URL", "http://127.0.0.1:8084")
PORT = int(os.environ.get("PREVIEW_PORT", "4321"))
HOP = {"connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authenticate", "proxy-authorization", "te", "trailer"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def _proxy(self) -> bool:
        if not (self.path.startswith("/api/") or self.path.startswith("/media/")):
            return False
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP | {"host"}}
        req = urllib.request.Request(API + self.path, data=body, headers=headers, method=self.command)
        try:
            resp = urllib.request.urlopen(req, timeout=300)
        except urllib.error.HTTPError as e:
            resp = e
        except OSError:
            self.send_error(502, "hub-api.py is not running")
            return True
        data = resp.read()
        self.send_response(resp.status if hasattr(resp, "status") else resp.code)
        for k, v in resp.headers.items():
            if k.lower() not in HOP | {"content-length"}:
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        return True

    def do_GET(self):
        if self.path.startswith("/api/cache-reset"):
            self.send_response(204)
            self.end_headers()
            return
        if not self._proxy():
            super().do_GET()

    def do_POST(self):
        if not self._proxy():
            self.send_error(404)


if __name__ == "__main__":
    print(f"预览地址 http://localhost:{PORT}  （接口转发到 {API}）")
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
