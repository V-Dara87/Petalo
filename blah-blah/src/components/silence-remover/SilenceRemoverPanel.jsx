import { useState, useRef, useEffect, useMemo, useCallback, memo } from 'react';
import {
  Scissors,
  Volume2,
  Sliders,
  Clock,
  Layers,
  Film,
  Music,
  ArrowRight,
  Play,
  Pause,
  RotateCcw,
  Sparkles,
  Cpu,
  MessageCircleOff,
} from 'lucide-react';
import { decodeAudio } from '../../utils/audioWaveform';
import {
  detectSilenceWithWebAudio,
  detectSilenceWithFfmpeg,
  computeAudibleAndSilentSegments,
  addFillerCuts,
  formatTime,
  isTauri,
  isFfmpegAvailable,
} from '../../services/silenceDetector';
import { findClipFillers, playFiller } from '../../services/fillerDetector';
import './silence-remover-panel.css';

// Media longer than this is never decoded into an AudioBuffer in the desktop
// build (see utils/audioWaveform.js) — silence detection uses the FFmpeg
// `silencedetect` path instead. The in-memory Web Audio analyzer stays for
// short clips and the browser build, where it is fast and needs no sidecar.
const LONG_CLIP_DECODE_LIMIT_SEC = 10 * 60;

// Module-level so default props / "empty" state values keep ONE identity.
// A fresh `[]` / `{}` every time makes setState and memo bail-outs fail and
// turns an effect that "clears" state into a render loop trigger.
const EMPTY_ARRAY = Object.freeze([]);
const EMPTY_OBJECT = Object.freeze({});

function shallowEqualObjects(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every((k) => a[k] === b[k]);
}

/** Returns the previous object while the new one is shallow-equal to it. */
function useStableShallow(next) {
  const ref = useRef(next);
  if (ref.current !== next && !shallowEqualObjects(ref.current, next)) {
    ref.current = next;
  }
  return ref.current;
}

/** True for clips that carry audio we can analyse. */
function isMediaClip(e) {
  return (
    e.type === 'audio' ||
    e.type === 'video' ||
    !!e.components?.some((c) => c.type === 'AudioSource' || c.type === 'VideoRenderer')
  );
}

/** Where a clip's audio lives: blob/url, disk path (Tauri), in-point, length. */
function resolveSourceInfo(clip, mediaAssets) {
  if (!clip) return null;
  let url = clip.src;
  let filePath = null;
  const comp = clip.components?.find((c) => c.type === 'AudioSource' || c.type === 'VideoRenderer');
  if (comp?.src) url = comp.src;
  const asset =
    mediaAssets.find((a) => a.url === url)
    || mediaAssets.find((a) => a.name === clip.name || url?.includes(a.name));
  if (asset?.path) filePath = asset.path;
  return {
    url,
    filePath,
    mediaOffset: comp?.mediaOffset || 0,
    duration: clip.duration || 0,
    assetDuration: asset?.duration || 0,
  };
}

/** What findClipFillers / playFiller need to know about a clip, or null without a file. */
function voiceSourceOf(clip, mediaAssets) {
  const info = resolveSourceInfo(clip, mediaAssets);
  if (!info?.url) return null;
  const comp = clip.components?.find((c) => c.type === 'AudioSource' || c.type === 'VideoRenderer');
  const speed = (Number(comp?.speed) || 1) * (Number(clip.components?.find((c) => c.type === 'Transform')?.speed) || 1);
  return { url: info.url, filePath: info.filePath, mediaOffset: info.mediaOffset, sourceDuration: info.duration * speed, speed };
}

/** Inverts cut segments into the kept (audible) segments of a clip. */
function invertCuts(cuts, clipDur) {
  if (!clipDur || clipDur <= 0) return [];
  const sorted = [...cuts].sort((a, b) => a.start - b.start);
  const kept = [];
  let curTime = 0;
  for (const cut of sorted) {
    if (cut.start > curTime + 0.02) {
      kept.push({
        start: Math.round(curTime * 1000) / 1000,
        end: Math.round(cut.start * 1000) / 1000,
        duration: Math.round((cut.start - curTime) * 1000) / 1000,
      });
    }
    curTime = Math.max(curTime, cut.end);
  }
  if (curTime < clipDur - 0.02) {
    kept.push({
      start: Math.round(curTime * 1000) / 1000,
      end: Math.round(clipDur * 1000) / 1000,
      duration: Math.round((clipDur - curTime) * 1000) / 1000,
    });
  }
  return kept;
}

// Decoded buffers reused between track-mode runs (threshold drags re-detect
// every clip; decoding is the slow part). Small cap so it can't hoard memory.
const TRACK_BUFFER_CACHE_MAX = 6;

/**
 * SilenceRemoverPanel — Dockable Panel for Audio Silence Detection & Cutting
 *
 * Provides real-time silence detection with adjustable threshold (dB),
 * minimum pause duration, and padding/offset buffers. Features live audio
 * auditioning with dynamic silence skipping, individual pause toggle,
 * and live on-timeline cut overlay broadcasting.
 */
