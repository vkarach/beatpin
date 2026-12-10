import { COLORS, DEFAULTS, FPS, LAYERS, edlText, fieldError, plan as planOf, rangeText, typedTimecode } from "./plan.js";
import { SR, decodeFile, fileDelay, forgetFile, saveFile, saveResult, savedFile, savedResult, toPcm16, wave } from "./audio.js";
import { usePicker } from "./picker.js";

const $ = (s) => document.querySelector(s);
const ANALYSIS_KEYS = new Set(["bpm", "tightness", "sensitivity"]);
const state = { id: null, name: "", local: null, info: { layers: [] }, data: null, view: [0, 1], sel: null, playhead: 0, summary: null, existing: "", resetView: false };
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
let lastT = 0;
let reveal = 1;
let markF = 0;
let markFull = false;
let follow = true;
let markT = 0;
let markWait = false;
let viewAnim = null;
const MARKER_COLORS = {
  Blue: "#4f8ef7", Cyan: "#2ec7d9", Green: "#3fb768", Yellow: "#e8c93a", Red: "#e5484d", Pink: "#f06bb0", Purple: "#9b6be8", Fuchsia: "#d946c8",
  Rose: "#f4788f", Lavender: "#b7a6ef", Sky: "#7cc4f2", Mint: "#7de3b9", Lemon: "#efe66a", Sand: "#d8c29a", Cocoa: "#9a6b4f", Cream: "#f1e6c8",
};
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const ease = (p) => 1 - Math.pow(1 - p, 3);

const debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

function fmt(sec) {
  sec = Math.max(0, sec);
  const m = Math.floor(sec / 60);
  return m + ":" + (sec - m * 60).toFixed(2).padStart(5, "0");
}

