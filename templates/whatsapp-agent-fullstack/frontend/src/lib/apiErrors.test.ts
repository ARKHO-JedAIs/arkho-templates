import { describe, expect, it, vi } from 'vitest';
import { fetchOrFail, friendlyError, NETWORK_ERROR } from './apiErrors';

describe('friendlyError', () => {
  it('never shows the technical message of the backend', () => {
    const body = { error: { code: 'INTERNAL_ERROR', message: 'Failed to list the conversations' } };
    const text = friendlyError(500, body, 'No se pudieron cargar las conversaciones');
    expect(text).toBe(
      'No se pudieron cargar las conversaciones: ocurrió un error interno. Intenta nuevamente en unos minutos.'
    );
    expect(text).not.toContain('Failed');
  });

  it('explains the codes the user can act on', () => {
    expect(friendlyError(409, { error: { code: 'USER_EXISTS' } }, 'x')).toBe(
      'Ya existe un usuario con ese correo.'
    );
    expect(friendlyError(502, { error: { code: 'SOCIAL_MESSAGING_ERROR' } }, 'x')).toBe(
      'No pudimos conectarnos con WhatsApp. Intenta nuevamente en unos minutos.'
    );
  });

  it('explains the button press codes', () => {
    expect(friendlyError(409, { error: { code: 'NOT_INTERACTIVE' } }, 'x')).toBe(
      'Ese mensaje no tiene botones que se puedan pulsar.'
    );
    expect(friendlyError(409, { error: { code: 'UNKNOWN_OPTION' } }, 'x')).toContain(
      'Esa opción ya no existe'
    );
    expect(friendlyError(409, { error: { code: 'WINDOW_CLOSED' } }, 'x')).toContain('plantilla');
    expect(friendlyError(404, { error: { code: 'NOT_FOUND' } }, 'x')).toContain(
      'No encontramos lo que buscas'
    );
  });

  it('falls back to the HTTP status', () => {
    expect(friendlyError(403, null, 'x')).toBe(
      'No tienes permisos para realizar esta acción. Contacta a tu administrador.'
    );
    expect(
      friendlyError(
        422,
        { error: { code: 'VALIDATION_ERROR', message: 'phone must be digits only' } },
        'x'
      )
    ).toBe('Revisa los datos ingresados e intenta nuevamente.');
  });
});

describe('fetchOrFail', () => {
  it('turns a network failure into a message for the user', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(fetchOrFail('https://api')).rejects.toThrow(NETWORK_ERROR);
    vi.unstubAllGlobals();
  });
});

describe('NOT_CONFIGURED', () => {
  it('explains that WhatsApp is not connected yet', () => {
    expect(friendlyError(409, { error: { code: 'NOT_CONFIGURED' } }, 'x')).toContain(
      'no está conectado'
    );
  });
});
