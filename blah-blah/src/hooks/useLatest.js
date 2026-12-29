import { useLayoutEffect, useRef } from 'react';

/** A ref that always holds the value of the last render, for async callbacks. */
export function useLatest(value) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
