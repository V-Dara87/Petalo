import { useRef, useState, useEffect, useCallback } from 'react';
import './drag-number.css';

/**
 * DragNumber – Unity-style drag-to-scrub number input.
 * Click-drag left/right on the label to change the value.
 * Click once to switch to a text input for precise typing.
 */
export function DragNumber({
  label,
  value,
  onChange,
  step = 0.1,
  min = -Infinity,
  max = Infinity,
  labelColor = null,
  precision = null,
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const isDragging = useRef(false);
  const hasDragged = useRef(false);
  const startX = useRef(0);
  const prevX = useRef(0);
  const accumulatedDelta = useRef(0);
  const startVal = useRef(0);
  const dragTargetRef = useRef(null);

  // Keep latest values in ref via useEffect (safe for React lifecycle)
  const propsRef = useRef({ min, max, step, onChange, value, isEditing, precision });
  useEffect(() => {
    propsRef.current = { min, max, step, onChange, value, isEditing, precision };
  }, [min, max, step, onChange, value, isEditing, precision]);

  const releasePointerLock = useCallback(() => {
    try {
      if (document.pointerLockElement && dragTargetRef.current && document.pointerLockElement === dragTargetRef.current) {
        document.exitPointerLock?.();
      }
    } catch {
      // Ignore if pointer lock is unavailable
    }
  }, []);

  useEffect(() => () => releasePointerLock(), [releasePointerLock]);

  const handlePointerDown = useCallback((e) => {
    if (propsRef.current.isEditing) return;
    isDragging.current = true;
    hasDragged.current = false;
    startX.current = e.clientX;
    prevX.current = e.clientX;
    accumulatedDelta.current = 0;
    dragTargetRef.current = e.currentTarget;
    const v = propsRef.current.value;
    startVal.current = typeof v === 'number' ? v : parseFloat(v) || 0;
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);

  const handlePointerMove = useCallback((e) => {
    if (!isDragging.current) return;
    const { min: lo, max: hi, step: s, onChange: cb } = propsRef.current;
    const isLocked = document.pointerLockElement === e.currentTarget;

    if (isLocked) {
      accumulatedDelta.current += e.movementX || 0;
    } else {
      const stepDelta = e.clientX - prevX.current;
      prevX.current = e.clientX;
      accumulatedDelta.current += stepDelta;

      if (!hasDragged.current && Math.abs(e.clientX - startX.current) > 2) {
        hasDragged.current = true;
        // Engage pointer lock so dragging can continue past screen edges infinitely
        try {
          const maybePromise = e.currentTarget.requestPointerLock?.();
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch {
          // Fall back to clientX delta if pointer lock is blocked
        }
      }
    }

    if (Math.abs(accumulatedDelta.current) > 2) hasDragged.current = true;
    const raw = startVal.current + accumulatedDelta.current * s;
    const clamped = Math.min(hi, Math.max(lo, raw));
    cb(parseFloat(clamped.toFixed(propsRef.current.precision ?? 4)));
  }, []);

  const handlePointerUp = useCallback(() => {
    if (!isDragging.current) return;
    isDragging.current = false;
    releasePointerLock();
    if (!hasDragged.current) {
      setEditValue(String(propsRef.current.value));
      setIsEditing(true);
    }
  }, [releasePointerLock]);

  const handleEditBlur = () => {
    const { min: lo, max: hi, onChange: cb, precision: prec } = propsRef.current;
    const parsed = parseFloat(editValue);
    if (!isNaN(parsed)) {
      const clamped = Math.min(hi, Math.max(lo, parsed));
      cb(parseFloat(clamped.toFixed(prec ?? 4)));
    }
    setIsEditing(false);
  };

  const handleEditKeyDown = (e) => {
    if (e.key === 'Enter') e.target.blur();
    if (e.key === 'Escape') setIsEditing(false);
  };

  const displayValue = typeof value === 'number'
    ? (Number.isInteger(value) ? value : parseFloat(value.toFixed(precision ?? 3)))
    : value;

  return (
    <div className="drag-number-field">
      <span
        className="drag-number-label"
        style={labelColor ? { color: labelColor } : {}}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        title="Drag ← → to adjust · Click to type"
      >
        {label}
      </span>

      {isEditing ? (
        <input
          className="drag-number-input editing"
          type="text"
          autoFocus
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={handleEditBlur}
          onKeyDown={handleEditKeyDown}
        />
      ) : (
        <div
          className="drag-number-value"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          title={`${value} · Drag ← → to adjust · Click to type`}
        >
          <span className="drag-number-text">{displayValue}</span>
        </div>
      )}
    </div>
  );
}