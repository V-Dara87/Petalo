import { useEffect, useMemo, useState } from 'react';
import { scriptSoundMarks, withScriptSounds } from '../engine/scriptSounds';

/** Goes up whenever scripts finish compiling, into a cache React cannot see. */
function useCompiledTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onRecompiled = () => setTick((t) => t + 1);
    window.addEventListener('blahblah:scripts-recompiled', onRecompiled);
    return () => window.removeEventListener('blahblah:scripts-recompiled', onRecompiled);
  }, []);
  return tick;
}

/** When each clip's scripts make a sound (scriptSoundMarks), for the timeline. */
export function useScriptSoundMarks({ entities, tracks, scripts, mediaAssets }) {
  const compiledTick = useCompiledTick();
  return useMemo(
    () => scriptSoundMarks({ entities, tracks, scripts, mediaAssets }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compiledTick: see above
    [entities, tracks, scripts, mediaAssets, compiledTick],
  );
}

/**
 * `entities` plus the audio clips the project's scripts declare in `sounds()`
 * (engine/scriptSounds.js). Give it to whatever plays or mixes audio; never
 * save it or show it in the timeline.
 */
export function useScriptSounds({ entities, tracks, scripts, mediaAssets }) {
  const compiledTick = useCompiledTick();
  return useMemo(
    () => withScriptSounds({ entities, tracks, scripts, mediaAssets }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compiledTick: see above
    [entities, tracks, scripts, mediaAssets, compiledTick],
  );
}
