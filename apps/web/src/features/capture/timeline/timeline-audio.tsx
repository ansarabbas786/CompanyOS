'use client';

import { useCaptureChunkMedia } from '@kortix/sdk/react';
import { SpeakerHighIcon, SpeakerLowIcon, SpeakerSlashIcon, WaveformIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@kortix/ui/button';
import Hint from '@kortix/ui/hint';
import { Slider } from '@kortix/ui/slider';
import { useTranslations } from '@/i18n/use-translations';

import { dbToGain, ENHANCE, levelDb, nextGainDb } from './audio-enhance';
import { AUDIO_MAX_RATE, audioCommand, audioSegmentAt, type AudioSegment } from './audio-sync';
import type { Scrubber } from './use-scrubber';

const VOLUME_KEY = 'kortix.capture.timeline.volume';
const MUTED_KEY = 'kortix.capture.timeline.muted';
const ENHANCE_KEY = 'kortix.capture.timeline.voiceBoost';
/** How often the voice level is measured and the boost adjusted. */
const AGC_TICK_MS = 100;

const parseBool = (raw: string) => (raw === 'true' ? true : raw === 'false' ? false : null);

/**
 * The Web Audio graph the element plays through while the voice boost is
 * available: speech band filters and a presence lift, an automatic gain that
 * raises quiet voices (audio-enhance.ts), a limiter so the boost never clips,
 * then the listener's volume.
 */
interface VoiceChain {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  /** First node of the boost path. */
  input: AudioNode;
  analyser: AnalyserNode;
  agc: GainNode;
  out: GainNode;
}

function buildVoiceChain(el: HTMLAudioElement): VoiceChain | null {
  const Ctx =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctx) return null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctx();
    const source = ctx.createMediaElementSource(el);
    const highpass = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 90, Q: 0.7 });
    const lowpass = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 7500, Q: 0.7 });
    const presence = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 2500, Q: 1, gain: 4 });
    const analyser = new AnalyserNode(ctx, { fftSize: 4096 });
    const agc = new GainNode(ctx, { gain: dbToGain(ENHANCE.initialGainDb) });
    const limiter = new DynamicsCompressorNode(ctx, {
      threshold: -6,
      knee: 0,
      ratio: 20,
      attack: 0.002,
      release: 0.15,
    });
    const out = new GainNode(ctx);
    highpass.connect(lowpass).connect(presence).connect(analyser).connect(agc).connect(limiter).connect(out);
    out.connect(ctx.destination);
    return { ctx, source, input: highpass, analyser, agc, out };
  } catch {
    void ctx?.close().catch(() => {});
    return null;
  }
}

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
  /** Raise quiet voices toward a speech level. On by default. */
  voiceBoost: boolean;
  setVoiceBoost: (on: boolean) => void;
  /** The browser can process the audio (Web Audio present, media allows CORS). */
  voiceBoostAvailable: boolean;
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
    readStored(MUTED_KEY, parseBool, false),
  );
  const [voiceBoost, setVoiceBoostState] = useState(() => readStored(ENHANCE_KEY, parseBool, true));
  const setVoiceBoost = (on: boolean) => {
    setVoiceBoostState(on);
    writeStored(ENHANCE_KEY, String(on));
  };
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

  const gainDbRef = useRef<number>(ENHANCE.initialGainDb);

  const media = useCaptureChunkMedia(accountId, enabled ? segmentId : null, { userId, deviceId });
  const audio = media.data?.chunk_id === segmentId ? media.data?.audio : null;
  const url = audio && !audio.encrypted ? audio.url : null;

  const elRef = useRef<HTMLAudioElement | null>(null);
  const loadedRef = useRef<string | null>(null);
  const chainRef = useRef<VoiceChain | null>(null);
  const [chainReady, setChainReady] = useState(false);
  const [boostAvailable, setBoostAvailable] = useState(true);
  useEffect(() => {
    const el = new Audio();
    el.preload = 'auto';
    // Web Audio only hears media fetched with CORS; without it the boost would play silence.
    el.crossOrigin = 'anonymous';
    elRef.current = el;
    const onError = () => {
      // The media host refused the CORS fetch (or the file is bad): fall back to plain
      // playback for the rest of the session. Only before the graph exists: once the
      // element feeds it, media without CORS would play as silence.
      if (el.crossOrigin === null || chainRef.current) return;
      el.removeAttribute('crossorigin');
      loadedRef.current = null;
      setBoostAvailable(false);
    };
    // The graph is built only once media has loaded with CORS, so a host that refuses
    // it never leaves the listener with a silent player.
    const onLoaded = () => {
      if (chainRef.current || el.crossOrigin === null) return;
      const chain = buildVoiceChain(el);
      if (!chain) {
        setBoostAvailable(false);
        return;
      }
      chainRef.current = chain;
      setChainReady(true);
    };
    el.addEventListener('error', onError);
    el.addEventListener('loadedmetadata', onLoaded);
    return () => {
      el.removeEventListener('error', onError);
      el.removeEventListener('loadedmetadata', onLoaded);
      el.pause();
      el.removeAttribute('src');
      el.load();
      void chainRef.current?.ctx.close().catch(() => {});
      chainRef.current = null;
      elRef.current = null;
      loadedRef.current = null;
    };
  }, []);

  // Volume and mute: on the graph's output once it exists, on the element before that.
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const chain = chainRef.current;
    if (chain) {
      el.volume = 1;
      el.muted = false;
      chain.out.gain.setTargetAtTime(muted ? 0 : volume, chain.ctx.currentTime, 0.01);
    } else {
      el.volume = volume;
      el.muted = muted;
    }
  }, [volume, muted, chainReady]);

  // The boost on or off: the element feeds the boost path, or the output directly.
  const boosting = voiceBoost && chainReady;
  useEffect(() => {
    const chain = chainRef.current;
    if (!chain) return;
    chain.source.disconnect();
    chain.source.connect(boosting ? chain.input : chain.out);
  }, [boosting, chainReady]);

  // A browser starts audio suspended until the page is used; Play is that use.
  useEffect(() => {
    const ctx = chainRef.current?.ctx;
    if (playing && ctx?.state === 'suspended') void ctx.resume().catch(() => {});
  }, [playing, chainReady]);

  // The automatic gain: measure the voice before the boost and step toward the target.
  useEffect(() => {
    const chain = chainRef.current;
    if (!chain || !boosting || !playing) return;
    const block = new Float32Array(chain.analyser.fftSize);
    let gainDb = gainDbRef.current;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      chain.analyser.getFloatTimeDomainData(block);
      gainDb = nextGainDb(gainDb, levelDb(block), (now - last) / 1000);
      last = now;
      gainDbRef.current = gainDb;
      chain.agc.gain.setTargetAtTime(dbToGain(gainDb), chain.ctx.currentTime, 0.05);
    }, AGC_TICK_MS);
    return () => window.clearInterval(id);
  }, [boosting, playing, chainReady]);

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
    voiceBoost,
    setVoiceBoost,
    voiceBoostAvailable: boostAvailable,
  };
}

/** Mute toggle, volume slider and voice boost toggle for the timeline's audio. */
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
      {audio.voiceBoostAvailable && (
        <Hint label={audio.voiceBoost ? t('voiceBoostOn') : t('voiceBoostOff')}>
          <Button
            variant={audio.voiceBoost ? 'secondary-outline' : 'outline'}
            size="icon-sm"
            aria-label={t('voiceBoost')}
            aria-pressed={audio.voiceBoost}
            onClick={() => audio.setVoiceBoost(!audio.voiceBoost)}
          >
            <WaveformIcon
              weight={audio.voiceBoost ? 'bold' : 'regular'}
              className="size-3.5 shrink-0"
            />
          </Button>
        </Hint>
      )}
    </div>
  );
}
