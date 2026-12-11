/**
 * Voice enhancement for recorded Capture audio. Laptop microphones record
 * speech far below listening level (a real meeting measured -45 LUFS, peaks at
 * -25 dBFS), so even at full volume it is hard to hear. The player boosts the
 * voice toward a speech level, slowly up and quickly down, and a limiter after
 * it keeps anything loud from clipping. The pure part, the gain decision, lives
 * here so it can be tested without a browser.
 */
export const ENHANCE = {
  /** Where a speaking voice should sit, RMS dBFS. */
  targetDb: -20,
  /** The most the voice is ever raised. */
  maxGainDb: 30,
  /** Below this the block is silence or room noise: hold the gain, do not chase it. */
  gateDb: -65,
  /** How fast the gain falls when the input gets loud, dB per second. */
  attackDbPerS: 60,
  /** How fast it rises when the input is quiet, dB per second. */
  releaseDbPerS: 6,
  /** Where the gain starts, so the first words are not quiet while it climbs. */
  initialGainDb: 18,
} as const;

/** RMS level of a block of samples in dBFS; -Infinity for digital silence. */
export function levelDb(block: Float32Array): number {
  if (block.length === 0) return -Infinity;
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i]! * block[i]!;
  const rms = Math.sqrt(sum / block.length);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

/**
 * The gain to apply next, given the gain now, the input level measured before
 * the gain (so the loop never measures its own output) and the time since the
 * last step. Never below unity, never above the ceiling.
 */
export function nextGainDb(currentDb: number, inputDb: number, dtS: number): number {
  if (!(inputDb >= ENHANCE.gateDb) || dtS <= 0) return currentDb;
  const wanted = Math.min(ENHANCE.maxGainDb, Math.max(0, ENHANCE.targetDb - inputDb));
  if (wanted < currentDb) return Math.max(wanted, currentDb - ENHANCE.attackDbPerS * dtS);
  return Math.min(wanted, currentDb + ENHANCE.releaseDbPerS * dtS);
}

export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}
