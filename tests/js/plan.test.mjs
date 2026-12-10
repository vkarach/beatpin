import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, clean, edlText, framesToTc, parseTime, plan, planMarkers, readMarkerFrames, tcToFrames, thinBeats, toTimelineFrames, formatMarkers, fieldError, rangeText, typedTimecode } from "../../src/beatmarkers/web/plan.js";
import { peakBetween, resolveDelay, wave, wavBytes, SR } from "../../src/beatmarkers/web/audio.js";

const data = () => ({
  layers: { beats: Array.from({ length: 20 }, (_, i) => i * 0.5), bass: [0, 0.25, 0.75, 1.25], offbeats: [0.25, 0.7, 0.9], onsets: [0, 0.35] },
  tempo: 120, duration: 10,
});
const cfg = (o = {}) => ({ ...DEFAULTS, ...o });

test("thin every, phase and subdivide", () => {
  const t = [0, 1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(thinBeats(t, 4), [0, 4]);
  assert.deepEqual(thinBeats(t, 4, 1), [1, 5]);
  assert.deepEqual(thinBeats([0, 1, 2], 1, 0, 2), [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(thinBeats([0, 1, 2, 3], 2, 0, 2), [0, 1, 2]);
});

test("timeline frames map and clip", () => {
  assert.deepEqual(toTimelineFrames([9, 10, 11, 12, 20], 25, { start: 100, end: 200, srcStart: 10 }), [100, 125, 150]);
  assert.deepEqual(toTimelineFrames([1], 25, { start: 0, end: 100, srcStart: 0 }, -2), [23]);
});

test("planMarkers skips existing, honors tolerance, range, gap and max", () => {
  const o = { tolerance: 0, skipExisting: true, minGap: 0, maxMarkers: 0 };
  let p = planMarkers([10, 20, 30], [20], [0, 100], o);
  assert.deepEqual(p.add, [10, 30]);
  assert.deepEqual(p.skippedExisting, [20]);
  assert.deepEqual(planMarkers([10, 20, 30], [21], [0, 100], { ...o, tolerance: 2 }).add, [10, 30]);
  assert.deepEqual(planMarkers([5, 15, 25], [], [10, 20], o).add, [15]);
  p = planMarkers([0, 3, 10, 12, 30], [], [0, 100], { ...o, minGap: 5, maxMarkers: 2 });
  assert.deepEqual(p.add, [0, 10]);
  assert.deepEqual(p.skippedGap, [3, 12]);
  assert.deepEqual(planMarkers([10], [10], [0, 100], { ...o, skipExisting: false }).add, [10]);
});

test("basic plan places beats from the timecode", () => {
  const { summary, result } = plan(cfg(), data());
  assert.equal(summary.add, 20);
  assert.equal(result.add[0], 90000);
  assert.ok([90012, 90013].includes(result.add[1]));
  assert.equal(summary.times[0], 0);
});

test("resolve delay shifts export, not preview", () => {
  const base = plan(cfg(), data());
  const shifted = plan(cfg(), { ...data(), resolve_delay: 0.04604 });
  assert.equal(shifted.result.add[0], 90000 + Math.round(0.04604 * 25));
  shifted.summary.times.forEach((t, i) => assert.ok(Math.abs(t - base.summary.times[i]) <= 0.04));
});

test("range is in song seconds", () => {
  const { result } = plan(cfg({ range_from: "2", range_to: "0:04" }), data());
  assert.ok(result.add.length && result.add.every((f) => f >= 90050 && f < 90100));
});

test("bad range and bad number are rejected", () => {
  assert.throws(() => plan(cfg({ range_from: "5", range_to: "2" }), data()), /range end/);
  assert.throws(() => plan(cfg({ range_from: "abc" }), data()), /bad time/);
  assert.throws(() => clean({ every: "x" }), /must be a number/);
});

test("clean handles empty numbers", () => {
  const c = clean({ every: "", bpm: "", subdivide: "0", offset_frames: "-3" });
  assert.equal(c.every, 1);
  assert.equal(c.bpm, 0);
  assert.equal(c.subdivide, 1);
  assert.equal(c.offset_frames, -3);
});

test("existing markers block", () => {
  const text = formatMarkers("t", [[90025, "Red", "manual"]], 25);
  const { result } = plan(cfg({ existing_edl: text }), data());
  assert.ok(!result.add.includes(90025));
});

test("edl round trip", () => {
  const c = cfg({ every: 10, name_beats: "B{n}" });
  const { summary, result } = plan(c, data());
  const text = edlText(result, c, summary.fps);
  assert.ok(text.includes("|C:ResolveColorBlue |M:B1 |D:1"));
  assert.deepEqual(readMarkerFrames(text, 25), result.add);
});

test("layers have own color and name and never double", () => {
  const c = cfg({ use_bass: true, use_offbeats: true, use_onsets: true });
  const { summary, result } = plan(c, data());
  assert.equal(result.layers.beats[0], 90000);
  assert.ok(!result.layers.bass.includes(90000) && !result.layers.onsets.includes(90000));
  assert.equal(new Set(result.add).size, result.add.length);
  assert.deepEqual(result.add, [...result.add].sort((a, b) => a - b));
  assert.equal(Object.values(summary.layers).reduce((n, v) => n + v.add, 0), summary.add);
  const text = edlText(result, c, 25);
  for (const s of ["ResolveColorRed |M:Bass 1", "ResolveColorCyan |M:Offbeat 1", "ResolveColorYellow |M:Onset 1"]) assert.ok(text.includes(s));
});

test("near markers of one sound go to one layer", () => {
  const d = { layers: { beats: [1, 2], bass: [1.04, 1.5], onsets: [0.98, 2.2] }, tempo: 120, duration: 10 };
  const { result } = plan(cfg({ use_bass: true, use_onsets: true }), d);
  assert.equal(result.layers.beats.length, 2);
  assert.equal(result.layers.bass.length, 1);
  assert.equal(result.layers.onsets.length, 1);
});

test("disabled layer is skipped and max markers counts all layers", () => {
  const a = plan(cfg({ use_beats: false, use_bass: true }), data());
  assert.deepEqual(Object.keys(a.summary.layers), ["bass"]);
  assert.equal(a.summary.add, 4);
  const b = plan(cfg({ use_bass: true, max_markers: 5 }), data());
  assert.equal(b.summary.add, 5);
  assert.equal(Object.values(b.result.layers).reduce((n, v) => n + v.length, 0), 5);
});

test("timecodes", () => {
  assert.equal(framesToTc(90125, 25), "01:00:05:00");
  assert.equal(tcToFrames("01:00:05:00", 25), 90125);
  assert.equal(tcToFrames("01:00:05;10", 29.97), 3600 * 30 + 5 * 30 + 10);
  assert.throws(() => tcToFrames("1:2", 25), /bad timecode/);
});

test("parseTime", () => {
  assert.equal(parseTime(""), null);
  assert.equal(parseTime("124"), 124);
  assert.equal(parseTime("2:04.5"), 124.5);
  assert.equal(parseTime("1:02:04"), 3724);
});

test("wave bins and peak scaling", () => {
  const y = new Float32Array(1000);
  y[500] = -0.5;
  const w = wave(y);
  assert.equal(w.peak.length, Math.ceil(1000 / 110));
  assert.equal(Math.max(...w.peak), 255);
  assert.ok(Math.abs(w.rate - SR / 110) < 1e-9);
});

test("resolveDelay reads the LAME header of a 44.1 kHz stereo mp3", () => {
  const head = new Uint8Array(512);
  head.set([0xff, 0xfb, 0x90, 0x00], 0);
  head.set([...Buffer.from("Info")], 36);
  head[43] = 0x0f;
  head.set([...Buffer.from("Lavf62.12.")], 156);
  head[156 + 21] = 0x23;
  head[156 + 22] = 0x10;
  assert.ok(Math.abs(resolveDelay(head) - (2 * (0x231 + 529)) / 44100) < 1e-9);
  assert.equal(resolveDelay(new Uint8Array(512)), 0);
});

test("typed timecode gets colons", () => {
  assert.equal(typedTimecode("123213"), "12:32:13");
  assert.equal(typedTimecode("01000000999"), "01:00:00:00");
  assert.equal(typedTimecode("1", true), "01:");
  assert.equal(typedTimecode("01:0"), "01:0");
});

test("field errors explain what is wrong", () => {
  const cfg = { fps: "25", place_tc: "01:00:00:00", range_from: "", range_to: "" };
  assert.equal(fieldError("place_tc", cfg), "");
  assert.match(fieldError("place_tc", { ...cfg, place_tc: "12:32:13" }), /HH:MM:SS:FF/);
  assert.match(fieldError("place_tc", { ...cfg, place_tc: "01:00:00:30" }), /Frames go up to 24/);
  assert.match(fieldError("range_from", { ...cfg, range_from: "abc" }), /Use 90/);
  assert.match(fieldError("range_to", { ...cfg, range_from: "1:00", range_to: "30" }), /after the start/);
});

test("+N in To counts from From", () => {
  const cfg = { ...DEFAULTS, range_from: "1", range_to: "+2" };
  assert.deepEqual(plan(cfg, data()).summary.range, [1, 3]);
  assert.equal(fieldError("range_to", cfg), "");
  assert.match(fieldError("range_to", { ...cfg, range_to: "+0" }), /more than 0/);
  assert.match(fieldError("range_to", { ...cfg, range_to: "+" }), /Use 90/);
});

test("moving the range keeps the typed format", () => {
  const cfg = (range_from, range_to) => ({ fps: "25", place_tc: "01:00:00:00", range_from, range_to });
  assert.deepEqual(rangeText(cfg("", ""), null, 5, 75.5), ["0:05", "1:15.5"]);
  assert.deepEqual(rangeText(cfg("10", "20"), [10, 20], 10, 25.25), ["10", "25.25"]);
  assert.deepEqual(rangeText(cfg("1:00", "+15"), [60, 75], 62, 75), ["1:02", "+13"]);
  assert.deepEqual(rangeText(cfg("0:01:00", ""), [60, 90], 61, 90), ["0:01:01", ""]);
  assert.deepEqual(rangeText(cfg("01:00:10:00", "01:00:20:00"), [10, 20], 12, 20), ["01:00:12:00", "01:00:20:00"]);
});

test("waveform shape does not jump between zoom steps", () => {
  const pk = Uint8Array.from({ length: 400 }, (_, i) => (i * 97) % 256);
  for (let p = 0; p < 300; p += 1.37) {
    assert.ok(Math.abs(peakBetween(pk, p, p + 0.999) - peakBetween(pk, p, p + 1.001)) < 0.01);
  }
});

test("wavBytes writes interleaved 16-bit PCM with a matching header", () => {
  const v = new DataView(wavBytes([Float32Array.of(0, 1), Float32Array.of(-1, 2)], 48000));
  const tag = (at) => String.fromCharCode(...new Uint8Array(v.buffer, at, 4));
  assert.deepEqual([tag(0), tag(8), tag(36)], ["RIFF", "WAVE", "data"]);
  assert.deepEqual([v.getUint16(22, true), v.getUint32(24, true), v.getUint32(40, true)], [2, 48000, 8]);
  assert.deepEqual([44, 46, 48, 50].map((at) => v.getInt16(at, true)), [0, -32767, 32767, 32767]);
});
