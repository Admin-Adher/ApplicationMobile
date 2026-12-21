import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { useNetwork } from '@/context/NetworkContext';
import { validId, type InspectionSummary, type LocalRecording } from '@/lib/videoInspection';
import {
  flushRecordings, inspectionApi, InspectionError, inspectionOrigin, recordings, watchRecordings, watchTransfers,
} from '@/lib/videoInspectionQueue';

type Access = { enabled: boolean; aiAvailable: boolean };
type Catalog = Access & { inspections: InspectionSummary[] };

export function useInspections(owner: string, planId: string, visible: boolean) {
  const { isOnline } = useNetwork();
  const [access, setAccess] = useState<Access>({ enabled: false, aiAvailable: false });
  const [remote, setRemote] = useState<InspectionSummary[]>([]);
  const [local, setLocal] = useState<LocalRecording[]>([]);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [, renderProgress] = useState(0);
  const refreshLock = useRef(false);
  const stamp = useRef(0);
  const seq = useRef(0);
  const key = 'inspection-enabled-v1/' + owner + '/' + planId;

  const readLocal = useCallback(async () => {
    const n = ++seq.current;
    try {
      const rows = await recordings(owner);
      if (n === seq.current) setLocal(rows.filter(r => r.start.planId === planId));
    } catch { if (n === seq.current) setFailed(true); }
  }, [owner, planId]);

  const reload = useCallback(async () => {
    if (!inspectionOrigin()) return;
    const n = ++stamp.current;
    let enabled = false;
    try {
      const cached = JSON.parse((await AsyncStorage.getItem(key)) || 'null');
      enabled = cached?.enabled === true && cached.expires > Date.now();
      if (enabled && n === stamp.current) setAccess({ enabled: true, aiAvailable: cached.aiAvailable === true });
    } catch { /* Offline access requires a previous positive server check. */ }
    if (!isOnline || n !== stamp.current) return;
    try {
      const data = await inspectionApi<Catalog>(owner, { action: 'list', planId });
      if (n !== stamp.current) return;
      const allowed = data.enabled === true && Array.isArray(data.inspections);
      const next = { enabled: allowed, aiAvailable: allowed && data.aiAvailable === true };
      setAccess(next);
      setRemote(allowed ? data.inspections.filter(i => i.planId === planId && validId(i.id)) : []);
      setFailed(false);
      if (allowed) {
        await AsyncStorage.setItem(key, JSON.stringify({ ...next, expires: Date.now() + 7 * 86400_000 })).catch(() => {});
      } else {
        await AsyncStorage.removeItem(key).catch(() => {});
      }
    } catch (error) {
      if (n !== stamp.current) return;
      setFailed(true);
      if (!enabled || (error instanceof InspectionError && [401, 403, 404].includes(error.status))) {
        setAccess({ enabled: false, aiAvailable: false });
        setRemote([]);
        await AsyncStorage.removeItem(key).catch(() => {});
      }
    }
  }, [owner, planId, key, isOnline]);

  const refresh = async () => {
    if (refreshLock.current) return;
    refreshLock.current = true;
    setRefreshing(true);
    try {
      // Do not keep the refresh control blocked until every upload finishes.
      if (isOnline) void flushRecordings(owner);
      await Promise.all([readLocal(), reload()]);
    } finally {
      refreshLock.current = false;
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void reload();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void reload(); });
    return () => { stamp.current++; sub.remove(); };
  }, [reload]);
  useEffect(() => {
    if (!visible) return;
    void readLocal();
    const unsubscribe = watchRecordings(refreshRemote => {
      void readLocal();
      if (refreshRemote) void reload();
    });
    // The individual upload progress events do not need file or network reads.
    const unsubscribeProgress = watchTransfers(() => renderProgress(n => n + 1));
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void reload();
    }, 14000);
    return () => { seq.current++; unsubscribe(); unsubscribeProgress(); clearInterval(timer); };
  }, [readLocal, visible, reload]);
  return { ...access, remote, local, failed, refresh, refreshing, isOnline };
}