export const SilenceRemoverPanel = memo(function SilenceRemoverPanel({
  activeTargetType = 'clip', // 'clip' | 'track'
  activeTargetId = null,
  allEntities = EMPTY_ARRAY,
  allTracks = EMPTY_ARRAY,
  mediaAssets = EMPTY_ARRAY,
  onApplyCutSilence,
  onUpdatePreviewCuts, // (previewData: { targetType, targetId, cuts: [] }) => void
  // False while the dock tab holding this panel is hidden. A hidden panel does
  // no decode / detection / preview broadcast / audition (see dock/panels.jsx).
  isVisible = true,
}) {
  // Master on/off switch for the whole panel. Starts OFF: previously
  // this panel ran audio decode + silence detection + live timeline-cut
  // overlays unconditionally the moment it had an activeClip, so simply
  // opening the tab silently painted cut regions onto the timeline even
  // if you just wanted to glance at it. Every effect below now checks
  // this before doing any work, and the timeline overlay is explicitly
  // cleared when it flips off.
  const [isEnabled, setIsEnabled] = useState(false);
 
  const [targetType, setTargetType] = useState(activeTargetType);
  const [selectedClipId, setSelectedClipId] = useState(activeTargetId);
  const [selectedTrackId, setSelectedTrackId] = useState(null);
 
  // Settings
  const [thresholdDb, setThresholdDb] = useState(-45);
  const [minSilenceDuration, setMinSilenceDuration] = useState(0.4);
  const [padding, setPadding] = useState(0.12); // 120ms offset / padding
  const [minSpeechDuration, setMinSpeechDuration] = useState(0.15);
  const [rippleMode, setRippleMode] = useState(true);
  const [useFfmpegEngine, setUseFfmpegEngine] = useState(false);
  const [disabledCutIds, setDisabledCutIds] = useState(() => new Set());
  // Filler sounds ("umm / uhh / えー"), found by sound: { [clipId]: fillers[] },
  // and the ones the user unchecked ("clipId:start").
  const [cutFillers, setCutFillers] = useState(false);
  const [fillerSensitivity, setFillerSensitivity] = useState(0.5);
  const [fillersByClip, setFillersByClip] = useState(EMPTY_OBJECT);
  const [keptFillers, setKeptFillers] = useState(() => new Set());
  const [fillerStatus, setFillerStatus] = useState(''); // '' | 'busy' | error text
  // Manual edge overrides for auto-detected cuts, keyed by cut.id (see
  // computeAudibleAndSilentSegments — cut ids are stable across a given
  // detection run since they're derived from index + rounded start time).
  // computed.cutSegments below is fully re-derived from raw detection on
  // every threshold/padding change, so without this map any drag done on
  // the timeline's cut-edge handles would be silently discarded the next
  // time anything re-triggers detection. This map is applied ON TOP of
  // computed.cutSegments (see `displayCutSegments` below) and is the
  // source of truth once the user has manually adjusted a given cut.
  const [manualCutOverrides, setManualCutOverrides] = useState(EMPTY_OBJECT); // { [cutId]: { start, end } }
 
  // Audio / Detection state
  const [audioBuffer, setAudioBuffer] = useState(null);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [isDetecting, setIsDetecting] = useState(false);
  const [rawSilenceIntervals, setRawSilenceIntervals] = useState(EMPTY_ARRAY);
  const [ffmpegSupported, setFfmpegSupported] = useState(false);
 
  // Live Audition Player
  const [isAuditioning, setIsAuditioning] = useState(false);
  const [auditionCurrentTime, setAuditionCurrentTime] = useState(0);
  const audioContextRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const auditionRafRef = useRef(null);
  const auditionStartWallTimeRef = useRef(0);
  const auditionStartAudioTimeRef = useRef(0);
  // URL the current audioBuffer was decoded from, and the inputs of the last
  // COMPLETED detection run. They let a hide -> show (or any effect re-run with
  // unchanged inputs) skip the decode / detection instead of redoing it.
  const decodedUrlRef = useRef(null);
  const lastDetectionRef = useRef(null);
  // Track mode: raw silence intervals per clip { [clipId]: intervals[] }.
  const [trackRawByClip, setTrackRawByClip] = useState(EMPTY_OBJECT);
  const trackBufferCacheRef = useRef(new Map());

  // Check FFmpeg availability on mount
  useEffect(() => {
    isFfmpegAvailable().then((avail) => setFfmpegSupported(avail));
  }, []);
 
  // Update target when props change
  useEffect(() => {
    if (activeTargetId) {
      if (activeTargetType === 'track') {
        setTargetType('track');
        setSelectedTrackId(activeTargetId);
      } else {
        setTargetType('clip');
        setSelectedClipId(activeTargetId);
      }
      // Only replace the Set when it actually has entries; a fresh empty Set
      // is a state change and forced a needless extra render.
      setDisabledCutIds((prev) => (prev.size === 0 ? prev : new Set()));
    }
  }, [activeTargetId, activeTargetType]);
 
  // Active clip resolution
  const activeClip = useMemo(() => {
    if (targetType === 'clip') {
      if (selectedClipId) {
        const found = allEntities.find((e) => e.id === selectedClipId);
        if (found && isMediaClip(found)) return found;
      }
      // Default to first audio/video clip
      return allEntities.find(isMediaClip) || null;
    }
    return null;
  }, [targetType, selectedClipId, allEntities]);

  // ── Track mode ──────────────────────────────────────────────────────────
  // The dropdown always SHOWS a track, so the effective one must always exist
  // too: selectedTrackId starts null, and with `value=""` the <select> displays
  // its first option while nothing is actually selected (so "Entire Track"
  // analysed and cut nothing).
  const effectiveTrackId = useMemo(() => {
    if (allTracks.length === 0) return null;
    if (selectedTrackId && allTracks.some((t) => t.id === selectedTrackId)) return selectedTrackId;
    const selectedEntity = allEntities.find((e) => e.id === selectedClipId);
    if (selectedEntity && allTracks.some((t) => t.id === selectedEntity.trackId)) {
      return selectedEntity.trackId;
    }
    const firstWithMedia = allTracks.find((t) =>
      allEntities.some((e) => e.trackId === t.id && !e.parentId && isMediaClip(e))
    );
    return (firstWithMedia || allTracks[0]).id;
  }, [selectedTrackId, selectedClipId, allTracks, allEntities]);

  // Top-level audio/video clips on that track, in timeline order.
  const trackClips = useMemo(() => {
    if (targetType !== 'track' || !effectiveTrackId) return EMPTY_ARRAY;
    return allEntities
      .filter((e) => e.trackId === effectiveTrackId && !e.parentId && isMediaClip(e))
      .sort((a, b) => a.startTime - b.startTime);
  }, [targetType, effectiveTrackId, allEntities]);

  const mediaClipCountByTrack = useMemo(() => {
    const counts = {};
    for (const e of allEntities) {
      if (!e.parentId && isMediaClip(e)) counts[e.trackId] = (counts[e.trackId] || 0) + 1;
    }
    return counts;
  }, [allEntities]);

  // Per-clip source info as a plain string signature: it only changes when
  // something detection depends on changes, not on every drag of a clip.
  const trackSourceSig = useMemo(
    () =>
      trackClips
        .map((c) => {
          const i = resolveSourceInfo(c, mediaAssets);
          return [c.id, i.url, i.filePath, i.mediaOffset, i.duration, i.assetDuration].join('|');
        })
        .join(';'),
    [trackClips, mediaAssets]
  );
  const trackClipsRef = useRef(trackClips);
  trackClipsRef.current = trackClips;
  const mediaAssetsRef = useRef(mediaAssets);
  mediaAssetsRef.current = mediaAssets;

  // Pause toggles are keyed by position within one clip's detection run, so
  // they mean nothing once the target changes.
  useEffect(() => {
    setDisabledCutIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [targetType, effectiveTrackId]);
 
  // Audio/video clips for dropdown
  const audioVideoClips = useMemo(() => {
    return allEntities.filter(isMediaClip);
  }, [allEntities]);
 
  // Audio source resolution
  const rawAudioSourceInfo = useMemo(
    () => resolveSourceInfo(activeClip, mediaAssets),
    [activeClip, mediaAssets]
  );
  // activeClip gets a new identity on every edit of that clip (and while it is
  // dragged), but these five values almost never change. Keep one object so the
  // decode / detection effects below don't re-run for unrelated clip edits.
  const audioSourceInfo = useStableShallow(rawAudioSourceInfo);
  // Primitives for everything downstream that only needs these two facts.
  const hasActiveClip = !!activeClip;
  const activeClipId = activeClip?.id;
  const activeClipDuration = activeClip?.duration;

  // Long media (by SOURCE duration, not trimmed clip duration — that is what
  // a whole-file decode would cost) forces the native FFmpeg engine and
  // disables the in-memory decode/audition path on desktop.
  const longClipNeedsFfmpeg =
    isTauri() && (audioSourceInfo?.assetDuration || 0) > LONG_CLIP_DECODE_LIMIT_SEC;
 
  // Load AudioBuffer for client-side preview, Web Audio detection, and auditioning
  useEffect(() => {
    if (!isEnabled || !audioSourceInfo?.url) {
      decodedUrlRef.current = null;
      setAudioBuffer(null);
      return;
    }

    // Desktop + long source: don't decode the whole file. Detection below
    // uses FFmpeg, and the in-memory audition player is unavailable for it.
    if (longClipNeedsFfmpeg) {
      decodedUrlRef.current = null;
      setAudioBuffer(null);
      setIsLoadingAudio(false);
      return;
    }

    // Hidden dock tab: no decode. (An in-flight one was cancelled by the
    // cleanup below; the effect re-runs when the tab is shown again.)
    if (!isVisible) {
      setIsLoadingAudio(false);
      return;
    }

    // Already decoded for this URL (e.g. the tab was hidden and shown again).
    if (decodedUrlRef.current === audioSourceInfo.url) return;

    let cancelled = false;
    setIsLoadingAudio(true);
    const url = audioSourceInfo.url;

    decodeAudio(url)
      .then((buf) => {
        if (!cancelled) {
          decodedUrlRef.current = url;
          setAudioBuffer(buf);
          setIsLoadingAudio(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[SilenceRemoverPanel] Audio decode failed:', err);
          setIsLoadingAudio(false);
        }
      });
 
    return () => {
      cancelled = true;
    };
  }, [isEnabled, isVisible, audioSourceInfo?.url, longClipNeedsFfmpeg]);
 
  // Detection execution
  useEffect(() => {
    if (!isEnabled || !hasActiveClip) {
      lastDetectionRef.current = null;
      // Same empty array every time -> no state change, no extra render. (A new
      // `[]` here re-rendered the panel on every clip edit while disabled and
      // then re-triggered the manual-override reset effect below.)
      setRawSilenceIntervals((prev) => (prev.length === 0 ? prev : EMPTY_ARRAY));
      setIsDetecting(false);
      return;
    }

    // Hidden dock tab: no detection (an in-flight FFmpeg run was cancelled by
    // the cleanup below). It re-runs when the tab is shown, unless the inputs
    // are unchanged since the last completed run.
    if (!isVisible) {
      setIsDetecting(false);
      return;
    }

    // The native engine is used when the user opted in, OR when a long
    // source makes the in-memory analyzer impossible (desktop build).
    const useNativeEngine =
      (useFfmpegEngine || longClipNeedsFfmpeg)
      && ffmpegSupported
      && Boolean(audioSourceInfo?.filePath);

    const detectionInputs = {
      audioBuffer: useNativeEngine ? null : audioBuffer,
      filePath: useNativeEngine ? audioSourceInfo?.filePath : null,
      mediaOffset: audioSourceInfo?.mediaOffset || 0,
      duration: audioSourceInfo?.duration || activeClipDuration,
      thresholdDb,
      minSilenceDuration,
      useNativeEngine,
    };
    if (shallowEqualObjects(lastDetectionRef.current, detectionInputs)) return;

    if (useNativeEngine) {
      let cancelled = false;
      setIsDetecting(true);
      detectSilenceWithFfmpeg({
        filePath: audioSourceInfo.filePath,
        thresholdDb,
        minSilenceDuration,
        mediaOffset: audioSourceInfo.mediaOffset,
        duration: audioSourceInfo.duration,
      })
        .then((intervals) => {
          if (!cancelled) {
            lastDetectionRef.current = detectionInputs;
            setRawSilenceIntervals(intervals);
            setIsDetecting(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('[SilenceRemoverPanel] FFmpeg detection fallback to Web Audio:', err);
            if (audioBuffer) {
              const res = detectSilenceWithWebAudio(audioBuffer, {
                thresholdDb,
                minSilenceDuration,
                mediaOffset: audioSourceInfo.mediaOffset,
                duration: audioSourceInfo.duration,
              });
              setRawSilenceIntervals(res);
            }
            setIsDetecting(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }
 
    // Default: Fast Web Audio detection
    if (audioBuffer) {
      const intervals = detectSilenceWithWebAudio(audioBuffer, {
        thresholdDb,
        minSilenceDuration,
        mediaOffset: audioSourceInfo?.mediaOffset || 0,
        duration: audioSourceInfo?.duration || activeClipDuration,
      });
      lastDetectionRef.current = detectionInputs;
      setRawSilenceIntervals(intervals);
    }
  }, [
    isEnabled,
    isVisible,
    hasActiveClip,
    activeClipDuration,
    audioBuffer,
    audioSourceInfo,
    thresholdDb,
    minSilenceDuration,
    useFfmpegEngine,
    ffmpegSupported,
    longClipNeedsFfmpeg,
  ]);
 
  // Track detection: analyse every audio/video clip on the track.
  useEffect(() => {
    if (!isEnabled || !isVisible || targetType !== 'track') {
      setIsDetecting(false);
      return;
    }
    const clips = trackClipsRef.current;
    if (clips.length === 0) {
      setTrackRawByClip((prev) => (prev === EMPTY_OBJECT ? prev : EMPTY_OBJECT));
      setIsDetecting(false);
      return;
    }

    let cancelled = false;
    setIsDetecting(true);
    const cache = trackBufferCacheRef.current;

    (async () => {
      const result = {};
      for (const clip of clips) {
        if (cancelled) return;
        const info = resolveSourceInfo(clip, mediaAssetsRef.current);
        if (!info?.url && !info?.filePath) {
          result[clip.id] = [];
          continue;
        }
        const isLong = isTauri() && info.assetDuration > LONG_CLIP_DECODE_LIMIT_SEC;
        const canNative = ffmpegSupported && Boolean(info.filePath);
        const useNative = (useFfmpegEngine || isLong) && canNative;
        try {
          if (useNative) {
            result[clip.id] = await detectSilenceWithFfmpeg({
              filePath: info.filePath,
              thresholdDb,
              minSilenceDuration,
              mediaOffset: info.mediaOffset,
              duration: info.duration,
            });
          } else if (isLong) {
            // Too long to decode and no native engine to fall back on.
            result[clip.id] = [];
          } else {
            let buf = cache.get(info.url);
            if (!buf) {
              buf = await decodeAudio(info.url);
              if (cancelled) return;
              if (cache.size >= TRACK_BUFFER_CACHE_MAX) {
                cache.delete(cache.keys().next().value);
              }
              cache.set(info.url, buf);
            }
            result[clip.id] = detectSilenceWithWebAudio(buf, {
              thresholdDb,
              minSilenceDuration,
              mediaOffset: info.mediaOffset,
              duration: info.duration,
            });
          }
        } catch (err) {
          console.warn('[SilenceRemoverPanel] Track clip analysis failed:', clip.name, err);
          result[clip.id] = [];
        }
      }
      if (!cancelled) {
        setTrackRawByClip(result);
        setIsDetecting(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isEnabled,
    isVisible,
    targetType,
    trackSourceSig,
    thresholdDb,
    minSilenceDuration,
    useFfmpegEngine,
    ffmpegSupported,
  ]);

  // Filler detection for the selected clip, or every clip on the track.
  const fillerClips = targetType === 'track' ? trackClips : activeClip;
  const fillerSig = useMemo(
    () => (Array.isArray(fillerClips) ? fillerClips : fillerClips ? [fillerClips] : [])
      .map((c) => [c.id, ...Object.values(voiceSourceOf(c, mediaAssets) || {})].join('|'))
      .join(';'),
    [fillerClips, mediaAssets]
  );
  const fillerClipsRef = useRef(fillerClips);
  fillerClipsRef.current = fillerClips;
  useEffect(() => {
    if (!isEnabled || !cutFillers) {
      setFillersByClip(EMPTY_OBJECT);
      setFillerStatus('');
      return undefined;
    }
    if (!isVisible) return undefined;
    let cancelled = false;
    setFillerStatus('busy');
    // Short wait so dragging the slider does not start a run per step.
    const timer = setTimeout(async () => {
      const clips = [fillerClipsRef.current].flat().filter(Boolean);
      const result = {};
      let failed = '';
      for (const clip of clips) {
        const source = voiceSourceOf(clip, mediaAssetsRef.current);
        if (!source) continue;
        try {
          result[clip.id] = await findClipFillers(source, { sensitivity: fillerSensitivity });
        } catch (err) {
          failed = `Could not listen to "${clip.name}": ${err?.message || err}`;
        }
        if (cancelled) return;
      }
      setFillersByClip(result);
      setFillerStatus(failed);
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isEnabled, isVisible, cutFillers, fillerSensitivity, fillerSig]);
  const activeFillers = useCallback(
    (clipId) => (fillersByClip[clipId] || EMPTY_ARRAY).filter((f) => !keptFillers.has(`${clipId}:${f.start}`)),
    [fillersByClip, keptFillers]
  );

  // Fresh detection results invalidate the per-pause toggles (their keys are
  // positions inside the previous run).
  useEffect(() => {
    setDisabledCutIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [trackRawByClip]);

  // Track mode: cuts / kept segments per clip, plus track-wide totals.
  const trackComputed = useMemo(() => {
    if (targetType !== 'track') return null;
    const perClip = [];
    const cutsByClipId = new Map();
    let totalCuts = 0;
    let originalDuration = 0;
    let savedDuration = 0;
    for (const clip of trackClips) {
      const raw = trackRawByClip[clip.id] || EMPTY_ARRAY;
      const filtered = raw.filter((_, idx) => !disabledCutIds.has(`${clip.id}:${idx}`));
      const comp = addFillerCuts(computeAudibleAndSilentSegments(filtered, clip.duration, {
        padding,
        minSpeechDuration,
      }), activeFillers(clip.id), { padding });
      perClip.push({ clip, raw, comp });
      if (comp.cutSegments.length > 0) cutsByClipId.set(clip.id, comp.cutSegments);
      totalCuts += comp.cutSegments.length;
      originalDuration += comp.originalDuration;
      savedDuration += comp.savedDuration;
    }
    const newDuration = Math.max(0, originalDuration - savedDuration);
    return {
      perClip,
      cutsByClipId,
      totalCuts,
      savedDuration,
      newDuration,
      savedPercent: originalDuration > 0 ? Math.round((savedDuration / originalDuration) * 100) : 0,
    };
  }, [targetType, trackClips, trackRawByClip, disabledCutIds, padding, minSpeechDuration, activeFillers]);

  // Calculate audible & silent segments with padding
  const computed = useMemo(() => {
    if (!hasActiveClip) {
      return { cutSegments: [], keptSegments: [], originalDuration: 0, newDuration: 0, savedDuration: 0, savedPercent: 0 };
    }
    const filteredRaw = rawSilenceIntervals.filter((_, idx) => !disabledCutIds.has(idx));
    return addFillerCuts(computeAudibleAndSilentSegments(filteredRaw, activeClipDuration, {
      padding,
      minSpeechDuration,
    }), activeFillers(activeClipId), { padding });
  }, [hasActiveClip, activeClipId, activeClipDuration, rawSilenceIntervals, disabledCutIds, padding, minSpeechDuration, activeFillers]);
 
  // A fresh detection run (new raw intervals) invalidates any manual edge
  // drags from before — those overrides were keyed to the previous run's
  // cut ids/positions and no longer correspond to anything meaningful.
  useEffect(() => {
    // Keep the existing object when there is nothing to reset (a fresh `{}` is
    // a state change and cost an extra render after every detection pass).
    setManualCutOverrides((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_OBJECT));
  }, [rawSilenceIntervals]);
 
  // Cuts actually shown/used everywhere below: computed.cutSegments with
  // any manual edge drags applied on top, re-clamped to stay inside the
  // clip and never invert (end before start).
  const displayCutSegments = useMemo(() => {
    if (Object.keys(manualCutOverrides).length === 0) return computed.cutSegments;
    const clipDur = activeClipDuration || 0;
    return computed.cutSegments.map((cut) => {
      const override = manualCutOverrides[cut.id];
      if (!override) return cut;
      const start = Math.max(0, Math.min(override.start, clipDur));
      const end = Math.max(start + 0.02, Math.min(override.end, clipDur));
      return { ...cut, start, end, duration: Math.round((end - start) * 1000) / 1000 };
    });
  }, [computed.cutSegments, manualCutOverrides, activeClipDuration]);
 
  // Called by the timeline's cut-edge drag handles (ClipItem) as the user
  // drags a cut region's left/right edge. Merges into manualCutOverrides
  // rather than mutating computed.cutSegments directly, since the latter
  // is re-derived from scratch on every threshold/padding change.
  const handleAdjustCutEdge = useCallback((cutId, edge, newTime) => {
    setManualCutOverrides((prev) => {
      const base = computed.cutSegments.find((c) => c.id === cutId);
      if (!base) return prev;
      const existing = prev[cutId] || { start: base.start, end: base.end };
      const next = { ...existing, [edge]: newTime };
      // Keep start < end with a small minimum width so a cut can't be
      // dragged past/through itself.
      if (edge === 'start') next.start = Math.min(next.start, next.end - 0.02);
      if (edge === 'end') next.end = Math.max(next.end, next.start + 0.02);
      return { ...prev, [cutId]: next };
    });
  }, [computed.cutSegments]);
 
  // Broadcast cut preview data to the Timeline for live on-timeline clip overlays.
  // Gated on isEnabled — this is the effect that actually paints cut
  // regions onto the real timeline, so it's the one that most needed to
  // stop running just because the panel happened to be open.
  useEffect(() => {
    if (onUpdatePreviewCuts) {
      // A hidden dock tab broadcasts nothing (it clears the overlay) and puts
      // it back when shown again.
      const isLive = isEnabled && isVisible;
      if (isLive && targetType === 'clip' && hasActiveClip) {
        onUpdatePreviewCuts({
          targetType: 'clip',
          targetId: activeClipId,
          cuts: displayCutSegments,
          onAdjustCutEdge: handleAdjustCutEdge,
        });
      } else if (isLive && targetType === 'track' && effectiveTrackId && trackComputed) {
        // Cuts are clip-relative, so each clip gets its own list.
        onUpdatePreviewCuts({
          targetType: 'track',
          targetId: effectiveTrackId,
          cuts: EMPTY_ARRAY,
          cutsByClipId: trackComputed.cutsByClipId,
        });
      } else {
        onUpdatePreviewCuts(null);
      }
    }
  }, [isEnabled, isVisible, onUpdatePreviewCuts, targetType, hasActiveClip, activeClipId, effectiveTrackId, trackComputed, displayCutSegments, handleAdjustCutEdge]);
 
  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (onUpdatePreviewCuts) {
        onUpdatePreviewCuts(null);
      }
    };
  }, [onUpdatePreviewCuts]);
 
  // ── Live Audition Player (skips silent cut intervals in real time) ─────────
  const stopAudition = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore already stopped
      }
      sourceNodeRef.current = null;
    }
    if (auditionRafRef.current) {
      cancelAnimationFrame(auditionRafRef.current);
      auditionRafRef.current = null;
    }
    setIsAuditioning(false);
  }, []);
 
  const startAudition = useCallback(
    (startTime = 0) => {
      if (!audioBuffer) return;
      stopAudition();
 
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!audioContextRef.current) {
        audioContextRef.current = new AudioCtx();
      }
      const ctx = audioContextRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume();
      }
 
      const mediaOffset = audioSourceInfo?.mediaOffset || 0;
      const clipDuration = activeClipDuration || audioBuffer.duration;
      const safeStart = Math.max(0, Math.min(startTime, clipDuration - 0.1));
 
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
 
      const cuts = displayCutSegments;
 
      // Start playing
      const bufferStartTime = mediaOffset + safeStart;
      source.start(0, bufferStartTime);
      sourceNodeRef.current = source;
 
      auditionStartWallTimeRef.current = ctx.currentTime;
      auditionStartAudioTimeRef.current = safeStart;
      setIsAuditioning(true);
 
      const loop = () => {
        if (!sourceNodeRef.current) return;
        const elapsed = ctx.currentTime - auditionStartWallTimeRef.current;
        const currentAudioTime = auditionStartAudioTimeRef.current + elapsed;
 
        if (currentAudioTime >= clipDuration) {
          stopAudition();
          setAuditionCurrentTime(0);
          return;
        }
 
        // Check if inside a cut interval -> skip forward past the silence
        for (const cut of cuts) {
          if (currentAudioTime >= cut.start && currentAudioTime < cut.end) {
            // Jump ahead to cut.end
            stopAudition();
            startAudition(cut.end + 0.01);
            return;
          }
        }
 
        setAuditionCurrentTime(currentAudioTime);
        auditionRafRef.current = requestAnimationFrame(loop);
      };
 
      auditionRafRef.current = requestAnimationFrame(loop);
 
      source.onended = () => {
        setIsAuditioning(false);
      };
    },
    [audioBuffer, audioSourceInfo, activeClipDuration, displayCutSegments, stopAudition]
  );
 
  const toggleAudition = () => {
    if (isAuditioning) {
      stopAudition();
    } else {
      startAudition(auditionCurrentTime > 0 ? auditionCurrentTime : 0);
    }
  };
 
  // Stop audition when clip changes
  useEffect(() => {
    stopAudition();
    setAuditionCurrentTime(0);
  }, [activeClipId, stopAudition]);

  // Switched off or tab hidden: stop the audition (its rAF loop sets state on
  // every frame) so a hidden / disabled panel does no work at all.
  useEffect(() => {
    if (!isEnabled || !isVisible) stopAudition();
  }, [isEnabled, isVisible, stopAudition]);
 
  // Toggle individual cut checkbox
  const handleToggleCut = useCallback((idx) => {
    setDisabledCutIds((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }, []);
 
  // Presets
  const applyPreset = (preset) => {
    if (preset === 'gentle') {
      setThresholdDb(-45);
      setMinSilenceDuration(0.5);
      setPadding(0.12);
    } else if (preset === 'normal') {
      setThresholdDb(-35);
      setMinSilenceDuration(0.4);
      setPadding(0.08);
    } else if (preset === 'aggressive') {
      setThresholdDb(-25);
      setMinSilenceDuration(0.25);
      setPadding(0.04);
    }
  };
 
  // Commit Cut Silence
  // Kept (audible) segments recomputed from displayCutSegments so manual
  // edge drags actually change what handleApply cuts, not just the
  // preview overlay on the timeline.
  const displayKeptSegments = useMemo(
    () => invertCuts(displayCutSegments, activeClipDuration || 0),
    [displayCutSegments, activeClipDuration]
  );

  const handleApply = () => {
    if (!isEnabled) return;
    stopAudition();
    if (!onApplyCutSilence) return;
 
    if (targetType === 'clip' && activeClip) {
      onApplyCutSilence({
        targetType: 'clip',
        targetId: activeClip.id,
        keptSegments: displayKeptSegments,
        ripple: rippleMode,
      });
    } else if (targetType === 'track' && effectiveTrackId && trackComputed) {
      // Only clips that actually have cuts are touched; an entirely silent
      // clip maps to an empty kept list, which removes it.
      const cutsByClipId = new Map();
      for (const { clip, comp } of trackComputed.perClip) {
        if (comp.cutSegments.length === 0) continue;
        cutsByClipId.set(clip.id, invertCuts(comp.cutSegments, clip.duration));
      }
      if (cutsByClipId.size === 0) return;
      onApplyCutSilence({
        targetType: 'track',
        targetId: effectiveTrackId,
        cutsByClipId,
        ripple: rippleMode,
      });
    }
  };
 
  const shownFillers = (targetType === 'track' ? trackClips : activeClip ? [activeClip] : EMPTY_ARRAY)
    .flatMap((clip) => (fillersByClip[clip.id] || EMPTY_ARRAY).map((filler) => ({ clip, filler })));

  const renderFillerEntry = ({ clip, filler }) => {
    const key = `${clip.id}:${filler.start}`;
    const isCut = !keptFillers.has(key);
    const toggle = () => setKeptFillers((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
    return (
      <div key={key} className={`pause-entry ${isCut ? 'cut' : 'kept'}`} onClick={toggle}>
        <input type="checkbox" checked={isCut} onChange={toggle} onClick={(e) => e.stopPropagation()} />
        <div className="pause-time">
          <span>{formatTime(filler.start)}</span>
          <ArrowRight size={9} />
          <span>{formatTime(filler.end)}</span>
          <span className="pause-length">({filler.duration.toFixed(2)}s)</span>
        </div>
        <button
          type="button"
          className="audition-reset-btn"
          title="Listen to it"
          aria-label="Listen to it"
          onClick={(e) => {
            e.stopPropagation();
            playFiller(voiceSourceOf(clip, mediaAssets), filler).catch((err) => setFillerStatus(String(err?.message || err)));
          }}
        >
          <Play size={11} />
        </button>
        <span className={`pause-badge ${isCut ? 'badge-cut' : 'badge-keep'}`}>{isCut ? 'Cut' : 'Keep'}</span>
      </div>
    );
  };

  const renderPauseEntry = (key, interval) => {
    const isChecked = !disabledCutIds.has(key);
    return (
      <div
        key={key}
        className={`pause-entry ${isChecked ? 'cut' : 'kept'}`}
        onClick={() => isEnabled && handleToggleCut(key)}
      >
        <input
          type="checkbox"
          checked={isChecked}
          onChange={() => {}}
          onClick={(e) => e.stopPropagation()}
          disabled={!isEnabled}
        />
        <div className="pause-time">
          <span>{formatTime(interval.start)}</span>
          <ArrowRight size={9} />
          <span>{formatTime(interval.end)}</span>
          <span className="pause-length">({interval.duration.toFixed(2)}s)</span>
        </div>
        <span className={`pause-badge ${isChecked ? 'badge-cut' : 'badge-keep'}`}>
          {isChecked ? 'Cut' : 'Keep'}
        </span>
      </div>
    );
  };

  // What the metrics / footer show: the single clip, or the whole track.
  const summary = trackComputed || computed;
  const pauseCount = trackComputed ? trackComputed.totalCuts : computed.cutSegments.length;

  return (
    <div className="silence-panel-container">
      {/* Enable / Disable — master switch for the whole panel. Off by
          default and on every mount; detection, auditioning, and the
          live timeline-cut overlay only run while this is on. */}
      <div className="silence-enable-bar">
        <label className="silence-enable-toggle">
          <span className="toggle-switch">
            <input
              type="checkbox"
              checked={isEnabled}
              onChange={(e) => setIsEnabled(e.target.checked)}
            />
            <span className="toggle-switch-track">
              <span className="toggle-switch-thumb" />
            </span>
          </span>
          <span className="silence-enable-label">
            <Scissors size={12} />
            Silence Remover
          </span>
        </label>
        <span className={`silence-enable-status ${isEnabled ? 'on' : 'off'}`}>
          {isEnabled ? 'Active — editing timeline' : 'Off'}
        </span>
      </div>
 
      <div className={`silence-panel-body ${!isEnabled ? 'is-disabled' : ''}`}>
      {/* Top Bar / Target Selector */}
      <div className="silence-panel-topbar">
        <div className="silence-target-tabs">
          <button
            type="button"
            className={`silence-tab-btn ${targetType === 'clip' ? 'active' : ''}`}
            onClick={() => setTargetType('clip')}
            disabled={!isEnabled}
          >
            {activeClip?.type === 'video' ? <Film size={12} /> : <Music size={12} />}
            Selected Clip
          </button>
          <button
            type="button"
            className={`silence-tab-btn ${targetType === 'track' ? 'active' : ''}`}
            onClick={() => setTargetType('track')}
            disabled={!isEnabled}
          >
            <Layers size={12} />
            Entire Track
          </button>
        </div>
 
        <div className="silence-target-select-wrap">
          {targetType === 'clip' ? (
            <select
              className="silence-select-input"
              value={selectedClipId || ''}
              onChange={(e) => setSelectedClipId(e.target.value)}
              disabled={!isEnabled}
            >
              {audioVideoClips.length === 0 && <option value="">No audio/video clips</option>}
              {audioVideoClips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.duration.toFixed(1)}s)
                </option>
              ))}
            </select>
          ) : (
            <select
              className="silence-select-input"
              value={effectiveTrackId || ''}
              onChange={(e) => setSelectedTrackId(e.target.value)}
              disabled={!isEnabled}
            >
              {allTracks.length === 0 && <option value="">No tracks</option>}
              {allTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({mediaClipCountByTrack[t.id] || 0} clips)
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
 
      {/* Summary Metrics Banner */}
      <div className="silence-metrics-banner">
        <div className="metric-chip">
          <span className="metric-label">Pauses Found</span>
          <span className="metric-val text-amber">{pauseCount}</span>
        </div>
        <div className="metric-chip">
          <span className="metric-label">Time Saved</span>
          <span className="metric-val text-rose">
            -{summary.savedDuration.toFixed(2)}s ({summary.savedPercent}%)
          </span>
        </div>
        <div className="metric-chip">
          <span className="metric-label">New Duration</span>
          <span className="metric-val text-emerald">
            {formatTime(summary.newDuration)}
          </span>
        </div>
      </div>
 
      {/* Audition Player & On-Timeline Indicator */}
      <div className="silence-audition-card">
        <div className="audition-header">
          <div className="audition-title">
            <Volume2 size={13} className="text-cyan" />
            <span>Audition (Silence Skipped)</span>
          </div>
          <span className="audition-time text-dim">
            {formatTime(auditionCurrentTime)} / {formatTime(activeClip?.duration || 0)}
          </span>
        </div>
 
        <div className="audition-controls">
          <button
            type="button"
            className={`audition-play-btn ${isAuditioning ? 'playing' : ''}`}
            onClick={toggleAudition}
            disabled={!isEnabled || !audioBuffer}
            title={targetType === 'track' ? 'Audition works on a single clip' : isAuditioning ? 'Pause Audition' : 'Play and skip detected silence in real time'}
          >
            {isAuditioning ? <Pause size={13} /> : <Play size={13} />}
            {isAuditioning ? 'Pause' : 'Audition Result'}
          </button>
 
          <button
            type="button"
            className="audition-reset-btn"
            onClick={() => {
              stopAudition();
              setAuditionCurrentTime(0);
            }}
            disabled={!isEnabled}
            title="Reset playback to beginning"
          >
            <RotateCcw size={11} />
          </button>
 
          <div className={`timeline-sync-badge ${!isEnabled ? 'inactive' : ''}`} title={isEnabled ? 'Red cut regions are displayed live on the actual timeline clips' : 'Turn on Silence Remover to preview cuts on the timeline'}>
            <span className="live-indicator-dot" />
            <span>{isEnabled ? 'Live on Timeline' : 'Not Active'}</span>
          </div>
        </div>
      </div>
 
      {/* Scrollable Controls Section */}
      <div className="silence-panel-scroll-area">
        {/* Preset Chips */}
        <div className="silence-presets-row">
          <span className="presets-caption">Presets:</span>
          <button
            type="button"
            className={`preset-btn ${thresholdDb === -45 ? 'active' : ''}`}
            onClick={() => applyPreset('gentle')}
            disabled={!isEnabled}
          >
            Gentle (-45dB)
          </button>
          <button
            type="button"
            className={`preset-btn ${thresholdDb === -35 ? 'active' : ''}`}
            onClick={() => applyPreset('normal')}
            disabled={!isEnabled}
          >
            Balanced (-35dB)
          </button>
          <button
            type="button"
            className={`preset-btn ${thresholdDb === -25 ? 'active' : ''}`}
            onClick={() => applyPreset('aggressive')}
            disabled={!isEnabled}
          >
            Aggressive (-25dB)
          </button>
        </div>
 
        {/* Slider 1: Threshold (dB) */}
        <div className="silence-control-card">
          <div className="control-header">
            <div className="control-label">
              <Volume2 size={12} className="text-cyan" />
              <span>Noise Threshold</span>
            </div>
            <span className="control-readout">{thresholdDb} dB</span>
          </div>
          <input
            type="range"
            min="-60"
            max="-15"
            step="1"
            value={thresholdDb}
            onChange={(e) => setThresholdDb(parseFloat(e.target.value))}
            className="silence-slider"
            disabled={!isEnabled}
          />
          <span className="control-desc">
            Sounds below this volume level are treated as silence.
          </span>
        </div>
 
        {/* Slider 2: Min Silence Duration */}
        <div className="silence-control-card">
          <div className="control-header">
            <div className="control-label">
              <Clock size={12} className="text-amber" />
              <span>Min Silence Duration</span>
            </div>
            <span className="control-readout">{minSilenceDuration.toFixed(2)}s</span>
          </div>
          <input
            type="range"
            min="0.10"
            max="1.50"
            step="0.05"
            value={minSilenceDuration}
            onChange={(e) => setMinSilenceDuration(parseFloat(e.target.value))}
            className="silence-slider"
            disabled={!isEnabled}
          />
          <span className="control-desc">
            Pauses shorter than this are kept to preserve natural pauses.
          </span>
        </div>
 
        {/* Slider 3: Padding / Offset */}
        <div className="silence-control-card">
          <div className="control-header">
            <div className="control-label">
              <Sliders size={12} className="text-emerald" />
              <span>Padding / Offset Buffer</span>
            </div>
            <span className="control-readout">{padding.toFixed(2)}s</span>
          </div>
          <input
            type="range"
            min="0.00"
            max="0.30"
            step="0.01"
            value={padding}
            onChange={(e) => setPadding(parseFloat(e.target.value))}
            className="silence-slider"
            disabled={!isEnabled}
          />
          <span className="control-desc">
            Lead-in &amp; lead-out margins to prevent cutting word edges.
          </span>
        </div>
 
        {/* Ripple & Engine Checkboxes */}
        <div className="silence-toggles-card">
          <label className="silence-toggle-item">
            <input
              type="checkbox"
              checked={rippleMode}
              onChange={(e) => setRippleMode(e.target.checked)}
              disabled={!isEnabled}
            />
            <span>Ripple Cut (Close gaps between cuts)</span>
          </label>
 
          {ffmpegSupported && (
            <label className="silence-toggle-item">
              <input
                type="checkbox"
                checked={useFfmpegEngine || longClipNeedsFfmpeg}
                onChange={(e) => setUseFfmpegEngine(e.target.checked)}
                disabled={!isEnabled || longClipNeedsFfmpeg}
              />
              <span>
                <Cpu size={11} style={{ display: 'inline', marginRight: 4 }} />
                Use Native FFmpeg Engine
              </span>
            </label>
          )}
        </div>
 
        {/* Filler sounds */}
        <div className="silence-toggles-card">
          <label className="silence-toggle-item">
            <input
              type="checkbox"
              checked={cutFillers}
              onChange={(e) => setCutFillers(e.target.checked)}
              disabled={!isEnabled}
            />
            <span>
              <MessageCircleOff size={11} style={{ display: 'inline', marginRight: 4 }} />
              Also cut &quot;umm / uhh / えー&quot;
            </span>
          </label>
        </div>
        {isEnabled && cutFillers && (
          <>
            <div className="silence-control-card">
              <div className="control-header">
                <div className="control-label">
                  <Sliders size={12} className="text-cyan" />
                  <span>Filler Sensitivity</span>
                </div>
                <span className="control-readout">{Math.round(fillerSensitivity * 100)}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={fillerSensitivity}
                onChange={(e) => setFillerSensitivity(parseFloat(e.target.value))}
                className="silence-slider"
                aria-label="Filler sensitivity"
              />
              <span className="control-desc">
                Finds sounds held steady, in any language. A drawn-out word can sound the same: listen, and uncheck it.
              </span>
            </div>
            <div className="silence-pauses-section">
              <div className="pauses-section-header">
                <span>Filler Sounds ({shownFillers.length}){fillerStatus === 'busy' ? ' — listening…' : ''}</span>
                <span className="pauses-section-sub">Uncheck to keep</span>
              </div>
              <div className="pauses-list">
                {shownFillers.length === 0
                  ? <div className="pauses-empty-state">{fillerStatus === 'busy' ? 'Listening…' : fillerStatus || 'None found. Try a higher sensitivity.'}</div>
                  : shownFillers.map(renderFillerEntry)}
              </div>
            </div>
          </>
        )}

        {/* Detected Pauses Checklist */}
        <div className="silence-pauses-section">
          <div className="pauses-section-header">
            <span>
              Detected Pauses ({trackComputed
                ? trackComputed.perClip.reduce((n, p) => n + p.raw.length, 0)
                : rawSilenceIntervals.length})
              {isDetecting ? ' — analysing…' : ''}
            </span>
            <span className="pauses-section-sub">Uncheck to keep</span>
          </div>

          <div className="pauses-list">
            {trackComputed ? (
              trackComputed.perClip.length === 0 ? (
                <div className="pauses-empty-state">No audio or video clips on this track.</div>
              ) : trackComputed.perClip.every((p) => p.raw.length === 0) ? (
                <div className="pauses-empty-state">
                  {isDetecting ? 'Analysing track…' : 'No silence detected with current settings.'}
                  <br />
                  Try raising threshold dB or lowering min duration.
                </div>
              ) : (
                trackComputed.perClip.map(({ clip, raw }) =>
                  raw.length === 0 ? null : (
                    <div key={clip.id}>
                      <div className="pauses-section-sub" style={{ padding: '6px 4px 2px' }}>
                        {clip.name} ({raw.length})
                      </div>
                      {raw.map((interval, idx) => renderPauseEntry(`${clip.id}:${idx}`, interval))}
                    </div>
                  )
                )
              )
            ) : rawSilenceIntervals.length === 0 ? (
              <div className="pauses-empty-state">
                No silence detected with current settings.
                <br />
                Try raising threshold dB or lowering min duration.
              </div>
            ) : (
              rawSilenceIntervals.map((interval, idx) => renderPauseEntry(idx, interval))
            )}
          </div>
        </div>
      </div>
 
      {/* Action Footer */}
      <div className="silence-panel-footer">
        <button
          type="button"
          className="silence-cut-action-btn"
          onClick={handleApply}
          disabled={!isEnabled || pauseCount === 0}
        >
          <Scissors size={13} />
          {cutFillers ? `Cut ${pauseCount} parts` : `Cut Silence (${pauseCount} pauses)`}
        </button>
      </div>
      </div>
    </div>
  );
});