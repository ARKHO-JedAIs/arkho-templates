import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUser: vi.fn(),
  signOut: vi.fn(),
  authHeaders: vi.fn(async () => ({})),
  isMockAuth: true,
}));

const { usePermissionsStore } = await import('@/lib/access/permissions');
const { resetMockGuardrails } = await import('../guardrailsService');
const { GuardrailsPanel } = await import('./GuardrailsPanel');

const grant = (actions: string[]) =>
  usePermissionsStore.setState({
    permissions: { roles: ['developer'], menu: ['agent'], actions },
    status: 'ready',
    owner: 'me',
  });

const chooseType = async (name: RegExp) => {
  const select = (await screen.findByLabelText('Tipo')) as HTMLSelectElement;
  fireEvent.change(select, {
    target: { value: name.test('Guardrails AWS') ? 'aws' : 'prompt' },
  });
};

const switchOf = (name: RegExp) => screen.getByRole('switch', { name }) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  resetMockGuardrails();
  grant(['agent.guardrails']);
});

describe('GuardrailsPanel - by prompt', () => {
  it('starts on the by-prompt type with the common filters on and no status badge', async () => {
    render(<GuardrailsPanel />);
    expect(await screen.findByRole('heading', { name: 'Tipo de protección' })).toBeTruthy();
    expect((screen.getByLabelText('Tipo') as HTMLSelectElement).value).toBe('prompt');
    for (const name of [
      /manipulación del agente/i,
      /groserías, insultos y odio/i,
      /contenido sexual/i,
      /violencia y amenazas/i,
    ]) {
      expect(switchOf(name).getAttribute('aria-checked')).toBe('true');
    }
    expect(screen.queryByText(/^activo$/i)).toBeNull();
    expect(screen.getByText(/siempre activos/i)).toBeTruthy();
  });

  it('saves a switched-off filter, an own word and the message', async () => {
    render(<GuardrailsPanel />);
    await screen.findByRole('heading', { name: 'Filtros comunes' });
    const save = screen.getByRole('button', { name: /guardar cambios/i }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.click(switchOf(/contenido sexual/i));
    fireEvent.change(screen.getByLabelText('Agregar palabra o frase'), {
      target: { value: 'competidor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    fireEvent.change(screen.getByLabelText('Mensaje al bloquear'), {
      target: { value: 'Eso no lo comento.' },
    });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(switchOf(/contenido sexual/i).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('competidor')).toBeTruthy();
    expect((screen.getByLabelText('Mensaje al bloquear') as HTMLInputElement).value).toBe(
      'Eso no lo comento.'
    );
    expect(
      (screen.getByRole('button', { name: /guardar cambios/i }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it('does not add the same word twice and removes one', async () => {
    render(<GuardrailsPanel />);
    await screen.findByRole('heading', { name: 'Contenido a bloquear' });
    const input = screen.getByLabelText('Agregar palabra o frase');
    fireEvent.change(input, { target: { value: 'oferta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    fireEvent.change(input, { target: { value: 'OFERTA' } });
    expect((screen.getByRole('button', { name: 'Agregar' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.click(screen.getByRole('button', { name: 'Quitar oferta' }));
    expect(screen.queryByText('oferta')).toBeNull();
  });

  it('shows everything read-only without the permission', async () => {
    grant([]);
    render(<GuardrailsPanel />);
    await screen.findByRole('heading', { name: 'Filtros comunes' });
    expect(switchOf(/contenido sexual/i).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /guardar cambios/i })).toBeNull();
  });
});

describe('GuardrailsPanel - Guardrails AWS', () => {
  it('shows the managed filters as switches and warns about the cost', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    expect(await screen.findByRole('heading', { name: 'Filtros de contenido' })).toBeTruthy();
    expect(switchOf(/^odio/i).getAttribute('aria-checked')).toBe('true');
    expect(switchOf(/conducta indebida/i).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/costo por cada mensaje revisado/i)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Datos sensibles' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Temas prohibidos' })).toBeTruthy();
  });

  it('cannot be used until a version is published', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    const use = (await screen.findByRole('button', {
      name: /usar este tipo/i,
    })) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    expect(screen.getByText(/publica una versión primero/i)).toBeTruthy();
  });

  it('saves the draft, publishes a version and starts using it', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Versiones' });
    expect(screen.getByText(/todavía no hay un borrador guardado/i)).toBeTruthy();

    fireEvent.click(switchOf(/conducta indebida/i));
    fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Borrador guardado.'));
    expect(screen.getByText(/borrador guardado, sin publicar/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Comentario de la versión'), {
      target: { value: 'primera' },
    });
    fireEvent.click(screen.getByRole('button', { name: /publicar versión/i }));
    await screen.findByText('v1');
    expect(screen.getByText('En uso')).toBeTruthy();
    expect(screen.getByText(/primera/)).toBeTruthy();
    expect(screen.getByText(/el borrador es igual a la versión en uso/i)).toBeTruthy();

    const use = screen.getByRole('button', { name: /usar este tipo/i }) as HTMLButtonElement;
    expect(use.disabled).toBe(false);
    fireEvent.click(use);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Guardrails AWS'))
    );
    expect(screen.queryByRole('button', { name: /usar este tipo/i })).toBeNull();
  });

  it('deletes the guardrail after confirming and goes back to by prompt', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Versiones' });
    expect(screen.queryByRole('button', { name: /eliminar guardrail/i })).toBeNull();

    fireEvent.click(switchOf(/conducta indebida/i));
    fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Borrador guardado.'));
    fireEvent.click(screen.getByRole('button', { name: /publicar versión/i }));
    await screen.findByText('v1');
    fireEvent.click(screen.getByRole('button', { name: /usar este tipo/i }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Guardrails AWS'))
    );

    fireEvent.click(screen.getByRole('button', { name: /eliminar guardrail/i }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Guardrail eliminado'))
    );
    expect((screen.getByLabelText('Tipo') as HTMLSelectElement).value).toBe('prompt');

    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Versiones' });
    expect(screen.getByText(/todavía no hay un borrador guardado/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /eliminar guardrail/i })).toBeNull();
  });

  describe('deleting a version', () => {
    const publishWith = async (filter: RegExp, comment: string, label: string) => {
      fireEvent.click(switchOf(filter));
      fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /publicar versión/i }).hasAttribute('disabled')
        ).toBe(false)
      );
      fireEvent.change(screen.getByLabelText('Comentario de la versión'), {
        target: { value: comment },
      });
      fireEvent.click(screen.getByRole('button', { name: /publicar versión/i }));
      await screen.findByText(label);
    };

    const twoVersions = async () => {
      render(<GuardrailsPanel />);
      await chooseType(/Guardrails AWS/);
      await screen.findByRole('heading', { name: 'Versiones' });
      await publishWith(/conducta indebida/i, 'primera', 'v1');
      await publishWith(/ataques al prompt/i, 'segunda', 'v2');
    };

    it('deletes a version that is not in use after confirming', async () => {
      await twoVersions();
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar la versión 1' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/se borrará la versión 1/i)).toBeTruthy();
      expect(within(dialog).queryByLabelText('Usar en su lugar')).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Versión 1 eliminada.'));
      expect(screen.queryByText('v1')).toBeNull();
      expect(screen.getByText('v2')).toBeTruthy();
    });

    it('asks which version takes its place before deleting the one in use', async () => {
      await twoVersions();
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar la versión 2' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/está en uso/i)).toBeTruthy();
      const replacement = within(dialog).getByLabelText('Usar en su lugar') as HTMLSelectElement;
      expect(replacement.value).toBe('1');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cambiar y eliminar' }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Versión 2 eliminada.'));
      expect(screen.queryByText('v2')).toBeNull();
      expect(screen.getByText('En uso')).toBeTruthy();
    });

    it('says the whole guardrail goes when it is the only version', async () => {
      render(<GuardrailsPanel />);
      await chooseType(/Guardrails AWS/);
      await screen.findByRole('heading', { name: 'Versiones' });
      await publishWith(/conducta indebida/i, 'única', 'v1');
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar la versión 1' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('¿Eliminar el guardrail completo?')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar guardrail' }));
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Guardrail eliminado'))
      );
      expect((screen.getByLabelText('Tipo') as HTMLSelectElement).value).toBe('prompt');
    });
  });

  it('refuses to save a draft with nothing on', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Filtros de contenido' });
    for (const name of [
      /^odio/i,
      /insultos y groserías/i,
      /contenido sexual/i,
      /violencia/i,
      /ataques al prompt/i,
    ]) {
      fireEvent.click(switchOf(name));
    }
    fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/al menos un filtro/i))
    );
  });

  it('lets a person see what a version contains and go back to it', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Versiones' });

    fireEvent.change(screen.getByLabelText('Agregar palabra o frase'), {
      target: { value: 'rival' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Agregar' })[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Borrador guardado.'));
    fireEvent.click(screen.getByRole('button', { name: /publicar versión/i }));
    await screen.findByText('v1');

    fireEvent.click(switchOf(/conducta indebida/i));
    fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole('button', { name: /publicar versión/i }));
    await screen.findByText('v2');

    fireEvent.click(screen.getAllByRole('button', { name: /ver contenido/i })[1] as HTMLElement);
    const detail = await screen.findByText('Filtros de contenido', { selector: 'dt' });
    const contents = within(detail.closest('dl') as HTMLElement);
    expect(
      contents.getByText(
        'Odio, Insultos y groserías, Contenido sexual, Violencia, Ataques al prompt'
      )
    ).toBeTruthy();
    expect(contents.getByText('rival')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /usar esta versión/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('El agente usa la versión 1.'));
  });

  it('lists only the protected data and adds or removes types from the catalog', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Datos sensibles' });
    expect(screen.getByText(/ningún dato protegido todavía/i)).toBeTruthy();
    expect(screen.queryByLabelText('Correo')).toBeNull();

    const picker = screen.getByLabelText('Dato sensible a agregar') as HTMLSelectElement;
    expect(within(picker).getByRole('option', { name: 'Patente del vehículo' })).toBeTruthy();
    fireEvent.change(picker, { target: { value: 'EMAIL' } });
    fireEvent.change(screen.getByLabelText('Qué hacer con el dato a agregar'), {
      target: { value: 'BLOCK' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar dato' }));

    expect((screen.getByLabelText('Correo') as HTMLSelectElement).value).toBe('BLOCK');
    expect(within(picker).queryByRole('option', { name: 'Correo' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Quitar Correo' }));
    expect(screen.queryByLabelText('Correo')).toBeNull();
    expect(within(picker).getByRole('option', { name: 'Correo' })).toBeTruthy();
  });

  it('adds the Chilean RUT as a custom data type', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Datos sensibles' });
    fireEvent.click(screen.getByRole('button', { name: /agregar rut chileno/i }));
    expect(screen.getByRole('button', { name: 'Quitar RUT' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /agregar rut chileno/i })).toBeNull();
  });

  it('tests the saved draft and says what was found', async () => {
    render(<GuardrailsPanel />);
    await chooseType(/Guardrails AWS/);
    await screen.findByRole('heading', { name: 'Probar' });
    expect(screen.getByText(/guarda el borrador para poder probarlo/i)).toBeTruthy();
    expect((screen.getByLabelText('Mensaje de prueba') as HTMLTextAreaElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Agregar palabra o frase'), {
      target: { value: 'rival' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Agregar' })[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /guardar borrador/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Borrador guardado.'));

    fireEvent.change(screen.getByLabelText('Mensaje de prueba'), {
      target: { value: 'Qué opinas del rival' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Probar' }));
    const result = await screen.findByRole('status');
    expect(within(result).getByText('Bloqueado')).toBeTruthy();
    expect(result.className).toContain('bg-destructive-light');
    expect(within(result).getByText(/palabra: rival/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Mensaje de prueba'), { target: { value: 'hola' } });
    fireEvent.click(screen.getByRole('button', { name: 'Probar' }));
    const passed = await screen.findByText('Pasaría sin problema');
    expect(passed.closest('[role="status"]')?.className).toContain('bg-success-light');
  });
});
