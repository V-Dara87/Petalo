import { UnityHeader } from './UnityHeader';
import { useIsPlaying, useIsLooping, usePlaybackStore } from '../../hooks/PlaybackContext';

export function EditorHeader(props) {
  // The running timecode subscribes to the playback store by itself
  // (UnityHeader's LiveTimecode), so a playback tick never re-renders the
  // header.
  const isPlaying = useIsPlaying();
  const isLooping = useIsLooping();
  const store = usePlaybackStore();

  return (
    <UnityHeader
      {...props}
      getCurrentTime={() => store.getCurrentTime()}
      isPlaying={isPlaying}
      isLooping={isLooping}
      onTogglePlay={() => store.togglePlay()}
      onSeek={(t) => store.seek(t)}
      onToggleLoop={() => store.toggleLoop()}
    />
  );
}