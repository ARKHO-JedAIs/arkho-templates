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
  });

  it('explains the chat codes', () => {
    expect(friendlyError(409, { error: { code: 'AGENT_DISABLED' } }, 'x')).toContain('desactivado');
    expect(friendlyError(429, { error: { code: 'RATE_LIMITED' } }, 'x')).toContain(
      'máximo de mensajes por hora'
    );
    expect(friendlyError(413, { error: { code: 'PAYLOAD_TOO_LARGE' } }, 'x')).toContain(
      'demasiado grande'
    );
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
