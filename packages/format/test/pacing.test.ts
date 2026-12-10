import { describe, expect, it } from "vitest";
import { calm, shiftTime, unshiftTime, type Hold } from "../src/index.js";

describe("calm", () => {
  it("is 20% of the clip, at least 700 ms, at most 1500 ms", () => {
    expect(calm(1000)).toBe(700);
    expect(calm(5000)).toBe(1000);
    expect(calm(5102)).toBe(1020);
    expect(calm(20_000)).toBe(1500);
    expect(calm(0)).toBe(700);
  });
});

describe("shiftTime / unshiftTime", () => {
  const holds: Hold[] = [
    { atMs: 1000, addMs: 400 },
    { atMs: 3000, addMs: 200 },
  ];

  it("a time at or after a hold moves by that hold; earlier times stay", () => {
    expect(shiftTime(999, holds)).toBe(999);
    expect(shiftTime(1000, holds)).toBe(1400);
    expect(shiftTime(2999, holds)).toBe(3399);
    expect(shiftTime(3000, holds)).toBe(3600);
    expect(shiftTime(5000, holds)).toBe(5600);
  });

  it("holds in any order give the same result", () => {
    expect(shiftTime(5000, [...holds].reverse())).toBe(5600);
  });

  it("unshift undoes shift", () => {
    for (const t of [0, 999, 1000, 1500, 2999, 3000, 9000]) expect(unshiftTime(shiftTime(t, holds), holds)).toBe(t);
  });

  it("a time inside a hold goes back to the hold point", () => {
    expect(unshiftTime(1000, holds)).toBe(1000);
    expect(unshiftTime(1200, holds)).toBe(1000);
    expect(unshiftTime(3500, holds)).toBe(3000);
  });

  it("no holds: no change", () => {
    expect(shiftTime(1234, [])).toBe(1234);
    expect(unshiftTime(1234, [])).toBe(1234);
  });
});
