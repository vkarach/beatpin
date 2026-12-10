import json
import os
import threading
import time
import urllib.request
from http.server import ThreadingHTTPServer

import numpy as np
import pytest

from beatmarkers import server


@pytest.fixture
def base(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield "http://127.0.0.1:%d" % srv.server_port
    srv.shutdown()


@pytest.fixture
def click_pcm():
    sr, secs = 22050, 12
    y = np.zeros(sr * secs, dtype=np.float32)
    for k in range(secs * 2):
        i = int(k * 0.5 * sr)
        y[i:i + 400] = np.sin(np.linspace(0, 80 * np.pi, 400)) * np.hanning(400)
    return (y * 30000).astype("<i2").tobytes()


def post(url, data, ctype="application/json"):
    body = data if isinstance(data, bytes) else json.dumps(data).encode()
    req = urllib.request.Request(url, body, {"Content-Type": ctype})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def test_static_and_info(base):
    assert b"Beatpin" in urllib.request.urlopen(base + "/").read()
    assert b"import" in urllib.request.urlopen(base + "/app.js").read()
    assert b"export" in urllib.request.urlopen(base + "/plan.js").read()
    d = json.loads(urllib.request.urlopen(base + "/api/info").read())
    assert "beats" in d["layers"] and "onsets" in d["layers"]


def test_upload_and_analyze(base, click_pcm):
    code, up = post(base + "/api/upload", click_pcm, "application/octet-stream")
    assert code == 200
    code, data = post(base + "/api/analyze", {"id": up["id"], "layers": ["beats", "onsets"], "bpm": "", "tightness": 100, "sensitivity": 0.5})
    assert code == 200 and 11.5 < data["duration"] < 12.5 and 110 < data["tempo"] < 130
    assert len(data["layers"]["beats"]) > 8 and data["layers"]["onsets"]


def test_unavailable_layer_is_dropped(base, click_pcm, monkeypatch):
    monkeypatch.setattr(server.analyzer, "available_layers", lambda: ["beats"])
    _, up = post(base + "/api/upload", click_pcm, "application/octet-stream")
    code, data = post(base + "/api/analyze", {"id": up["id"], "layers": ["beats", "bass"]})
    assert code == 200 and list(data["layers"]) == ["beats"]


def test_errors(base):
    code, r = post(base + "/api/analyze", {"id": ""})
    assert code == 400 and "audio" in r["error"]
    code, r = post(base + "/api/nope", {})
    assert code == 404
    code, r = post(base + "/api/analyze", {"id": "abc123"})
    assert code == 400 and "not found" in r["error"]


def test_upload_limit(base, monkeypatch):
    monkeypatch.setattr(server, "MAX_UPLOAD", 10)
    code, r = post(base + "/api/upload", b"x" * 20, "application/octet-stream")
    assert code == 400 and "too large" in r["error"]


def test_source_needs_uploaded_audio(base, click_pcm):
    code, r = post(base + "/api/source?id=abc123&name=a.mp3", b"x", "application/octet-stream")
    assert code == 400
    _, up = post(base + "/api/upload", click_pcm, "application/octet-stream")
    code, r = post(base + "/api/source?id=%s&name=a.mp3" % up["id"], b"x", "application/octet-stream")
    assert code == 200 and (server.uploads_dir() / (up["id"] + ".mp3")).exists()


def test_sweep_removes_only_old_files(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    up = server.uploads_dir()
    old, new = up / "old.pcm", up / "new.pcm"
    old.write_bytes(b"x")
    new.write_bytes(b"x")
    stale = time.time() - server.KEEP_SEC - 60
    os.utime(old, (stale, stale))
    server.sweep()
    assert not old.exists() and new.exists()


def test_cache_key_survives_reupload_touch(tmp_path):
    f = tmp_path / "uploads" / "abc.pcm"
    f.parent.mkdir()
    f.write_bytes(b"\0\0")
    before = server.analyzer.cache_key(f, {})
    os.utime(f, (1, 1))
    assert server.analyzer.cache_key(f, {}) == before
