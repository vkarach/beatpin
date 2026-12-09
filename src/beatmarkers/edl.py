import re

FPS_PRESETS = {"23.976": 23.976, "24": 24.0, "25": 25.0, "29.97": 29.97, "30": 30.0,
               "50": 50.0, "59.94": 59.94, "60": 60.0}
_TC = re.compile(r"^(\d+):(\d+):(\d+)[:;](\d+)$")


def nominal(fps):
    return int(round(fps))


def tc_to_frames(tc, fps):
    m = _TC.match(tc.strip())
    if not m:
        raise ValueError("bad timecode: %r (expected HH:MM:SS:FF)" % tc)
    h, mi, s, f = (int(x) for x in m.groups())
    n = nominal(fps)
    if mi > 59 or s > 59 or f >= n:
        raise ValueError("bad timecode %r: frames must be 0-%d at %s fps" % (tc, n - 1, fps))
    return ((h * 60 + mi) * 60 + s) * n + f


def frames_to_tc(frames, fps):
    n = nominal(fps)
    s, f = divmod(int(frames), n)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return "%02d:%02d:%02d:%02d" % (h, m, s, f)


def format_markers(title, markers, fps):
    lines = ["TITLE: %s" % title, "FCM: NON-DROP FRAME", ""]
    for i, (frame, color, name) in enumerate(markers, 1):
        a, b = frames_to_tc(frame, fps), frames_to_tc(frame + 1, fps)
        lines.append("%03d  001      V     C        %s %s %s %s  " % (i, a, b, a, b))
        lines.append(" |C:ResolveColor%s |M:%s |D:1" % (color, name.replace("|", "/")))
        lines.append("")
    return "\r\n".join(lines).encode("ascii", "replace").decode("ascii")


def read_marker_frames(text, fps):
    out = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 8 and parts[0].isdigit() and _TC.match(parts[6]):
            out.append(tc_to_frames(parts[6], fps))
    return out
