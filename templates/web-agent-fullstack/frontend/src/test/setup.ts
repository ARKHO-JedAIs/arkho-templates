import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Unmount React trees and clear the DOM between tests so they stay isolated.
afterEach(() => {
  cleanup();
});

// jsdom has no layout: ProseMirror's scrollIntoView (tiptap's `focus()`) asks a
// Range for its rectangles and would throw an uncaught error in the editor tests.
const noRects = () => [] as unknown as DOMRectList;
if (typeof Range !== 'undefined') {
  Range.prototype.getClientRects ??= noRects;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
}
