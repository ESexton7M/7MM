/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Google OAuth client ID (public). Optional: the server can provide it at runtime. */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  /** Override the API origin (defaults to same origin). */
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
