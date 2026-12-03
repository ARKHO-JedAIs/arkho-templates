import { fetchOrFail, friendlyError, type ApiErrorBody } from '@/lib/apiErrors';
import { authHeaders, isMockAuth } from '@/lib/auth/session';
import { parseJsonBody } from '@/lib/apiFetch';
import type {
  CreateUserInput,
  ManagedUser,
  RoleOption,
  UpdateUserInput,
} from '../types/user.types';

/** Thrown when the backend rejects the request because the session/token expired. */
export class UsersAuthError extends Error {}

// The CDK API URL ends in "/": trimmed so the path does not become "//admin/users".
const BASE_URL = `${(import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')}${import.meta.env.VITE_USERS_API_PATH ?? '/admin/users'}`;

// The roles the signed-in user may assign: admin and member for an admin, also
// developer for a developer.
const ROLES_URL = `${(import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')}/admin/roles`;

// Mock mode has no backend: a few made-up accounts, kept in memory, so the screen can be shown
// and tried (create, edit, disable, reset, delete) without deploying anything.
const mockUsers: ManagedUser[] = [
  {
    username: 'ana.torres',
    sub: 'mock-0001',
    email: 'ana.torres@example.com',
    name: 'Ana Torres',
    roles: ['admin'],
    enabled: true,
    status: 'CONFIRMED',
    createdAt: '2026-08-12T14:20:00.000Z',
  },
  {
    username: 'carlos.rojas',
    sub: 'mock-0002',
    email: 'carlos.rojas@example.com',
    name: 'Carlos Rojas',
    roles: [],
    enabled: true,
    status: 'CONFIRMED',
    createdAt: '2026-09-03T09:05:00.000Z',
  },
  {
    username: 'maria.fuentes',
    sub: 'mock-0003',
    email: 'maria.fuentes@example.com',
    name: 'María Fuentes',
    roles: ['admin'],
    enabled: true,
    status: 'CONFIRMED',
    createdAt: '2026-09-18T16:40:00.000Z',
  },
  {
    username: 'diego.soto',
    sub: 'mock-0004',
    email: 'diego.soto@example.com',
    name: 'Diego Soto',
    roles: [],
    enabled: false,
    status: 'CONFIRMED',
    createdAt: '2026-10-01T11:00:00.000Z',
  },
  {
    username: 'valentina.mora',
    sub: 'mock-0005',
    email: 'valentina.mora@example.com',
    name: 'Valentina Mora',
    roles: [],
    enabled: true,
    status: 'FORCE_CHANGE_PASSWORD',
    createdAt: '2026-11-10T08:30:00.000Z',
  },
  {
    username: 'microsoft_lucia.pena',
    sub: 'mock-0006',
    email: 'lucia.pena@example.com',
    name: 'Lucía Peña',
    roles: [],
    enabled: true,
    status: 'EXTERNAL_PROVIDER',
    createdAt: '2026-11-19T13:15:00.000Z',
  },
  {
    username: 'dev.arkho',
    sub: 'mock-0007',
    email: 'dev@example.com',
    name: 'Equipo de desarrollo',
    roles: ['developer'],
    enabled: true,
    status: 'CONFIRMED',
    createdAt: '2026-07-01T10:00:00.000Z',
  },
];

const mockRoles: RoleOption[] = [
  { id: 'developer', name: 'Developer', description: 'Acceso técnico completo.' },
  { id: 'admin', name: 'Administrador', description: 'Gestiona usuarios, plantillas y roles.' },
];

const cloneUser = (user: ManagedUser): ManagedUser => ({ ...user, roles: [...user.roles] });

async function parseErrorMessage(response: Response, fallback: string): Promise<never> {
  if (response.status === 401) {
    throw new UsersAuthError('Tu sesión expiró. Vuelve a iniciar sesión para continuar.');
  }
  const body = await parseJsonBody<ApiErrorBody>(response);
  throw new Error(friendlyError(response.status, body, fallback));
}

