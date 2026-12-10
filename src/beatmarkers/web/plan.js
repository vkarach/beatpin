export const FPS = { "23.976": 23.976, "24": 24, "25": 25, "29.97": 29.97, "30": 30, "50": 50, "59.94": 59.94, "60": 60 };
export const COLORS = ["Blue", "Cyan", "Green", "Yellow", "Red", "Pink", "Purple", "Fuchsia", "Rose",
  "Lavender", "Sky", "Mint", "Lemon", "Sand", "Cocoa", "Cream"];
export const LAYERS = ["beats", "offbeats", "bass", "onsets"];
export const DEFAULTS = {
  fps: "25", place_tc: "01:00:00:00", range_from: "", range_to: "", existing_edl: "",
  every: 1, phase: 0, subdivide: 1, offset_frames: 0, min_gap_frames: 0, tolerance_frames: 0,
  skip_existing: true, max_markers: 0, bpm: 0, tightness: 100, sensitivity: 0.5,
  use_beats: true, color_beats: "Blue", name_beats: "Beat {n}",
  use_offbeats: false, color_offbeats: "Cyan", name_offbeats: "Offbeat {n}",
  use_bass: false, color_bass: "Red", name_bass: "Bass {n}",
  use_onsets: false, color_onsets: "Yellow", name_onsets: "Onset {n}",
};
const INT_KEYS = new Set(["every", "phase", "subdivide", "offset_frames", "min_gap_frames", "tolerance_frames", "max_markers"]);
const PRIORITY = ["beats", "bass", "offbeats", "onsets"];
const SAME_SOUND_SEC = 0.1;
const TC = /^(\d+):(\d+):(\d+)[:;](\d+)$/;
const TIME = /^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/;

const round4 = (x) => Math.round(x * 1e4) / 1e4;
const nominal = (fps) => roundEven(fps);

function roundEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

export function parseTime(text) {
  text = String(text).trim().replace(",", ".");
  if (!text) return null;
  const m = TIME.exec(text);
  if (!m) throw new Error(`bad time '${text}' (use seconds, m:ss or h:mm:ss)`);
  if (m[1] !== undefined && m[2] !== undefined) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  if (m[1] !== undefined) return +m[1] * 60 + +m[3];
  return +m[3];
}

export function tcToFrames(tc, fps) {
  const m = TC.exec(tc.trim());
  if (!m) throw new Error(`bad timecode: '${tc}' (expected HH:MM:SS:FF)`);
  const [h, mi, s, f] = m.slice(1).map(Number);
  const n = nominal(fps);
  if (mi > 59 || s > 59 || f >= n) throw new Error(`bad timecode '${tc}': frames must be 0-${n - 1} at ${fps} fps`);
  return ((h * 60 + mi) * 60 + s) * n + f;
}

export function typedTimecode(text, separator = false) {
  let digits = text.replace(/\D/g, "");
  if (separator && digits.length % 2) digits = digits.slice(0, -1) + "0" + digits.slice(-1);
  const out = digits.slice(0, 8).match(/\d{1,2}/g)?.join(":") ?? "";
  return separator && out && digits.length < 8 ? out + ":" : out;
}

export function fieldError(key, cfg) {
  const text = String(cfg[key] ?? "").trim();
  if (!text) return "";
  const relative = key === "range_to" && text.startsWith("+");
  const body = relative ? text.slice(1).trim() : text;
  const fps = fpsOf(cfg), isTc = key === "place_tc" || body.split(":").length === 4;
  if (isTc) {
    const m = TC.exec(body);
    if (!m) return "Use HH:MM:SS:FF, like 01:00:00:00";
    if (+m[2] > 59 || +m[3] > 59) return "Minutes and seconds go up to 59";
    if (+m[4] >= nominal(fps)) return `Frames go up to ${nominal(fps) - 1} at ${cfg.fps} fps`;
    if (key === "place_tc") return "";
  }
  let place = 0;
  try { place = tcToFrames(cfg.place_tc || DEFAULTS.place_tc, fps); } catch {}
  let end;
  try { end = relative ? spanSeconds(body, fps) : rangeSeconds(text, place, fps); } catch {
    return "Use 90, 1:30 or HH:MM:SS:FF";
  }
  if (relative) return end > 0 ? "" : "Length must be more than 0";
  if (key !== "range_to") return "";
  let start = null;
  try { start = rangeSeconds(cfg.range_from ?? "", place, fps); } catch {}
  return start !== null && end <= start ? "End must be after the start" : "";
}

