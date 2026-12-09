import pytest

from beatmarkers import core
from beatmarkers.core import Clip, Options


def test_thin_every_and_phase():
    t = [0, 1, 2, 3, 4, 5, 6, 7]
    assert core.thin_beats(t, every=4) == [0, 4]
    assert core.thin_beats(t, every=4, phase=1) == [1, 5]
    assert core.thin_beats(t, every=1) == t


def test_thin_subdivide():
    assert core.thin_beats([0.0, 1.0, 2.0], subdivide=2) == [0.0, 0.5, 1.0, 1.5, 2.0]
    assert core.thin_beats([0.0, 1.0, 2.0, 3.0], every=2, subdivide=2) == [0.0, 1.0, 2.0]


def test_thin_rejects_bad_args():
    with pytest.raises(ValueError):
        core.thin_beats([0, 1], every=0)


def test_to_timeline_frames_maps_and_clips():
    clip = Clip(start=100, end=200, src_start_sec=10.0)
    frames = core.to_timeline_frames([9.0, 10.0, 11.0, 12.0, 20.0], 25.0, clip)
    assert frames == [100, 125, 150]


def test_to_timeline_frames_offset():
    clip = Clip(0, 100, 0.0)
    assert core.to_timeline_frames([1.0], 25.0, clip, offset_frames=-2) == [23]


def test_plan_skips_existing_and_keeps_manual():
    opts = Options()
    plan = core.plan_markers([10, 20, 30], existing=[20], own=[], rng=(0, 100), opts=opts)
    assert plan.add == [10, 30]
    assert plan.skipped_existing == [20]


def test_plan_tolerance():
    opts = Options(tolerance_frames=2)
    plan = core.plan_markers([10, 20, 30], existing=[21], own=[], rng=(0, 100), opts=opts)
    assert plan.add == [10, 30]


def test_plan_range_limits():
    plan = core.plan_markers([5, 15, 25], [], [], (10, 20), Options())
    assert plan.add == [15]


def test_plan_replace_own_only_touches_own():
    opts = Options(replace_own=True)
    plan = core.plan_markers([10, 20], existing=[10, 50, 60], own=[10, 50], rng=(0, 40), opts=opts)
    assert plan.delete_own == [10]
    assert plan.add == [10, 20]


def test_plan_replace_own_still_respects_manual():
    opts = Options(replace_own=True)
    plan = core.plan_markers([10, 20], existing=[20], own=[], rng=(0, 40), opts=opts)
    assert plan.add == [10]


def test_plan_min_gap_and_max():
    plan = core.plan_markers([0, 3, 10, 12, 30], [], [], (0, 100), Options(min_gap_frames=5, max_markers=2))
    assert plan.add == [0, 10]
    assert plan.skipped_gap == [3, 12]


def test_skip_existing_disabled():
    plan = core.plan_markers([10], [10], [], (0, 100), Options(skip_existing=False))
    assert plan.add == [10]


def test_resolve_range_modes():
    clip = Clip(100, 500, 0.0)
    r = lambda mode, mi=None, mo=None, ph=0: core.resolve_range(mode, clip, mi, mo, ph, 0, 1000)
    assert r("inout", 200, 299) == (200, 300)
    assert r("inout") == (100, 500)
    assert r("inout", 0, 900) == (100, 500)
    assert r("playhead", ph=250) == (250, 500)
    assert r("timeline") == (100, 500)
    assert r("clip") == (100, 500)
