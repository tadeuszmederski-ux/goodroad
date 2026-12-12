#!/usr/bin/env python3
"""Lightweight local HTTP server for Goodroad PWA (zero external dependencies)."""

import http.server
import json
import mimetypes
import os
import socket
import sys
import webbrowser
from functools import partial

PORT = int(os.environ.get("GOODROAD_PORT", "8080"))
ROOT = os.path.dirname(os.path.abspath(__file__))

# Ensure clean MIME types for ES modules and PWA assets on Windows
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/svg+xml", ".svg")


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


class GoodroadHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def do_GET(self):
        if self.path == "/api/info":
            lan_ip = get_lan_ip()
            payload = {
                "localUrl": f"http://localhost:{PORT}",
                "lanUrl": f"http://{lan_ip}:{PORT}" if lan_ip else None,
                "lanIp": lan_ip,
                "port": PORT,
                "version": "1.1"
            }
            body = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def main():
    open_browser = "--no-open" not in sys.argv
    handler = partial(GoodroadHandler, directory=ROOT)
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler)

    local_url = f"http://localhost:{PORT}"
    lan_ip = get_lan_ip()

    print("\n========================================", flush=True)
    print("  Goodroad — Pogoda na trasie (PWA)", flush=True)
    print("========================================", flush=True)
    print(f"  Komputer : {local_url}", flush=True)
    if lan_ip:
        print(f"  Telefon (Wi-Fi): http://{lan_ip}:{PORT}", flush=True)
    print("  Zatrzymanie: Ctrl+C", flush=True)
    print("========================================\n", flush=True)

    if open_browser:
        webbrowser.open(local_url)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nZamykanie serwera Goodroad...")
        server.server_close()


if __name__ == "__main__":
    main()
