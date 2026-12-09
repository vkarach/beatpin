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


def test_cache_roundtrip(click_wav, monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "cache"))
    first = analyze.run(str(click_wav))
    monkeypatch.setattr(analyze, "decode", lambda *a, **k: (_ for _ in ()).throw(AssertionError("not cached")))
    assert analyze.run(str(click_wav)) == first


def test_missing_file_reports_error(tmp_path, capsys):
    assert analyze.main([str(tmp_path / "nope.wav")]) == 1
