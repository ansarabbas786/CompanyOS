/**
 * Audio playback rules for the timeline: which recorded audio segment sits under
 * the playhead, and what the <audio> element should do about it.
 *
 * The playhead clock stays the master (it drives the screen frames). The audio
 * element follows it: it plays the segment under the playhead from the matching
 * offset and is re-seeked only when it drifts past AUDIO_DRIFT_S, so a scrub
 * while playing lands at once and ordinary clock skew never stutters.
 */

/** One recorded audio segment (the recorder writes one per wall-clock minute). */
export interface AudioSegment {
  id: string;
  /** Start, epoch ms. */
  s: number;
  /** End, epoch ms (exclusive). */
  e: number;
}

/** Audio plays at 1× only: above that it is unintelligible, and browsers mute or clamp it. */
export const AUDIO_MAX_RATE = 1;

/** Seconds the element may wander from the playhead before it is re-seeked. */
export const AUDIO_DRIFT_S = 0.5;

/** The segment holding `t` (start inclusive, end exclusive), or null in a gap. */
export function audioSegmentAt(segments: readonly AudioSegment[], t: number): AudioSegment | null {
  let hit: AudioSegment | null = null;
  for (const seg of segments) {
    if (seg.s <= t && t < seg.e && (!hit || seg.s > hit.s)) hit = seg;
  }
  return hit;
}

export type AudioCommand =
  | { kind: 'silent' }
  | { kind: 'play'; segmentId: string; offset: number; seek: boolean };

/**
 * What the audio element should do now. `loadedId` is the segment whose media
 * the element holds; `currentTime` is its position in seconds.
 */
export function audioCommand(input: {
  playing: boolean;
  enabled: boolean;
  rate: number;
  segment: AudioSegment | null;
  t: number;
  loadedId: string | null;
  currentTime: number;
}): AudioCommand {
  const { playing, enabled, rate, segment, t, loadedId, currentTime } = input;
  if (!playing || !enabled || rate > AUDIO_MAX_RATE || !segment) return { kind: 'silent' };
  const offset = (t - segment.s) / 1000;
  const seek = loadedId !== segment.id || Math.abs(currentTime - offset) > AUDIO_DRIFT_S;
  return { kind: 'play', segmentId: segment.id, offset, seek };
}
