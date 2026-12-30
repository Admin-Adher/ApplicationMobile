import { useCallback, useRef } from 'react';
import { nativePlanWriteScopeV3 } from './nativePlanCommandsV3';

// A file picker, confirmation dialog or delayed handler may still belong to
// the previous organization. Check both ends of that transition before SQL.
export function useNativePlanWriteScopeV3(actor: Parameters<typeof nativePlanWriteScopeV3>[0]) {
  const scoped = nativePlanWriteScopeV3(actor);
  const live = useRef(scoped);
  live.current = scoped;
  return useCallback(() => scoped || live.current, [scoped]);
}
