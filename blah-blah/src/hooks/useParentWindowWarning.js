import { useEffect, useRef } from 'react';
import { isTimelineDragging, onTimelineDragEnd } from '../utils/dragState';
import { showNotice } from '../utils/notice';
import {
  findChildrenOutsideParent,
  newParentWindowProblems,
  describeParentWindowProblem,
} from '../utils/parentWindow';

/**
 * Says so (once) when an edit leaves a child clip outside its parent's time
 * range, where it is silently muted / hidden. Problems a project already had
 * when it was opened are not announced; neither is anything mid-drag (it is
 * checked when the drag ends).
 *
 * @param {Array} entities
 * @param {string|null} projectKey  changes when another project is opened
 */
export function useParentWindowWarning(entities, projectKey) {
  const entitiesRef = useRef(entities);
  const knownRef = useRef(null);
  const keyRef = useRef(projectKey);

  useEffect(() => {
    entitiesRef.current = entities;

    const check = () => {
      const current = findChildrenOutsideParent(entitiesRef.current);
      const fresh = knownRef.current ? newParentWindowProblems(knownRef.current, current) : [];
      knownRef.current = current;
      if (fresh.length === 0) return;
      const more = fresh.length > 1 ? ` (+${fresh.length - 1} more)` : '';
      showNotice(describeParentWindowProblem(fresh[0]) + more, { durationMs: 7000 });
    };

    if (keyRef.current !== projectKey || knownRef.current === null) {
      keyRef.current = projectKey;
      knownRef.current = findChildrenOutsideParent(entities);
      return undefined;
    }
    if (isTimelineDragging()) {
      return onTimelineDragEnd(check);
    }
    check();
    return undefined;
  }, [entities, projectKey]);
}
