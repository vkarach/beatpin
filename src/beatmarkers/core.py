import bisect
from dataclasses import dataclass, field

TAG = "beatmarkers:v1"


@dataclass(frozen=True)
class Clip:
    start: int
    end: int
    src_start_sec: float


@dataclass
class Options:
    every: int = 1
    phase: int = 0
    subdivide: int = 1
    offset_frames: int = 0
    min_gap_frames: int = 0
    tolerance_frames: int = 0
    skip_existing: bool = True
    replace_own: bool = False
    max_markers: int = 0


@dataclass
class Plan:
    add: list = field(default_factory=list)
    skipped_existing: list = field(default_factory=list)
    skipped_gap: list = field(default_factory=list)
    delete_own: list = field(default_factory=list)


def thin_beats(times, every=1, phase=0, subdivide=1):
    if every < 1 or subdivide < 1:
        raise ValueError("every and subdivide must be >= 1")
    out = []
    for i, t in enumerate(times):
        if i % every != phase % every:
            continue
        out.append(t)
        if subdivide > 1 and i + every < len(times):
            nxt = times[i + every]
            out.extend(t + (nxt - t) * k / subdivide for k in range(1, subdivide))
    return out


def to_timeline_frames(times, fps, clip, offset_frames=0):
    out = []
    for t in times:
        f = clip.start + round((t - clip.src_start_sec) * fps) + offset_frames
        if clip.start <= f < clip.end:
            out.append(f)
    return out


def plan_markers(frames, existing, own, rng, opts):
    # existing/own are marker frames in the same coordinate system as frames and rng
    lo, hi = rng
    plan = Plan()
    own = set(own)
    if opts.replace_own:
        plan.delete_own = sorted(f for f in own if lo <= f < hi)
        blockers = sorted(set(existing) - own)
    else:
        blockers = sorted(existing)
    taken = []
    for f in sorted(set(frames)):
        if not lo <= f < hi:
            continue
        if opts.skip_existing and _near(blockers, f, opts.tolerance_frames):
            plan.skipped_existing.append(f)
            continue
        if opts.min_gap_frames and taken and f - taken[-1] < opts.min_gap_frames:
            plan.skipped_gap.append(f)
            continue
        taken.append(f)
    if opts.max_markers > 0:
        taken = taken[: opts.max_markers]
    plan.add = taken
    return plan


def _near(sorted_frames, f, tol):
    i = bisect.bisect_left(sorted_frames, f - tol)
    return i < len(sorted_frames) and sorted_frames[i] <= f + tol


def resolve_range(mode, clip, mark_in, mark_out, playhead, tl_start, tl_end):
    if mode == "inout" and mark_in is not None and mark_out is not None:
        lo, hi = mark_in, mark_out + 1
    elif mode == "playhead":
        lo, hi = playhead, clip.end
    elif mode == "timeline":
        lo, hi = tl_start, tl_end
    else:
        lo, hi = clip.start, clip.end
    return max(lo, clip.start), min(hi, clip.end)
