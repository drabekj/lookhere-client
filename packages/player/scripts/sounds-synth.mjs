// Pure synth for the player action sounds (spec: docs/specs/2026-12-07-action-sounds.md).
// No deps. gen-sounds.mjs calls these and writes the files; test/sounds-synth.test.ts checks them.

export const SAMPLE_RATE = 24000;
export const PEAK = 10 ** (-1 / 20); // -1 dBFS

export const CLICK_PARAMS = {
  durMs: 96,
  seed: 0x6c6f6f6b,
  press: { attackMs: 1.6, decayTauMs: 4.6, f0: 105, fStart: 200, dropTauMs: 3, noiseGain: 1.3, noiseHz: 560, noiseQ: 0.8 },
  // gainDb is the peak gain before the filters; the measured release is ~9 dB under the press (spec: -8 dB).
  release: { atMs: 65, gainDb: -6, attackMs: 1, decayTauMs: 3, f0: 220, fStart: 320, dropTauMs: 2, noiseGain: 1.1, noiseHz: 950, noiseQ: 0.9 },
  lowpassHz: 1400,
  highpassHz: 40,
  fadeOutMs: 6,
};

export const TICK_PARAMS = {
  durMs: 25,
  seed: 0x7469636b,
  f0: 540,
  attackMs: 2,
  decayTauMs: 4.4,
  noiseGain: 0.35,
  noiseMs: 1.5,
  noiseHz: 600,
  noiseQ: 1.2,
  lowpassHz: 1800,
  highpassHz: 120,
  fadeOutMs: 4,
};

// URL submit (Jan's clack_url_change sample): 2 bright notes 70 ms apart, ~490 then ~586 Hz,
// each a quiet onset click, a ~12 ms swell, a fast decay, and an inharmonic partial at 3.36 x f0.
// The asset is one note; the player plays it twice (the second note at a higher rate).
export const SUBMIT_PARAMS = {
  durMs: 40,
  seed: 0x7375626d,
  f0: 490,
  attackMs: 12,
  decayTauMs: 4.3,
  partialRatio: 3.36,
  partialGainDb: -6,
  partialTauMs: 3,
  clickMs: 1.5,
  clickGainDb: -16,
  clickHz: 1800,
  lowpassHz: 6000,
  highpassHz: 200,
  fadeOutMs: 4,
};

// One typing key (clack_url_change_long_with_typing, 1.08-2.1 s): a short dull knock,
// energy 200-800 Hz, peak ~370 Hz, ~3 ms attack, -20 dB after ~10 ms. Lower and noisier than the tick.
export const KEY_PARAMS = {
  durMs: 24,
  seed: 0x6b657973,
  f0: 370,
  attackMs: 3.5,
  decayTauMs: 4,
  noiseGain: 0.9,
  noiseHz: 380,
  noiseQ: 0.9,
  lowpassHz: 1200,
  highpassHz: 110,
  fadeOutMs: 4,
};

/** Seeded PRNG (mulberry32). Returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RBJ biquad, applied in place. type: "lowpass" | "highpass" | "bandpass". */
function biquad(x, sr, type, hz, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * hz) / sr;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === "lowpass") [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  else if (type === "highpass") [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  else [b0, b1, b2] = [alpha, 0, -alpha];
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}

/** Raised-cosine attack, then exponential decay. tMs from the hit. */
function env(tMs, attackMs, tauMs) {
  if (tMs < 0) return 0;
  if (tMs < attackMs) return 0.5 - 0.5 * Math.cos((Math.PI * tMs) / attackMs);
  return Math.exp(-(tMs - attackMs) / tauMs);
}

/** One "thock": sine body with a fast pitch drop + band noise. Adds into out. */
function hit(out, sr, startMs, p, gain, rand) {
  const start = Math.round((startMs * sr) / 1000);
  const noise = new Float64Array(out.length - start);
  for (let i = 0; i < noise.length; i++) noise[i] = rand() * 2 - 1;
  biquad(noise, sr, "bandpass", p.noiseHz, p.noiseQ);
  let phase = 0;
  for (let i = 0; i < noise.length; i++) {
    const tMs = (i * 1000) / sr;
    const f = p.f0 + (p.fStart - p.f0) * Math.exp(-tMs / p.dropTauMs);
    phase += (2 * Math.PI * f) / sr;
    const e = env(tMs, p.attackMs, p.decayTauMs);
    const eNoise = env(tMs, p.attackMs, p.decayTauMs * 0.9);
    out[start + i] += gain * (e * Math.cos(phase) + p.noiseGain * 3 * eNoise * noise[i]);
  }
}

function finish(x, sr, { lowpassHz, highpassHz, fadeOutMs }) {
  biquad(x, sr, "lowpass", lowpassHz);
  biquad(x, sr, "highpass", highpassHz);
  const fade = Math.round((fadeOutMs * sr) / 1000);
  for (let i = 0; i < fade; i++) x[x.length - 1 - i] *= i / fade;
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < x.length; i++) x[i] = (x[i] / peak) * PEAK;
  return x;
}

