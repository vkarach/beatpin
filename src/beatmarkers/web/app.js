"use strict";
const $ = (s) => document.querySelector(s);
const PEAKS_PER_SEC = 50;
const ANALYSIS_KEYS = new Set(["mode", "bpm", "tightness", "sensitivity"]);
const state = { id: null, name: "", data: null, view: [0, 1], sel: null, playhead: 0, summary: null, existing: "", resetView: false };
const inputs = [...document.querySelectorAll("[data-key]")];
const canvas = $("#wave");
const ctx = canvas.getContext("2d");
const audio = new Audio();
let audioCtx = null;
let playEnd = 0;
let drag = null;
let raf = 0;
let colors = {};
let ready = false;

const debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

function parseTime(text) {
  text = text.trim().replace(",", ".");
  if (!text) return null;
  const m = /^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(text);
  if (!m) return NaN;
  if (m[1] !== undefined && m[2] !== undefined) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  if (m[1] !== undefined) return +m[1] * 60 + +m[3];
  return +m[3];
}

function fmt(sec) {
  sec = Math.max(0, sec);
  const m = Math.floor(sec / 60);
  return m + ":" + (sec - m * 60).toFixed(2).padStart(5, "0");
}

function cfg() {
  const c = { id: state.id, existing_edl: state.existing };
  for (const el of inputs) c[el.dataset.key] = el.type === "checkbox" ? el.checked : el.value;
  return c;
}

function setStatus(text, kind = "") {
  const el = $("#status");
  el.textContent = text;
  el.className = kind;
}

async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function summaryText(s) {
  const parts = [s.add + " markers", fmt(s.range[0]) + " - " + fmt(s.range[1])];
  if (s.tempo) parts.push(Math.round(s.tempo) + " BPM");
  if (s.skipped_existing) parts.push(s.skipped_existing + " skipped (existing marker)");
  if (s.skipped_gap) parts.push(s.skipped_gap + " skipped (min gap)");
  return parts.join("  |  ");
}

let aSeq = 0;
async function analyze() {
  if (!state.id) return;
  const seq = ++aSeq;
  setStatus("Analyzing...", "busy");
  try {
    const d = await api("/api/analyze", cfg());
    if (seq !== aSeq) return;
    state.data = d;
    if (state.resetView) { state.view = [0, d.duration]; state.resetView = false; }
    $("#generate").disabled = false;
    plan();
  } catch (e) {
    if (seq === aSeq) setStatus(e.message, "error");
  }
}

let pSeq = 0;
async function plan() {
  if (!state.data) return;
  const seq = ++pSeq;
  try {
    const s = await api("/api/plan", cfg());
    if (seq !== pSeq) return;
    state.summary = s;
    const typed = $("[data-key=range_from]").value.trim() || $("[data-key=range_to]").value.trim();
    state.sel = typed ? s.range : null;
    setStatus(summaryText(s));
  } catch (e) {
    if (seq !== pSeq) return;
    state.summary = null;
    state.sel = null;
    setStatus(e.message, "error");
  }
  draw();
}
const planSoon = debounce(plan, 120);
const analyzeSoon = debounce(analyze, 500);

async function loadFile(file) {
  if (!file) return;
  stop();
  setStatus("Uploading " + file.name + "...", "busy");
  state.name = file.name;
  $("#fileName").textContent = file.name;
  $("#clearFile").hidden = false;
  URL.revokeObjectURL(audio.src);
  audio.src = URL.createObjectURL(file);
  state.data = null;
  state.summary = null;
  state.sel = null;
  state.playhead = 0;
  state.resetView = true;
  $("[data-key=range_from]").value = "";
  $("[data-key=range_to]").value = "";
  $("#generate").disabled = true;
  draw();
  try {
    const r = await fetch("/api/upload?name=" + encodeURIComponent(file.name), { method: "POST", body: file });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    state.id = j.id;
    analyze();
  } catch (e) {
    setStatus(e.message, "error");
  }
}

