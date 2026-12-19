/// <reference types="vite/client" />

/**
 * Every environment variable this app reads.
 *
 * Declaring them all matters more than it looks: `vite/client` ships an index
 * signature, so a variable missing from here silently resolves to `any` and a
 * typo in its name goes unnoticed. Keep this in sync with `.env.example`.
 *
 * All optional, because a `.env` can legitimately leave any of them blank -
 * missing required configuration is reported at startup by `initializeAuth()`,
 * not by the type system.
 */
interface ImportMetaEnv {
  // Authentication
  readonly VITE_AUTH_PROVIDER?: string;
  readonly VITE_MOCK_AUTH_GROUPS?: string;
  readonly VITE_MOCK_AUTH_OTP?: string;
  readonly VITE_COGNITO_USER_POOL_ID?: string;
  readonly VITE_COGNITO_USER_POOL_CLIENT_ID?: string;
  readonly VITE_ADMIN_GROUP?: string;
  readonly VITE_AUTH_SSO_PROVIDERS?: string;
  readonly VITE_COGNITO_DOMAIN?: string;
  readonly VITE_AUTH_REDIRECT_SIGN_IN?: string;
  readonly VITE_AUTH_REDIRECT_SIGN_OUT?: string;

  // Backend API
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_USERS_API_PATH?: string;

  // Chat realtime (AWS AppSync)
  readonly VITE_APPSYNC_URL?: string;
  /** `polly` shows the Voz screen; `none` (or unset) hides it. Same value as the backend's VOICE_PROVIDER. */
  readonly VITE_VOICE_PROVIDER?: string;
  /** `s3vectors` or `pgvector` shows the Conocimiento tab; `none` (or unset) hides it. Same value as the backend's RAG_PROVIDER. */
  readonly VITE_RAG_PROVIDER?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