/** Click: press "thock" + quieter, brighter release at +65 ms. Float64Array in [-1, 1]. */
export function synthClick(sr = SAMPLE_RATE, p = CLICK_PARAMS) {
  const rand = mulberry32(p.seed);
  const x = new Float64Array(Math.round((p.durMs * sr) / 1000));
  hit(x, sr, 0, p.press, 1, rand);
  hit(x, sr, p.release.atMs, p.release, 10 ** (p.release.gainDb / 20), rand);
  return finish(x, sr, p);
}

/** Tick: one wheel step. Damped sine + tiny noise transient. */
export function synthTick(sr = SAMPLE_RATE, p = TICK_PARAMS) {
  const rand = mulberry32(p.seed);
  const n = Math.round((p.durMs * sr) / 1000);
  const noise = new Float64Array(n);
  const noiseN = Math.round((p.noiseMs * sr) / 1000);
  for (let i = 0; i < noiseN; i++) noise[i] = (rand() * 2 - 1) * (1 - i / noiseN);
  biquad(noise, sr, "bandpass", p.noiseHz, p.noiseQ);
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const tMs = (i * 1000) / sr;
    x[i] = env(tMs, p.attackMs, p.decayTauMs) * Math.sin((2 * Math.PI * p.f0 * i) / sr) + p.noiseGain * noise[i];
  }
  return finish(x, sr, p);
}

/** Submit: one bright note with a quiet onset click. The player plays it twice (see soundPlan). */
export function synthSubmit(sr = SAMPLE_RATE, p = SUBMIT_PARAMS) {
  const rand = mulberry32(p.seed);
  const n = Math.round((p.durMs * sr) / 1000);
  const click = new Float64Array(n);
  const clickN = Math.round((p.clickMs * sr) / 1000);
  for (let i = 0; i < clickN; i++) click[i] = (rand() * 2 - 1) * Math.min(1, i / 4) * (1 - i / clickN);
  biquad(click, sr, "bandpass", p.clickHz, 1);
  const clickGain = 10 ** (p.clickGainDb / 20) * 3;
  const partialGain = 10 ** (p.partialGainDb / 20);
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const tMs = (i * 1000) / sr;
    const w = (2 * Math.PI * p.f0 * i) / sr;
    x[i] =
      env(tMs, p.attackMs, p.decayTauMs) * Math.sin(w) +
      partialGain * env(tMs, p.attackMs, p.partialTauMs) * Math.sin(w * p.partialRatio) +
      clickGain * click[i];
  }
  return finish(x, sr, p);
}

/** Key: one typing key. Damped low sine + band noise, no pitch drop. */
export function synthKey(sr = SAMPLE_RATE, p = KEY_PARAMS) {
  const rand = mulberry32(p.seed);
  const n = Math.round((p.durMs * sr) / 1000);
  const noise = new Float64Array(n);
  for (let i = 0; i < n; i++) noise[i] = rand() * 2 - 1;
  biquad(noise, sr, "bandpass", p.noiseHz, p.noiseQ);
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const tMs = (i * 1000) / sr;
    const e = env(tMs, p.attackMs, p.decayTauMs);
    x[i] = e * Math.sin((2 * Math.PI * p.f0 * i) / sr) + p.noiseGain * 3 * env(tMs, p.attackMs * 0.6, p.decayTauMs * 0.8) * noise[i];
  }
  return finish(x, sr, p);
}

/** Mono 16-bit PCM WAV. Returns Uint8Array. */
export function encodeWav(samples, sr = SAMPLE_RATE) {
  const data = samples.length * 2;
  const buf = new Uint8Array(44 + data);
  const v = new DataView(buf.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
  str(0, "RIFF"); v.setUint32(4, 36 + data, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return buf;
}

export function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

/**
 * Ear-proxy numbers. attackMs = onset (first sample over -40 dB of peak) to peak.
 * decay20Ms = peak to first 1 ms window whose max is under -20 dB of peak.
 * centroidHz and hiShare (energy share above 1.6 kHz) from a DFT of the whole sound.
 */
export function analyze(x, sr = SAMPLE_RATE) {
  let peak = 0, peakI = 0, sum = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i];
    if (Math.abs(x[i]) > peak) { peak = Math.abs(x[i]); peakI = i; }
  }
  let onset = 0;
  while (Math.abs(x[onset]) < peak * 0.01) onset++;
  const win = Math.round(sr / 1000);
  let decayI = x.length;
  for (let i = peakI; i < x.length; i += Math.max(1, win >> 2)) {
    let m = 0;
    for (let j = i; j < Math.min(x.length, i + win); j++) m = Math.max(m, Math.abs(x[j]));
    if (m < peak * 0.1) { decayI = i; break; }
  }
  const n = x.length;
  let num = 0, den = 0, hi = 0;
  for (let k = 1; k < n / 2; k++) {
    let re = 0, im = 0;
    const w = (2 * Math.PI * k) / n;
    for (let i = 0; i < n; i++) { re += x[i] * Math.cos(w * i); im -= x[i] * Math.sin(w * i); }
    const p = re * re + im * im;
    const hz = (k * sr) / n;
    num += hz * p; den += p;
    if (hz > 1600) hi += p;
  }
  return {
    durMs: (n * 1000) / sr,
    peakDb: 20 * Math.log10(peak),
    dc: sum / n,
    attackMs: ((peakI - onset) * 1000) / sr,
    decay20Ms: ((decayI - peakI) * 1000) / sr,
    centroidHz: num / den,
    hiShare: hi / den,
  };
}