function closeFile() {
  stop();
  audio.removeAttribute("src");
  audio.load();
  Object.assign(state, { id: null, name: "", data: null, summary: null, sel: null, playhead: 0, view: [0, 1] });
  $("[data-key=range_from]").value = "";
  $("[data-key=range_to]").value = "";
  $("#fileName").textContent = "";
  $("#clearFile").hidden = true;
  $("#generate").disabled = true;
  $("#audioFile").value = "";
  setStatus("Open an audio file to start");
  draw();
  save();
}

async function generate() {
  try {
    const r = await api("/api/edl", cfg());
    const blob = new Blob([r.text], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = state.name.replace(/\.[^.]+$/, "") + ".beatmarkers.edl";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setStatus(r.count + " markers saved to Downloads. In Resolve: File > Import > Timeline Markers from EDL...");
  } catch (e) {
    setStatus(e.message, "error");
  }
}

const w = () => canvas.clientWidth;
const h = () => canvas.clientHeight;
const px = (t) => ((t - state.view[0]) / (state.view[1] - state.view[0])) * w();
const tx = (x) => state.view[0] + (x / Math.max(1, w())) * (state.view[1] - state.view[0]);
const dur = () => (state.data ? state.data.duration : 0);

function niceStep(span) {
  const raw = span / 8;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const k of [1, 2, 5, 10]) if (k * p >= raw) return k * p;
  return 10 * p;
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const W = w(), H = h();
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!state.data) {
    ctx.fillStyle = colors.sub;
    ctx.textAlign = "center";
    ctx.font = "18px system-ui, sans-serif";
    ctx.fillText("Open or drop an audio file", W / 2, H / 2);
    return;
  }
  const [v0, v1] = state.view;
  if (state.sel) {
    ctx.fillStyle = colors.raised;
    ctx.fillRect(px(state.sel[0]), 0, px(state.sel[1]) - px(state.sel[0]), H);
  }
  const pk = state.data.peaks, mid = H / 2 + 6;
  const sx0 = state.sel ? px(state.sel[0]) : 0, sx1 = state.sel ? px(state.sel[1]) : 0;
  for (let x = 0; x < W; x++) {
    ctx.fillStyle = state.sel && x >= sx0 && x <= sx1 ? colors.light : colors.wave;
    const a = Math.floor(tx(x) * PEAKS_PER_SEC);
    const b = Math.max(a + 1, Math.floor(tx(x + 1) * PEAKS_PER_SEC));
    let m = 0;
    for (let i = Math.max(0, a); i < Math.min(pk.length, b); i++) if (pk[i] > m) m = pk[i];
    const amp = m * (H / 2 - 22);
    ctx.fillRect(x, mid - amp, 1, amp * 2 + 1);
  }
  const marks = state.summary ? state.summary.times : state.data.times;
  const dense = marks.length > 1 && (w() / (v1 - v0)) * ((marks[marks.length - 1] - marks[0]) / marks.length) < 6;
  ctx.fillStyle = colors.text;
  for (const t of marks) if (t >= v0 && t <= v1) ctx.fillRect(Math.round(px(t)), dense ? H - 10 : 22, 1, dense ? 10 : H - 22);
  const step = niceStep(v1 - v0);
  ctx.fillStyle = colors.sub;
  ctx.font = "13px system-ui, sans-serif";
  ctx.textAlign = "left";
  for (let t = Math.ceil(v0 / step) * step; t <= v1; t += step) {
    ctx.fillRect(px(t), 0, 1, 10);
    ctx.fillText(fmt(t), px(t) + 4, 15);
  }
  if (state.sel) {
    ctx.fillStyle = colors.accent;
    ctx.fillRect(px(state.sel[0]) - 1, 0, 3, H);
    ctx.fillRect(px(state.sel[1]) - 1, 0, 3, H);
  }
  ctx.fillStyle = colors.deep;
  ctx.fillRect(px(state.playhead) - 1, 0, 2, H);
  $("#clock").textContent = fmt(state.playhead);
  if (ready) saveSoon();
}

function setSel(a, b) {
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(dur(), Math.max(a, b));
  state.sel = [lo, hi];
  $("[data-key=range_from]").value = lo.toFixed(2);
  $("[data-key=range_to]").value = hi.toFixed(2);
  planSoon();
  draw();
}

