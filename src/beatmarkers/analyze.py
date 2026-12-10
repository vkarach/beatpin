import argparse
import hashlib
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

SR = 22050
CACHE_VERSION = 11
LAYERS = ("beats", "offbeats", "bass", "onsets")
LAYER_PARAMS = {"beats": ("bpm", "tightness"), "offbeats": ("bpm", "tightness", "sensitivity"),
                "bass": ("sensitivity",), "onsets": ("sensitivity",)}
BASS_LOCK = threading.Lock()


def cache_dir():
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".cache")
    return Path(base) / "ResolveBeatMarkers" / "cache"


def cache_key(path, params):
    st = os.stat(path)
    # uploads are named by content hash and get touched to delay the sweep
    stamp = None if Path(path).parent.name == "uploads" else int(st.st_mtime)
    raw = json.dumps([CACHE_VERSION, str(path), st.st_size, stamp, params], sort_keys=True)
    return hashlib.sha1(raw.encode()).hexdigest()


def available_layers():
    import importlib.util
    has_bass = importlib.util.find_spec("demucs") is not None
    return [name for name in LAYERS if name != "bass" or has_bass]


def decode(path, ffmpeg="ffmpeg"):
    import numpy as np
    cmd = [ffmpeg, "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"]
    proc = subprocess.run(cmd, capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + proc.stderr.decode(errors="replace").strip())
    return np.frombuffer(proc.stdout, dtype="<f4")


def load(path, ffmpeg="ffmpeg"):
    import numpy as np
    if Path(path).suffix == ".pcm":
        return np.fromfile(path, dtype="<i2").astype(np.float32) / 32768.0
    return decode(path, ffmpeg)


def bass_source(path):
    path = Path(path)
    if path.suffix != ".pcm":
        return path
    found = [f for f in path.parent.glob(path.stem + ".*") if f != path]
    if not found:
        raise RuntimeError("bass separation needs the original file")
    return found[0]


def detect(y, layers=("beats",), bpm=None, tightness=100.0, sensitivity=0.5, bass=None):
    import librosa
    import numpy as np
    hop = 256
    out, tempo = {}, None
    if "beats" in layers or "offbeats" in layers:
        env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=hop)
        t, frames = librosa.beat.beat_track(
            onset_envelope=env, sr=SR, hop_length=hop, bpm=bpm, tightness=tightness, trim=False
        )
        tempo = float(np.atleast_1d(t)[0])
        frames = snap_to_onsets(env, frames, window=6)
        if "beats" in layers:
            out["beats"] = refine(y, librosa.frames_to_time(frames, sr=SR, hop_length=hop))
        if "offbeats" in layers:
            hits = offbeat_hits(y, frames, hop, sensitivity)
            out["offbeats"] = refine(y, librosa.frames_to_time(hits, sr=SR, hop_length=hop))
    if "onsets" in layers:
        delta = max(0.02, 0.3 * (1.0 - sensitivity))
        frames = librosa.onset.onset_detect(y=y, sr=SR, hop_length=hop, delta=delta, backtrack=False)
        out["onsets"] = refine(y, librosa.frames_to_time(frames, sr=SR, hop_length=hop))
    if "bass" in layers:
        if bass is None:
            raise ValueError("bass layer needs a separated bass stem")
        out["bass"] = bass_notes(bass, sensitivity)
    return out, tempo


def bass_notes(stem, sensitivity):
    import librosa
    import numpy as np
    hop = 128
    cqt = np.abs(librosa.cqt(stem, sr=SR, hop_length=hop, fmin=librosa.note_to_hz("E1"), n_bins=36, bins_per_octave=12))
    log = np.log1p(cqt * 10)
    flux = np.maximum(0, np.diff(log, axis=1, prepend=log[:, :1])).sum(axis=0)
    env = flux / (np.percentile(flux, 95) or 1.0)
    delta = 0.1 + 0.6 * (1.0 - sensitivity)
    hits = librosa.util.peak_pick(env, pre_max=8, post_max=8, pre_avg=24, post_avg=24, delta=delta, wait=16)
    # CQT flux peaks lead the annotated onsets by about 12 ms
    return [round(float(t) + 0.012, 4) for t in librosa.frames_to_time(hits, sr=SR, hop_length=hop)]


def separate_bass(path):
    out = cache_dir() / "bass" / (cache_key(path, {"stem": "bass"}) + ".wav")
    with BASS_LOCK:
        if not out.exists():
            _separate(path, out)
    return out


def _separate(path, out):
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        cmd = [sys.executable, "-m", "demucs", "-n", "htdemucs", "--two-stems", "bass", "-o", tmp, str(path)]
        proc = subprocess.run(cmd, capture_output=True)
        found = list(Path(tmp).glob("htdemucs/*/bass.wav"))
        if proc.returncode != 0 or not found:
            tail = proc.stderr.decode(errors="replace").strip().splitlines()[-1:] or ["unknown error"]
            raise RuntimeError("bass separation failed (install with: uv sync --extra bass): " + tail[0])
        out.parent.mkdir(parents=True, exist_ok=True)
        found[0].replace(out)


