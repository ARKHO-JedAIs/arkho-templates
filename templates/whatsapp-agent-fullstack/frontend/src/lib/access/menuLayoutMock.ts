import type { MenuLayout } from './menuLayout';

/**
 * Mock mode has no backend, so the saved menu lives here, where both the Roles y permisos screen
 * (which writes it) and the permissions the sidebar reads (which carry it) can reach it.
 */
let layout: MenuLayout | null = null;

export const getMockLayout = (): MenuLayout | null => (layout ? structuredClone(layout) : null);

export function setMockLayout(next: MenuLayout | null): void {
  layout = next ? structuredClone(next) : null;
}
