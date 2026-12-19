import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUser: vi.fn(),
  signOut: vi.fn(),
  authHeaders: vi.fn(async () => ({})),
  isMockAuth: true,
}));

// jsdom has no ResizeObserver, which the tooltip's positioning needs.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);

const { usePermissionsStore } = await import('@/lib/access/permissions');
const service = await import('../knowledgeService');
const { HELP, STATE_HELP } = await import('../knowledgeHelp');
const { KnowledgePanel } = await import('./KnowledgePanel');
const { faqToText } = await import('./KnowledgeAdd');

const grant = (actions: string[]) =>
  usePermissionsStore.setState({
    permissions: { roles: ['developer'], menu: ['agent'], actions },
    status: 'ready',
    owner: 'me',
  });

const stepper = async () =>
  within(await screen.findByRole('navigation', { name: 'Pasos del conocimiento' }));
const openDocument = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name }));
const openConfiguration = async () =>
  fireEvent.click(await screen.findByRole('button', { name: 'Configuración' }));

const seedDocument = async (text?: string) => {
  const collection = await service.createCollection({ name: 'Políticas' });
  const { document } = await service.createDocument({
    collectionId: collection.id,
    title: 'Manual',
    kind: 'text',
    text,
  });
  return document;
};

const TEXT =
  '# Envíos\n\nEl plazo es de 48 horas.\n\nEl valor es 12.500 pesos.\n\nSe reclama en 30 días.';

beforeEach(() => {
  vi.clearAllMocks();
  service.resetMockKnowledge();
  grant(['knowledge.view', 'knowledge.manage']);
});

