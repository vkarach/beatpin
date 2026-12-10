export const SR = 22050;
export const WAVE_BIN = 110;

const PLAY_SR = 48000;

async function decode(file, rate) {
  const ctx = new OfflineAudioContext(1, 1, rate);
  try {
    return await ctx.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error("this browser cannot decode " + file.name);
  }
}

export function wavBytes(channels, rate) {
  const n = channels[0].length, step = channels.length * 2, size = n * step;
  const bytes = new ArrayBuffer(44 + size), v = new DataView(bytes);
  const tag = (at, s) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, "RIFF"); v.setUint32(4, 36 + size, true); tag(8, "WAVE");
  tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels.length, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * step, true); v.setUint16(32, step, true); v.setUint16(34, 16, true);
  tag(36, "data"); v.setUint32(40, size, true);
  const out = new Int16Array(bytes, 44);
  channels.forEach((ch, c) => {
    for (let i = 0; i < n; i++) out[i * channels.length + c] = Math.max(-1, Math.min(1, ch[i])) * 32767;
  });
  return bytes;
}

// seeking inside a compressed file lands up to seconds off, so the player gets decoded WAV
export async function playbackBlob(file) {
  const buf = await decode(file, PLAY_SR);
  const channels = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c));
  return new Blob([wavBytes(channels, PLAY_SR)], { type: "audio/wav" });
}

export async function decodeFile(file) {
  const buf = await decode(file, SR);
  const n = buf.length, mono = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += ch[i] / buf.numberOfChannels;
  }
  return mono;
}

export function toPcm16(y) {
  const out = new Int16Array(y.length);
  for (let i = 0; i < y.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(y[i] * 32768)));
  return out;
}

export function wave(y) {
  const bins = Math.ceil(y.length / WAVE_BIN), peak = new Uint8Array(bins);
  let top = 0;
  const raw = new Float32Array(bins);
  for (let i = 0; i < y.length; i++) {
    const a = Math.abs(y[i]), b = (i / WAVE_BIN) | 0;
    if (a > raw[b]) raw[b] = a;
    if (a > top) top = a;
  }
  for (let b = 0; b < bins; b++) peak[b] = Math.round((raw[b] / (top || 1)) * 255);
  return { rate: SR / WAVE_BIN, peak };
}

// one formula at every zoom, so the shape never jumps between zoom steps
export function peakBetween(pk, p0, p1) {
  const at = (k) => (k >= 0 && k < pk.length ? pk[k] : 0);
  const lerp = (c) => { const i = Math.floor(c); return at(i) + (at(i + 1) - at(i)) * (c - i); };
  const a = p0 - 0.5, b = p1 - 0.5;
  let m = Math.max(lerp(a), lerp(b));
  for (let i = Math.max(0, Math.ceil(a)), end = Math.min(pk.length - 1, Math.floor(b)); i <= end; i++) if (pk[i] > m) m = pk[i];
  return m / 255;
}

function frameHeader(bytes, at) {
  if (bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (bytes[at + 1] >> 3) & 3, layer = (bytes[at + 1] >> 1) & 3, rate = (bytes[at + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || rate === 3) return null;
  const base = [44100, 48000, 32000][rate];
  return { sr: version === 3 ? base : version === 2 ? base / 2 : base / 4, mono: (bytes[at + 3] >> 6) === 3, v1: version === 3 };
}

// Resolve shows MP3 late by twice the encoder delay that decoders trim (LAME delay + 529 samples)
export function resolveDelay(head) {
  let at = 0;
  while (at + 4 < head.length && !frameHeader(head, at)) at++;
  const h = frameHeader(head, at);
  if (!h) return 0;
  const side = h.v1 ? (h.mono ? 17 : 32) : h.mono ? 9 : 17;
  const tag = at + 4 + (head[at + 1] & 1 ? 0 : 2) + side;
  const id = String.fromCharCode(...head.subarray(tag, tag + 4));
  if (id !== "Xing" && id !== "Info") return 0;
  const lame = tag + 120;
  if (lame + 24 > head.length || (head[tag + 7] & 0xf) !== 0xf) return 0;
  const delay = (head[lame + 21] << 4) | (head[lame + 22] >> 4);
  return (2 * (delay + 529)) / h.sr;
}

export async function fileDelay(file) {
  const id3 = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  const skip = id3[0] === 0x49 && id3[1] === 0x44 && id3[2] === 0x33
    ? 10 + (((id3[6] & 0x7f) << 21) | ((id3[7] & 0x7f) << 14) | ((id3[8] & 0x7f) << 7) | (id3[9] & 0x7f)) : 0;
  return resolveDelay(new Uint8Array(await file.slice(skip, skip + 4096).arrayBuffer()));
}

const DB = "beatpin";

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction("files", mode);
    const req = fn(t.objectStore("files"));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
  });
}

const put = (key, value) => tx("readwrite", (s) => s.put(value, key)).catch(() => {});
const get = (key) => tx("readonly", (s) => s.get(key)).catch(() => null);

export const saveFile = (file) => put("current", file);
export const savedFile = () => get("current");
export const saveResult = (result) => put("result", result);
export const savedResult = () => get("result");
export const forgetFile = () => tx("readwrite", (s) => { s.delete("current"); s.delete("result"); }).catch(() => {});
