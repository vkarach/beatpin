import os
import re

from . import core, edl

DEFAULTS = {
    "audio": "",
    "fps": "25",
    "place_tc": "01:00:00:00",
    "range_from": "",
    "range_to": "",
    "existing_edl": "",
    "mode": "beats",
    "every": 1,
    "phase": 0,
    "subdivide": 1,
    "offset_frames": 0,
    "min_gap_frames": 0,
    "tolerance_frames": 0,
    "skip_existing": True,
    "max_markers": 0,
    "bpm": 0.0,
    "tightness": 100.0,
    "sensitivity": 0.5,
    "color": "Blue",
    "name": "Beat {n}",
}
COLORS = ["Blue", "Cyan", "Green", "Yellow", "Red", "Pink", "Purple", "Fuchsia", "Rose",
          "Lavender", "Sky", "Mint", "Lemon", "Sand", "Cocoa", "Cream"]
_TIME = re.compile(r"^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$")


def parse_time(text):
    text = str(text).strip().replace(",", ".")
    if not text:
        return None
    m = _TIME.match(text)
    if not m:
        raise ValueError("bad time %r (use seconds, m:ss or h:mm:ss)" % text)
    a, b, s = m.groups()
    if a is not None and b is not None:
        return int(a) * 3600 + int(b) * 60 + float(s)
    if a is not None:
        return int(a) * 60 + float(s)
    return float(s)


def range_seconds(text, place, fps):
    text = str(text).strip()
    if text.count(":") == 3:
        return (edl.tc_to_frames(text, fps) - place) / fps
    return parse_time(text)


def fps_of(cfg):
    return edl.FPS_PRESETS.get(str(cfg["fps"])) or float(cfg["fps"])


def clean(cfg):
    out = dict(DEFAULTS)
    for k, default in DEFAULTS.items():
        if k not in cfg:
            continue
        raw = cfg[k]
        if isinstance(default, bool):
            out[k] = bool(raw)
        elif isinstance(default, (int, float)):
            try:
                out[k] = type(default)(float(raw)) if str(raw).strip() != "" else default
            except ValueError:
                raise ValueError("%s must be a number" % k)
        else:
            out[k] = str(raw).strip()
    out["place_tc"] = out["place_tc"] or DEFAULTS["place_tc"]
    out["every"], out["subdivide"] = max(1, out["every"]), max(1, out["subdivide"])
    return out


def plan(cfg, data):
    cfg = clean(cfg)
    fps = fps_of(cfg)
    place = edl.tc_to_frames(cfg["place_tc"], fps)
    dur = data["duration"]
    lo, hi = (range_seconds(cfg[k], place, fps) for k in ("range_from", "range_to"))
    lo = 0.0 if lo is None else max(0.0, lo)
    hi = dur if hi is None else min(dur, hi)
    if hi <= lo:
        raise ValueError("range end must be after range start")
    clip = core.Clip(place, place + int(dur * fps) + 1, 0.0)
    rng = (place + round(lo * fps), place + round(hi * fps))
    existing = edl.read_marker_frames(cfg["existing_edl"], fps)
    times = core.thin_beats(data["times"], cfg["every"], cfg["phase"], cfg["subdivide"])
    frames = core.to_timeline_frames(times, fps, clip, cfg["offset_frames"])
    opts = core.Options(cfg["every"], cfg["phase"], cfg["subdivide"], cfg["offset_frames"],
                        cfg["min_gap_frames"], cfg["tolerance_frames"], cfg["skip_existing"],
                        False, cfg["max_markers"])
    result = core.plan_markers(frames, existing, [], rng, opts)
    summary = {"tempo": data.get("tempo"), "range": [lo, hi], "fps": fps, "place": place,
               "add": len(result.add), "skipped_existing": len(result.skipped_existing),
               "skipped_gap": len(result.skipped_gap),
               "times": [round((f - place) / fps, 4) for f in result.add]}
    return summary, result


def compute(cfg, analyze_fn):
    if not cfg.get("audio") or not os.path.exists(cfg["audio"]):
        raise ValueError("choose an existing audio file")
    return plan(cfg, analyze_fn(cfg["audio"]))


def edl_text(result, cfg, fps):
    cfg = clean(cfg)
    markers = [(f, cfg["color"], cfg["name"].replace("{n}", str(n))) for n, f in enumerate(result.add, 1)]
    return edl.format_markers("Downbeat", markers, fps)