export function framesToTc(frames, fps) {
  const n = nominal(fps);
  const total = Math.trunc(frames);
  const f = total % n, secs = Math.floor(total / n);
  const s = secs % 60, mins = Math.floor(secs / 60);
  const pad = (v) => String(v).padStart(2, "0");
  return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}:${pad(s)}:${pad(f)}`;
}

export function formatMarkers(title, markers, fps) {
  const lines = [`TITLE: ${title}`, "FCM: NON-DROP FRAME", ""];
  markers.forEach(([frame, color, name], i) => {
    const a = framesToTc(frame, fps), b = framesToTc(frame + 1, fps);
    lines.push(`${String(i + 1).padStart(3, "0")}  001      V     C        ${a} ${b} ${a} ${b}  `);
    lines.push(` |C:ResolveColor${color} |M:${name.replaceAll("|", "/")} |D:1`, "");
  });
  return lines.join("\r\n").replace(/[^\x00-\x7f]/g, "?");
}

export function readMarkerFrames(text, fps) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 8 && /^\d+$/.test(parts[0]) && TC.test(parts[6])) out.push(tcToFrames(parts[6], fps));
  }
  return out;
}

export function clean(cfg) {
  const out = { ...DEFAULTS };
  for (const [k, def] of Object.entries(DEFAULTS)) {
    if (!(k in cfg)) continue;
    const raw = cfg[k];
    if (typeof def === "boolean") out[k] = !!raw;
    else if (typeof def === "number") {
      if (String(raw).trim() === "") continue;
      const v = Number(raw);
      if (Number.isNaN(v)) throw new Error(`${k} must be a number`);
      out[k] = INT_KEYS.has(k) ? Math.trunc(v) : v;
    } else out[k] = String(raw).trim();
  }
  out.place_tc = out.place_tc || DEFAULTS.place_tc;
  out.every = Math.max(1, out.every);
  out.subdivide = Math.max(1, out.subdivide);
  return out;
}

const fpsOf = (cfg) => FPS[String(cfg.fps)] ?? Number(cfg.fps);

function rangeSeconds(text, place, fps) {
  text = String(text).trim();
  if (text.split(":").length === 4) return (tcToFrames(text, fps) - place) / fps;
  return parseTime(text);
}

function spanSeconds(text, fps) {
  text = String(text).trim();
  const sec = text.split(":").length === 4 ? tcToFrames(text, fps) / fps : parseTime(text);
  if (sec === null) throw new Error("add a length after +");
  return sec;
}

function rangeBounds(from, to, place, fps) {
  const lo = rangeSeconds(from, place, fps);
  to = String(to).trim();
  return [lo, to.startsWith("+") ? Math.max(0, lo ?? 0) + spanSeconds(to.slice(1), fps) : rangeSeconds(to, place, fps)];
}

function formatTime(sec, like, place, fps) {
  const parts = like.split(":").length;
  if (parts === 4) return framesToTc(place + roundEven(sec * fps), fps);
  const cs = Math.round(sec * 100);
  const plain = (v) => String(v / 100);
  if (like && parts === 1) return plain(cs);
  const pad = (v) => (v < 1000 ? "0" : "") + plain(v);
  const min = Math.floor(cs / 6000), rest = pad(cs % 6000);
  return parts === 3 ? `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}:${rest}` : `${min}:${rest}`;
}

export function rangeText(cfg, old, lo, hi) {
  const fps = fpsOf(cfg);
  let place = 0;
  try { place = tcToFrames(cfg.place_tc || DEFAULTS.place_tc, fps); } catch {}
  const from = String(cfg.range_from ?? "").trim(), to = String(cfg.range_to ?? "").trim();
  const same = (i, v) => !!old && Math.abs(old[i] - v) < 0.005;
  const start = same(0, lo) ? from : formatTime(lo, from || to.replace("+", ""), place, fps);
  if (to.startsWith("+")) {
    return [start, same(0, lo) && same(1, hi) ? to : "+" + formatTime(hi - lo, to.slice(1).trim() || "0", 0, fps)];
  }
  return [start, same(1, hi) ? to : formatTime(hi, to || from, place, fps)];
}

export function thinBeats(times, every = 1, phase = 0, subdivide = 1) {
  const out = [];
  times.forEach((t, i) => {
    if (i % every !== ((phase % every) + every) % every) return;
    out.push(t);
    if (subdivide > 1 && i + every < times.length) {
      const next = times[i + every];
      for (let k = 1; k < subdivide; k++) out.push(t + ((next - t) * k) / subdivide);
    }
  });
  return out;
}

export function toTimelineFrames(times, fps, clip, offset = 0) {
  const out = [];
  for (const t of times) {
    const f = clip.start + roundEven((t - clip.srcStart) * fps) + offset;
    if (f >= clip.start && f < clip.end) out.push(f);
  }
  return out;
}

function lowerBound(a, x) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export function planMarkers(frames, existing, [lo, hi], opts) {
  const blockers = [...existing].sort((a, b) => a - b);
  const plan = { add: [], skippedExisting: [], skippedGap: [] };
  const taken = [];
  for (const f of [...new Set(frames)].sort((a, b) => a - b)) {
    if (f < lo || f >= hi) continue;
    const i = lowerBound(blockers, f - opts.tolerance);
    if (opts.skipExisting && i < blockers.length && blockers[i] <= f + opts.tolerance) {
      plan.skippedExisting.push(f);
      continue;
    }
    if (opts.minGap && taken.length && f - taken[taken.length - 1] < opts.minGap) {
      plan.skippedGap.push(f);
      continue;
    }
    taken.push(f);
  }
  plan.add = opts.maxMarkers > 0 ? taken.slice(0, opts.maxMarkers) : taken;
  return plan;
}

export function plan(cfgIn, data) {
  const cfg = clean(cfgIn);
  const fps = fpsOf(cfg);
  const place = tcToFrames(cfg.place_tc, fps);
  const dur = data.duration;
  const [lo0, hi0] = rangeBounds(cfg.range_from, cfg.range_to, place, fps);
  const lo = lo0 === null ? 0 : Math.max(0, lo0);
  const hi = hi0 === null ? dur : Math.min(dur, hi0);
  if (hi <= lo) throw new Error("range end must be after range start");
  const delay = data.resolve_delay || 0;
  const clip = { start: place, end: place + Math.trunc(dur * fps) + 1, srcStart: -delay };
  const rng = [place + roundEven(lo * fps), place + roundEven(hi * fps)];
  const existing = readMarkerFrames(cfg.existing_edl, fps);
  const opts = { tolerance: cfg.tolerance_frames, skipExisting: cfg.skip_existing, minGap: cfg.min_gap_frames, maxMarkers: 0 };
  const taken = new Set(), per = {};
  const reach = Math.max(1, roundEven(SAME_SOUND_SEC * fps));
  for (const layer of PRIORITY) {
    if (!cfg["use_" + layer] || !(layer in data.layers)) continue;
    let times = data.layers[layer];
    if (layer === "beats") times = thinBeats(times, cfg.every, cfg.phase, cfg.subdivide);
    let frames = toTimelineFrames(times, fps, clip, cfg.offset_frames);
    frames = frames.filter((f) => { for (let d = -reach; d <= reach; d++) if (taken.has(f + d)) return false; return true; });
    per[layer] = planMarkers(frames, existing, rng, opts);
    for (const f of per[layer].add) taken.add(f);
  }
  let merged = Object.entries(per).flatMap(([layer, r]) => r.add.map((f) => [f, layer]))
    .sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  if (cfg.max_markers > 0) merged = merged.slice(0, cfg.max_markers);
  const layers = Object.fromEntries(Object.keys(per).map((l) => [l, merged.filter(([, x]) => x === l).map(([f]) => f)]));
  const sec = (frames) => frames.map((f) => round4((f - place) / fps - delay));
  const sum = (key) => Object.values(per).reduce((n, r) => n + r[key].length, 0);
  const add = merged.map(([f]) => f);
  const summary = {
    tempo: data.tempo ?? null, range: [lo, hi], fps, place, add: add.length,
    skipped_existing: sum("skippedExisting"), skipped_gap: sum("skippedGap"), times: sec(add),
    layers: Object.fromEntries(Object.entries(layers).map(([l, fr]) => [l, { add: fr.length, times: sec(fr) }])),
  };
  return { summary, result: { add, layers } };
}

export function edlText(result, cfgIn, fps) {
  const cfg = clean(cfgIn);
  const markers = Object.entries(result.layers).flatMap(([layer, frames]) =>
    frames.map((f, i) => [f, cfg["color_" + layer], cfg["name_" + layer].replaceAll("{n}", String(i + 1))]));
  markers.sort((a, b) => a[0] - b[0]);
  return formatMarkers("Beatpin", markers, fps);
}
