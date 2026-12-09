import hashlib
import json
import mimetypes
import os
import re
import shutil
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import analyze as analyzer
from . import edl, session

WEB = Path(__file__).parent / "web"
PORT = 8765
IDLE_EXIT_SEC = 25
WAV_LOCK = threading.Lock()


def uploads_dir():
    d = analyzer.cache_dir().parent / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d


def audio_path(file_id):
    if not file_id or not file_id.isalnum():
        raise ValueError("no audio loaded")
    matches = list(uploads_dir().glob(file_id + ".*"))
    if not matches:
        raise ValueError("audio not found, open the file again")
    return matches[0]


def analyze_cfg(cfg):
    c = session.clean(cfg)
    ffmpeg = shutil.which("ffmpeg") or "ffmpeg"
    return analyzer.run(str(audio_path(cfg.get("id"))), c["mode"], c["bpm"] or None, c["tightness"],
                        c["sensitivity"], ffmpeg)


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
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, obj, code=200):
        self.send(code, json.dumps(obj).encode(), "application/json")

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/defaults":
            return self.send_json({"defaults": session.DEFAULTS, "colors": session.COLORS, "fps": list(edl.FPS_PRESETS)})
        if path == "/api/audio":
            try:
                src = audio_path(parse_qs(urlparse(self.path).query).get("id", [""])[0])
                with WAV_LOCK:
                    wav = analyzer.playback_wav(src, shutil.which("ffmpeg") or "ffmpeg")
                return self.send_audio(wav)
            except ValueError as e:
                return self.send_json({"error": str(e)}, 404)
            except RuntimeError as e:
                return self.send_json({"error": str(e)}, 500)
        name = "index.html" if path == "/" else path.lstrip("/")
        f = (WEB / name).resolve()
        if WEB.resolve() not in f.parents and f != WEB.resolve() or not f.is_file():
            return self.send(404, b"not found", "text/plain")
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css"}.get(f.suffix, "application/octet-stream")
        self.send(200, f.read_bytes(), ctype)

    def send_audio(self, f):
        size = f.stat().st_size
        start, end, code = 0, size - 1, 200
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else size - 1
            else:
                start = max(0, size - int(m.group(2)))
            end = min(end, size - 1)
            code = 206
        self.send_response(code)
        self.send_header("Content-Type", mimetypes.guess_type(f.name)[0] or "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        with open(f, "rb") as fh:
            fh.seek(start)
            left = end - start + 1
            while left:
                chunk = fh.read(min(1 << 20, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def do_POST(self):
        url = urlparse(self.path)
        try:
            if url.path == "/api/ping":
                Handler.last_ping[0] = time.time()
                return self.send_json({"ok": True})
            if url.path == "/api/upload":
                return self.send_json({"id": self.upload(parse_qs(url.query).get("name", ["audio"])[0])})
            cfg = self.body_json()
            if url.path == "/api/analyze":
                return self.send_json(analyze_cfg(cfg))
            if url.path == "/api/plan":
                summary, _ = session.plan(cfg, analyze_cfg(cfg))
                return self.send_json(summary)
            if url.path == "/api/edl":
                summary, result = session.plan(cfg, analyze_cfg(cfg))
                if not result.add:
                    raise ValueError("no markers to write in this range")
                return self.send_json({"text": session.edl_text(result, cfg, summary["fps"]), "count": summary["add"]})
            self.send_json({"error": "unknown endpoint"}, 404)
        except (ValueError, RuntimeError) as e:
            self.send_json({"error": str(e)}, 400)
        except Exception as e:
            self.send_json({"error": "%s: %s" % (type(e).__name__, e)}, 500)

    def upload(self, name):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            raise ValueError("empty file")
        ext = os.path.splitext(name)[1].lower()
        ext = ext if ext.isascii() and ext[1:].isalnum() else ".bin"
        h, tmp = hashlib.sha1(), uploads_dir() / ("tmp%d%s" % (threading.get_ident(), ext))
        left = n
        with open(tmp, "wb") as f:
            while left:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    raise ValueError("upload interrupted")
                h.update(chunk)
                f.write(chunk)
                left -= len(chunk)
        file_id = h.hexdigest()
        dest = uploads_dir() / (file_id + ext)
        if dest.exists():
            tmp.unlink()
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


def main(argv=None):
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
    if "--no-browser" not in (argv or []):
        webbrowser.open("http://127.0.0.1:%d/" % port)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
