import { useCallback, useEffect, useRef, useState } from 'react';
import { useAudioRecorder } from './useAudioRecorder';
import { setRecordingLevel } from './recordingLevel';
import { useLatest } from './useLatest';
import { loadAudioSettings } from '../services/audioSettings';
import { PHONE_INPUT_ID, phoneMic, usePhoneMicState } from '../services/phoneMic';
import { isTauri } from '../services/tauriFsAdapter';
import { createLayerTrack } from '../utils/trackInsert';
import { pickVoiceTrack, startAfterPreviousClip } from '../utils/voiceTrack';
 
/** Shorter than this is an accidental click, not a take. */
const MIN_TAKE_SECONDS = 0.15;

/**
 * useAudioRecording — per-track voice recording (arm/stop/finalize).
 *
 * Toggled from the per-track record button in TrackHeader. Clicking
 * record on a track arms that track (captures from the Settings-selected
 * input device); clicking again (or the Square/stop icon) stops, saves
 * the clip into Media > Recordings, and drops it onto that same track at
 * the time recording started. Also owns the input-device id (persisted
 * via Settings modal) and the effect that auto-stops an in-progress
 * recording when playback pauses (spacebar / manual pause).
 *
 * This wraps the lower-level useAudioRecorder (raw mic capture) with the
 * App-level policy of what a "recording" actually produces: a media asset
 * + a timeline clip. It needs `playbackStoreRef`/`getPlaybackTime` (from
 * usePlaybackController), `mediaAssets`/`handleAddMediaAsset` (from
 * useMediaAssets), and `handleAddMediaToTimeline` (from useProjectStore),
 * all injected as params since those hooks are wired up independently in
 * App.jsx.
 *
 * With the phone as the input device (services/phoneMic.js) everything works
 * the same, except that the take arrives a moment after the stop, and that
 * the record button on the phone can start and stop it too.
 *
 * "Redo take" removes the clip of the last take and records again from where
 * it started, on the same track. The old recording stays in Media.
 *
 * `onMicProblem` is called when recording cannot start, to show the person
 * the audio settings instead of a recording that captures nothing.
 */
