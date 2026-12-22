import hashlib
import json
import os
import sys
import threading
import time
import webbrowser
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import analyze as analyzer

WEB = Path(__file__).parent / "web"
PORT = 8765
IDLE_EXIT_SEC = 25
MAX_UPLOAD = None
SERVE_MAX_UPLOAD = 64 * 1024 * 1024
MAX_JSON = 64 * 1024
MAX_STORE = None
SERVE_MAX_STORE = 2 * 1024 * 1024 * 1024
KEEP_SEC = 24 * 3600
SLOT_WAIT_SEC = 60
RATE_WINDOW_SEC = 600
RATE_PER_IP = {"/api/upload": 30, "/api/source": 30, "/api/analyze": 120}
ANALYSIS_SLOTS = threading.BoundedSemaphore(2)
STORE_LOCK = threading.Lock()


class TooMany(Exception):
    pass


class RateLimit:
    def __init__(self):
        self.events = {}
        self.lock = threading.Lock()

    def hit(self, ip, path, now=None):
        limit = RATE_PER_IP.get(path)
        if limit is None:
            return
        now = now or time.time()
        with self.lock:
            for key in [k for k, v in self.events.items() if v[-1] <= now - RATE_WINDOW_SEC]:
                del self.events[key]
            seen = self.events.setdefault((ip, path), deque())
            while seen and seen[0] <= now - RATE_WINDOW_SEC:
                seen.popleft()
            if len(seen) >= limit:
                raise TooMany("too many requests, try again in a few minutes")
            seen.append(now)


RATE = RateLimit()


def make_room(incoming):
    files = []
    for sub in ("uploads", "cache"):
        for f in (analyzer.cache_dir().parent / sub).rglob("*"):
            try:
                st = f.stat()
            except FileNotFoundError:
                continue
            if f.is_file() and not f.name.startswith("tmp"):
                files.append((st.st_mtime, st.st_size, f))
    total = sum(size for _, size, _ in files) + incoming
    for _, size, f in sorted(files, key=lambda item: item[0]):
        if total <= MAX_STORE:
            return
        f.unlink(missing_ok=True)
        total -= size


def uploads_dir():
    d = analyzer.cache_dir().parent / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d


def audio_path(file_id):
    if not file_id or not file_id.isalnum():
        raise ValueError("no audio loaded")
    f = uploads_dir() / (file_id + ".pcm")
    if not f.exists():
        raise ValueError("audio not found, open the file again")
    return f


def number(cfg, key, default):
    raw = cfg.get(key)
    if raw is None or str(raw).strip() == "":
        return default
    try:
        return float(raw)
    except ValueError:
        raise ValueError("%s must be a number" % key)


def analyze_cfg(cfg):
    wanted = cfg.get("layers") or []
    layers = [name for name in analyzer.available_layers() if name in wanted]
    if not ANALYSIS_SLOTS.acquire(timeout=SLOT_WAIT_SEC):
        raise TooMany("the server is busy, try again in a minute")
    try:
        return analyzer.run(str(audio_path(cfg.get("id"))), layers, number(cfg, "bpm", 0.0) or None,
                            number(cfg, "tightness", 100.0), number(cfg, "sensitivity", 0.5))
    finally:
        ANALYSIS_SLOTS.release()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    last_ping = [None]

    def log_message(self, *a):
        pass

    def send(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, obj, code=200):
        self.send(code, json.dumps(obj).encode(), "application/json")

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 <= n <= MAX_JSON:
            self.close_connection = True
            raise ValueError("request is too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/info":
            return self.send_json({"layers": analyzer.available_layers(), "version": analyzer.CACHE_VERSION})
        name = "index.html" if path == "/" else path.lstrip("/")
        f = (WEB / name).resolve()
        if WEB.resolve() not in f.parents and f != WEB.resolve() or not f.is_file():
            return self.send(404, b"not found", "text/plain")
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}.get(f.suffix, "application/octet-stream")
        self.send(200, f.read_bytes(), ctype)

    def do_POST(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        try:
            if MAX_STORE:
                RATE.hit(self.headers.get("X-Forwarded-For") or self.client_address[0], url.path)
            if url.path == "/api/ping":
                Handler.last_ping[0] = time.time()
                return self.send_json({"ok": True})
            if url.path == "/api/upload":
                return self.send_json({"id": self.receive(None, ".pcm")})
            if url.path == "/api/source":
                audio_path(query.get("id", [""])[0])
                ext = os.path.splitext(query.get("name", [""])[0])[1].lower()
                ext = ext if ext.isascii() and ext[1:].isalnum() and ext != ".pcm" else ".bin"
                return self.send_json({"id": self.receive(query["id"][0], ext)})
            if url.path == "/api/analyze":
                return self.send_json(analyze_cfg(self.body_json()))
            self.send_json({"error": "unknown endpoint"}, 404)
        except TooMany as e:
            self.close_connection = True
            self.send_json({"error": str(e)}, 429)
        except (ValueError, RuntimeError) as e:
            self.send_json({"error": str(e)}, 400)
        except Exception as e:
            self.send_json({"error": "%s: %s" % (type(e).__name__, e)}, 500)

    def receive(self, file_id, ext):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or MAX_UPLOAD and n > MAX_UPLOAD:
            self.close_connection = True
            raise ValueError("empty file" if n <= 0 else "file is too large (max %d MB)" % (MAX_UPLOAD >> 20))
        h, tmp = hashlib.sha1(), uploads_dir() / ("tmp%d%s" % (threading.get_ident(), ext))
        if MAX_STORE:
            with STORE_LOCK:
                make_room(n)
        left = n
        with open(tmp, "wb") as f:
            while left:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    tmp.unlink(missing_ok=True)
                    raise ValueError("upload interrupted")
                h.update(chunk)
                f.write(chunk)
                left -= len(chunk)
        file_id = file_id or h.hexdigest()
        dest = uploads_dir() / (file_id + ext)
        if dest.exists():
            tmp.unlink()
            os.utime(dest)
        else:
            tmp.replace(dest)
        return file_id


def watchdog(server):
    while True:
        time.sleep(2)
        t = Handler.last_ping[0]
        if t and time.time() - t > IDLE_EXIT_SEC:
            server.shutdown()
            return


def sweep(now=None):
    now = now or time.time()
    root = analyzer.cache_dir().parent
    for sub in ("uploads", "cache"):
        for f in (root / sub).rglob("*"):
            if f.is_file() and now - f.stat().st_mtime > KEEP_SEC:
                f.unlink(missing_ok=True)


def janitor():
    while True:
        try:
            sweep()
        except OSError:
            pass
        time.sleep(3600)


def main(argv=None):
    argv = argv or []
    if "--serve" in argv:
        global MAX_UPLOAD, MAX_STORE
        MAX_UPLOAD, MAX_STORE = SERVE_MAX_UPLOAD, SERVE_MAX_STORE
        Handler.timeout = 120
        port = int(argv[argv.index("--port") + 1]) if "--port" in argv else PORT
        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        threading.Thread(target=janitor, daemon=True).start()
        server.serve_forever()
        return 0
    port = PORT
    while True:
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            port += 1
            if port > PORT + 20:
                return 1
    threading.Thread(target=watchdog, args=(server,), daemon=True).start()
    if "--no-browser" not in argv:
        webbrowser.open("http://127.0.0.1:%d/" % port)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
