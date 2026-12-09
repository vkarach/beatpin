import shutil
import subprocess

import pytest

from beatmarkers import analyze

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg missing")


@pytest.fixture
def click_wav(tmp_path):
    out = tmp_path / "clicks.wav"
    # 120 BPM: a 40 ms 1 kHz burst every 0.5 s for 12 s
    expr = "if(lt(mod(t,0.5),0.04),0.8*sin(2*PI*1000*t),0)"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"aevalsrc='{expr}':s=44100:d=12",
                    str(out)], check=True)
    return out


def test_detects_120_bpm_grid(click_wav, monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "cache"))
    res = analyze.run(str(click_wav), use_cache=False)
    assert 115 <= res["tempo"] <= 125
    times = res["times"][1:]
    gaps = [b - a for a, b in zip(times, times[1:])]
    assert len(gaps) > 10 and all(abs(g - 0.5) < 0.03 for g in gaps)


@pytest.fixture
def offbeat_wav(tmp_path):
    out = tmp_path / "off.wav"
    # kick-like 60 Hz hit on every 0.5 s beat, plus a 90 Hz bass note halfway between
    expr = ("if(lt(mod(t,0.5),0.08),0.8*sin(2*PI*60*t),0)"
            "+if(lt(mod(t+0.25,0.5),0.08),0.8*sin(2*PI*90*t),0)")
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"aevalsrc='{expr}':s=44100:d=12",
                    str(out)], check=True)
    return out


def test_offbeats_adds_hits_between_beats(offbeat_wav):
    y = analyze.decode(offbeat_wav)
    beats, _ = analyze.detect(y, "beats")
    both, _ = analyze.detect(y, "offbeats", sensitivity=0.7)
    assert set(beats) <= set(both) and len(both) > len(beats)


def test_bass_mode_adds_note_between_beats(offbeat_wav):
    y = analyze.decode(offbeat_wav)
    beats, _ = analyze.detect(y, "beats")
    bass, _ = analyze.detect(y, "bass", sensitivity=0.7, bass=y)
    extra = [t for t in bass if all(abs(t - b) > 0.1 for b in beats)]
    assert len(extra) >= 10 and all(0.1 < (t % 0.5) < 0.4 for t in extra)


def test_wave_roundtrip(click_wav):
    import base64
    y = analyze.decode(click_wav)
    w = analyze.wave(y)
    pk = base64.b64decode(w["peak"])
    assert abs(w["rate"] - analyze.SR / analyze.WAVE_BIN) < 1e-6
    assert len(pk) == -(-y.size // analyze.WAVE_BIN) and max(pk) == 255


def test_cache_roundtrip(click_wav, monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "cache"))
    first = analyze.run(str(click_wav))
    monkeypatch.setattr(analyze, "decode", lambda *a, **k: (_ for _ in ()).throw(AssertionError("not cached")))
    assert analyze.run(str(click_wav)) == first


def test_missing_file_reports_error(tmp_path, capsys):
    assert analyze.main([str(tmp_path / "nope.wav")]) == 1
