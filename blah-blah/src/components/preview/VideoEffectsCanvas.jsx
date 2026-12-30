import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { isKeyPicking, renderVideoEffects, subscribeKeyPicking } from '../../engine/videoEffects';

// The preview does not need more pixels than this; export runs at full size.
const MAX_WIDTH = 1280;

/**
 * The clip's video with colour correction / green screen applied, drawn over
 * its own <video> (which VideoLayer keeps mounted at opacity 0 as the frame
 * source). Same renderer as the export, see engine/videoEffects.js.
 */
export function VideoEffectsCanvas({ entityId, videoRefs, effects }) {
  const canvasRef = useRef(null);
  const picking = useSyncExternalStore(subscribeKeyPicking, isKeyPicking);
  const latest = useRef(effects);
  latest.current = picking ? null : effects;

  const draw = () => {
    const el = canvasRef.current;
    const video = videoRefs.current[entityId];
    if (!el || !video || video.readyState < 2) return; // keep the last frame while seeking
    const out = renderVideoEffects(video, latest.current, { maxWidth: MAX_WIDTH }) || video;
    const w = out === video ? video.videoWidth : out.width;
    const h = out === video ? video.videoHeight : out.height;
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    const ctx = el.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(out, 0, 0, w, h);
  };

  useLayoutEffect(draw); // every render: playback ticks, scrubbing and slider drags

  // A paused seek presents its frame after the render that asked for it.
  useEffect(() => {
    const video = videoRefs.current[entityId];
    if (!video) return undefined;
    let raf = 0;
    let vfc = 0;
    const onFrame = () => {
      draw();
      vfc = video.requestVideoFrameCallback?.(onFrame) ?? 0;
    };
    const redrawSoon = () => {
      draw();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };
    vfc = video.requestVideoFrameCallback?.(onFrame) ?? 0;
    video.addEventListener('seeked', redrawSoon);
    video.addEventListener('loadeddata', redrawSoon);
    return () => {
      cancelAnimationFrame(raf);
      video.cancelVideoFrameCallback?.(vfc);
      video.removeEventListener('seeked', redrawSoon);
      video.removeEventListener('loadeddata', redrawSoon);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- draw reads live refs; only the element's identity matters
  }, [entityId]);

  return (
    <canvas
      ref={canvasRef}
      className="active-video-element video-effects-canvas"
      // With a green screen the clip is see-through, letterbox bars included.
      style={effects.chromaEnabled ? { background: 'transparent' } : undefined}
    />
  );
}
