import { useState } from 'react';
import { Crosshair } from 'lucide-react';
import { InspectorCardHeader } from './InspectorCardHeader';
import { useEditorActions } from '../../dock/EditorContext';
import { useEditorStore } from '../../hooks/editorStore';
import { showNotice } from '../../utils/notice';
import { cancelMotionTrack, runMotionTrack, startPickingBox, useMotionTrack } from '../../hooks/motionTrackStore';
import { isTransitionClipEntity } from '../../engine/ecs';
import { followProblem } from '../../../packages/blahblah-core/src/motionTracker.js';
import './video-tools-cards.css';

const VISIBLE_TYPES = new Set(['TextRenderer', 'ShapeRenderer', 'ScriptComponent', 'MonoBehaviour', 'VideoRenderer']);
const canFollow = (clip, e) => !isTransitionClipEntity(e)
  && (e.components || []).some((c) => VISIBLE_TYPES.has(c.type))
  && followProblem(clip, e) === null;

/**
 * Makes another clip follow something in this video clip (a face, a hand, a
 * product): draw a box, choose the clip, track. Writes ordinary Transform
 * keyframes, so the result can be edited in the Dopesheet.
 */
export function MotionTrackingCard({ selectedEntity, entities, currentTime, fps, onUpdateEntity, isOpen, onToggle }) {
  const track = useMotionTrack();
  const store = useEditorStore();
  const { setSelectedEntityId } = useEditorActions();
  const [targetId, setTargetId] = useState('');
  const [snap, setSnap] = useState(true);
  const [followScale, setFollowScale] = useState(true);
  const [followRotation, setFollowRotation] = useState(false);

  const mine = track.clipId === selectedEntity.id;
  const phase = mine ? track.phase : 'idle';
  const busyElsewhere = !mine && track.phase === 'tracking';
  const problem = followProblem(selectedEntity, null);
  const onClip = currentTime >= selectedEntity.startTime && currentTime < selectedEntity.startTime + selectedEntity.duration;
  const targets = isOpen ? entities.filter((e) => canFollow(selectedEntity, e)) : [];
  const target = targets.find((e) => e.id === targetId);

  return (
    <div className="inspector-card">
      <InspectorCardHeader
        icon={<Crosshair size={13} className="text-cyan" />}
        title="Motion Tracking"
        isOpen={isOpen}
        onToggle={onToggle}
      />
      {isOpen && (
        <div className="inspector-card-body video-tools-body">
          {problem ? <p className="hint-text-sm">{problem}</p> : (
            <>
              <button
                type="button"
                className="inspector-action-btn"
                disabled={busyElsewhere || phase === 'tracking' || (phase !== 'picking' && !onClip)}
                onClick={() => (phase === 'picking' ? cancelMotionTrack() : startPickingBox(selectedEntity.id))}
              >
                {phase === 'picking' ? 'Cancel' : phase === 'ready' ? '1. Draw a new box' : '1. Draw a box on the preview'}
              </button>
              <p className="hint-text-sm">
                {phase === 'picking'
                  ? 'Drag a box around the face or object on the preview.'
                  : onClip
                    ? 'Tracking starts at the playhead and goes to the end of the clip.'
                    : 'Move the playhead onto this clip first.'}
              </p>
              <label className="video-tools-row">
                <span className="row-label">2. Follower</span>
                <select className="inspector-select" value={target ? targetId : ''} onChange={(e) => setTargetId(e.target.value)}>
                  <option value="">Choose a clip…</option>
                  {targets.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </label>
              {targets.length === 0 && (
                <p className="hint-text-sm">Add a text, shape or sticker over this clip on the timeline; it will do the following.</p>
              )}
              <label className="video-tools-row" title="Off: the clip keeps the distance it has now, e.g. a name above a head">
                <span className="row-label">Centre on it</span>
                <input type="checkbox" className="inspector-switch" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
              </label>
              <label className="video-tools-row" title="Grow when it comes closer to the camera">
                <span className="row-label">Follow size</span>
                <input type="checkbox" className="inspector-switch" checked={followScale} onChange={(e) => setFollowScale(e.target.checked)} />
              </label>
              <label className="video-tools-row" title="Turn with it, e.g. glasses on a head that tilts">
                <span className="row-label">Follow tilt</span>
                <input type="checkbox" className="inspector-switch" checked={followRotation} onChange={(e) => setFollowRotation(e.target.checked)} />
              </label>
              {phase === 'tracking' ? (
                <button type="button" className="inspector-action-btn is-danger" onClick={cancelMotionTrack}>
                  Stop ({Math.round(track.progress * 100)}%)
                </button>
              ) : (
                <button
                  type="button"
                  className="inspector-action-btn is-primary"
                  disabled={phase !== 'ready' || !target}
                  onClick={() => runMotionTrack({
                    targetId,
                    snap,
                    followScale,
                    followRotation,
                    fps,
                    getEntities: () => store.getState().entities || [],
                    onDone: (id, { keyframes, keyCount, lostAt }) => {
                      onUpdateEntity(id, { keyframes });
                      if (lostAt !== null) return; // stay here: the card says what to do next
                      // The selected clip is drawn on top in the preview, so a
                      // selected video would cover the clip that now follows it.
                      if (store.getState().selectedEntityId === selectedEntity.id) setSelectedEntityId(id);
                      showNotice(`Tracking done: ${keyCount} position keys added.`);
                    },
                  })}
                >
                  3. Track
                </button>
              )}
              {mine && track.message && <p className="hint-text-sm" role="status">{track.message}</p>}
              {busyElsewhere && <p className="hint-text-sm">Another clip is being tracked ({Math.round(track.progress * 100)}%).</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