function cfg() {
  const c = { existing_edl: state.existing };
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

const layerColor = (l) => MARKER_COLORS[$("[data-key=color_" + l + "]").value] || colors.accent;

function syncSwatches() {
  for (const row of document.querySelectorAll(".layer")) {
    row.querySelector(".sw").style.setProperty("--sw", layerColor(row.dataset.layer));
  }
}

function summaryText(s) {
  const per = Object.entries(s.layers).map(([l, v]) => v.add + " " + l);
  const parts = [per.length ? per.join(", ") : "No layer selected", fmt(s.range[0]) + " - " + fmt(s.range[1])];
  if (s.tempo) parts.push(Math.round(s.tempo) + " BPM");
  if (s.skipped_existing) parts.push(s.skipped_existing + " skipped (existing marker)");
  if (s.skipped_gap) parts.push(s.skipped_gap + " skipped (min gap)");
  return parts.join("  |  ");
}

async function upload() {
  state.local.pcm ||= toPcm16(await decodeFile(state.file));
  const up = await fetch("/api/upload", { method: "POST", body: state.local.pcm });
  const j = await up.json();
  if (!up.ok) throw new Error(j.error);
  state.id = j.id;
  if (state.info.layers.includes("bass")) {
    const r = await fetch("/api/source?id=" + j.id + "&name=" + encodeURIComponent(state.name), { method: "POST", body: state.file });
    if (!r.ok) throw new Error((await r.json()).error);
  }
}

async function detect(c) {
  const body = { id: state.id, layers: LAYERS.filter((l) => c["use_" + l]), bpm: c.bpm, tightness: c.tightness, sensitivity: c.sensitivity };
  try {
    return await api("/api/analyze", body);
  } catch (e) {
    if (!/not found/.test(e.message)) throw e;
    await upload();
    return api("/api/analyze", { ...body, id: state.id });
  }
}

const paramsOf = (c) => JSON.stringify([...ANALYSIS_KEYS].map((k) => String(c[k])));

function show(d) {
  const { duration, wave: w, delay } = state.local;
  state.data = { layers: d.layers, tempo: d.tempo, duration, wave: w, resolve_delay: delay };
  if (state.resetView) { state.view = [0, duration]; state.resetView = false; }
  $("#generate").disabled = false;
  plan();
}

let aSeq = 0;
async function analyze() {
  if (!state.local) return;
  const seq = ++aSeq;
  setStatus("Analyzing...", "busy");
  try {
    const c = cfg();
    const d = await detect(c);
    if (seq !== aSeq) return;
    const first = !state.data;
    if (first) revealWave();
    show(d);
    const { duration, wave: w, delay } = state.local;
    saveResult({
      version: state.info.version, name: state.name, size: state.file.size, id: state.id, params: paramsOf(c),
      local: { duration, wave: w, delay }, layers: d.layers, tempo: d.tempo,
    });
  } catch (e) {
    if (seq === aSeq) setStatus(e.message, "error");
  }
}

const TEXT_CHECKS = ["place_tc", "range_from", "range_to"];
const field = (k) => $("[data-key=" + k + "]");

function errorOf(el) {
  if (el.type !== "number") return fieldError(el.dataset.key, cfg());
  const v = el.validity;
  if (v.badInput) return "Enter a number";
  if (v.rangeUnderflow) return "Minimum is " + el.min;
  if (v.rangeOverflow) return "Maximum is " + el.max;
  return "";
}

function check(el) {
  const text = errorOf(el), label = el.closest("label");
  let box = label.querySelector(".err");
  el.setAttribute("aria-invalid", !!text);
  if (!text) { box?.remove(); return; }
  if (!box) {
    box = document.createElement("span");
    box.className = "err";
    box.setAttribute("role", "alert");
    label.append(box);
  }
  box.textContent = text;
}

const recheck = () => {
  for (const el of inputs) if (el.getAttribute("aria-invalid") === "true") check(el);
};

function maskTimecode(e) {
  const el = e.target, end = el.selectionStart === el.value.length;
  if (e.inputType === "insertFromPaste" && /^\d{1,2}([:;.]\d{1,2}){3}$/.test(el.value.trim())) {
    el.value = el.value.trim().split(/\D/).map((p) => p.padStart(2, "0")).join(":");
    return;
  }
  const before = el.value.slice(0, el.selectionStart).replace(/\D/g, "").length;
  el.value = typedTimecode(el.value, end && /^[:;., ]$/.test(e.data ?? ""));
  const caret = end ? el.value.length : before + Math.floor(Math.max(0, before - 1) / 2);
  el.setSelectionRange(caret, caret);
}

function plan() {
  recheck();
  if (!state.data) return;
  try {
    const { summary: s } = planOf(cfg(), state.data);
    state.summary = s;
    const typed = $("[data-key=range_from]").value.trim() || $("[data-key=range_to]").value.trim();
    state.sel = typed ? s.range : null;
    if (typedPrev !== undefined) {
      if (!sameSel(typedPrev, state.sel)) pushHist(typedPrev);
      typedPrev = undefined;
    }
    setStatus(summaryText(s));
  } catch (e) {
    state.summary = null;
    setStatus(e.message, "error");
  }
  draw();
}
const planSoon = debounce(plan, 120);
const analyzeSoon = debounce(analyze, 500);

let loadSeq = 0;
async function loadFile(file, restore) {
  if (!file) return;
  stop();
  const seq = ++loadSeq;
  setStatus("Decoding " + file.name + "...", "busy");
  state.name = file.name;
  $("#fileName").textContent = file.name;
  $("#clearFile").hidden = false;
  releaseAudio();
  state.data = null;
  state.local = null;
  state.summary = null;
  state.sel = null;
  hist.undo = [];
  hist.redo = [];
  state.playhead = 0;
  state.resetView = true;
  if (!restore) {
    $("[data-key=range_from]").value = "";
    $("[data-key=range_to]").value = "";
  }
  $("#generate").disabled = true;
  draw();
  const place = () => {
    if (!restore) return;
    state.playhead = restore.playhead || 0;
    if (restore.view && restore.view[1] > restore.view[0]) { state.view = restore.view; state.resetView = false; }
  };
  try {
    const hit = restore && await savedResult();
    if (seq !== loadSeq) return;
    if (hit && hit.version === state.info.version && hit.name === file.name && hit.size === file.size) {
      state.local = { ...hit.local };
      state.id = hit.id;
      state.file = file;
      audio.src = URL.createObjectURL(file);
      place();
      const c = cfg();
      if (hit.params === paramsOf(c) && LAYERS.every((l) => !c["use_" + l] || l in hit.layers)) show(hit);
      else analyze();
      return;
    }
    const [y, delay] = await Promise.all([decodeFile(file), fileDelay(file)]);
    if (seq !== loadSeq) return;
    state.local = { duration: y.length / SR, wave: wave(y), delay, pcm: toPcm16(y) };
    state.file = file;
    audio.src = URL.createObjectURL(file);
    setStatus("Uploading...", "busy");
    await upload();
    if (seq !== loadSeq) return;
    saveFile(file);
    place();
    analyze();
  } catch (e) {
    if (seq === loadSeq) setStatus(e.message, "error");
  }
}

function releaseAudio() {
  if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
  audio.removeAttribute("src");
  audio.load();
}

function closeFile() {
  stop();
  loadSeq++;
  releaseAudio();
  forgetFile();
  Object.assign(state, { id: null, name: "", file: null, local: null, data: null, summary: null, sel: null, playhead: 0, view: [0, 1] });
  hist.undo = [];
  hist.redo = [];
  $("[data-key=range_from]").value = "";
  $("[data-key=range_to]").value = "";
  $("#fileName").textContent = "No track";
  $("#clearFile").hidden = true;
  $("#generate").disabled = true;
  $("#audioFile").value = "";
  setStatus("Open an audio file to start");
  draw();
  save();
}

function generate() {
  try {
    const c = cfg();
    const { summary, result } = planOf(c, state.data);
    if (!result.add.length) throw new Error("no markers to write in this range");
    const blob = new Blob([edlText(result, c, summary.fps)], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = state.name.replace(/\.[^.]+$/, "") + ".beatmarkers.edl";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setStatus(summary.add + " markers saved to Downloads. In Resolve: File > Import > Timeline Markers from EDL...");
  } catch (e) {
    setStatus(e.message, "error");
  }
}

let devSize = null;
const w = () => (devSize ? devSize[0] / (window.devicePixelRatio || 1) : canvas.clientWidth);
const h = () => (devSize ? devSize[1] / (window.devicePixelRatio || 1) : canvas.clientHeight);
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
  $("#clearSel").hidden = !($("[data-key=range_from]").value || $("[data-key=range_to]").value);
  canvas.classList.toggle("empty", !state.name);
  if (!state.data) {
    if (!state.name) {
      ctx.strokeStyle = colors.border;
      ctx.setLineDash([6, 6]);
      ctx.strokeRect(12.5, 12.5, W - 25, H - 25);
      ctx.setLineDash([]);
    }
    ctx.fillStyle = colors.sub;
    ctx.textAlign = "center";
    ctx.font = "18px system-ui, sans-serif";
    ctx.fillText(state.name ? "Loading..." : "Drop an audio file here or click to open", W / 2, H / 2);
    return;
  }
  const [v0, v1] = state.view;
  if (state.sel) {
    ctx.fillStyle = colors.raised;
    ctx.fillRect(px(state.sel[0]), 0, px(state.sel[1]) - px(state.sel[0]), H);
  }
  const wv = state.data.wave, mid = H / 2 + 6, half = (H / 2 - 22) * reveal;
  const pk = wv.peak, env = new Float32Array(Math.ceil(W) + 1);
  for (let x = 0; x < env.length; x++) {
    const p0 = tx(x) * wv.rate, p1 = tx(x + 1) * wv.rate;
    if (p1 - p0 >= 1) {
      let m = 0;
      for (let i = Math.max(0, Math.floor(p0)); i <= Math.min(pk.length - 1, Math.ceil(p1)); i++) if (pk[i] > m) m = pk[i];
      env[x] = m / 255;
    } else {
      const c = (p0 + p1) / 2 - 0.5, i = Math.floor(c), f = c - i;
      const at = (k) => (k >= 0 && k < pk.length ? pk[k] : 0);
      env[x] = (at(i) * (1 - f) + at(i + 1) * f) / 255;
    }
  }
  const wavePath = () => {
    ctx.beginPath();
    ctx.moveTo(0, mid - env[0] * half);
    for (let x = 1; x < env.length; x++) ctx.lineTo(x, mid - env[x] * half);
    for (let x = env.length - 1; x >= 0; x--) ctx.lineTo(x, mid + env[x] * half);
    ctx.closePath();
  };
  ctx.fillStyle = colors.wave;
  wavePath();
  ctx.fill();
  if (state.sel) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(px(state.sel[0]), 0, px(state.sel[1]) - px(state.sel[0]), H);
    ctx.clip();
    ctx.fillStyle = colors.light;
    wavePath();
    ctx.fill();
    ctx.restore();
  }
  const marks = state.summary ? state.summary.times : [];
  const spacing = marks.length > 1 ? (w() / (v1 - v0)) * ((marks[marks.length - 1] - marks[0]) / marks.length) : 999;
  markFull = spacing > (markFull ? 32 : 44);
  const want = markFull ? 1 : 0;
  const now = performance.now();
  if (reduced.matches) markF = want;
  else {
    markF += Math.sign(want - markF) * Math.min(Math.abs(want - markF), Math.min(now - markT, 32) / 110);
    if (markF !== want && !markWait) { markWait = true; requestAnimationFrame(() => { markWait = false; draw(); }); }
  }
  markT = now;
  const f = markF * markF * (3 - 2 * markF);
  const len = 12 + (H - 34) * f;
  const lw = Math.max(1, Math.round(dpr)) / dpr;
  ctx.globalAlpha = 0.6 + 0.25 * f;
  ctx.globalAlpha = 0.6 + 0.25 * f;
  if (state.summary) {
    for (const [l, v] of Object.entries(state.summary.layers)) {
      ctx.fillStyle = layerColor(l);
      for (const t of v.times) if (t >= v0 && t <= v1) ctx.fillRect(Math.round(px(t) * dpr) / dpr, H - len, lw, len);
    }
  }
  ctx.globalAlpha = 1;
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

const viewTarget = () => (viewAnim ? viewAnim.to : state.view);

function clampView(a, span) {
  span = Math.min(span, dur());
  a = Math.max(0, Math.min(dur() - span, a));
  return [a, a + span];
}

function setView(v) {
  viewAnim = null;
  state.view = v;
  draw();
}

function animateView(to, ms = 220, anchor = null) {
  if (reduced.matches || ms <= 0) { setView(to); return; }
  const anim = { from: [...state.view], to, t0: performance.now() };
  viewAnim = anim;
  const s0 = Math.log(anim.from[1] - anim.from[0]), s1 = Math.log(to[1] - to[0]);
  const f0 = anchor ? (anchor - anim.from[0]) / (anim.from[1] - anim.from[0]) : 0;
  const f1 = anchor ? (anchor - to[0]) / (to[1] - to[0]) : 0;
  const step = (now) => {
    if (viewAnim !== anim) return;
    const p = Math.min(1, (now - anim.t0) / ms), e = ease(p);
    if (anchor) {
      const span = Math.exp(s0 + (s1 - s0) * e), f = f0 + (f1 - f0) * e;
      state.view = [anchor - f * span, anchor - f * span + span];
    } else {
      state.view = [anim.from[0] + (to[0] - anim.from[0]) * e, anim.from[1] + (to[1] - anim.from[1]) * e];
    }
    if (p >= 1) viewAnim = null;
    draw();
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function revealWave() {
  if (reduced.matches) return;
  const t0 = performance.now();
  reveal = 0;
  const step = (now) => {
    const p = Math.min(1, (now - t0) / 500);
    reveal = ease(p);
    draw();
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function revealPlayhead(ms) {
  const [v0, v1] = viewTarget();
  if (state.playhead >= v0 && state.playhead <= v1) return;
  const span = v1 - v0;
  animateView(clampView(state.playhead - span * 0.1, span), ms);
}

function seek(t) {
  follow = true;
  state.playhead = Math.max(0, Math.min(dur(), t));
  if (audio.src) audio.currentTime = state.playhead;
  lastT = state.playhead;
  revealPlayhead(300);
  draw();
}

const hist = { undo: [], redo: [], busy: false };
let typedPrev;
const copySel = (s) => (s ? [s[0], s[1]] : null);
const sameSel = (a, b) => (!a && !b) || (a && b && a[0] === b[0] && a[1] === b[1]);

function pushHist(prev) {
  if (hist.busy) return;
  hist.undo.push(copySel(prev));
  if (hist.undo.length > 200) hist.undo.shift();
  hist.redo = [];
}

function stepHist(from, to) {
  if (!from.length) return;
  to.push(copySel(state.sel));
  const s = from.pop();
  hist.busy = true;
  if (s) setSel(s[0], s[1]); else clearSel();
  hist.busy = false;
  const [v0, v1] = viewTarget();
  if (s && (s[1] < v0 || s[0] > v1)) animateView(clampView((s[0] + s[1]) / 2 - (v1 - v0) / 2, v1 - v0), 200);
}

const undoSel = () => stepHist(hist.undo, hist.redo);
const redoSel = () => stepHist(hist.redo, hist.undo);

function setSel(a, b) {
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(dur(), Math.max(a, b));
  const [from, to] = rangeText(cfg(), state.sel, lo, hi);
  state.sel = [lo, hi];
  field("range_from").value = from;
  field("range_to").value = to;
  recheck();
  save();
  planSoon();
  draw();
}

function clearSel() {
  if (state.sel) pushHist(state.sel);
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
  if (e.button === 1 || e.button === 2) { drag = { type: "pan", x0: x, view: [...viewTarget()] }; viewAnim = null; return; }
  const edge = hitEdge(x);
  const prev = copySel(state.sel);
  drag = edge !== null ? { type: "edge", edge, prev } : { type: "new", t0: tx(x), x0: x, moved: false, prev };
});

canvas.addEventListener("pointermove", (e) => {
  if (!state.data) return;
  const x = localX(e);
  if (!drag) { canvas.style.cursor = hitEdge(x) !== null ? "ew-resize" : "crosshair"; return; }
  if (drag.type === "pan") {
    follow = false;
    const span = drag.view[1] - drag.view[0];
    setView(clampView(drag.view[0] + ((drag.x0 - x) / w()) * span, span));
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
  if (drag && drag.type === "new" && !drag.moved) seek(drag.t0);
  if (drag && drag.prev !== undefined && !sameSel(drag.prev, state.sel)) pushHist(drag.prev);
  drag = null;
});

canvas.addEventListener("click", () => { if (!state.name) $("#audioFile").click(); });

canvas.addEventListener("dblclick", clearSel);
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

let zoomAnchor = null;

function zoomAt(f, k, ms) {
  const [v0, v1] = viewTarget();
  const now = performance.now();
  if (!zoomAnchor || Math.abs(zoomAnchor.f - f) > 0.005 || now - zoomAnchor.at > 350) {
    zoomAnchor = { t: state.view[0] + f * (state.view[1] - state.view[0]), f, at: now };
  }
  zoomAnchor.at = now;
  const span = Math.min(dur(), Math.max(1, (v1 - v0) * k));
  animateView(clampView(zoomAnchor.t - f * span, span), ms, zoomAnchor.t);
}

function playheadFrac() {
  const [v0, v1] = viewTarget();
  const t = state.sel ? (state.sel[0] + state.sel[1]) / 2 : state.playhead;
  return t >= v0 && t <= v1 ? (t - v0) / (v1 - v0) : 0.5;
}

let hold = null;

function startZoom(dir) {
  if (!state.data || hold) return;
  const h = { dir, t0: performance.now(), last: 0, active: false, raf: 0 };
  hold = h;
  const step = (now) => {
    if (hold !== h) return;
    if (!h.active && now - h.t0 > 180) { h.active = true; h.last = now; }
    if (h.active) {
      zoomAt(playheadFrac(), Math.exp(h.dir * 1.3 * ((now - h.last) / 1000)), 0);
      h.last = now;
    }
    h.raf = requestAnimationFrame(step);
  };
  h.raf = requestAnimationFrame(step);
}

function stopZoom(commit = true) {
  if (!hold) return;
  cancelAnimationFrame(hold.raf);
  if (commit && !hold.active) zoomAt(playheadFrac(), hold.dir < 0 ? 0.6 : 1.6);
  hold = null;
}

function bindZoom(id, dir) {
  const b = $(id);
  b.addEventListener("pointerdown", (e) => { if (e.button === 0) startZoom(dir); });
  b.addEventListener("pointerup", () => stopZoom());
  b.addEventListener("pointerleave", () => stopZoom(false));
  b.addEventListener("pointercancel", () => stopZoom(false));
  b.addEventListener("click", (e) => { if (e.detail === 0 && state.data) zoomAt(playheadFrac(), dir < 0 ? 0.6 : 1.6); });
}
addEventListener("blur", () => stopZoom(false));

canvas.addEventListener("wheel", (e) => {
  if (!state.data) return;
  e.preventDefault();
  follow = false;
  const [v0, v1] = viewTarget();
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    const span = v1 - v0;
    setView(clampView(v0 + ((e.deltaX || e.deltaY) / w()) * span, span));
  } else {
    zoomAt(localX(e) / Math.max(1, w()), e.deltaY < 0 ? 0.8 : 1.25, 160);
  }
}, { passive: false });

const fitView = () => state.data && animateView([0, dur()]);
bindZoom("#zoomIn", -1);
bindZoom("#zoomOut", 1);
$("#fit").addEventListener("click", fitView);
$("#clearSel").addEventListener("click", clearSel);

function lowerBound(arr, v) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
  return lo;
}

let muted = false;
const gainOf = () => (muted ? 0 : Math.pow(+$("#vol").value, 2));

function setVolume() {
  audio.volume = gainOf();
  $("#mute").dataset.muted = muted || +$("#vol").value === 0;
  localStorage.setItem("bm.vol", $("#vol").value);
  localStorage.setItem("bm.mute", muted ? "1" : "0");
}

function click() {
  audioCtx = audioCtx || new AudioContext();
  audioCtx.resume();
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = 1800;
  g.gain.setValueAtTime(0.5 * gainOf(), audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.05);
  o.connect(g).connect(audioCtx.destination);
  o.start();
  o.stop(audioCtx.currentTime + 0.06);
}

const tickOn = () => $("#tick").getAttribute("aria-pressed") === "true";

function loop() {
  const t = audio.currentTime;
  if (tickOn() && state.summary && t > lastT) {
    const ts = state.summary.times;
    const i = lowerBound(ts, lastT);
    if (i < ts.length && ts[i] <= t && t - lastT < 0.2) click();
  }
  lastT = t;
  state.playhead = t;
  if (t >= playEnd) { stop(true); return; }
  const [fv0, fv1] = viewTarget();
  if (t >= fv0 && t <= fv1) follow = true;
  if (follow) revealPlayhead(300);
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
  follow = true;
  audio.currentTime = start;
  lastT = start;
  audio.play();
  setPlaying(true);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

function stop(ended = false) {
  cancelAnimationFrame(raf);
  audio.pause();
  if (ended) state.playhead = state.sel ? state.sel[0] : 0;
  setPlaying(false);
  draw();
}

function setPlaying(on) {
  const b = $("#play");
  b.dataset.playing = on;
  b.setAttribute("aria-label", on ? "Pause" : "Play");
}

const togglePlay = () => (audio.paused ? play() : stop());
$("#play").addEventListener("click", togglePlay);
$("#tick").addEventListener("click", toggleTick);
$("#vol").addEventListener("input", () => { muted = false; setVolume(); });
$(".volume").addEventListener("wheel", (e) => {
  e.preventDefault();
  const v = Math.max(0, Math.min(1, +$("#vol").value + (e.deltaY < 0 ? 0.05 : -0.05)));
  $("#vol").value = v.toFixed(2);
  muted = false;
  setVolume();
}, { passive: false });
$("#mute").addEventListener("click", () => { muted = !muted; setVolume(); });
$("#logo").addEventListener("click", () => {
  click();
  if (reduced.matches) return;
  $("#logo").animate(
    [{ scale: 1, color: "var(--ink)" }, { scale: 1.08, color: "var(--accent)", offset: 0.25 }, { scale: 1, color: "var(--ink)" }],
    { duration: 320, easing: "ease-out" },
  );
});

function toggleTick() {
  const on = !tickOn();
  $("#tick").setAttribute("aria-pressed", on);
  localStorage.setItem("bm.tick", on ? "1" : "0");
}

function jumpMarker(dir) {
  const ts = state.summary ? state.summary.times : [];
  if (!ts.length) return;
  const j = dir > 0 ? lowerBound(ts, state.playhead + 0.011) : lowerBound(ts, state.playhead - 0.01) - 1;
  if (j >= 0 && j < ts.length) seek(ts[j]);
}

function markRange(isEnd) {
  const cur = state.sel || [0, dur()];
  pushHist(state.sel);
  setSel(isEnd ? cur[0] : state.playhead, isEnd ? state.playhead : cur[1]);
}

document.addEventListener("keydown", (e) => {
  const tag = document.activeElement.tagName;
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyO") { e.preventDefault(); $("#audioFile").click(); return; }
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || e.altKey) return;
  if ((e.ctrlKey || e.metaKey) && (e.code === "KeyZ" || e.code === "KeyY")) {
    if (!state.data) return;
    e.preventDefault();
    if (e.code === "KeyY" || e.shiftKey) redoSel(); else undoSel();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "Home" || e.key === "End")) {
    if (!state.data) return;
    e.preventDefault();
    seek(e.key === "Home" ? 0 : dur());
    return;
  }
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === " ") {
    if (tag === "BUTTON" || tag === "SUMMARY") return;
    e.preventDefault();
    togglePlay();
    return;
  }
  if (e.key === "?") { $("#keys").togglePopover(); return; }
  if (e.key === "Escape" && (e.defaultPrevented || $("#advanced:popover-open, #keys:popover-open, .menu:popover-open"))) return;
  if (!state.data) return;
  const zoomDir = { ArrowUp: -1, "+": -1, "=": -1, ArrowDown: 1, "-": 1 }[e.key];
  if (zoomDir) { e.preventDefault(); if (!e.repeat) startZoom(zoomDir); return; }
  const step = e.shiftKey ? 10 : 1;
  const keys = {
    ArrowLeft: () => seek(state.playhead - step),
    ArrowRight: () => seek(state.playhead + step),
    Home: () => seek(state.sel ? state.sel[0] : 0),
    End: () => seek(state.sel ? state.sel[1] : dur()),
    ",": () => jumpMarker(-1),
    ".": () => jumpMarker(1),
    "0": fitView,
    Escape: clearSel,
    i: () => markRange(false),
    o: () => markRange(true),
    m: toggleTick,
  };
  const fn = keys[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (fn) { e.preventDefault(); fn(); }
});

let rangeSnap = null;
for (const k of ["range_from", "range_to"]) {
  const el = $("[data-key=" + k + "]");
  el.addEventListener("focus", () => { rangeSnap = copySel(state.sel); });
  el.addEventListener("change", () => { typedPrev = rangeSnap; rangeSnap = null; });
}

$("#audioFile").addEventListener("change", (e) => loadFile(e.target.files[0]));
$("#generate").addEventListener("click", generate);
$("#clearFile").addEventListener("click", closeFile);
document.addEventListener("keyup", (e) => { if (e.key in { ArrowUp: 1, ArrowDown: 1, "+": 1, "=": 1, "-": 1 }) stopZoom(); });

$("#existingFile").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  state.existing = f ? await f.text() : "";
  $("#existingName").textContent = f ? f.name : "";
  $("#clearExisting").hidden = !f;
  planSoon();
});
$("#clearExisting").addEventListener("click", () => {
  $("#existingFile").value = "";
  state.existing = "";
  $("#existingName").textContent = "";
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
  localStorage.setItem("bm.file", JSON.stringify({ name: state.name, playhead: state.playhead, view: state.view }));
}

field("place_tc").addEventListener("input", maskTimecode);
for (const el of inputs) {
  if (el.type === "number" || TEXT_CHECKS.includes(el.dataset.key)) el.addEventListener("change", () => check(el));
}
field("place_tc").addEventListener("input", (e) => { if (e.target.value.length === 11) check(e.target); });
$("#fps").addEventListener("change", () => check(field("place_tc")));

for (const el of inputs) {
  el.addEventListener("input", () => {
    if (el.getAttribute("aria-invalid") === "true") check(el);
    save();
    const k = el.dataset.key;
    const missing = k.startsWith("use_") && el.checked && state.data && !(k.slice(4) in state.data.layers);
    if (ANALYSIS_KEYS.has(k) || missing) analyzeSoon();
    else planSoon();
    if (k.startsWith("color_")) syncSwatches();
  });
}

const sizeObserver = new ResizeObserver((entries) => {
  const s = entries[0].devicePixelContentBoxSize;
  devSize = s && s[0] ? [s[0].inlineSize, s[0].blockSize] : null;
  draw();
});
try { sizeObserver.observe(canvas, { box: "device-pixel-content-box" }); } catch { sizeObserver.observe(canvas); }
addEventListener("pagehide", () => stop());

function readColors() {
  const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  colors = {
    raised: "color-mix(in srgb, " + v("--accent") + " 16%, " + v("--surface") + ")",
    light: v("--accent"), wave: v("--wave"), sub: v("--ink-muted"),
    accent: v("--accent"), deep: v("--ink"), text: v("--ink"), border: v("--border"),
    mark: "color-mix(in srgb, " + v("--ink") + " 34%, transparent)",
  };
}

async function init() {
  readColors();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readColors(); draw(); });
  $("#theme").addEventListener("click", () => {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const cur = document.documentElement.dataset.theme || (dark ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("bm.theme", next); } catch {}
    readColors();
    draw();
  });
  try { state.info = await (await fetch("/api/info")).json(); } catch { state.info = { layers: ["beats", "offbeats", "onsets"] }; }
  for (const f of Object.keys(FPS).sort((a, b) => a - b)) $("#fps").add(new Option(f, f));
  for (const sel of document.querySelectorAll(".colorsel")) {
    for (const c of COLORS) {
      const o = new Option(c, c);
      o.dataset.swatch = MARKER_COLORS[c];
      sel.add(o);
    }
  }
  document.querySelectorAll("select").forEach(usePicker);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("bm.cfg") || "{}"); } catch { saved = {}; }
  const vals = { ...DEFAULTS, ...saved };
  for (const el of inputs) {
    const v = vals[el.dataset.key];
    if (v === undefined) continue;
    if (el.type === "checkbox") el.checked = !!v;
    else el.value = v;
  }
  for (const k of TEXT_CHECKS) check(field(k));
  for (const row of document.querySelectorAll(".layer")) {
    if (state.info.layers.includes(row.dataset.layer)) continue;
    row.hidden = true;
    row.querySelector("[data-key^=use_]").checked = false;
  }
  syncSwatches();
  $("#tick").setAttribute("aria-pressed", localStorage.getItem("bm.tick") !== "0");
  $("#vol").value = localStorage.getItem("bm.vol") ?? "0.8";
  muted = localStorage.getItem("bm.mute") === "1";
  setVolume();
  const f = JSON.parse(localStorage.getItem("bm.file") || "null");
  const file = f && f.name ? await savedFile() : null;
  if (file) loadFile(file, f);
  ready = true;
  draw();
  const ping = () => fetch("/api/ping", { method: "POST" }).catch(() => {});
  ping();
  setInterval(ping, 5000);
}
init();
