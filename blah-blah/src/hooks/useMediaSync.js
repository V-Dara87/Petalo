import { useEffect, useMemo, useRef } from 'react';
import { setMediaElementVolume, setMediaElementRate, resumeAudioContext, disconnectMediaGainChain } from '../utils/mediaAudio';
import { resolveEffectiveVolume, findEntityTrack } from '../utils/trackAudio';
import { computeDuckingByTrack, clipEnvelopeGainAt } from '../engine/audioRenderPlan';
import { resolveTransitionAudioForEntity } from '../engine/renderPipeline';
import { isTrackFxPreviewActive } from '../utils/trackFxStore';
 
/** Idle (inactive) audio elements kept alive for quick re-entry; older ones are released. */
const MAX_IDLE_AUDIO_ELEMENTS = 8;

// The volume / rate setters touch the Web Audio graph and the element, so skip
// them when nothing changed — they used to run for every element every frame.
function applyVolumeIfChanged(el, volume, trackId) {
  const key = `${volume}|${trackId ?? ''}`;
  if (el.__bbVolKey === key) return;
  setMediaElementVolume(el, volume, trackId);
  el.__bbVolKey = key;
}

function applyRateIfChanged(el, rate) {
  if (el.__bbRate === rate) return;
  setMediaElementRate(el, rate);
  el.__bbRate = rate;
}

/**
 * Keeps <video>/<audio> elements glued to the timeline during playback and
 * scrubbing. Pulled out of EntityRenderer.jsx, where the video and audio
 * branches were two near-identical ~55-line effects (same rate/volume/seek
 * logic, same "pause and clean up elements whose entity is gone" tail) —
 * this is that logic once, parameterized by which element map/active-items
 * list it's syncing.
 *
 * Effective media rate = <kind>Renderer.speed (content rate inside the
 * clip) × Transform.speed (clip-level rate, the timeline-speed feature).
 * Volume is applied through a Web Audio GainNode chain (see
 * utils/mediaAudio.js) so it can exceed 1.0 — element.volume is clamped to
 * [0,1] by the platform.
 *
 * Volume ALSO now factors in the clip's owning track's mixer state
 * (volume/mute/solo — see utils/trackAudio.js) before it ever reaches
 * setMediaElementVolume. Previously a track's own volume/muted fields sat
 * on the data unused here — muting a track only changed the track-header
 * button's look, the audio kept playing. tracks is a new required param
 * for exactly this; every existing caller (EntityRenderer.jsx) already has
 * tracks in scope, so this is a same-file two-line change at the call site.
 *
 * FIXED — silent preview on play: resumeAudioContext() is now awaited
 * BEFORE the element is routed through the gain chain (setMediaElementVolume)
 * and before play() is called. Previously resumeAudioContext() was fired
 * off without waiting right after volume/routing had already happened, so
 * play() could start while the shared AudioContext was still 'suspended' —
 * the element would visibly play (currentTime advancing) with no audible
 * sound until something else happened to resume the context later. See
 * utils/mediaAudio.js for the full explanation.
 */
