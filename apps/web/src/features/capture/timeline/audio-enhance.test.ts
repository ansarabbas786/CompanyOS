import { describe, expect, test } from 'bun:test';

import { ENHANCE, levelDb, nextGainDb } from './audio-enhance';

describe('levelDb', () => {
  test('reads the RMS level of a block in dBFS', () => {
    expect(levelDb(new Float32Array([0.1, -0.1, 0.1, -0.1]))).toBeCloseTo(-20, 5);
  });

  test('digital silence is minus infinity, not NaN', () => {
    expect(levelDb(new Float32Array(8))).toBe(-Infinity);
    expect(levelDb(new Float32Array(0))).toBe(-Infinity);
  });
});

describe('nextGainDb', () => {
  test('raises a quiet voice toward the speech target, at the release rate', () => {
    // A recorded voice at -45 dBFS wants +25 dB; from +10 it climbs 6 dB/s.
    expect(nextGainDb(10, -45, 1)).toBeCloseTo(10 + ENHANCE.releaseDbPerS, 5);
    // ...and stops at the target rather than overshooting it.
    expect(nextGainDb(24, -45, 1)).toBeCloseTo(ENHANCE.targetDb + 45, 5);
  });

  test('never boosts past the ceiling, however quiet the voice', () => {
    expect(nextGainDb(ENHANCE.maxGainDb, -62, 10)).toBe(ENHANCE.maxGainDb);
  });

  test('backs off fast when the input gets loud', () => {
    // A shout at -12 dBFS with +25 dB applied must fall at the attack rate.
    expect(nextGainDb(25, -12, 0.1)).toBeCloseTo(25 - ENHANCE.attackDbPerS * 0.1, 5);
  });

  test('never cuts below unity: a loud recording plays as recorded', () => {
    expect(nextGainDb(1, -5, 10)).toBe(0);
  });

  test('holds the gain through silence and room noise instead of pumping it up', () => {
    expect(nextGainDb(18, -Infinity, 1)).toBe(18);
    expect(nextGainDb(18, ENHANCE.gateDb - 1, 1)).toBe(18);
  });

  test('a voice just above the gate is boosted', () => {
    expect(nextGainDb(10, ENHANCE.gateDb + 1, 1)).toBeGreaterThan(10);
  });

  test('no time passed, or a clock that stepped back, means no change', () => {
    expect(nextGainDb(12, -45, 0)).toBe(12);
    expect(nextGainDb(12, -45, -1)).toBe(12);
  });
});
