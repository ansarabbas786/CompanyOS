'use client';

import { useCaptureChunkMedia } from '@kortix/sdk/react';
import { SpeakerHighIcon, SpeakerLowIcon, SpeakerSlashIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@kortix/ui/button';
import Hint from '@kortix/ui/hint';
import { Slider } from '@kortix/ui/slider';
import { useTranslations } from '@/i18n/use-translations';

import { AUDIO_MAX_RATE, audioCommand, audioSegmentAt, type AudioSegment } from './audio-sync';
import type { Scrubber } from './use-scrubber';

const VOLUME_KEY = 'kortix.capture.timeline.volume';
const MUTED_KEY = 'kortix.capture.timeline.muted';

function readStored<T>(key: string, parse: (raw: string) => T | null, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    const value = raw === null ? null : parse(raw);
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode or a full quota: the setting just does not persist.
  }
}

export interface TimelineAudio {
  /** The loaded window holds recorded audio for this device. */
  available: boolean;
  volume: number;
  muted: boolean;
  setVolume: (v: number) => void;
  setMuted: (m: boolean) => void;
  /** Audio is held back because the speed is above 1×. */
  rateTooHigh: boolean;
}

/**
 * Plays the recorded audio under the playhead while the timeline plays. The
 * playhead stays the clock; the element follows it (see audio-sync.ts). One
 * segment's signed URL is read at a time, the segment under the playhead, so a
 * press on Play starts the sound without another round trip.
 */
export function useTimelineAudio({
  accountId,
  userId,
  deviceId,
  segments,
  scrubber,
  playing,
  speed,
  enabled,
}: {
  accountId: string;
  userId: string | undefined;
  deviceId: string | undefined;
  segments: readonly AudioSegment[];
  scrubber: Scrubber;
  playing: boolean;
  speed: number;
  enabled: boolean;
}): TimelineAudio {
  const [volume, setVolumeState] = useState(() =>
    readStored(VOLUME_KEY, (raw) => {
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
    }, 1),
  );
  const [muted, setMutedState] = useState(() =>
    readStored(MUTED_KEY, (raw) => (raw === 'true' ? true : raw === 'false' ? false : null), false),
  );
  const setVolume = (v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    setVolumeState(clamped);
    writeStored(VOLUME_KEY, String(clamped));
    if (clamped > 0 && muted) setMuted(false);
  };
  const setMuted = (m: boolean) => {
    setMutedState(m);
    writeStored(MUTED_KEY, String(m));
  };

  // The segment under the playhead, tracked without re-rendering on every frame.
  const [segmentId, setSegmentId] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setSegmentId(audioSegmentAt(segments, scrubber.get().T)?.id ?? null);
    update();
    return scrubber.subscribe(update);
  }, [segments, scrubber]);

  const media = useCaptureChunkMedia(accountId, enabled ? segmentId : null, { userId, deviceId });
  const audio = media.data?.chunk_id === segmentId ? media.data?.audio : null;
  const url = audio && !audio.encrypted ? audio.url : null;

  const elRef = useRef<HTMLAudioElement | null>(null);
  const loadedRef = useRef<string | null>(null);
  useEffect(() => {
    const el = new Audio();
    el.preload = 'auto';
    elRef.current = el;
    return () => {
      el.pause();
      el.removeAttribute('src');
      el.load();
      elRef.current = null;
      loadedRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    el.volume = volume;
    el.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const sync = () => {
      const T = scrubber.get().T;
      const segment = audioSegmentAt(segments, T);
      const cmd = audioCommand({
        playing,
        enabled,
        rate: speed,
        segment,
        t: T,
        loadedId: loadedRef.current,
        currentTime: el.currentTime,
      });
      if (cmd.kind === 'silent') {
        if (!el.paused) el.pause();
        return;
      }
      if (loadedRef.current !== cmd.segmentId) {
        // The URL for this segment has not arrived yet: stay quiet until it does.
        if (!url || segmentId !== cmd.segmentId) {
          if (!el.paused) el.pause();
          return;
        }
        el.src = url;
        loadedRef.current = cmd.segmentId;
      }
      if (cmd.seek) el.currentTime = cmd.offset;
      if (el.paused) void el.play().catch(() => {});
    };
    sync();
    return scrubber.subscribe(sync);
  }, [scrubber, segments, playing, enabled, speed, url, segmentId]);

  return {
    available: segments.length > 0,
    volume,
    muted,
    setVolume,
    setMuted,
    rateTooHigh: speed > AUDIO_MAX_RATE,
  };
}

/** Mute toggle and volume slider for the timeline's audio. */
export function VolumeControl({ audio }: { audio: TimelineAudio }) {
  const t = useTranslations('capture.timeline');
  if (!audio.available) return null;
  const silent = audio.muted || audio.volume === 0;
  const label = audio.rateTooHigh ? t('audioAtNormalSpeed') : silent ? t('unmute') : t('mute');
  const Icon = silent ? SpeakerSlashIcon : audio.volume < 0.5 ? SpeakerLowIcon : SpeakerHighIcon;
  return (
    <div className="flex items-center gap-1.5">
      <Hint label={label}>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={silent ? t('unmute') : t('mute')}
          aria-pressed={silent}
          onClick={() => {
            if (silent && audio.volume === 0) audio.setVolume(1);
            else audio.setMuted(!audio.muted);
          }}
        >
          <Icon className={`size-3.5 shrink-0 ${audio.rateTooHigh ? 'opacity-50' : ''}`} />
        </Button>
      </Hint>
      {/* The thumb's hit area reaches past the track's ends: the margin keeps it off
          the mute button and the speed picker at 0 and at full volume. */}
      <Slider
        className="mx-3 w-20"
        aria-label={t('volume')}
        min={0}
        max={1}
        step={0.05}
        value={[audio.muted ? 0 : audio.volume]}
        onValueChange={([v]) => audio.setVolume(v ?? 0)}
      />
    </div>
  );
}
