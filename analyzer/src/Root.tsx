import { useCallback, useEffect, useState } from 'react';
import { GoogleOAuthProvider, googleLogout } from '@react-oauth/google';
import App from './App.tsx';
import SignIn from './components/SignIn.tsx';
import LoadingSpinner from './components/LoadingSpinner.tsx';
import { getSession, setUnauthorizedHandler, signInWithGoogle, signOut } from './utils/serverCache';
import type { Session } from './types';

// A client ID baked in at build time wins; otherwise use the one the server reports.
const BUILD_CLIENT_ID: string = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const LEGACY_FLAG = 'googleSignedIn';

function readLegacyFlag(): boolean {
  try {
    return Boolean(localStorage.getItem(LEGACY_FLAG) || localStorage.getItem('googleToken'));
  } catch {
    return false;
  }
}

/**
 * Decides whether to show the sign-in screen or the dashboard.
 *
 * - Server enforces sign-in (GOOGLE_CLIENT_ID set on the server): Google's ID
 *   token is verified by the server, which sets an httpOnly session cookie.
 * - Server doesn't enforce it but the bundle has a client ID: the old
 *   browser-only gate is kept so existing deployments look the same, with a
 *   console warning that the API itself is open.
 * - Neither (local dev): no sign-in.
 */
export default function Root() {
  const [session, setSession] = useState<Session | null>(null);
  const [bootError, setBootError] = useState('');
  const [signInError, setSignInError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [legacySignedIn, setLegacySignedIn] = useState(readLegacyFlag);

  const loadSession = useCallback(async () => {
    setBootError('');
    try {
      setSession(await getSession());
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Could not reach the server.');
    }
  }, []);

  useEffect(() => {
    loadSession();
    setUnauthorizedHandler(() => setSession((s) => (s ? { ...s, authenticated: false, user: null } : s)));
    return () => setUnauthorizedHandler(null);
  }, [loadSession]);

  const clientId = BUILD_CLIENT_ID || session?.googleClientId || '';
  const legacyMode = Boolean(session && !session.authRequired && clientId);
  useEffect(() => {
    if (legacyMode) {
      console.warn(
        'Sign-in is only enforced in the browser: the server has no GOOGLE_CLIENT_ID, so /api/cache is open. ' +
          'Set GOOGLE_CLIENT_ID and ALLOWED_EMAIL_DOMAINS on the server.'
      );
    }
  }, [legacyMode]);

  if (bootError) {
    return (
      <div className="min-h-screen bg-gray-900 text-gray-200 flex flex-col items-center justify-center gap-4 p-6">
        <p className="text-red-400 text-center">Couldn&apos;t reach the dashboard server: {bootError}</p>
        <button className="btn-primary" onClick={loadSession}>
          Try again
        </button>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <LoadingSpinner />
      </div>
    );
  }

  const needsSignIn = session.authRequired ? !session.authenticated : legacyMode && !legacySignedIn;

  const handleCredential = async (credential: string) => {
    if (!session.authRequired) {
      try {
        localStorage.setItem(LEGACY_FLAG, '1');
      } catch {
        /* storage unavailable - session-only sign-in */
      }
      setLegacySignedIn(true);
      return;
    }
    setSigningIn(true);
    setSignInError('');
    try {
      const user = await signInWithGoogle(credential);
      setSession({ ...session, authenticated: true, user });
    } catch (err) {
      setSignInError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (clientId) googleLogout(); // stop One Tap from immediately signing back in
    try {
      localStorage.removeItem(LEGACY_FLAG);
      localStorage.removeItem('googleToken');
    } catch {
      /* ignore */
    }
    setLegacySignedIn(false);
    if (session.authRequired) {
      await signOut().catch(() => undefined);
      setSession({ ...session, authenticated: false, user: null });
    }
  };

  const content = needsSignIn ? (
    <SignIn onCredential={handleCredential} error={signInError} busy={signingIn} />
  ) : (
    <App user={session.user} onSignOut={session.authRequired || legacyMode ? handleSignOut : undefined} />
  );

  return clientId ? <GoogleOAuthProvider clientId={clientId}>{content}</GoogleOAuthProvider> : content;
}
