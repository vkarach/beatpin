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
    times = res["layers"]["beats"][1:]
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


def test_offbeats_layer_has_only_hits_between_beats(offbeat_wav):
    y = analyze.decode(offbeat_wav)
    found, _ = analyze.detect(y, ("beats", "offbeats"), sensitivity=0.7)
    beats, off = found["beats"], found["offbeats"]
    assert len(off) >= 10 and not set(beats) & set(off)
    assert all(0.1 < (t % 0.5) < 0.4 for t in off)


def test_bass_layer_finds_note_between_beats(offbeat_wav):
    y = analyze.decode(offbeat_wav)
    found, _ = analyze.detect(y, ("beats", "bass"), sensitivity=0.7, bass=y)
    extra = [t for t in found["bass"] if all(abs(t - b) > 0.1 for b in found["beats"])]
    assert len(extra) >= 10 and all(0.1 < (t % 0.5) < 0.4 for t in extra)


def test_layers_are_cached_separately(click_wav, monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "cache"))
    first = analyze.run(str(click_wav), ["beats"])
    both = analyze.run(str(click_wav), ["beats", "onsets"])
    assert both["layers"]["beats"] == first["layers"]["beats"] and both["layers"]["onsets"]
    monkeypatch.setattr(analyze, "detect", lambda *a, **k: (_ for _ in ()).throw(AssertionError("not cached")))
    assert analyze.run(str(click_wav), ["onsets", "beats"]) == both


def test_cache_roundtrip(click_wav, monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "cache"))
    first = analyze.run(str(click_wav))
    monkeypatch.setattr(analyze, "decode", lambda *a, **k: (_ for _ in ()).throw(AssertionError("not cached")))
    assert analyze.run(str(click_wav)) == first


def test_pcm_upload_matches_decoded_wav(click_wav, tmp_path):
    y = analyze.decode(click_wav)
    pcm = tmp_path / "clicks.pcm"
    pcm.write_bytes((y * 32767).astype("<i2").tobytes())
    res = analyze.run(str(pcm), use_cache=False)
    assert 115 <= res["tempo"] <= 125 and abs(res["duration"] - 12) < 0.1


def test_bass_source_is_the_original_next_to_pcm(tmp_path):
    pcm = tmp_path / "abc.pcm"
    pcm.write_bytes(b"x")
    with pytest.raises(RuntimeError):
        analyze.bass_source(pcm)
    src = tmp_path / "abc.mp3"
    src.write_bytes(b"x")
    assert analyze.bass_source(pcm) == src


def test_missing_file_reports_error(tmp_path, capsys):
    assert analyze.main([str(tmp_path / "nope.wav")]) == 1
