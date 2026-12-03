import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessOverview } from './types';

const service = vi.hoisted(() => ({
  fetchAccess: vi.fn(),
  createRole: vi.fn(),
  updateRolePermissions: vi.fn(),
  deleteRole: vi.fn(),
  updateRoleDetails: vi.fn(),
  saveMenuLayout: vi.fn(),
}));

vi.mock('./accessService', () => ({ ...service, AccessAuthError: class extends Error {} }));
// Pages come from the sections the build declares, with the menu each one sits under.
vi.mock('@/app/sections', () => ({
  sections: [
    { path: '/dashboard', label: 'Dashboard', menu: 'dashboard' },
    { path: '/whatsapp', label: 'Bandeja WhatsApp', menu: 'whatsapp' },
    { path: '/settings/templates', label: 'Plantillas', menu: 'templates', group: 'Configuración' },
    { path: '/settings/access', label: 'Roles y permisos', menu: 'access', group: 'configuracion' },
  ],
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUser: vi.fn(),
  signOut: vi.fn(),
  authHeaders: vi.fn(async () => ({})),
  isMockAuth: true,
}));

const { usePermissionsStore } = await import('@/lib/access/permissions');
const { AccessPage } = await import('./AccessPage');

const overview = (): AccessOverview => ({
  roles: [
    {
      id: 'admin',
      name: 'Administrador',
      description: '',
      system: true,
      locked: false,
      permissions: {
        menu: ['dashboard', 'whatsapp', 'templates', 'access'],
        actions: ['access.manage', 'templates.manage'],
      },
    },
    {
      id: 'supervisor',
      name: 'Supervisor',
      description: '',
      system: false,
      locked: false,
      permissions: { menu: ['whatsapp'], actions: [] },
    },
  ],
  menu: [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'whatsapp', label: 'Bandeja WhatsApp' },
    { id: 'templates', label: 'Plantillas' },
    { id: 'access', label: 'Roles y permisos' },
  ],
  actions: [
    { id: 'templates.manage', label: 'Crear, editar y borrar plantillas' },
    { id: 'access.manage', label: 'Crear y editar roles y sus permisos' },
  ],
});

beforeEach(() => {
  vi.clearAllMocks();
  service.fetchAccess.mockResolvedValue(overview());
  service.updateRolePermissions.mockResolvedValue(undefined);
  service.saveMenuLayout.mockResolvedValue(undefined);
  usePermissionsStore.setState({
    permissions: { roles: ['developer'], menu: ['whatsapp', 'templates', 'access'], actions: [] },
    status: 'ready',
    owner: 'me',
  });
});