describe('KnowledgePanel', () => {
  it('shows the four steps in the explanatory card when there are no documents', async () => {
    render(<KnowledgePanel />);
    expect(await screen.findByText(/Enseña al agente lo que sabe tu negocio/)).toBeTruthy();
    for (const label of ['1. Subir:', '2. Revisar:', '3. Publicar:', '4. Probar:']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it('starts at Subir and leaves the steps without content closed', async () => {
    render(<KnowledgePanel />);
    const nav = await stepper();
    expect(nav.getByRole('button', { name: 'Subir' }).getAttribute('aria-current')).toBe('step');
    for (const name of ['Revisar', 'Publicar', 'Probar']) {
      expect((nav.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('refuses people without knowledge permissions', () => {
    grant([]);
    render(<KnowledgePanel />);
    expect(screen.getByText(/No tienes permisos para ver el conocimiento/)).toBeTruthy();
  });

  it('is read-only with only knowledge.view', async () => {
    await seedDocument(TEXT);
    grant(['knowledge.view']);
    render(<KnowledgePanel />);
    await screen.findByText('Manual');
    expect(screen.queryByRole('button', { name: /Eliminar Manual/ })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    await openConfiguration();
    await screen.findByText('Colecciones');
    expect(screen.queryByRole('button', { name: /Nueva colección/ })).toBeNull();
  });

  it('creates the first collection inline, without leaving the Subir step', async () => {
    render(<KnowledgePanel />);
    fireEvent.change(await screen.findByLabelText('Nombre de la nueva colección'), {
      target: { value: 'Tarifas' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear colección' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Colección creada.'));
    expect((await service.listCollections()).map(c => c.name)).toEqual(['Tarifas']);
    expect(await screen.findByLabelText('Colección')).toBeTruthy();
  });

  it('blocks deleting a collection while it has documents', async () => {
    const doc = await seedDocument(TEXT);
    await expect(service.deleteCollection(doc.collectionId)).rejects.toThrow(/tiene documentos/);
  });

  it('uploads a file with progress and waits for the person to continue to Revisar', async () => {
    await service.createCollection({ name: 'Políticas' });
    render(<KnowledgePanel />);
    expect(screen.queryByTestId('knowledge-file-input')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Subir archivos' }));
    const input = await screen.findByTestId('knowledge-file-input');
    await waitFor(() =>
      expect((screen.getByLabelText('Colección') as HTMLSelectElement).value).not.toBe('')
    );
    fireEvent.change(input, {
      target: { files: [new File(['hola'], 'tarifas.txt', { type: 'text/plain' })] },
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Archivos subidos'))
    );
    expect((await service.listDocuments())[0]?.title).toBe('tarifas');
    // It stays on Subir until the person decides to continue.
    const nav = await stepper();
    expect(nav.getByRole('button', { name: 'Subir' }).getAttribute('aria-current')).toBe('step');
    expect(screen.queryByText('Índice del documento')).toBeNull();
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Continuar a Revisar' }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Continuar a Revisar' }));
    expect(await screen.findByText('Índice del documento')).toBeTruthy();
    await waitFor(() =>
      expect(nav.getByRole('button', { name: 'Revisar' }).getAttribute('aria-current')).toBe('step')
    );
  });

  it('serializes FAQ pairs as Q/A text', () => {
    expect(
      faqToText([
        { q: '¿Hora?', a: '9 a 18' },
        { q: '', a: 'x' },
      ])
    ).toBe('Q: ¿Hora?\nA: 9 a 18');
  });

  it('shows Leyendo while a file is read and moves on when it is ready', async () => {
    const collection = await service.createCollection({ name: 'Políticas' });
    const { document } = await service.createDocument({
      collectionId: collection.id,
      title: 'Manual',
      kind: 'file',
      fileName: 'manual.pdf',
    });
    render(<KnowledgePanel />);
    expect(await screen.findByRole('button', { name: 'Leyendo...' })).toBeTruthy();
    await openDocument('Manual');
    expect(await screen.findByText(/Leyendo «Manual»/)).toBeTruthy();
    const nav = await stepper();
    expect((nav.getByRole('button', { name: 'Revisar' }) as HTMLButtonElement).disabled).toBe(true);

    await service.markUploaded(document.id);
    expect(await screen.findByText('Índice del documento', {}, { timeout: 6000 })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Revisar' }).getAttribute('aria-current')).toBe('step');
  }, 15000);

  it('shows the outline, processes a section after confirming and lists fragment states', async () => {
    await seedDocument(TEXT);
    render(<KnowledgePanel />);
    expect(await screen.findByText('Paso 2 · Revisar')).toBeTruthy();
    await openDocument('Generar fragmentos');
    expect(await screen.findByText(/No se envía nada al modelo hasta que lo pidas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Generar fragmentos de esta sección/ }));
    expect(await screen.findByText(/Se enviará la sección/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Generar' }));
    await waitFor(() => expect(screen.getByText('Con fragmentos')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Envíos/ }));
    expect(await screen.findByText('Verificado')).toBeTruthy();
    expect(screen.getByText('Revisar', { selector: 'div' })).toBeTruthy();
    expect(screen.getByText('Bloqueado')).toBeTruthy();
    expect(
      screen.getAllByText(/Ayudas de búsqueda: no se muestran al cliente/).length
    ).toBeGreaterThan(0);
  });

  it('never offers to approve a blocked fragment and asks before approving one to review', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    render(<KnowledgePanel />);
    await openDocument('Manual');
    fireEvent.click(await screen.findByRole('button', { name: /Envíos/ }));
    await screen.findByText('Bloqueado');
    const cards = screen
      .getAllByRole('listitem')
      .filter(
        li =>
          li.textContent?.includes('Lo que usará el agente') &&
          !Array.from(li.querySelectorAll('li')).some(x =>
            x.textContent?.includes('Lo que usará el agente')
          )
      );
    expect(cards).toHaveLength(3);
    const blocked = cards.find(li => li.textContent?.includes('Bloqueado'))!;
    expect(within(blocked).queryByRole('button', { name: /Aprobar/ })).toBeNull();
    const review = cards.find(li => li.textContent?.includes('Revisar'))!;
    fireEvent.click(within(review).getByRole('button', { name: /Aprobar/ }));
    expect(await screen.findByText(/¿Aprobar un fragmento por revisar\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, aprobar' }));
    await waitFor(async () => {
      const fragments = await service.listFragments(doc.id);
      expect(fragments.filter(f => f.state === 'approved')).toHaveLength(1);
    });
  });

  it('rejects approving a blocked fragment in the service', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    const blocked = (await service.listFragments(doc.id, { state: 'blocked' }))[0]!;
    await expect(service.approveFragment(blocked.id)).rejects.toThrow(/bloqueado/);
    expect(
      (await service.approveFragments({ documentId: doc.id, onlyVerified: true })).approved
    ).toBe(1);
  });

  it('walks the steps by itself: approve, publish, then search', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    for (const fragment of await service.listFragments(doc.id)) {
      if (fragment.state !== 'verified') await service.deleteFragment(fragment.id);
    }
    render(<KnowledgePanel />);
    const nav = await stepper();

    // One verified fragment waits for approval: the row offers exactly that.
    fireEvent.click(await screen.findByRole('button', { name: 'Aprobar 1 verificado' }));
    // Nothing was opened by hand, so the view follows the document once it is approved.
    expect(await screen.findByText(/Publicar «Manual»/)).toBeTruthy();
    expect(screen.getByText('Paso 3 · Publicar')).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Publicar' }).getAttribute('aria-current')).toBe('step');

    // The step, the document row and the step's own button share the name; the last one is in the content.
    fireEvent.click(screen.getAllByRole('button', { name: 'Publicar' }).at(-1)!);
    await screen.findByText(/¿Publicar los fragmentos aprobados\?/);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publicar' })
    );
    await waitFor(async () =>
      expect((await service.listFragments(doc.id, { state: 'published' })).length).toBe(1)
    );

    // Published and nothing else pending: the view moves to Probar.
    await waitFor(() =>
      expect(nav.getByRole('button', { name: 'Probar' }).getAttribute('aria-current')).toBe('step')
    );
    fireEvent.change(screen.getByLabelText('Pregunta'), { target: { value: 'plazo 48 horas' } });
    fireEvent.click(screen.getByRole('button', { name: /Buscar/ }));
    expect(await screen.findByText(/· puntaje 0/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Pregunta'), { target: { value: 'pizza napolitana' } });
    fireEvent.click(screen.getByRole('button', { name: /Buscar/ }));
    expect(await screen.findByText(/Sin resultados/)).toBeTruthy();
  });

  it('opens a document from its row in the step it is in', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    const first = (await service.listFragments(doc.id))[0]!;
    await service.approveFragment(first.id);
    render(<KnowledgePanel />);
    // Review and blocked fragments remain, so the document is still in Revisar...
    expect(await screen.findByText('Paso 2 · Revisar')).toBeTruthy();
    // ...but Publicar can be opened by hand because something is approved.
    const nav = await stepper();
    await openDocument('Manual');
    fireEvent.click(await nav.findByRole('button', { name: 'Publicar' }));
    expect(await screen.findByText(/Publicar «Manual»/)).toBeTruthy();
    expect(screen.getByText('Aprobados, listos para publicar:')).toBeTruthy();
  });

  it('marks an edited fragment with words outside the original as to review', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    const first = (await service.listFragments(doc.id))[0]!;
    const edited = await service.editFragment(first.id, 'El plazo es de 99 semanas.');
    expect(edited.edited).toBe(true);
    expect(edited.state).toBe('review');
  });

  it('keeps settings and the store inside one Configuración section, closed by default', async () => {
    await service.createCollection({ name: 'Políticas' });
    render(<KnowledgePanel />);
    await screen.findByRole('button', { name: 'Configuración' });
    expect(screen.queryByLabelText('Modelo de búsqueda (embeddings)')).toBeNull();
    await openConfiguration();
    expect(await screen.findByLabelText('Modelo de búsqueda (embeddings)')).toHaveProperty(
      'readOnly',
      true
    );
    fireEvent.change(screen.getByLabelText('Fragmentos por respuesta'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar ajustes' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Ajustes guardados.'));
    expect((await service.fetchOverview()).settings.topK).toBe(8);
  });

  it('tests the store connection from Configuración', async () => {
    await service.createCollection({ name: 'Políticas' });
    render(<KnowledgePanel />);
    await openConfiguration();
    fireEvent.click(await screen.findByRole('button', { name: 'Probar conexión' }));
    expect(await screen.findByText('La conexión funciona.')).toBeTruthy();
  });

  it('hides Configuración until there is a collection', async () => {
    render(<KnowledgePanel />);
    await screen.findByLabelText('Nombre de la nueva colección');
    expect(screen.queryByRole('button', { name: 'Configuración' })).toBeNull();
  });

  it('keeps the question test in the last step only', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    for (const fragment of await service.listFragments(doc.id)) {
      if (fragment.state !== 'verified') await service.deleteFragment(fragment.id);
    }
    await service.approveFragments({ documentId: doc.id, onlyVerified: true });
    await service.publishDocument(doc.id);
    render(<KnowledgePanel />);
    await screen.findByText('Manual');
    expect(screen.queryByRole('button', { name: 'Probar una pregunta' })).toBeNull();
    const steps = await screen.findByRole('navigation', { name: 'Pasos del conocimiento' });
    fireEvent.click(within(steps).getByRole('button', { name: /Probar$/ }));
    expect(await screen.findByLabelText('Pregunta')).toBeTruthy();
  });

  it('opens the review of a published document from its list row', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    for (const fragment of await service.listFragments(doc.id)) {
      if (fragment.state !== 'verified') await service.deleteFragment(fragment.id);
    }
    await service.approveFragments({ documentId: doc.id, onlyVerified: true });
    await service.publishDocument(doc.id);
    render(<KnowledgePanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar Manual' }));
    expect(await screen.findByRole('heading', { name: 'Índice del documento' })).toBeTruthy();
    const steps = screen.getByRole('navigation', { name: 'Pasos del conocimiento' });
    expect(
      within(steps)
        .getByRole('button', { name: /Revisar$/ })
        .getAttribute('aria-current')
    ).toBe('step');
  });
});

describe('help tooltips', () => {
  const focusHelp = async (name: string) => {
    fireEvent.focus(await screen.findByRole('button', { name }));
  };

  it('shows tags and mode only once there is a collection', async () => {
    render(<KnowledgePanel />);
    expect(await screen.findByLabelText('Nombre de la nueva colección')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ayuda: modo' })).toBeNull();
    expect(screen.queryByText('Subir archivos')).toBeNull();
  });

  it('explains the mode and the collection in the Subir step', async () => {
    await service.createCollection({ name: 'Políticas' });
    render(<KnowledgePanel />);
    await focusHelp('Ayuda: modo');
    expect((await screen.findAllByText(HELP.mode)).length).toBeGreaterThan(0);
  });

  it('explains why a fragment is blocked', async () => {
    const doc = await seedDocument(TEXT);
    await service.processSections(doc.id, 'all');
    render(<KnowledgePanel />);
    await openDocument('Manual');
    fireEvent.click(await screen.findByRole('button', { name: /Envíos/ }));
    await focusHelp('Ayuda: estado bloqueado');
    expect((await screen.findAllByText(STATE_HELP.blocked)).length).toBeGreaterThan(0);
  });

  it('explains the settings under Configuración', async () => {
    await service.createCollection({ name: 'Políticas' });
    render(<KnowledgePanel />);
    await openConfiguration();
    await focusHelp('Ayuda: puntaje mínimo');
    expect((await screen.findAllByText(HELP.minScore)).length).toBeGreaterThan(0);
  });
});

describe('provider gating', () => {
  it('turns the tab on only for s3vectors or pgvector', () => {
    vi.stubEnv('VITE_RAG_PROVIDER', 'none');
    expect(service.ragProvider()).toBeNull();
    vi.stubEnv('VITE_RAG_PROVIDER', 'pgvector');
    expect(service.ragProvider()).toBe('pgvector');
    vi.stubEnv('VITE_RAG_PROVIDER', 's3vectors');
    expect(service.ragProvider()).toBe('s3vectors');
    vi.unstubAllEnvs();
  });
});
