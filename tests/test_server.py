import json
import threading
import urllib.request
import wave
from http.server import ThreadingHTTPServer

import numpy as np
import pytest

from beatmarkers import edl, server


@pytest.fixture
def base(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield "http://127.0.0.1:%d" % srv.server_port
    srv.shutdown()


@pytest.fixture
def click_wav(tmp_path):
    sr, secs = 22050, 12
    y = np.zeros(sr * secs, dtype=np.float32)
    for k in range(secs * 2):
        i = int(k * 0.5 * sr)
        y[i:i + 400] = np.sin(np.linspace(0, 80 * np.pi, 400)) * np.hanning(400)
    p = tmp_path / "clicks.wav"
    with wave.open(str(p), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes((y * 30000).astype("<i2").tobytes())
    return p


def post(url, data, ctype="application/json"):
    body = data if isinstance(data, bytes) else json.dumps(data).encode()
    req = urllib.request.Request(url, body, {"Content-Type": ctype})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def test_static_and_defaults(base):
    assert b"Downbeat" in urllib.request.urlopen(base + "/").read()
    assert b"function" in urllib.request.urlopen(base + "/app.js").read()
    d = json.loads(urllib.request.urlopen(base + "/api/defaults").read())
    assert "Blue" in d["colors"] and d["defaults"]["every"] == 1


def test_full_flow(base, click_wav):
    code, up = post(base + "/api/upload?name=clicks.wav", click_wav.read_bytes(), "application/octet-stream")
    assert code == 200
    cfg = {"id": up["id"], "fps": "25", "range_from": "2", "range_to": "6"}
    code, data = post(base + "/api/analyze", cfg)
    assert code == 200 and 11.5 < data["duration"] < 12.5 and data["wave"]["rate"] > 100 and len(data["wave"]["peak"]) > 500
    code, s = post(base + "/api/plan", cfg)
    assert code == 200 and 6 <= s["add"] <= 10
    assert all(1.9 <= t <= 6.1 for t in s["times"])
    code, r = post(base + "/api/edl", cfg)
    assert code == 200 and len(edl.read_marker_frames(r["text"], 25.0)) == r["count"]


def test_audio_range(base, click_wav):
    _, up = post(base + "/api/upload?name=clicks.wav", click_wav.read_bytes(), "application/octet-stream")
    full = urllib.request.urlopen(base + "/api/audio?id=" + up["id"]).read()
    assert full[:4] == b"RIFF" and full[8:12] == b"WAVE" and len(full) > 100000
    req = urllib.request.Request(base + "/api/audio?id=" + up["id"], headers={"Range": "bytes=10-49"})
    with urllib.request.urlopen(req) as r:
        assert r.status == 206 and r.read() == full[10:50]


def test_errors(base):
    code, r = post(base + "/api/plan", {"id": "", "fps": "25"})
    assert code == 400 and "audio" in r["error"]
    code, r = post(base + "/api/nope", {})
    assert code == 404