export async function fetchUsers(): Promise<ManagedUser[]> {
  if (isMockAuth) return mockUsers.map(cloneUser);
  const response = await fetchOrFail(BASE_URL, { method: 'GET', headers: await authHeaders() });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudieron cargar los usuarios');
  }
  const body = await parseJsonBody<{ data?: ManagedUser[] }>(response);
  if (!body) {
    throw new Error('No se pudieron cargar los usuarios.');
  }
  return body.data ?? [];
}

export async function fetchAssignableRoles(): Promise<RoleOption[]> {
  if (isMockAuth) return mockRoles.map(role => ({ ...role }));
  const response = await fetchOrFail(ROLES_URL, { method: 'GET', headers: await authHeaders() });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudieron cargar los perfiles');
  }
  const body = await parseJsonBody<{ data?: RoleOption[] }>(response);
  return body?.data ?? [];
}

export async function createUser(input: CreateUserInput): Promise<ManagedUser> {
  if (isMockAuth) {
    const user: ManagedUser = {
      username: input.email.split('@')[0] ?? input.email,
      sub: `mock-${Date.now()}`,
      email: input.email,
      name: input.name ?? null,
      roles: input.roles?.length ? [...input.roles] : [],
      enabled: true,
      status: 'FORCE_CHANGE_PASSWORD',
      createdAt: new Date().toISOString(),
    };
    mockUsers.push(user);
    return cloneUser(user);
  }
  const response = await fetchOrFail(BASE_URL, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudo crear el usuario');
  }
  const body = await parseJsonBody<{ data?: ManagedUser }>(response);
  if (!body?.data) {
    throw new Error('No se pudo crear el usuario.');
  }
  return body.data;
}

export async function updateUser(username: string, input: UpdateUserInput): Promise<void> {
  if (isMockAuth) {
    const user = mockUsers.find(item => item.username === username);
    if (user) {
      if (input.name !== undefined) user.name = input.name;
      if (input.email !== undefined) user.email = input.email;
      if (input.roles) user.roles = [...input.roles];
    }
    return;
  }
  const response = await fetchOrFail(`${BASE_URL}/${encodeURIComponent(username)}`, {
    method: 'PATCH',
    headers: await authHeaders(),
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudo actualizar el usuario');
  }
}

export async function updateUserStatus(username: string, enabled: boolean): Promise<void> {
  if (isMockAuth) {
    const user = mockUsers.find(item => item.username === username);
    if (user) user.enabled = enabled;
    return;
  }
  const response = await fetchOrFail(`${BASE_URL}/${encodeURIComponent(username)}/status`, {
    method: 'PATCH',
    headers: await authHeaders(),
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudo actualizar el estado del usuario');
  }
}

export async function resetUserPassword(username: string): Promise<string> {
  if (isMockAuth) {
    const user = mockUsers.find(item => item.username === username);
    if (user) user.status = 'FORCE_CHANGE_PASSWORD';
    return 'Demo-1234-abcd';
  }
  const response = await fetchOrFail(`${BASE_URL}/${encodeURIComponent(username)}/password`, {
    method: 'POST',
    headers: await authHeaders(),
  });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudo restablecer la contraseña');
  }
  const body = await parseJsonBody<{ data?: { temporaryPassword?: string } }>(response);
  if (!body?.data?.temporaryPassword) {
    throw new Error('No se pudo restablecer la contraseña.');
  }
  return body.data.temporaryPassword;
}

export async function deleteUser(username: string): Promise<void> {
  if (isMockAuth) {
    const index = mockUsers.findIndex(item => item.username === username);
    if (index >= 0) mockUsers.splice(index, 1);
    return;
  }
  const response = await fetchOrFail(`${BASE_URL}/${encodeURIComponent(username)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  if (!response.ok) {
    await parseErrorMessage(response, 'No se pudo eliminar el usuario');
  }
}
