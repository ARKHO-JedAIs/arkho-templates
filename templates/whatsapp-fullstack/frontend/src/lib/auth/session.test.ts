import { afterEach, describe, expect, it, vi } from 'vitest';

// Mocked so importing the seam never pulls aws-amplify into jsdom.
vi.mock('./cognitoProvider', () => ({
  cognitoProvider: {},
  configureCognito: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function loadSession() {
  vi.resetModules();
  return import('./session');
}

describe('mock auth provider', () => {
  it('is honoured in development and test builds', async () => {
    vi.stubEnv('VITE_AUTH_PROVIDER', 'mock');
    vi.stubEnv('PROD', false);
    const session = await loadSession();
    expect(session.isMockAuth).toBe(true);
    expect(session.initializeAuth()).toEqual({ ok: true });
  });

  it('is refused in a production build, with a readable reason', async () => {
    vi.stubEnv('VITE_AUTH_PROVIDER', 'mock');
    vi.stubEnv('PROD', true);
    const session = await loadSession();
    expect(session.isMockAuth).toBe(false);
    expect(session.initializeAuth()).toEqual({
      ok: false,
      missing: [],
      reason: session.MOCK_IN_PRODUCTION_MESSAGE,
    });
  });
});
