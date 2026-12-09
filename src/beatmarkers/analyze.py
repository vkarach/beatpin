import argparse
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

SR = 22050
CACHE_VERSION = 3
PEAKS_PER_SEC = 50


def cache_dir():
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".cache")
    return Path(base) / "ResolveBeatMarkers" / "cache"


def cache_key(path, params):
    st = os.stat(path)
    raw = json.dumps([CACHE_VERSION, str(path), st.st_size, int(st.st_mtime), params], sort_keys=True)
    return hashlib.sha1(raw.encode()).hexdigest()


def decode(path, ffmpeg="ffmpeg"):
    import numpy as np
    cmd = [ffmpeg, "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"]
    proc = subprocess.run(cmd, capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + proc.stderr.decode(errors="replace").strip())
    return np.frombuffer(proc.stdout, dtype="<f4")


def detect(y, mode="beats", bpm=None, tightness=100.0, sensitivity=0.5):
    import librosa
    import numpy as np
    hop = 256
    if mode == "onsets":
        delta = max(0.02, 0.3 * (1.0 - sensitivity))
        frames = librosa.onset.onset_detect(y=y, sr=SR, hop_length=hop, delta=delta, backtrack=False)
        return [float(t) for t in librosa.frames_to_time(frames, sr=SR, hop_length=hop)], None
    env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=hop)
    tempo, frames = librosa.beat.beat_track(
        onset_envelope=env, sr=SR, hop_length=hop, bpm=bpm, tightness=tightness, trim=False
    )
    frames = snap_to_onsets(env, frames, window=6)
    times = librosa.frames_to_time(frames, sr=SR, hop_length=hop)
    return [float(t) for t in times], float(np.atleast_1d(tempo)[0])


def peaks(y, per_sec=50):
    import numpy as np
    n = SR // per_sec
    m = (y.size // n) * n
    if m == 0:
        return []
    rms = np.sqrt((y[:m].reshape(-1, n) ** 2).mean(axis=1))
    top = float(rms.max())
    return [round(float(v) / top, 3) for v in rms] if top > 0 else [0.0] * len(rms)


def snap_to_onsets(env, frames, window):
    import numpy as np
    out = []
    for f in frames:
        lo, hi = max(0, f - window), min(len(env), f + window + 1)
        seg = env[lo:hi]
        out.append(lo + int(np.argmax(seg)) if seg.size and seg.max() > 0 else int(f))
    return sorted(set(out))


def run(path, mode="beats", bpm=None, tightness=100.0, sensitivity=0.5, ffmpeg="ffmpeg", use_cache=True):
    params = {"mode": mode, "bpm": bpm, "tightness": tightness, "sensitivity": sensitivity}
    cache_file = cache_dir() / (cache_key(path, params) + ".json")
    if use_cache and cache_file.exists():
        return json.loads(cache_file.read_text())
    y = decode(path, ffmpeg)
    if y.size == 0:
        raise RuntimeError("no audio decoded from " + str(path))
    times, tempo = detect(y, mode, bpm, tightness, sensitivity)
    result = {"times": times, "tempo": tempo, "duration": y.size / SR, "peaks": peaks(y)}
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(json.dumps(result))
    return result


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("audio")
    p.add_argument("--mode", choices=["beats", "onsets"], default="beats")
    p.add_argument("--bpm", type=float)
    p.add_argument("--tightness", type=float, default=100.0)
    p.add_argument("--sensitivity", type=float, default=0.5)
    p.add_argument("--ffmpeg", default="ffmpeg")
    p.add_argument("--no-cache", action="store_true")
    a = p.parse_args(argv)
    try:
        res = run(a.audio, a.mode, a.bpm, a.tightness, a.sensitivity, a.ffmpeg, not a.no_cache)
    except Exception as e:
        print(json.dumps({"error": str(e)}))
        return 1
    print(json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
