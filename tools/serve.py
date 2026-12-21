"""Serve the web page locally, the way Netlify will serve it.

Copies the Python package into web/py/ (Netlify's build step does the same),
then serves web/ on http://127.0.0.1:8137 with the headers from web/_headers,
so the Content-Security-Policy is tested too.

    python tools/serve.py
"""

from __future__ import annotations

import http.server
import shutil
from functools import partial
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
PORT = 8137


def copy_package() -> None:
    target = WEB / "py" / "med_expiry_guard"
    target.mkdir(parents=True, exist_ok=True)
    for source in (ROOT / "src" / "med_expiry_guard").glob("*.py"):
        shutil.copy2(source, target / source.name)


def read_headers() -> list[tuple[str, str]]:
    """The headers listed under "/*" in web/_headers."""
    headers, in_block = [], False
    for line in (WEB / "_headers").read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line.startswith((" ", "\t")):
            in_block = line.strip() == "/*"
        elif in_block and ":" in line:
            name, value = line.strip().split(":", 1)
            headers.append((name.strip(), value.strip()))
    return headers


class Handler(http.server.SimpleHTTPRequestHandler):
    extra_headers: list[tuple[str, str]] = []
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".webmanifest": "application/manifest+json",
        ".wasm": "application/wasm",
        ".py": "text/plain; charset=utf-8",
    }

    def end_headers(self) -> None:
        for name, value in self.extra_headers:
            self.send_header(name, value)
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main() -> None:
    copy_package()
    Handler.extra_headers = read_headers()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), partial(Handler, directory=str(WEB)))
    print(f"Serving {WEB} on http://127.0.0.1:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
