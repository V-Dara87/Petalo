/**
 * Creating a track and placing it in the track list.
 *
 * The track list is ordered top-to-bottom as the timeline shows it, so
 * inserting "above" a track puts the new one at that track's index and
 * "below" puts it right after.
 */

/** The first "Track N" name no existing track uses. */
export function nextTrackName(tracks) {
  const used = new Set(tracks.map((t) => t.name));
  let n = tracks.length + 1;
  // Prefer the count-based number (matches the old naming); walk up past
  // names already taken, which happens once tracks were inserted or deleted.
  while (used.has(`Track ${n}`)) n += 1;
  return `Track ${n}`;
}

/** A fresh empty layer track with a unique id and name. */
export function createLayerTrack(tracks) {
  return {
    id: `track-${crypto.randomUUID()}`,
    name: nextTrackName(tracks),
    type: 'layer',
    parentTrackId: null,
    muted: false,
    locked: false,
    visible: true,
    volume: 1.0,
    fx: [],
    fxBypassAll: false,
  };
}

/**
 * Returns a new track list with `newTrack` placed above or below the track
 * `anchorTrackId`. Appends at the end when there is no anchor or it is not
 * found.
 *
 * @param {Array} tracks
 * @param {object} newTrack
 * @param {string|null} [anchorTrackId]
 * @param {'above'|'below'} [where='below']
 */
export function insertTrack(tracks, newTrack, anchorTrackId = null, where = 'below') {
  const idx = anchorTrackId ? tracks.findIndex((t) => t.id === anchorTrackId) : -1;
  if (idx < 0) return [...tracks, newTrack];
  const at = where === 'above' ? idx : idx + 1;
  return [...tracks.slice(0, at), newTrack, ...tracks.slice(at)];
}