export function useMediaSync({ entities, activeVideoItems, computedEntities, currentTime, isPlaying, tracks = [], transitionPlan = null, transitionAudioWindows = null, upcomingVideoItems = [], upcomingAudioEntities = [] }) {
  const videoRefs = useRef({});
  const audioRefs = useRef({});
  const wasPlayingRef = useRef(isPlaying);
  // Step 5: entities keyed by id, for resolveTransitionAudioForEntity's
  // parent fallback (an AudioSource child clip fades with its video
  // parent). Cheap to rebuild each effect run; entities is already the
  // full list both effects below iterate.
  const entityMap = useMemo(() => new Map((entities || []).map((e) => [e.id, e])), [entities]);
  const entityMapRef = useRef(entityMap);
  entityMapRef.current = entityMap;
  // Track ducking windows (audioRenderPlan.computeDuckingByTrack): the same
  // envelope the export applies, evaluated at the playhead below.
  const ducking = useMemo(() => computeDuckingByTrack(entities || [], tracks), [entities, tracks]);
  const duckingRef = useRef(ducking);
  duckingRef.current = ducking;
 
  // Video — elements are created declaratively in JSX (ref callback sets
  // videoRefs.current[entity.id]); this effect only drives an existing element.
  useEffect(() => {
    // Set by the cleanup below. An older run that was still awaiting
    // resumeAudioContext() must not apply play()/seek after a newer run (e.g.
    // the user paused in the meantime) has already taken over.
    let cancelled = false;
    const isStateTransition = wasPlayingRef.current !== isPlaying;
    wasPlayingRef.current = isPlaying;
 
    // TransitionClips: while one is active, its neighbours A and B must both
    // keep playing/seeking even though one of them is OUTSIDE its own clip
    // window (so it is not in activeVideoItems). Add the missing side(s) and
    // give each the resolver's EXTENDED media time + rate (transitionPlan.
    // seekTimes, the same numbers export seeks to) instead of the normal
    // (currentTime − startTime) × speed + offset. For a side that is inside
    // its own window the two are identical, so B does not jump at the cut.
    // With no active transition clip transitionPlan.seekTimes is empty and
    // syncItems === activeVideoItems: behaviour is unchanged.
    const seekTimes = transitionPlan?.seekTimes;
    let syncItems = activeVideoItems;
    if (seekTimes && seekTimes.size > 0) {
      const present = new Set(activeVideoItems.map(({ entity }) => entity.id));
      const extra = [];
      for (const t of transitionPlan.transitions) {
        for (const side of [t.from, t.to]) {
          if (!side || present.has(side.entity.id)) continue;
          present.add(side.entity.id);
          extra.push({ entity: side.entity, transform: null });
        }
      }
      if (extra.length) syncItems = [...activeVideoItems, ...extra];
    }
 
    // Pre-warm: video clips about to start (e.g. the second half of a cut)
    // already have a mounted <video>; keep them paused on their in-point so the
    // first frame is decoded before the cut arrives (see engine/upcomingMedia.js).
    if (upcomingVideoItems.length > 0) {
      const present = new Set(syncItems.map(({ entity }) => entity.id));
      const preload = upcomingVideoItems.filter(({ entity }) => !present.has(entity.id));
      if (preload.length) syncItems = [...syncItems, ...preload.map((p) => ({ ...p, preload: true }))];
    }

    // Resume the shared AudioContext FIRST and wait for it to actually be
    // running before routing/playing anything this tick. Cheap no-op when
    // already running; see utils/mediaAudio.js for why the ordering matters.
    const startPlayback = async () => {
      if (isPlaying) {
        await resumeAudioContext();
        if (cancelled) return;
      }
 
      syncItems.forEach(({ entity, transform, preload }) => {
        const videoComp = entity.components.find((c) => c.type === 'VideoRenderer') || { src: entity.src };
        const vidSrc = videoComp.src || entity.src;
        if (!vidSrc) return;
 
        const vidEl = videoRefs.current[entity.id];
        if (vidEl && preload) {
          // Parked, not playing: just sit on the first frame of the clip.
          if (!vidEl.paused) vidEl.pause();
          const inPoint = Math.max(0, videoComp.mediaOffset || 0);
          if (Math.abs(vidEl.currentTime - inPoint) > 0.05) vidEl.currentTime = inPoint;
          return;
        }
        if (vidEl) {
          const ext = seekTimes?.get(entity.id);
          const speed = ext ? ext.rate : (videoComp.speed || 1) * (transform?.speed ?? 1);
          const offset = videoComp.mediaOffset || 0;
          const localTime = ext ? ext.mediaTime : (currentTime - entity.startTime) * speed + offset;
 
          // Default video volume to 0 (silent) — a video clip's audio is
          // owned by its linked AudioSource entity (handleAddMediaToTimeline
          // mutes the video and pairs it with one). This matches the export
          // mixdown (exportRunner.js collectAudioSources defaults
          // VideoRenderer volume to 0) so a video without an explicit volume
          // never plays its own audio track in preview, and a volume slider
          // on the video clip never silently does nothing.
          const track = findEntityTrack(entity, tracks);
          let effectiveVolume = resolveEffectiveVolume(videoComp.volume ?? 0, track, tracks);
          if (track?.id && isTrackFxPreviewActive(track.id)) effectiveVolume = 0;
          // Step 5: crossfade A/B's own gain across a transition window
          // touching this clip, same 0..1 envelope the export mixdown
          // applies (getTransitionAudioWindows in renderPipeline.js) — so
          // scrubbing/playing across a cut sounds like the picture blends,
          // not an abrupt swap. No-op (gainAt undefined) for any clip not
          // touching a transition.
          const videoTransitionAudio = resolveTransitionAudioForEntity(entity, transitionAudioWindows, entityMapRef.current);
          if (videoTransitionAudio) effectiveVolume *= videoTransitionAudio.gainAt(currentTime);
          if (effectiveVolume > 0) effectiveVolume *= clipEnvelopeGainAt(entity, videoComp, track?.id, duckingRef.current, currentTime);
          applyVolumeIfChanged(vidEl, effectiveVolume, track?.id);
          applyRateIfChanged(vidEl, speed);
 
          if (isPlaying) {
            const drift = Math.abs(vidEl.currentTime - localTime);
            if (vidEl.paused || isStateTransition || drift > 0.6) {
              // A pre-warmed element is already on the right frame; seeking it
              // again would throw that decoded frame away (the 1-frame gap).
              if (drift > 0.05) vidEl.currentTime = Math.max(0, localTime);
              vidEl.play().catch(() => {});
            }
          } else {
            if (!vidEl.paused) vidEl.pause();
            if (Math.abs(vidEl.currentTime - localTime) > 0.05) {
              vidEl.currentTime = Math.max(0, localTime);
            }
          }
        }
      });
    };
 
    startPlayback();
 
    // Pause any videos outside the active timeline window
    Object.keys(videoRefs.current).forEach((id) => {
      if (!syncItems.some(({ entity }) => entity.id === id)) {
        const el = videoRefs.current[id];
        if (el && !el.paused) el.pause();
      }
      // Clean up videos whose entity was deleted from the project
      if (!entityMapRef.current.has(id)) {
        const el = videoRefs.current[id];
        if (el) {
          if (!el.paused) el.pause();
          disconnectMediaGainChain(el);
        }
        delete videoRefs.current[id];
      }
    });

    return () => {
      cancelled = true;
    };
  }, [currentTime, isPlaying, activeVideoItems, upcomingVideoItems, entities, tracks, transitionPlan, transitionAudioWindows]);
 
  // Audio — same rate/volume/seek treatment as video above, but audio
  // elements are created imperatively here (no <audio> in JSX) since
  // there's nothing to render for them.
  useEffect(() => {
    let cancelled = false;
    const startPlayback = async () => {
      if (isPlaying) {
        await resumeAudioContext();
        if (cancelled) return;
      }
 
      // Pre-warm audio for clips starting within the look-ahead window: create
      // the element, load it and park it on its in-point, without playing.
      upcomingAudioEntities.forEach((entity) => {
        const audioComp =
          entity.components?.find((c) => c.type === 'AudioSource') ||
          (entity.type === 'audio' ? { src: entity.src } : null);
        if (!audioComp || !audioComp.src) return;
        if (computedEntities.some((c) => c.entity.id === entity.id)) return;
        let aud = audioRefs.current[entity.id];
        if (!aud) {
          aud = new Audio();
          aud.crossOrigin = 'anonymous';
          aud.src = audioComp.src;
          aud.__bbSrc = audioComp.src;
          audioRefs.current[entity.id] = aud;
        } else if (aud.__bbSrc !== audioComp.src) {
          aud.crossOrigin = 'anonymous';
          aud.src = audioComp.src;
          aud.__bbSrc = audioComp.src;
        }
        if (!aud.paused) aud.pause();
        const inPoint = Math.max(0, audioComp.mediaOffset || 0);
        if (Math.abs(aud.currentTime - inPoint) > 0.05) aud.currentTime = inPoint;
      });

      computedEntities.forEach(({ entity, transform }) => {
        const audioComp =
          entity.components.find((c) => c.type === 'AudioSource') ||
          (entity.type === 'audio' ? { src: entity.src } : null);
        if (audioComp && audioComp.src) {
          let aud = audioRefs.current[entity.id];
          // Compare against the src WE assigned: `aud.src` reads back as the
          // browser-normalized absolute URL, so it never equalled a relative or
          // otherwise differently-written audioComp.src and the element was
          // reloaded on every frame.
          if (!aud) {
            aud = new Audio();
            aud.crossOrigin = 'anonymous';
            aud.src = audioComp.src;
            aud.__bbSrc = audioComp.src;
            audioRefs.current[entity.id] = aud;
          } else if (aud.__bbSrc !== audioComp.src) {
            aud.crossOrigin = 'anonymous';
            aud.src = audioComp.src;
            aud.__bbSrc = audioComp.src;
          }
 
          const speed = (audioComp.speed || 1) * (transform?.speed ?? 1);
          const offset = audioComp.mediaOffset || 0;
          const localTime = (currentTime - entity.startTime) * speed + offset;
          const track = findEntityTrack(entity, tracks);
          if (track?.id && isTrackFxPreviewActive(track.id)) {
            const dry = audioRefs.current[entity.id];
            if (dry && !dry.paused) dry.pause();
            return;
          }
          let effectiveVolume = resolveEffectiveVolume(audioComp.volume ?? 1, track, tracks);
          // Step 5: same crossfade as the video branch above. This entity
          // may itself be an AudioSource child of a video clip that is the
          // A/B side of a transition (handleAddMediaToTimeline: "Audio is
          // ALWAYS child of video") — resolveTransitionAudioForEntity's
          // parent-id fallback covers that case as well as a bare audio
          // clip that happens to be a transition side directly.
          const audioTransitionAudio = resolveTransitionAudioForEntity(entity, transitionAudioWindows, entityMapRef.current);
          if (audioTransitionAudio) effectiveVolume *= audioTransitionAudio.gainAt(currentTime);
          effectiveVolume *= clipEnvelopeGainAt(entity, audioComp, track?.id, duckingRef.current, currentTime);
          applyVolumeIfChanged(aud, effectiveVolume, track?.id);
          applyRateIfChanged(aud, speed);
 
          if (isPlaying) {
            const audDrift = Math.abs(aud.currentTime - localTime);
            // Past the end of the file: play() would start it over.
            if (Number.isFinite(aud.duration) && localTime >= aud.duration) {
              if (!aud.paused) aud.pause();
            } else if (aud.paused || audDrift > 0.6) {
              if (audDrift > 0.05) aud.currentTime = Math.max(0, localTime);
              aud.play().catch(() => {});
            }
          } else {
            if (!aud.paused) aud.pause();
            if (Math.abs(aud.currentTime - localTime) > 0.05) {
              aud.currentTime = Math.max(0, localTime);
            }
          }
        }
      });
    };
 
    startPlayback();
 
    const activeIds = new Set(computedEntities.map(({ entity }) => entity.id));
    // Clips about to start are kept (never released as "idle") and parked.
    const upcomingIds = new Set(upcomingAudioEntities.map((e) => e.id));
    const idleIds = [];
    Object.keys(audioRefs.current).forEach((id) => {
      if (upcomingIds.has(id) && !activeIds.has(id)) {
        const aud = audioRefs.current[id];
        if (aud && !aud.paused) aud.pause();
      } else if (!activeIds.has(id)) {
        const aud = audioRefs.current[id];
        if (aud && !aud.paused) aud.pause();
        idleIds.push(id);
      }
      // Clean up audio elements whose entity was deleted from the project
      if (!entityMapRef.current.has(id)) {
        const aud = audioRefs.current[id];
        if (aud) {
          if (!aud.paused) aud.pause();
          disconnectMediaGainChain(aud);
        }
        delete audioRefs.current[id];
      }
    });

    // A project split into hundreds of clips (silence cut) would otherwise keep
    // hundreds of Audio elements + Web Audio nodes alive. Release the oldest
    // idle ones; they are recreated on demand when their clip becomes active.
    if (idleIds.length > MAX_IDLE_AUDIO_ELEMENTS) {
      idleIds.slice(0, idleIds.length - MAX_IDLE_AUDIO_ELEMENTS).forEach((id) => {
        const aud = audioRefs.current[id];
        if (!aud) return;
        if (!aud.paused) aud.pause();
        disconnectMediaGainChain(aud);
        aud.removeAttribute('src');
        aud.load();
        delete audioRefs.current[id];
      });
    }

    return () => {
      cancelled = true;
    };
  }, [currentTime, isPlaying, computedEntities, upcomingAudioEntities, entities, tracks, transitionAudioWindows]);
 
  // Cleanup on unmount — stop and disconnect every element this hook
  // ever created/tracked (mirrors EntityRenderer's own unmount cleanup,
  // now scoped to just the elements this hook owns).
  useEffect(() => {
    return () => {
      Object.values(audioRefs.current).forEach((aud) => {
        if (aud) {
          if (!aud.paused) aud.pause();
          disconnectMediaGainChain(aud);
        }
      });
      Object.values(videoRefs.current).forEach((vid) => {
        if (vid) {
          if (!vid.paused) vid.pause();
          disconnectMediaGainChain(vid);
        }
      });
    };
  }, []);
 
  return { videoRefs, audioRefs };
}