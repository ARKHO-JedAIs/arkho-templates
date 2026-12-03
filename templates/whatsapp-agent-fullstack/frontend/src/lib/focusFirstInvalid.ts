import { useCallback, useEffect, useRef, useState } from 'react';

/** Moves focus to the first control marked `aria-invalid="true"` inside `root`, in DOM order. */
export function focusFirstInvalid(root: ParentNode | null): boolean {
  const field = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!field) return false;
  field.scrollIntoView?.({ block: 'center' });
  field.focus();
  return true;
}

/**
 * Attach `ref` to the form (or any wrapper) and call `request()` when a submit
 * fails validation. Focus moves after the render that marks the fields invalid,
 * so the attribute is already in the DOM.
 */
export function useFocusFirstInvalid<T extends HTMLElement = HTMLElement>() {
  const ref = useRef<T>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick > 0) focusFirstInvalid(ref.current);
  }, [tick]);
  const request = useCallback(() => setTick(current => current + 1), []);
  return { ref, request };
}
