/**
 * Where a voice recording goes on the timeline (hooks/useAudioRecording.js).
 *
 * The record button of a track says where; the button on the phone does not,
 * so then a track is chosen that has room at that moment.
 */

/** Playback stops a few frames before the take's own end, so takes recorded
 *  one after the other overlap by this much at most. */
const SLACK_SECONDS = 0.15;
/** Room asked for while the length of the take is not known yet. */
const UNKNOWN_SECONDS = 0.5;

const endOf = (clip) => clip.startTime + clip.duration;

function hasRoom(trackId, entities, start, seconds) {
  return !entities.some((clip) =>
    clip.trackId === trackId && clip.startTime < start + seconds && endOf(clip) > start + SLACK_SECONDS);
}

/**
 * The track for a take, or null when a new one is needed: the last one
 * recorded to, one named for voice, one with other recordings, an empty one.
 * Never a locked track, nor one where a clip is in the way. Tracks with
 * something else on them (footage, subtitles, sound effects) are left alone.
 */
export function pickVoiceTrack({ tracks, entities, lastTrackId, start, seconds = UNKNOWN_SECONDS }) {
  const open = tracks.filter((t) => !t.locked && hasRoom(t.id, entities, start, seconds));
  const clipsOn = (track) => entities.filter((e) => e.trackId === track.id);
  const found = open.find((t) => t.id === lastTrackId)
    || open.find((t) => /voice|narrat|\bmic\b/i.test(t.name || ''))
    || open.find((t) => clipsOn(t).some((e) => /^Recording_\d+/.test(e.name || '')))
    || open.find((t) => clipsOn(t).length === 0);
  return found?.id ?? null;
}

/** `start`, or the end of the previous clip when that is only just after it. */
export function startAfterPreviousClip({ trackId, entities, start }) {
  return entities
    .filter((clip) => clip.trackId === trackId && clip.startTime < start)
    .map(endOf)
    .reduce((latest, end) => (end > latest && end <= start + SLACK_SECONDS ? end : latest), start);
}
