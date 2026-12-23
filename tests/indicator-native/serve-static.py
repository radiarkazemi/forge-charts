#!/usr/bin/env python3
"""Isolated localhost native indicator fixture, no real profile/auth/market requests."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import mimetypes
import os
import re
import shutil
import subprocess
import threading
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
PORT = 5197
CURL = shutil.which("curl.exe" if os.name == "nt" else "curl")
if not CURL:
    raise SystemExit("Install no packages: use system curl executable or the source Vite fixture")
cache = {}
cache_bytes = 0
lock = threading.Lock()
MAX_CACHE = 64 * 1024 * 1024
MAX_FILE = 24 * 1024 * 1024

class Fixture(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(ROOT),**kwargs)
    def do_GET(self):
        path = urlsplit(self.path).path
        if not path.startswith("/charting_library/"):
            return super().do_GET()
        if not re.fullmatch(r"/charting_library/[A-Za-z0-9._/-]+",path) or ".." in path:
            return self.send_error(403)
        with lock:
            body=cache.get(path)
        if body is None:
            try:
                # Read only one explicitly authorized public static path,
                # no cookies/credentials/redirects or arbitrary target.
                proc=subprocess.run([CURL,"-fsS","--max-time","25","--max-filesize",str(MAX_FILE),
                                     "--proto","=https","https://forgechart.ir"+path],
                                    check=True,capture_output=True,timeout=30)
                body=proc.stdout
                if len(body)>MAX_FILE:return self.send_error(413)
            except (subprocess.SubprocessError,OSError):
                return self.send_error(502,"Public chart vendor asset unavailable")
            global cache_bytes
            with lock:
                if path not in cache and cache_bytes+len(body)<=MAX_CACHE:
                    cache[path]=body;cache_bytes+=len(body)
        self.send_response(200)
        mime=mimetypes.guess_type(path)[0] or "application/octet-stream"
        if path.endswith(".js"):mime="application/javascript"
        self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(body)));self.end_headers()
        self.wfile.write(body)
    def do_HEAD(self):
        if urlsplit(self.path).path.startswith("/charting_library/"):return self.send_error(405)
        return super().do_HEAD()

if __name__=="__main__":
    print(f"Local synthetic indicator fixture: http://127.0.0.1:{PORT}/tests/indicator-native/harness.html?site=dev")
    ThreadingHTTPServer(("127.0.0.1",PORT),Fixture).serve_forever()
