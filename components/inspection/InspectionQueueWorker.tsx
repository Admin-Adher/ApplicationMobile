import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { useNetwork } from '@/context/NetworkContext';
import { useAuth } from '@/context/AuthContext';
import { useSupportSession } from '@/context/SupportSessionContext';
import { ownerKey } from '@/lib/videoInspection';
import { flushRecordings, setInspectionSession } from '@/lib/videoInspectionQueue';

export function useInspectionOwner() {
  const { isAuthenticated, user, permissions } = useAuth();
  const { ready, session } = useSupportSession();
  return Platform.OS !== 'web' && ready && !session && isAuthenticated && permissions.canCreate
    ? ownerKey(user?.id, user?.organizationId) : '';
}

export default function InspectionQueueWorker() {
  const { isOnline } = useNetwork();
  const owner = useInspectionOwner();
  useEffect(() => {
    setInspectionSession(owner, isOnline);
    if (!owner) return;
    const run = () => { if (isOnline && AppState.currentState === 'active') void flushRecordings(owner); };
    run();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') run(); });
    const interval = setInterval(run, 45_000);
    return () => {
      sub.remove();
      clearInterval(interval);
      setInspectionSession('', false);
    };
  }, [owner, isOnline]);
  return null;
}