export function useAudioRecording({
  playbackStoreRef,
  getPlaybackTime,
  mediaAssets,
  handleAddMediaAsset,
  handleAddMediaToTimeline,
  handleDeleteEntity,
  tracks,
  setTracks,
  entities,
  onMicProblem,
}) {
  const [recordingTrackId, setRecordingTrackId] = useState(null);
  const [recordingStartTime, setRecordingStartTime] = useState(0);
  const [audioInputDeviceId, setAudioInputDeviceId] = useState(() => loadAudioSettings().inputDeviceId);
  const recordingStartTimeRef = useRef(0);
  // Re-entrancy guard for handleToggleRecordTrack's stop branch. pause()
  // notifies playbackStore subscribers synchronously, and the stop-on-
  // pause effect below reads recordingTrackId from its own closure, which
  // still holds the pre-stop value until React re-renders — so pause()
  // called from inside the stop branch was re-entering this same handler
  // a second time before the first stop had finished, producing a second
  // (bogus/empty) clip per single recording. This ref is set the instant
  // a stop begins and checked immediately, independent of React state.
  const isStoppingRecordingRef = useRef(false);
  // The live level is published to hooks/recordingLevel.js by useAudioRecorder
  // (it changes every animation frame and must not re-render App).
  const { startRecording, stopRecording } = useAudioRecorder({ inputDeviceId: audioInputDeviceId });
 
  const usePhone = audioInputDeviceId === PHONE_INPUT_ID;
  const latest = useLatest({
    mediaAssets, handleAddMediaAsset, handleAddMediaToTimeline, handleDeleteEntity, tracks, entities, getPlaybackTime,
  });
  const lastTrackIdRef = useRef(null);
  const [lastTake, setLastTake] = useState(null); // { entityId, duration }

  /** A track with room for a voice clip, added to the project if there is none. */
  const voiceTrackFor = useCallback((start, seconds) => {
    const { tracks: current, entities: clips } = latest.current;
    const found = pickVoiceTrack({ tracks: current, entities: clips, lastTrackId: lastTrackIdRef.current, start, seconds });
    if (found) return found;
    const track = { ...createLayerTrack(current), name: 'Voice' };
    setTracks((prev) => [...prev, track]);
    return track.id;
  }, [latest, setTracks]);
  // Names given to takes that are not in `mediaAssets` yet.
  const reservedNamesRef = useRef(new Set());

  /** Save a finished take into Media > Recordings and put it on the timeline. */
  const placeTake = useCallback(async ({ blob, durationSec, mimeType }, trackId, startTime) => {
    // The recorder always yields WAV now; keep the mime-derived ext so a
    // future format change here can't silently mislabel files.
    const ext = mimeType.includes('wav') ? 'wav' : mimeType.includes('webm') ? 'webm' : 'wav';
    // Next free take number — NOT "count + 1". Counting reused a live name
    // after any earlier take was deleted (e.g. keep #2,#3 -> next was #3),
    // and the on-disk write then silently overwrote that existing file.
    // Numbers are compared ignoring the extension so an old Recording_003.webm
    // also blocks a new Recording_003.wav.
    const usedTakes = new Set(
      [
        ...latest.current.mediaAssets.filter((m) => m.folder === 'Recordings').map((m) => m.name || ''),
        ...reservedNamesRef.current,
      ]
        .map((name) => /^Recording_(\d+)\./i.exec(name)?.[1])
        .filter(Boolean)
        .map(Number)
    );
    let takeNumber = 1;
    while (usedTakes.has(takeNumber)) takeNumber += 1;
    const fileName = `Recording_${String(takeNumber).padStart(3, '0')}.${ext}`;
    reservedNamesRef.current.add(fileName);
    const url = URL.createObjectURL(blob);
    const file = new File([blob], fileName, { type: mimeType });

    const asset = {
      id: `asset-recording-${crypto.randomUUID()}`,
      name: fileName,
      type: 'audio',
      url,
      duration: durationSec,
      size: blob.size,
      folder: 'Recordings',
      createdAt: Date.now(),
    };

    // Use the FINAL resolved URL (disk URL once saved, see
    // handleAddMediaAsset's return value) for the clip we place on the
    // timeline — not asset.url, which stays a blob: URL forever since
    // handleAddMediaAsset never mutates the local `asset` object it
    // was passed, only its own internal mediaAssets state. Using
    // asset.url here was the actual cause of recorded clips losing
    // their audio after a reload.
    const finalUrl = await latest.current.handleAddMediaAsset(asset, file);
    const start = startAfterPreviousClip({ trackId, entities: latest.current.entities, start: startTime });
    const entityId = latest.current.handleAddMediaToTimeline({ ...asset, url: finalUrl }, trackId, start);
    setLastTake({ entityId, duration: durationSec });
    reservedNamesRef.current.delete(fileName);
  }, [latest]);

  // Phone takes by id: where each one goes once it arrives.
  const phoneTakesRef = useRef(new Map());
  const phoneTakeRef = useRef(null); // the one being recorded

  // `isAnyTrack`: the person did not choose the track, so it may still change
  // when the take turns out longer than the room there. `replacedId`: the clip
  // this take is recorded instead of.
  const handleToggleRecordTrack = useCallback(async (trackId, { isAnyTrack = false, replacedId = null } = {}) => {
    if (recordingTrackId === trackId) {
      // Stop & finalize this track's recording.
      // Bail immediately if a stop is already in flight for this track —
      // see isStoppingRecordingRef declaration for why this re-entrancy
      // guard is needed (pause() below can synchronously re-trigger this
      // same branch via the stop-on-pause effect before React has
      // re-rendered recordingTrackId to null).
      if (isStoppingRecordingRef.current) return;
      isStoppingRecordingRef.current = true;
      const startTime = recordingStartTimeRef.current;
      setRecordingTrackId(null);
      setRecordingStartTime(0);
      playbackStoreRef.current?.setIsRecording(false);
      playbackStoreRef.current?.pause();
      let result;
      try {
        if (phoneTakeRef.current) {
          phoneTakeRef.current = null;
          await phoneMic.stopTake(); // placed by the onTake handler below
          return;
        }
        result = await stopRecording();
      } finally {
        isStoppingRecordingRef.current = false;
      }
      if (!result || !result.blob || result.durationSec < MIN_TAKE_SECONDS) return;
      await placeTake(result, trackId, startTime);
      return;
    }
 
    if (recordingTrackId || phoneTakeRef.current) return; // another track is already recording
    if (usePhone && !phoneMic.isConnected()) {
      onMicProblem?.();
      return;
    }
 
    // Arm this track and start capturing at the current playhead position
    const startTime = getPlaybackTime();
    recordingStartTimeRef.current = startTime;
    lastTrackIdRef.current = trackId;
    setRecordingStartTime(startTime);
    setRecordingTrackId(trackId);
    let isCapturing;
    if (usePhone) {
      const take = crypto.randomUUID();
      phoneTakeRef.current = take;
      phoneTakesRef.current.set(take, { trackId, startTime, isAnyTrack });
      isCapturing = await phoneMic.startTake(take).then(() => true, () => false);
      if (phoneTakeRef.current !== take) return; // stopped while it was starting
      if (!isCapturing) phoneTakeRef.current = null;
    } else {
      isCapturing = await startRecording();
    }
    if (!isCapturing) {
      setRecordingTrackId(null);
      setRecordingStartTime(0);
      onMicProblem?.();
      return;
    }
    // Only now, so a microphone that does not open costs nothing.
    setLastTake(null);
    if (replacedId) latest.current.handleDeleteEntity(replacedId);
    playbackStoreRef.current?.setIsRecording(true);
    playbackStoreRef.current?.play();
  }, [latest, recordingTrackId, usePhone, getPlaybackTime, startRecording, stopRecording, placeTake, onMicProblem, playbackStoreRef]);

  // A take that was cut or trimmed since is an edit to keep, not to redo.
  const redoClip = !recordingTrackId && lastTake
    ? entities.find((e) => e.id === lastTake.entityId && Math.abs(e.duration - lastTake.duration) < 0.001)
    : null;
  const canRedoTake = Boolean(redoClip);
  const handleRedoTake = useCallback(() => {
    if (!redoClip) return;
    playbackStoreRef.current?.pause();
    playbackStoreRef.current?.seek(redoClip.startTime);
    handleToggleRecordTrack(redoClip.trackId, { replacedId: redoClip.id });
  }, [redoClip, handleToggleRecordTrack, playbackStoreRef]);

  // The phone's server runs while the phone is the chosen input device.
  useEffect(() => {
    if (!usePhone || !isTauri()) return undefined;
    phoneMic.start();
    return () => { phoneMic.stop(); };
  }, [usePhone]);

  useEffect(() => {
    phoneMic.setHandlers({
      onLevel: setRecordingLevel,
      onRecordPressed: () => {
        if (recordingTrackId || phoneTakeRef.current) return;
        handleToggleRecordTrack(voiceTrackFor(latest.current.getPlaybackTime()), { isAnyTrack: true });
      },
      onRedoPressed: handleRedoTake,
      onStopPressed: () => { if (recordingTrackId) handleToggleRecordTrack(recordingTrackId); },
      onTake: async (result) => {
        if (result.durationSec < MIN_TAKE_SECONDS) return;
        const planned = phoneTakesRef.current.get(result.take);
        // A take from before a restart has no planned place: use the playhead.
        const startTime = planned?.startTime ?? latest.current.getPlaybackTime();
        const isPlannedTrackThere = latest.current.tracks.some((t) => t.id === planned?.trackId);
        const trackId = isPlannedTrackThere && !planned.isAnyTrack
          ? planned.trackId
          : voiceTrackFor(startTime, result.durationSec);
        await placeTake(result, trackId, startTime);
        phoneTakesRef.current.delete(result.take);
      },
    });
  }, [recordingTrackId, handleToggleRecordTrack, handleRedoTake, voiceTrackFor, placeTake, latest]);

  const phoneStatus = usePhoneMicState().status;
  useEffect(() => {
    if (phoneStatus === 'connected') phoneMic.setCanRedo(canRedoTake);
  }, [phoneStatus, canRedoTake]);
 
  // Synchronize playback stopping (spacebar / pause) with active recording.
  //
  // BUGFIX: play() is async — right after we call it in
  // handleToggleRecordTrack, the store can briefly still report
  // isPlaying() === false before playback actually engages. Without a
  // guard, that transient false was being treated as "the user stopped
  // playback", which auto-finalized the recording into a clip almost
  // immediately (near-empty blob), while the mic stream stayed open and a
  // *second* MediaRecorder session started on the next click — hence one
  // real recording turning into two clips (one silent/truncated). Fix:
  // only arm the stop-on-pause listener once we've observed isPlaying()
  // actually become true at least once for this recording session, so a
  // startup blip can't be mistaken for a real stop.
  const hasSeenPlaybackStartRef = useRef(false);
  useEffect(() => {
    if (!recordingTrackId) {
      hasSeenPlaybackStartRef.current = false;
      return;
    }
    const store = playbackStoreRef.current;
    if (!store) return;
    const unsub = store.subscribe(() => {
      const isPlaying = store.getIsPlaying();
      if (isPlaying) {
        hasSeenPlaybackStartRef.current = true;
        return;
      }
      if (hasSeenPlaybackStartRef.current && recordingTrackId) {
        handleToggleRecordTrack(recordingTrackId);
      }
    });
    return unsub;
  }, [recordingTrackId, handleToggleRecordTrack, playbackStoreRef]);
 
  const handleAudioSettingsChanged = useCallback((settings) => {
    setAudioInputDeviceId(settings.inputDeviceId);
  }, []);
 
  return {
    recordingTrackId,
    recordingStartTime,
    handleToggleRecordTrack,
    canRedoTake,
    handleRedoTake,
    handleAudioSettingsChanged,
  };
}