import { describe, expect, test } from 'bun:test';

import { AUDIO_DRIFT_S, audioCommand, audioSegmentAt, type AudioSegment } from './audio-sync';

const MIN = 60_000;
const t0 = Date.parse('2026-12-10T11:36:00.000Z');
const segs: AudioSegment[] = [
  { id: 'a', s: t0, e: t0 + MIN },
  { id: 'b', s: t0 + MIN, e: t0 + 2 * MIN },
  // a gap: the recorder was paused for a minute
  { id: 'c', s: t0 + 3 * MIN, e: t0 + 4 * MIN },
];

describe('audioSegmentAt', () => {
  test('finds the segment holding the playhead', () => {
    expect(audioSegmentAt(segs, t0)?.id).toBe('a');
    expect(audioSegmentAt(segs, t0 + 30_000)?.id).toBe('a');
    expect(audioSegmentAt(segs, t0 + 3 * MIN + 1)?.id).toBe('c');
  });

  test('a segment end belongs to the next segment, not to the one ending', () => {
    expect(audioSegmentAt(segs, t0 + MIN)?.id).toBe('b');
  });

  test('nothing before the first, in a gap, or after the last segment', () => {
    expect(audioSegmentAt(segs, t0 - 1)).toBeNull();
    expect(audioSegmentAt(segs, t0 + 2 * MIN + 5_000)).toBeNull();
    expect(audioSegmentAt(segs, t0 + 4 * MIN)).toBeNull();
    expect(audioSegmentAt([], t0)).toBeNull();
  });

  test('works on segments that arrive out of order', () => {
    const shuffled = [segs[2], segs[0], segs[1]];
    expect(audioSegmentAt(shuffled, t0 + 90_000)?.id).toBe('b');
  });
});

describe('audioCommand', () => {
  const base = {
    playing: true,
    enabled: true,
    rate: 1,
    t: t0 + 30_000,
    loadedId: 'a',
    currentTime: 30,
  };

  test('plays the segment under the playhead at the matching offset', () => {
    expect(audioCommand({ ...base, segment: segs[0] })).toEqual({
      kind: 'play',
      segmentId: 'a',
      offset: 30,
      seek: false,
    });
  });

  test('seeks when the loaded segment is a different one', () => {
    // Same position inside the minute, but the element still holds segment a's media.
    const cmd = audioCommand({ ...base, segment: segs[1], t: t0 + 75_000, loadedId: 'a', currentTime: 15 });
    expect(cmd).toEqual({ kind: 'play', segmentId: 'b', offset: 15, seek: true });
    // Nothing loaded yet: load and seek.
    const first = audioCommand({ ...base, segment: segs[0], loadedId: null });
    expect(first.kind === 'play' && first.seek).toBe(true);
  });

  test('seeks when the audio drifted from the playhead (a scrub while playing)', () => {
    const cmd = audioCommand({ ...base, segment: segs[0], currentTime: 30 + AUDIO_DRIFT_S + 0.01 });
    expect(cmd.kind === 'play' && cmd.seek).toBe(true);
    const behind = audioCommand({ ...base, segment: segs[0], currentTime: 30 - AUDIO_DRIFT_S - 0.01 });
    expect(behind.kind === 'play' && behind.seek).toBe(true);
  });

  test('leaves small drift alone so playback does not stutter', () => {
    const cmd = audioCommand({ ...base, segment: segs[0], currentTime: 30 + AUDIO_DRIFT_S / 2 });
    expect(cmd).toEqual({ kind: 'play', segmentId: 'a', offset: 30, seek: false });
  });

  test('silent while paused, with the audio layer off, in a gap, or above 1x', () => {
    expect(audioCommand({ ...base, segment: segs[0], playing: false })).toEqual({ kind: 'silent' });
    expect(audioCommand({ ...base, segment: segs[0], enabled: false })).toEqual({ kind: 'silent' });
    expect(audioCommand({ ...base, segment: null })).toEqual({ kind: 'silent' });
    expect(audioCommand({ ...base, segment: segs[0], rate: 4 })).toEqual({ kind: 'silent' });
  });
});