function clearSel() {
  state.sel = null;
  $("[data-key=range_from]").value = "";
  $("[data-key=range_to]").value = "";
  planSoon();
  draw();
}

function hitEdge(x) {
  if (!state.sel) return null;
  if (Math.abs(x - px(state.sel[0])) < 7) return 0;
  if (Math.abs(x - px(state.sel[1])) < 7) return 1;
  return null;
}

const localX = (e) => e.clientX - canvas.getBoundingClientRect().left;

canvas.addEventListener("pointerdown", (e) => {
  if (!state.data) return;
  canvas.setPointerCapture(e.pointerId);
  const x = localX(e);
  if (e.button === 1 || e.button === 2) { drag = { type: "pan", x0: x, view: [...state.view] }; return; }
  const edge = hitEdge(x);
  drag = edge !== null ? { type: "edge", edge } : { type: "new", t0: tx(x), x0: x, moved: false };
});

canvas.addEventListener("pointermove", (e) => {
  if (!state.data) return;
  const x = localX(e);
  if (!drag) { canvas.style.cursor = hitEdge(x) !== null ? "ew-resize" : "crosshair"; return; }
  if (drag.type === "pan") {
    const span = drag.view[1] - drag.view[0];
    const dt = Math.max(-drag.view[0], Math.min(dur() - drag.view[1], ((drag.x0 - x) / w()) * span));
    state.view = [drag.view[0] + dt, drag.view[1] + dt];
    draw();
  } else if (drag.type === "edge") {
    const t = tx(x);
    const other = state.sel[1 - drag.edge];
    setSel(t, other);
    drag.edge = t < other ? drag.edge : 1 - drag.edge;
  } else if (Math.abs(x - drag.x0) > 3) {
    drag.moved = true;
    setSel(drag.t0, tx(x));
  }
});

canvas.addEventListener("pointerup", () => {
  if (drag && drag.type === "new" && !drag.moved) {
    state.playhead = Math.max(0, Math.min(dur(), drag.t0));
    if (audio.src) audio.currentTime = state.playhead;
    draw();
  }
  drag = null;
});

canvas.addEventListener("dblclick", clearSel);
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

function zoomAt(t, k) {
  const [v0, v1] = state.view;
  const span = Math.min(dur(), Math.max(1, (v1 - v0) * k));
  const a = Math.max(0, Math.min(dur() - span, t - ((t - v0) * span) / (v1 - v0)));
  state.view = [a, a + span];
  draw();
}

canvas.addEventListener("wheel", (e) => {
  if (!state.data) return;
  e.preventDefault();
  const [v0, v1] = state.view;
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    const span = v1 - v0;
    const dt = Math.max(-v0, Math.min(dur() - v1, ((e.deltaX || e.deltaY) / w()) * span));
    state.view = [v0 + dt, v1 + dt];
    draw();
  } else {
    zoomAt(tx(localX(e)), e.deltaY < 0 ? 0.8 : 1.25);
  }
}, { passive: false });

$("#zoomIn").addEventListener("click", () => state.data && zoomAt((state.view[0] + state.view[1]) / 2, 0.6));
$("#zoomOut").addEventListener("click", () => state.data && zoomAt((state.view[0] + state.view[1]) / 2, 1.6));
$("#fit").addEventListener("click", () => { if (state.data) { state.view = [0, dur()]; draw(); } });
$("#clearSel").addEventListener("click", clearSel);

function lowerBound(arr, v) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
  return lo;
}

function click() {
  audioCtx = audioCtx || new AudioContext();
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = 1800;
  g.gain.setValueAtTime(0.4, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.05);
  o.connect(g).connect(audioCtx.destination);
  o.start();
  o.stop(audioCtx.currentTime + 0.06);
}

let lastT = 0;
function loop() {
  const t = audio.currentTime;
  if ($("#tick").checked && state.summary && t > lastT) {
    const ts = state.summary.times;
    const i = lowerBound(ts, lastT);
    if (i < ts.length && ts[i] <= t && t - lastT < 0.2) click();
  }
  lastT = t;
  state.playhead = t;
  if (t >= playEnd) { stop(true); return; }
  if (t > state.view[1] || t < state.view[0]) {
    const span = state.view[1] - state.view[0];
    const a = Math.max(0, Math.min(dur() - span, t - span * 0.1));
    state.view = [a, a + span];
  }
  draw();
  raf = requestAnimationFrame(loop);
}