def refine(y, times):
    return sorted(set(round(float(t), 4) for t in refine_attacks(y, [float(t) for t in times])))


def refine_attacks(y, times, back=0.08, ahead=0.04, level=0.2):
    import numpy as np
    k = 64
    pad = np.concatenate([np.zeros(k, dtype=np.float32), y.astype(np.float32) ** 2])
    c = np.cumsum(pad, dtype=np.float64)
    env = np.sqrt((c[k:] - c[:-k]) / k)
    out = []
    for t in times:
        a = max(0, int((t - back) * SR))
        b = min(env.size, int((t + ahead) * SR))
        if b - a < 2:
            out.append(t)
            continue
        seg = env[a:b]
        peak = int(np.argmax(seg))
        below = np.nonzero(seg[:peak + 1] < level * seg[peak])[0]
        out.append((a + (int(below[-1]) if below.size else 0)) / SR)
    return out


def hit_envelope(y, hop):
    import librosa
    import numpy as np
    full = librosa.onset.onset_strength(y=y, sr=SR, hop_length=hop)
    low = librosa.onset.onset_strength(y=y, sr=SR, hop_length=hop, n_mels=8, fmin=30, fmax=300)
    n = min(full.size, low.size)
    norm = lambda a: a[:n] / (np.percentile(a[:n], 95) or 1.0)
    return np.maximum(norm(full), norm(low))


def offbeat_hits(y, beat_frames, hop, sensitivity):
    import librosa
    import numpy as np
    env = hit_envelope(y, hop)
    delta = 0.05 + 0.6 * (1.0 - sensitivity)
    hits = librosa.util.peak_pick(env, pre_max=3, post_max=3, pre_avg=12, post_avg=12, delta=delta, wait=5)
    beats = np.array(sorted(beat_frames))
    out = []
    for h in hits:
        i = int(np.searchsorted(beats, h)) - 1
        if i < 0 or i + 1 >= len(beats):
            continue
        phase = (h - beats[i]) / (beats[i + 1] - beats[i])
        if 0.2 <= phase <= 0.8:
            out.append(int(h))
    return sorted(set(out))


def snap_to_onsets(env, frames, window):
    import numpy as np
    out = []
    for f in frames:
        lo, hi = max(0, f - window), min(len(env), f + window + 1)
        seg = env[lo:hi]
        out.append(lo + int(np.argmax(seg)) if seg.size and seg.max() > 0 else int(f))
    return sorted(set(out))


def cached_part(path, name, params, use_cache):
    f = cache_dir() / (cache_key(path, {"part": name, **params}) + ".json")
    return f, (json.loads(f.read_text()) if use_cache and f.exists() else None)


def store_part(f, value):
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(value))
    return value


def run(path, layers=("beats",), bpm=None, tightness=100.0, sensitivity=0.5, ffmpeg="ffmpeg", use_cache=True):
    layers = [name for name in LAYERS if name in layers]
    allp = {"bpm": bpm, "tightness": tightness, "sensitivity": sensitivity}
    parts, files = {}, {}
    for name in layers:
        files[name], parts[name] = cached_part(path, name, {k: allp[k] for k in LAYER_PARAMS[name]}, use_cache)
    missing = [name for name in layers if parts[name] is None]
    meta_file, meta = cached_part(path, "meta", {}, use_cache)
    if missing or meta is None:
        y = load(path, ffmpeg)
        if y.size == 0:
            raise RuntimeError("no audio decoded from " + str(path))
    if meta is None:
        meta = store_part(meta_file, {"duration": y.size / SR})
    if missing:
        stem = decode(separate_bass(bass_source(path)), ffmpeg) if "bass" in missing else None
        found, tempo = detect(y, missing, bpm, tightness, sensitivity, stem)
        for name in missing:
            parts[name] = store_part(files[name], {"times": found[name], "tempo": tempo if name in ("beats", "offbeats") else None})
    tempo = next((parts[n]["tempo"] for n in ("beats", "offbeats") if n in parts), None)
    return {"layers": {n: parts[n]["times"] for n in layers}, "tempo": tempo, "duration": meta["duration"]}


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("audio")
    p.add_argument("--layers", default="beats", help="comma list of: " + ", ".join(LAYERS))
    p.add_argument("--bpm", type=float)
    p.add_argument("--tightness", type=float, default=100.0)
    p.add_argument("--sensitivity", type=float, default=0.5)
    p.add_argument("--ffmpeg", default="ffmpeg")
    p.add_argument("--no-cache", action="store_true")
    a = p.parse_args(argv)
    try:
        wanted = [s.strip() for s in a.layers.split(",") if s.strip()]
        bad = [s for s in wanted if s not in LAYERS]
        if bad:
            raise ValueError("unknown layer: " + ", ".join(bad))
        res = run(a.audio, wanted, a.bpm, a.tightness, a.sensitivity, a.ffmpeg, not a.no_cache)
    except Exception as e:
        print(json.dumps({"error": str(e)}))
        return 1
    print(json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