describe('AccessPage: menu structure', () => {
  const openMenuTab = async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    fireEvent.click(screen.getByRole('tab', { name: 'Estructura del menú' }));
    await screen.findByRole('button', { name: 'Nuevo menú' });
  };

  it('shows the menu as the sidebar has it, with the pages of each menu', async () => {
    await openMenuTab();
    expect(screen.getByRole('button', { name: 'Arrastrar Dashboard' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Arrastrar Configuración' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Arrastrar Plantillas' })).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Guardar estructura' }) as HTMLButtonElement).disabled
    ).toBe(true);
    // Nothing is saved yet: there is no code order to go back to.
    expect(screen.queryByRole('button', { name: 'Restablecer' })).toBeNull();
  });

  it('moves a page into a menu and saves the whole arrangement', async () => {
    await openMenuTab();
    fireEvent.change(screen.getByLabelText('Mover Dashboard a'), {
      target: { value: 'code:Configuración' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar estructura' }));

    await waitFor(() => expect(service.saveMenuLayout).toHaveBeenCalledTimes(1));
    const saved = service.saveMenuLayout.mock.calls[0]?.[0];
    expect(saved.nodes).toEqual([
      { type: 'page', id: 'whatsapp' },
      {
        type: 'group',
        id: 'code:Configuración',
        name: 'Configuración',
        icon: 'settings',
        children: ['templates', 'access', 'dashboard'],
      },
    ]);
  });

  it('creates a main menu, which then takes pages', async () => {
    await openMenuTab();
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo menú' }));
    fireEvent.change(await screen.findByLabelText('Nombre'), { target: { value: 'Operación' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear menú' }));

    const select = await screen.findByLabelText('Mover Bandeja WhatsApp a');
    const option = Array.from((select as HTMLSelectElement).options).find(
      item => item.text === 'Operación'
    );
    expect(option).toBeTruthy();
    fireEvent.change(select, { target: { value: option!.value } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar estructura' }));

    await waitFor(() => expect(service.saveMenuLayout).toHaveBeenCalledTimes(1));
    const group = service.saveMenuLayout.mock.calls[0]?.[0].nodes.find(
      (node: { type: string; name?: string }) => node.name === 'Operación'
    );
    expect(group).toMatchObject({ type: 'group', icon: 'folder', children: ['whatsapp'] });
  });

  it('does not accept a second menu with the same name', async () => {
    await openMenuTab();
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo menú' }));
    fireEvent.change(await screen.findByLabelText('Nombre'), {
      target: { value: 'configuracion' },
    });
    expect(await screen.findByText('Ya existe un menú con ese nombre.')).toBeTruthy();
    // The button stays enabled: submitting flags the field instead of silently doing nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Crear menú' }));
    expect(screen.getByLabelText('Nombre').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('flags an empty menu name on submit and does not add the menu', async () => {
    await openMenuTab();
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo menú' }));
    const name = await screen.findByLabelText('Nombre');
    fireEvent.click(screen.getByRole('button', { name: 'Crear menú' }));
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('goes back to the order of the code from a saved layout', async () => {
    service.fetchAccess.mockResolvedValue({
      ...overview(),
      layout: { nodes: [{ type: 'page', id: 'whatsapp' }] },
    });
    await openMenuTab();
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer' }));
    await waitFor(() => expect(service.saveMenuLayout).toHaveBeenCalledWith(null));
  });
});

describe('AccessPage', () => {
  it('shows a column per role and a row per page and action', async () => {
    render(<AccessPage />);
    expect(await screen.findByText('Supervisor')).toBeTruthy();
    expect(screen.getByText('Administrador')).toBeTruthy();
    expect(screen.getByText('Plantillas')).toBeTruthy();
    expect(screen.getByText('Crear, editar y borrar plantillas')).toBeTruthy();
  });

  it('saves only the roles that changed, with their full permissions', async () => {
    render(<AccessPage />);
    const save = await screen.findByRole('button', { name: /guardar cambios/i });
    expect((save as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Plantillas: Supervisor' }));
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(service.updateRolePermissions).toHaveBeenCalledTimes(1));
    expect(service.updateRolePermissions).toHaveBeenCalledWith('supervisor', {
      menu: ['whatsapp', 'templates'],
      actions: [],
    });
  });

  it('does not let the editor grant what they do not hold', async () => {
    usePermissionsStore.setState({
      permissions: { roles: ['admin'], menu: ['whatsapp', 'access'], actions: ['access.manage'] },
    });
    render(<AccessPage />);
    const templates = await screen.findByRole('checkbox', { name: 'Plantillas: Supervisor' });
    expect(templates.hasAttribute('disabled')).toBe(true);
    const whatsapp = screen.getByRole('checkbox', { name: 'Bandeja WhatsApp: Supervisor' });
    expect(whatsapp.hasAttribute('disabled')).toBe(false);
  });

  it('reads the pages from the code and hands their ids to the backend', async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    expect(service.fetchAccess).toHaveBeenCalledWith([
      'dashboard',
      'whatsapp',
      'templates',
      'access',
    ]);
  });

  it('lists sub-pages under their menu, and one checkbox marks the whole menu', async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    // Both sections name the menu with different case and accents: still one menu.
    expect(screen.getAllByText('Configuración')).toHaveLength(1);

    const group = screen.getByRole('checkbox', { name: 'Configuración: Supervisor' });
    expect(group.getAttribute('data-state')).toBe('unchecked');
    fireEvent.click(group);
    expect(group.getAttribute('data-state')).toBe('checked');
    fireEvent.click(screen.getByRole('button', { name: /guardar cambios/i }));

    await waitFor(() => expect(service.updateRolePermissions).toHaveBeenCalledTimes(1));
    expect(service.updateRolePermissions).toHaveBeenCalledWith('supervisor', {
      menu: ['whatsapp', 'templates', 'access'],
      actions: [],
    });
  });

  it('shows a menu as half marked when only some of its pages are', async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Plantillas: Supervisor' }));
    const group = screen.getByRole('checkbox', { name: 'Configuración: Supervisor' });
    expect(group.getAttribute('data-state')).toBe('indeterminate');
  });

  it('starts a new role as a copy of the administrator', async () => {
    service.createRole.mockResolvedValue({});
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo rol' }));
    fireEvent.change(await screen.findByLabelText('Nombre'), {
      target: { value: 'Jefe de turno' },
    });
    expect((screen.getByLabelText('Basado en') as HTMLSelectElement).value).toBe('admin');
    fireEvent.click(screen.getByRole('button', { name: 'Crear rol' }));

    await waitFor(() => expect(service.createRole).toHaveBeenCalledTimes(1));
    expect(service.createRole).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'jefe-de-turno',
        menu: ['dashboard', 'whatsapp', 'templates', 'access'],
        actions: ['access.manage', 'templates.manage'],
      })
    );
  });

  it('flags the name of a new role left empty, focuses it and does not create it', async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo rol' }));
    const name = await screen.findByLabelText('Nombre');
    expect(name.getAttribute('aria-invalid')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Crear rol' }));
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(service.createRole).not.toHaveBeenCalled();
  });

  it('copies only what the editor holds when starting from another role', async () => {
    usePermissionsStore.setState({
      permissions: { roles: ['admin'], menu: ['whatsapp', 'access'], actions: ['access.manage'] },
    });
    service.createRole.mockResolvedValue({});
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo rol' }));
    fireEvent.change(await screen.findByLabelText('Nombre'), { target: { value: 'Auxiliar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear rol' }));

    await waitFor(() => expect(service.createRole).toHaveBeenCalledTimes(1));
    expect(service.createRole).toHaveBeenCalledWith(
      expect.objectContaining({ menu: ['whatsapp', 'access'], actions: ['access.manage'] })
    );
  });

  it('offers delete only on a role made from the web', async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    expect(screen.getByRole('button', { name: 'Eliminar el rol Supervisor' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Eliminar el rol Administrador' })).toBeNull();
  });

  it('renames a role made from the web and keeps system roles out of it', async () => {
    service.updateRoleDetails.mockResolvedValue(undefined);
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    expect(screen.queryByRole('button', { name: 'Editar el rol Administrador' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Editar el rol Supervisor' }));
    fireEvent.change(await screen.findByLabelText('Nombre'), {
      target: { value: 'Jefe de turno' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() =>
      expect(service.updateRoleDetails).toHaveBeenCalledWith('supervisor', {
        name: 'Jefe de turno',
        description: expect.any(String),
      })
    );
  });

  it('flags a cleared role name on edit and does not save', async () => {
    render(<AccessPage />);
    await screen.findByText('Supervisor');
    fireEvent.click(screen.getByRole('button', { name: 'Editar el rol Supervisor' }));
    const name = await screen.findByLabelText('Nombre');
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(service.updateRoleDetails).not.toHaveBeenCalled();
  });

  it('shows the error and lets the user retry', async () => {
    service.fetchAccess.mockRejectedValueOnce(new Error('No se pudieron cargar los roles'));
    render(<AccessPage />);
    expect(await screen.findByText('No se pudieron cargar los roles')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Supervisor')).toBeTruthy();
  });
});
