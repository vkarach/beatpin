import argparse
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

SR = 22050
CACHE_VERSION = 8
WAVE_BIN = 110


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


def playback_wav(path, ffmpeg="ffmpeg"):
    src = Path(path)
    out = src.parent.parent / "playback" / (src.stem + ".wav")
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part")
    cmd = [ffmpeg, "-v", "error", "-y", "-i", str(src), "-vn", "-ac", "2", "-ar", "44100",
           "-c:a", "pcm_s16le", "-f", "wav", str(tmp)]
    proc = subprocess.run(cmd, capture_output=True)
    if proc.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise RuntimeError("ffmpeg failed: " + proc.stderr.decode(errors="replace").strip())
    tmp.replace(out)
    return out


def detect(y, mode="beats", bpm=None, tightness=100.0, sensitivity=0.5, bass=None):
    import librosa
    import numpy as np
    hop = 256
    if mode == "onsets":
        delta = max(0.02, 0.3 * (1.0 - sensitivity))
        frames = librosa.onset.onset_detect(y=y, sr=SR, hop_length=hop, delta=delta, backtrack=False)
        return refine(y, librosa.frames_to_time(frames, sr=SR, hop_length=hop)), None
    env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=hop)
    tempo, frames = librosa.beat.beat_track(
        onset_envelope=env, sr=SR, hop_length=hop, bpm=bpm, tightness=tightness, trim=False
    )
    frames = snap_to_onsets(env, frames, window=6)
    if mode == "offbeats":
        frames = add_offbeats(y, frames, hop, sensitivity)
    times = refine(y, librosa.frames_to_time(frames, sr=SR, hop_length=hop))
    if mode == "bass":
        if bass is None:
            raise ValueError("bass mode needs a separated bass stem")
        times = merge_close(times + bass_notes(bass, sensitivity), 0.06)
    return times, float(np.atleast_1d(tempo)[0])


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
    if out.exists():
        return out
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
    return out


def merge_close(times, gap):
    out = []
    for t in sorted(times):
        if not out or t - out[-1] >= gap:
            out.append(t)
    return out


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


def add_offbeats(y, beat_frames, hop, sensitivity):
    import librosa
    import numpy as np
    env = hit_envelope(y, hop)
    delta = 0.05 + 0.6 * (1.0 - sensitivity)
    hits = librosa.util.peak_pick(env, pre_max=3, post_max=3, pre_avg=12, post_avg=12, delta=delta, wait=5)
    beats = np.array(sorted(beat_frames))
    out = list(beats)
    for h in hits:
        i = int(np.searchsorted(beats, h)) - 1
        if i < 0 or i + 1 >= len(beats):
            continue
        phase = (h - beats[i]) / (beats[i + 1] - beats[i])
        if 0.2 <= phase <= 0.8:
            out.append(int(h))
    return sorted(set(out))


def wave(y):
    import base64
    import numpy as np
    n = WAVE_BIN
    m = ((y.size + n - 1) // n) * n
    pad = np.zeros(m, dtype=np.float32)
    pad[:y.size] = y
    peak = np.abs(pad).reshape(-1, n).max(axis=1)
    top = float(peak.max()) or 1.0
    return {"rate": SR / n, "peak": base64.b64encode(np.round(peak / top * 255).astype(np.uint8).tobytes()).decode()}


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
    stem = decode(separate_bass(path), ffmpeg) if mode == "bass" else None
    times, tempo = detect(y, mode, bpm, tightness, sensitivity, stem)
    result = {"times": times, "tempo": tempo, "duration": y.size / SR, "wave": wave(y)}
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(json.dumps(result))
    return result


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("audio")
    p.add_argument("--mode", choices=["beats", "offbeats", "bass", "onsets"], default="beats")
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
