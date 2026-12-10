import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no types
import * as synthModule from "../scripts/sounds-synth.mjs";
import { SOUNDS } from "../src/sounds/assets";

type Analysis = {
  durMs: number; peakDb: number; dc: number; attackMs: number;
  decay20Ms: number; centroidHz: number; hiShare: number;
};
const synth = synthModule as {
  SAMPLE_RATE: number;
  synthClick(sr?: number): Float64Array;
  synthTick(sr?: number): Float64Array;
  synthSubmit(sr?: number): Float64Array;
  synthKey(sr?: number): Float64Array;
  encodeWav(samples: Float64Array, sr?: number): Uint8Array;
  toBase64(bytes: Uint8Array): string;
  analyze(x: Float64Array, sr?: number): Analysis;
};
const SR = 24000;

function wavHeader(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const str = (o: number) => String.fromCharCode(...bytes.slice(o, o + 4));
  return {
    riff: str(0), wave: str(8), fmt: str(12), data: str(36),
    format: v.getUint16(20, true), channels: v.getUint16(22, true),
    rate: v.getUint32(24, true), bits: v.getUint16(34, true),
    dataLen: v.getUint32(40, true), riffLen: v.getUint32(4, true),
  };
}

describe("sounds synth", () => {
  it("uses 24 kHz", () => expect(synth.SAMPLE_RATE).toBe(SR));

  it("click: ~100 ms deep soft thock with release tick", () => {
    const x = synth.synthClick(SR);
    const a = synth.analyze(x, SR);
    expect(a.durMs).toBeGreaterThanOrEqual(90);
    expect(a.durMs).toBeLessThanOrEqual(105);
    expect(a.peakDb).toBeCloseTo(-1, 1);
    expect(a.attackMs).toBeGreaterThanOrEqual(1);
    expect(a.attackMs).toBeLessThanOrEqual(3);
    expect(a.attackMs + a.decay20Ms).toBeLessThanOrEqual(14);
    expect(a.centroidHz).toBeGreaterThan(150);
    expect(a.centroidHz).toBeLessThan(500);
    expect(a.hiShare).toBeLessThan(0.03);
    expect(Math.abs(a.dc)).toBeLessThan(0.002);
    // release at +65 ms: about 8 dB under the press
    const rel = synth.analyze(x.slice(Math.round(0.064 * SR)), SR);
    expect(rel.peakDb - a.peakDb).toBeGreaterThan(-11);
    expect(rel.peakDb - a.peakDb).toBeLessThan(-5);
    // quiet between press and release
    const gap = synth.analyze(x.slice(Math.round(0.03 * SR), Math.round(0.064 * SR)), SR);
    expect(gap.peakDb).toBeLessThan(a.peakDb - 20);
  });

  it("tick: ~25 ms damped tone near 540 Hz", () => {
    const a = synth.analyze(synth.synthTick(SR), SR);
    expect(a.durMs).toBeGreaterThanOrEqual(20);
    expect(a.durMs).toBeLessThanOrEqual(30);
    expect(a.peakDb).toBeCloseTo(-1, 1);
    expect(a.attackMs).toBeGreaterThanOrEqual(1);
    expect(a.attackMs).toBeLessThanOrEqual(3);
    expect(a.attackMs + a.decay20Ms).toBeLessThanOrEqual(13);
    expect(a.centroidHz).toBeGreaterThan(400);
    expect(a.centroidHz).toBeLessThan(800);
    expect(Math.abs(a.dc)).toBeLessThan(0.002);
  });

  it("submit: one ~40 ms bright note near 490 Hz, ~12 ms swell, partial at 3.36 x f0", () => {
    const x = synth.synthSubmit(SR);
    const a = synth.analyze(x, SR);
    expect(a.durMs).toBeGreaterThanOrEqual(35);
    expect(a.durMs).toBeLessThanOrEqual(45);
    expect(a.peakDb).toBeCloseTo(-1, 1);
    // Sample: 8-13 ms onset to peak, -20 dB 9-10 ms after the peak, centroid 690-1020 Hz, 9-18% over 1.6 kHz.
    expect(a.attackMs).toBeGreaterThanOrEqual(8);
    expect(a.attackMs).toBeLessThanOrEqual(13);
    expect(a.decay20Ms).toBeLessThanOrEqual(13);
    expect(a.centroidHz).toBeGreaterThan(600);
    expect(a.centroidHz).toBeLessThan(1000);
    expect(a.hiShare).toBeGreaterThan(0.08);
    expect(a.hiShare).toBeLessThan(0.25);
    expect(Math.abs(a.dc)).toBeLessThan(0.002);
  });

  it("key: ~24 ms dull knock, lower than the tick", () => {
    const a = synth.analyze(synth.synthKey(SR), SR);
    const tick = synth.analyze(synth.synthTick(SR), SR);
    expect(a.durMs).toBeGreaterThanOrEqual(20);
    expect(a.durMs).toBeLessThanOrEqual(30);
    expect(a.peakDb).toBeCloseTo(-1, 1);
    expect(a.attackMs).toBeGreaterThanOrEqual(2);
    expect(a.attackMs).toBeLessThanOrEqual(6);
    expect(a.attackMs + a.decay20Ms).toBeLessThanOrEqual(15);
    // Sample keys: centroid 390-455 Hz, almost nothing over 1.6 kHz.
    expect(a.centroidHz).toBeGreaterThan(350);
    expect(a.centroidHz).toBeLessThan(480);
    expect(a.centroidHz).toBeLessThan(tick.centroidHz - 80);
    expect(a.hiShare).toBeLessThan(0.02);
    expect(Math.abs(a.dc)).toBeLessThan(0.002);
  });

  it("starts and ends at silence (no clicks)", () => {
    for (const x of [synth.synthClick(SR), synth.synthTick(SR), synth.synthSubmit(SR), synth.synthKey(SR)]) {
      expect(Math.abs(x[0]!)).toBeLessThan(0.01);
      expect(Math.abs(x[x.length - 1]!)).toBeLessThan(0.001);
    }
  });

  it("is deterministic", () => {
    expect(synth.encodeWav(synth.synthClick(SR), SR)).toEqual(synth.encodeWav(synth.synthClick(SR), SR));
    expect(synth.encodeWav(synth.synthTick(SR), SR)).toEqual(synth.encodeWav(synth.synthTick(SR), SR));
    expect(synth.encodeWav(synth.synthSubmit(SR), SR)).toEqual(synth.encodeWav(synth.synthSubmit(SR), SR));
    expect(synth.encodeWav(synth.synthKey(SR), SR)).toEqual(synth.encodeWav(synth.synthKey(SR), SR));
  });

  it("writes a valid mono 16-bit 24 kHz WAV header", () => {
    const x = synth.synthTick(SR);
    const wav = synth.encodeWav(x, SR);
    const h = wavHeader(wav);
    expect(h).toMatchObject({ riff: "RIFF", wave: "WAVE", fmt: "fmt ", data: "data", format: 1, channels: 1, rate: SR, bits: 16 });
    expect(h.dataLen).toBe(x.length * 2);
    expect(h.riffLen).toBe(wav.length - 8);
  });

  it("assets.ts matches the synth (run pnpm gen:sounds if this fails)", () => {
    expect(SOUNDS.click).toBe(synth.toBase64(synth.encodeWav(synth.synthClick(SR), SR)));
    expect(SOUNDS.tick).toBe(synth.toBase64(synth.encodeWav(synth.synthTick(SR), SR)));
    expect(SOUNDS.submit).toBe(synth.toBase64(synth.encodeWav(synth.synthSubmit(SR), SR)));
    expect(SOUNDS.key).toBe(synth.toBase64(synth.encodeWav(synth.synthKey(SR), SR)));
  });

  it("keeps assets under 12.5 KB base64", () => {
    const total = Object.values(SOUNDS).reduce((n, s) => n + s.length, 0);
    expect(total).toBeLessThan(12.5 * 1024);
  });
});
