"""Local UI for a single person's ballots. No directory serving or external requests."""

from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
import preferences as pf


def create(port):
    seed = pf.init()
    secret = secrets.token_urlsafe(32)
    items = pf.catalog()
    allowed = {
        "/": (pf.ASSETS / "index.html", "text/html; charset=utf-8"),
        "/app.css": (pf.ASSETS / "app.css", "text/css; charset=utf-8"),
        "/mark.svg": (pf.ASSETS / "mark.svg", "image/svg+xml"),
        "/app.js": (pf.ASSETS / "app.js", "text/javascript; charset=utf-8"),
    }
    for p in items:
        for o in p["options"]:
            src = pf.ASSETS / "figures" / (o["image"] + ".png")
            if hashlib.sha256(src.read_bytes()).hexdigest() != o["image"]:
                raise ValueError("Unexpected preview data")
            allowed["/figures/" + src.name] = (src, "image/png")

    def state():
        active = pf.current(items)

        # Stable private ordering, unrelated to version or any past model's decision.
        def sort_order(p):
            def key(o):
                return hashlib.sha256((seed + p["id"] + o["image"]).encode()).digest()

            return sorted(p["options"], key=key)

        cards = [
            dict(
                {
                    k: p[k]
                    for k in [
                        "id",
                        "revision",
                        "version",
                        "width",
                        "source",
                        "url",
                        "title",
                        "question",
                        "choice",
                        "apply",
                        "task",
                        "updated",
                    ]
                },
                axis=pf.AXES[p["axis"]],
                layout=p["axis"] == "layout",
                options=[
                    {"image": o["image"], "label": o["label"] if p["choice"] else None}
                    for o in sort_order(p)
                ],
            )
            for p in active
        ]
        return dict(token=secret, cards=cards, profile=pf.profile(active))

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(
            self, code, data, typ="application/json; charset=utf-8", download=False
        ):
            if not isinstance(data, bytes):
                data = json.dumps(data, ensure_ascii=False, indent=2).encode("utf8")
            self.send_response(code)
            self.send_header("Content-Type", typ)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'",
            )
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Cache-Control",
                "private, max-age=86400, immutable"
                if typ == "image/png"
                else "no-store",
            )
            if download:
                self.send_header(
                    "Content-Disposition",
                    'attachment; filename="research-figures-preferences.json"',
                )
            self.end_headers()
            try:
                self.wfile.write(data)
            except (ConnectionResetError, BrokenPipeError):
                pass

        def local(self):
            host = self.headers.get("Host", "")
            if host != f"127.0.0.1:{self.server.server_port}":
                return False
            if self.command == "GET" and self.path == "/":
                return True
            return (
                self.headers.get("Sec-Fetch-Site", "none")
                not in ("cross-site", "same-site")
                and self.headers.get("Origin", f"http://{host}") == f"http://{host}"
            )

        def do_GET(self):
            if not self.local():
                return self.send(403, {"error": "仅允许本机访问"})
            path = urlsplit(self.path).path
            try:
                if path in allowed:
                    f, typ = allowed[path]
                    return self.send(200, f.read_bytes(), typ)
                if path == "/api/state":
                    return self.send(200, state())
                if path == "/api/export":
                    records = pf.rows()
                    active = pf.current(items, records)
                    return self.send(
                        200,
                        {
                            "schema": "research-figures/preferences-v1",
                            "profile": pf.profile(active),
                            "choices": [p for p in active if p["choice"]],
                            "archived": [
                                r
                                for r in records
                                if r["choice"]
                                and not any(
                                    r["id"] == p["id"]
                                    and r["revision"] == p["revision"]
                                    for p in items
                                )
                            ],
                        },
                        download=True,
                    )
                if path == "/health":
                    return self.send(
                        200, {"service": "research-figures/preferences-v1"}
                    )
                self.send(404, {"error": "未找到"})
            except (OSError, sqlite3.Error, ValueError):
                self.send(500, {"error": "无法读取本机偏好库"})

        def do_POST(self):
            if (
                not self.local()
                or self.path != "/api/vote"
                or self.headers.get("Content-Type") != "application/json"
                or not secrets.compare_digest(
                    self.headers.get("X-Preference-Key", "").encode(), secret.encode()
                )
            ):
                return self.send(403, {"error": "服务已变更，请刷新页面"})
            try:
                length = int(self.headers["Content-Length"])
                if not 0 < length <= 2048:
                    raise ValueError()
                v = json.loads(self.rfile.read(length))
                p = next((p for p in items if p["id"] == v["id"]), None)
                if not p:
                    raise ValueError()
                pf.vote(p, v["revision"], v["version"], v["choice"], v["apply"])
                return self.send(200, state())
            except pf.Conflict as ex:
                self.send(409, {"error": str(ex)})
            except (TypeError, ValueError, KeyError, RecursionError):
                self.send(400, {"error": "无效选择，未记录"})
            except (OSError, sqlite3.Error):
                self.send(503, {"error": "无法确认写入，请刷新后核对"})

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def serve(port):
    with create(port) as server:
        print("http://127.0.0.1:%d/" % server.server_port, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