function play() {
  if (!state.data || !audio.src) return;
  audioCtx = audioCtx || new AudioContext();
  audioCtx.resume();
  const [lo, hi] = state.sel || [0, dur()];
  let start = state.playhead;
  if (start < lo || start >= hi - 0.05) start = lo;
  playEnd = hi;
  audio.currentTime = start;
  lastT = start;
  audio.play();
  $("#play").textContent = "Pause";
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

function stop(ended = false) {
  cancelAnimationFrame(raf);
  audio.pause();
  if (ended) state.playhead = state.sel ? state.sel[0] : 0;
  $("#play").textContent = "Play";
  draw();
}

const togglePlay = () => (audio.paused ? play() : stop());
$("#play").addEventListener("click", togglePlay);
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !/^(INPUT|SELECT|TEXTAREA|BUTTON|SUMMARY)$/.test(document.activeElement.tagName)) {
    e.preventDefault();
    togglePlay();
  }
});

$("#audioFile").addEventListener("change", (e) => loadFile(e.target.files[0]));
$("#generate").addEventListener("click", generate);
$("#clearFile").addEventListener("click", closeFile);
$("#existingFile").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  state.existing = f ? await f.text() : "";
  $("#clearExisting").hidden = !f;
  planSoon();
});
$("#clearExisting").addEventListener("click", () => {
  $("#existingFile").value = "";
  state.existing = "";
  $("#clearExisting").hidden = true;
  planSoon();
});

let dragDepth = 0;
addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("#drop").hidden = false; });
addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("#drop").hidden = true; } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("#drop").hidden = true;
  loadFile(e.dataTransfer.files[0]);
});

const saveSoon = debounce(() => save(), 300);

function save() {
  const c = cfg();
  const out = {};
  for (const k of Object.keys(c)) if (k !== "id" && k !== "existing_edl") out[k] = c[k];
  localStorage.setItem("bm.cfg", JSON.stringify(out));
  localStorage.setItem("bm.file", JSON.stringify({ id: state.id, name: state.name, playhead: state.playhead, view: state.view }));
}

for (const el of inputs) {
  el.addEventListener("input", () => {
    save();
    if (ANALYSIS_KEYS.has(el.dataset.key)) analyzeSoon();
    else planSoon();
  });
}

new ResizeObserver(draw).observe(canvas);
addEventListener("pagehide", () => stop());

function readColors() {
  const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  colors = {
    raised: "color-mix(in srgb, " + v("--accent") + " 16%, " + v("--surface") + ")",
    light: v("--accent"), wave: v("--wave"), sub: v("--ink-muted"),
    accent: v("--accent"), deep: v("--ink"), text: v("--ink"),
  };
}

async function init() {
  readColors();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readColors(); draw(); });
  const meta = await (await fetch("/api/defaults")).json();
  for (const f of meta.fps) $("#fps").add(new Option(f, f));
  for (const c of meta.colors) $("#color").add(new Option(c, c));
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("bm.cfg") || "{}"); } catch { saved = {}; }
  const vals = { ...meta.defaults, ...saved };
  for (const el of inputs) {
    const v = vals[el.dataset.key];
    if (v === undefined) continue;
    if (el.type === "checkbox") el.checked = !!v;
    else el.value = v;
  }
  const f = JSON.parse(localStorage.getItem("bm.file") || "null");
  if (f && f.id) {
    state.id = f.id;
    state.name = f.name;
    state.playhead = f.playhead || 0;
    if (f.view && f.view[1] > f.view[0]) state.view = f.view; else state.resetView = true;
    $("#fileName").textContent = f.name;
    $("#clearFile").hidden = false;
    audio.src = "/api/audio?id=" + f.id;
    analyze();
  }
  ready = true;
  draw();
  const ping = () => fetch("/api/ping", { method: "POST" }).catch(() => {});
  ping();
  setInterval(ping, 5000);
}
init();
