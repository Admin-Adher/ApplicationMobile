'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabaseBrowser } from '@/lib/supabase-browser';
import type { AuthenticatedWorkspaceState } from '@/lib/authenticated-workspace-state';
import { restoreWorkspaceSession } from '@/lib/workspace-session-restore';

type UseAuthenticatedWorkspaceSessionOptions = {
  onAuthenticatedUserChange: (userId: string | null) => void;
};

/**
 * Owns the only arbitration point between Supabase's initial session lookup
 * and subsequent auth events. The page never has to infer "anonymous" from a
 * temporary null session, so the login form cannot flash during restoration.
 */
export function useAuthenticatedWorkspaceSession({
  onAuthenticatedUserChange,
}: UseAuthenticatedWorkspaceSessionOptions) {
  const [state, setState] = useState<AuthenticatedWorkspaceState>({ status: 'checking' });
  const retryRef = useRef<(() => void) | null>(null);
  const retry = useCallback(() => { retryRef.current?.(); }, []);
  const intendedSignOutRef = useRef(false);
  const scopeChangeRef = useRef(onAuthenticatedUserChange);

  useEffect(() => {
    scopeChangeRef.current = onAuthenticatedUserChange;
  }, [onAuthenticatedUserChange]);

  useEffect(() => {
    const restoration = restoreWorkspaceSession(() => supabaseBrowser.auth.getSession(), next => {
      if (next.status !== 'checking') {
        scopeChangeRef.current(next.status === 'authenticated' ? next.user.id : null);
      }
      setState(next);
    });
    retryRef.current = restoration.retry;
    const { data: subscription } = supabaseBrowser.auth.onAuthStateChange((event, session) => {
      restoration.event(event, session, intendedSignOutRef.current);
      if (event === 'SIGNED_OUT') intendedSignOutRef.current = false;
    });
    const resume = () => {
      if (!document.hidden && navigator.onLine) restoration.retry();
    };
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      restoration.close();
      retryRef.current = null;
      subscription.subscription.unsubscribe();
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);

  const signOut = useCallback(async () => {
    intendedSignOutRef.current = true;
    const { error } = await supabaseBrowser.auth.signOut();
    if (error) intendedSignOutRef.current = false;
    return error;
  }, []);

  return { state, signOut, retry };
}
