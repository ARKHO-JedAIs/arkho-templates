import { parseJsonBody } from '@/lib/apiFetch';
import type { MenuLayout } from '@/lib/access/menuLayout';
import { getMockLayout, setMockLayout } from '@/lib/access/menuLayoutMock';
import { authHeaders, isMockAuth } from '@/lib/auth/session';
import type {
  AccessOverview,
  AccessRole,
  NewRoleInput,
  RoleDetailsInput,
  RolePermissions,
} from './types';

/** Thrown when the backend rejects the request because the session expired. */
export class AccessAuthError extends Error {}

const BASE_URL = `${(import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')}/admin/access`;

async function fail(response: Response, fallback: string): Promise<never> {
  if (response.status === 401) {
    throw new AccessAuthError('Tu sesión expiró. Vuelve a iniciar sesión para continuar.');
  }
  const body = await parseJsonBody<{ error?: { message?: string } }>(response);
  throw new Error(body?.error?.message || `${fallback} (${response.status}).`);
}

// Mock mode has no backend: the same defaults the seed writes, kept in memory.
const mockOverview: AccessOverview = {
  roles: [
    {
      id: 'developer',
      name: 'Developer',
      description: 'Acceso técnico completo.',
      system: true,
      locked: true,
      permissions: {
        menu: ['dashboard', 'whatsapp', 'templates', 'users', 'agent', 'access'],
        actions: [
          'whatsapp.reply',
          'templates.manage',
          'users.manage',
          'agent.edit',
          'access.manage',
        ],
      },
    },
    {
      id: 'admin',
      name: 'Administrador',
      description:
        'Acceso completo a las páginas del proyecto. Los demás roles se crean a partir de este.',
      system: true,
      locked: false,
      permissions: {
        menu: ['dashboard', 'whatsapp', 'templates', 'users', 'access'],
        actions: ['whatsapp.reply', 'templates.manage', 'users.manage', 'access.manage'],
      },
    },
  ],
  menu: [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'whatsapp', label: 'Bandeja WhatsApp' },
    { id: 'templates', label: 'Plantillas' },
    { id: 'users', label: 'Usuarios' },
    { id: 'agent', label: 'Agente IA' },
    { id: 'access', label: 'Roles y permisos' },
  ],
  actions: [
    { id: 'whatsapp.reply', label: 'Responder desde la bandeja' },
    { id: 'templates.manage', label: 'Crear, editar y borrar plantillas' },
    { id: 'users.manage', label: 'Crear, editar, desactivar y resetear usuarios' },
    { id: 'agent.edit', label: 'Editar instrucciones y mensajes del agente' },
    { id: 'access.manage', label: 'Crear y editar roles y sus permisos' },
  ],
};

// The Voz page exists only where voice was deployed, as in the real catalog.
if (import.meta.env.VITE_VOICE_PROVIDER === 'polly') {
  mockOverview.menu.splice(4, 0, { id: 'voice', label: 'Voz del agente' });
  for (const role of mockOverview.roles) {
    if (role.id === 'developer' || role.id === 'admin') role.permissions.menu.push('voice');
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * `detected` are the page ids this build declares in its `section.tsx` files. The real backend
 * will take any page that checks its permission by id; the mock mimics the seed: a page nobody
 * has seen before starts for administrator and developer only.
 */
export async function fetchAccess(detected: string[] = []): Promise<AccessOverview> {
  if (isMockAuth) {
    for (const id of detected) {
      if (mockOverview.menu.some(item => item.id === id)) continue;
      mockOverview.menu.push({ id, label: id });
      for (const role of mockOverview.roles) {
        if (role.id === 'developer' || role.id === 'admin') role.permissions.menu.push(id);
      }
    }
    return { ...clone(mockOverview), layout: getMockLayout() };
  }
  // The backend learns the pages of this build here; a failed sync must not hide the screen.
  if (detected.length > 0) {
    await fetch(`${BASE_URL}/pages`, {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ ids: detected }),
    }).catch(() => undefined);
  }
  const response = await fetch(BASE_URL, { method: 'GET', headers: await authHeaders() });
  if (!response.ok) await fail(response, 'No se pudieron cargar los roles');
  const body = await parseJsonBody<{ data?: AccessOverview }>(response);
  if (!body?.data) throw new Error('No se pudieron cargar los roles.');
  return body.data;
}

export async function createRole(input: NewRoleInput): Promise<AccessRole> {
  if (isMockAuth) {
    const role: AccessRole = {
      id: input.id,
      name: input.name,
      description: input.description ?? '',
      system: false,
      locked: false,
      permissions: { menu: input.menu ?? [], actions: input.actions ?? [] },
    };
    mockOverview.roles.push(role);
    return clone(role);
  }
  const response = await fetch(`${BASE_URL}/roles`, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify(input),
  });
  if (!response.ok) await fail(response, 'No se pudo crear el rol');
  const body = await parseJsonBody<{ data?: AccessRole }>(response);
  if (!body?.data) throw new Error('No se pudo crear el rol.');
  return body.data;
}

export async function updateRolePermissions(
  role: string,
  permissions: RolePermissions
): Promise<void> {
  if (isMockAuth) {
    const target = mockOverview.roles.find(item => item.id === role);
    if (target) target.permissions = clone(permissions);
    return;
  }
  const response = await fetch(`${BASE_URL}/roles/${encodeURIComponent(role)}`, {
    method: 'PUT',
    headers: await authHeaders(),
    body: JSON.stringify(permissions),
  });
  if (!response.ok) await fail(response, 'No se pudieron guardar los permisos');
}

export async function updateRoleDetails(role: string, details: RoleDetailsInput): Promise<void> {
  if (isMockAuth) {
    const target = mockOverview.roles.find(item => item.id === role);
    if (target) {
      target.name = details.name;
      target.description = details.description;
    }
    return;
  }
  const response = await fetch(`${BASE_URL}/roles/${encodeURIComponent(role)}`, {
    method: 'PUT',
    headers: await authHeaders(),
    body: JSON.stringify(details),
  });
  if (!response.ok) await fail(response, 'No se pudo editar el rol');
}

export async function deleteRole(role: string): Promise<void> {
  if (isMockAuth) {
    mockOverview.roles = mockOverview.roles.filter(item => item.id !== role);
    return;
  }
  const response = await fetch(`${BASE_URL}/roles/${encodeURIComponent(role)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  if (!response.ok) await fail(response, 'No se pudo eliminar el rol');
}

/** Saves the sidebar arrangement; null goes back to the order the code declares. */
export async function saveMenuLayout(layout: MenuLayout | null): Promise<void> {
  if (isMockAuth) {
    setMockLayout(layout);
    return;
  }
  const response = await fetch(`${BASE_URL}/menu`, {
    method: layout ? 'PUT' : 'DELETE',
    headers: await authHeaders(),
    body: layout ? JSON.stringify(layout) : undefined,
  });
  if (!response.ok) await fail(response, 'No se pudo guardar el menú');
}
