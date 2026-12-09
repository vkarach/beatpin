import pytest

from beatmarkers import edl, session


@pytest.fixture
def audio(tmp_path):
    p = tmp_path / "song.mp3"
    p.write_bytes(b"x")
    return str(p)


def fake_analyze(path):
    return {"times": [i * 0.5 for i in range(20)], "tempo": 120.0, "duration": 10.0}


def cfg(audio, **kw):
    c = dict(session.DEFAULTS, audio=audio)
    c.update(kw)
    return c


def test_compute_basic(audio):
    s, plan = session.compute(cfg(audio), fake_analyze)
    assert s["add"] == 20 and plan.add[0] == 90000 and plan.add[1] in (90012, 90013)
    assert s["times"][0] == 0.0 and abs(s["times"][1] - 0.5) < 0.05


def test_range_in_song_seconds(audio):
    _, plan = session.compute(cfg(audio, range_from="2", range_to="0:04"), fake_analyze)
    assert plan.add and all(90050 <= f < 90100 for f in plan.add)


def test_existing_edl_blocks(audio):
    text = edl.format_markers("t", [(90025, "Red", "manual")], 25.0)
    _, plan = session.compute(cfg(audio, existing_edl=text), fake_analyze)
    assert 90025 not in plan.add


def test_missing_audio():
    with pytest.raises(ValueError):
        session.compute(cfg("nope.mp3"), fake_analyze)


def test_bad_range(audio):
    with pytest.raises(ValueError):
        session.compute(cfg(audio, range_from="5", range_to="2"), fake_analyze)
    with pytest.raises(ValueError):
        session.compute(cfg(audio, range_from="abc"), fake_analyze)


def test_clean_handles_empty_numbers():
    c = session.clean({"every": "", "bpm": "", "subdivide": "0", "offset_frames": "-3"})
    assert c["every"] == 1 and c["bpm"] == 0.0 and c["subdivide"] == 1 and c["offset_frames"] == -3
    with pytest.raises(ValueError):
        session.clean({"every": "x"})


def test_edl_roundtrip(audio):
    c = cfg(audio, every=10, name="B{n}")
    _, plan = session.compute(c, fake_analyze)
    text = session.edl_text(plan, c, 25.0)
    assert "|C:ResolveColorBlue |M:B1 |D:1" in text
    assert edl.read_marker_frames(text, 25.0) == plan.add


def test_timecode_roundtrip():
    assert edl.frames_to_tc(90125, 25) == "01:00:05:00"
    assert edl.tc_to_frames("01:00:05:00", 25) == 90125
    assert edl.tc_to_frames("01:00:05;10", 29.97) == 3600 * 30 + 5 * 30 + 10


def test_bad_timecode():
    with pytest.raises(ValueError):
        edl.tc_to_frames("1:2", 25)


def test_parse_time():
    assert session.parse_time("") is None
    assert session.parse_time("124") == 124
    assert session.parse_time("2:04.5") == 124.5
    assert session.parse_time("1:02:04") == 3724
