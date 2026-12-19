import { create } from 'zustand';
import type { AppSection } from '@/app/sections';
import { parseJsonBody } from '@/lib/apiFetch';
import { authHeaders, isMockAuth } from '@/lib/auth/session';
import type { MenuLayout } from './menuLayout';
import { getMockLayout } from './menuLayoutMock';
import useAuthStore, { selectIsAdmin, selectIsDeveloper } from '@/lib/stores/useAuthStore';

/** What the signed-in user may see (`menu`: page ids) and do (`actions`), as GET /me/permissions returns it. */
export interface Permissions {
  roles: string[];
  menu: string[];
  actions: string[];
  /** The menu as an administrator arranged it; absent or null means the code's own order. */
  layout?: MenuLayout | null;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

interface PermissionsState {
  permissions: Permissions | null;
  status: Status;
  /** Whose permissions these are, so another sign-in never reuses them. */
  owner: string | null;
  load: () => Promise<void>;
  reset: () => void;
}

const API_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

// Mock mode has no backend: the same defaults the seed writes, so the demo shows what a real deploy would.
const MOCK_ACTIONS: Record<string, string[]> = {
  developer: [
    'agent.edit',
    'agent.publish',
    'agent.settings',
    'agent.guardrails',
    'knowledge.view',
    'knowledge.manage',
    'access.manage',
  ],
  admin: ['access.manage'],
};

const MOCK_MENU: Record<string, string[]> = {
  developer: ['dashboard', 'whatsapp', 'templates', 'users', 'agent', 'voice', 'access'],
  admin: ['dashboard', 'whatsapp', 'templates', 'users', 'voice', 'access'],
};

function mockPermissions(groups: string[]): Permissions {
  const roles = groups.filter(group => !group.includes('_'));
  // No member role by default: an account with no role has no access until an admin gives it one.
  const menu = [...new Set(roles.flatMap(role => MOCK_MENU[role] ?? []))];
  const actions = [...new Set(roles.flatMap(role => MOCK_ACTIONS[role] ?? []))];
  return { roles, menu, actions, layout: getMockLayout() };
}

async function fetchPermissions(groups: string[]): Promise<Permissions> {
  if (isMockAuth) return mockPermissions(groups);
  const response = await fetch(`${API_URL}/me/permissions`, {
    method: 'GET',
    headers: await authHeaders(),
  });
  const body = await parseJsonBody<{ data?: Permissions }>(response);
  if (!response.ok || !body?.data) {
    throw new Error(`Could not read the permissions (${response.status})`);
  }
  return body.data;
}

function ownerOf(): string | null {
  const user = useAuthStore.getState().user;
  return user ? (user.email ?? user.username) : null;
}

let inFlight: Promise<void> | null = null;

export const usePermissionsStore = create<PermissionsState>()((set, get) => ({
  permissions: null,
  status: 'idle',
  owner: null,

  load: async () => {
    const owner = ownerOf();
    const state = get();
    if (state.status === 'ready' && state.owner === owner) return;
    if (inFlight && state.status === 'loading' && state.owner === owner) return inFlight;

    set({
      status: 'loading',
      owner,
      permissions: state.owner === owner ? state.permissions : null,
    });
    const run = (async () => {
      try {
        const permissions = await fetchPermissions(useAuthStore.getState().user?.groups ?? []);
        if (get().owner === owner) set({ permissions, status: 'ready' });
      } catch {
        if (get().owner === owner) set({ permissions: null, status: 'error' });
      } finally {
        inFlight = null;
      }
    })();
    inFlight = run;
    return run;
  },

  reset: () => {
    inFlight = null;
    set({ permissions: null, status: 'idle', owner: null });
  },
}));

/**
 * Whether the user may open a section.
 *
 * A section with a `menu` id follows the role's permissions and fails closed
 * when they are unavailable (only the developer flag, or the admin flag on an
 * admin-only page, opens it). A section with no `menu` id uses the admin and
 * developer flags, which only ever narrow access. The backend checks every call
 * again, so this only decides what is shown.
 */
export function isSectionAllowed(
  section: Pick<AppSection, 'menu' | 'requiresAdmin' | 'requiresDeveloper'>,
  permissions: Permissions | null,
  flags: { isAdmin: boolean; isDeveloper: boolean }
): boolean {
  // A developer holds every page in code, so a page added today needs no registration to be reachable.
  if (section.menu && permissions) {
    return permissions.roles.includes('developer') || permissions.menu.includes(section.menu);
  }
  // Permissions unavailable (still loading, or the read failed): a page the roles
  // govern stays closed. Only the developer flag, or the admin flag on an
  // admin-only page, opens it; the backend checks every call again anyway.
  if (section.menu) {
    if (flags.isDeveloper) return true;
    if (section.requiresDeveloper) return false;
    return Boolean(section.requiresAdmin) && flags.isAdmin;
  }
  if (section.requiresDeveloper) return flags.isDeveloper;
  if (section.requiresAdmin) return flags.isAdmin;
  return true;
}

// Permissions belong to one session: signing out drops them so the next sign-in never reuses them.
useAuthStore.subscribe(state => {
  if (!state.user) usePermissionsStore.getState().reset();
});

/** Non-reactive read for route guards, which run outside React. */
export function isSectionAllowedNow(section: AppSection): boolean {
  const auth = useAuthStore.getState();
  return isSectionAllowed(section, usePermissionsStore.getState().permissions, {
    isAdmin: selectIsAdmin(auth),
    isDeveloper: selectIsDeveloper(auth),
  });
}

/** Whether the user holds a page or action id. False until the permissions load. */
export function useCan(permission: string): boolean {
  return usePermissionsStore(state => {
    const permissions = state.permissions;
    return permissions
      ? permissions.menu.includes(permission) || permissions.actions.includes(permission)
      : false;
  });
}
