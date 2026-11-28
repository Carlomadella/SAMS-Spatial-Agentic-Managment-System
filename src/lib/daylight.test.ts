import { describe, expect, it } from "vitest";
import { lampGain } from "./daylight";

describe("lampGain", () => {
  it("is full at night and drops to the floor at noon", () => {
    expect(lampGain(0)).toBeCloseTo(1, 5);
    expect(lampGain(1)).toBeCloseTo(0.12, 5);
  });

  it("decreases monotonically as daylight grows", () => {
    expect(lampGain(0.2)).toBeGreaterThan(lampGain(0.5));
    expect(lampGain(0.5)).toBeGreaterThan(lampGain(0.8));
  });

  it("respects a custom floor and clamps out-of-range dayness", () => {
    expect(lampGain(1, 0.3)).toBeCloseTo(0.3, 5);
    expect(lampGain(-0.5)).toBeCloseTo(1, 5); // clamped to 0 → full
    expect(lampGain(2)).toBeCloseTo(0.12, 5); // clamped to 1 → floor
  });
});
