import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { useNetwork } from '@/context/NetworkContext';
import { validId, type InspectionSummary, type LocalRecording } from '@/lib/videoInspection';
import { createInspectionReload, inspectionRows } from '@/lib/inspectionReload';
import {
  flushRecordings, inspectionApi, InspectionError, inspectionOrigin, recordings, watchRecordings, watchTransfers,
} from '@/lib/videoInspectionQueue';

type Access = { enabled: boolean; aiAvailable: boolean };
type Catalog = Access & { inspections: InspectionSummary[] };
type CatalogIssue = 'session' | 'permission' | 'network' | 'timeout' | 'server' | 'upgrade' | 'rate';
type View = Access & { key: string; expires: number; remote: InspectionSummary[]; issue?: CatalogIssue };

function issueFor(error: unknown): CatalogIssue {
  if (!(error instanceof InspectionError)) return 'network';
  if (error.status === 401) return 'session';
  if (error.status === 403 || error.status === 404) return 'permission';
  if (error.status === 426) return 'upgrade';
  if (error.status === 429) return 'rate';
  if (error.data.code === 'TIMEOUT') return 'timeout';
  return error.status ? 'server' : 'network';
}

export function useInspections(owner: string, planId: string, visible: boolean) {
  const { isOnline } = useNetwork();
  const key = 'inspection-enabled-v1/' + owner + '/' + planId;
  const [view, setView] = useState<View>();
  const [saved, setSaved] = useState<LocalRecording[]>([]);
  const [localError, setLocalError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const [, renderProgress] = useState(0);
  const refreshLock = useRef(false);

  const localReader = useMemo(() => createInspectionReload(async current => {
    try {
      const rows = await recordings(owner);
      if (!current()) return;
      setSaved(rows.filter(r => r.owner === owner && r.start.planId === planId));
      setLocalError(undefined);
    } catch {
      // Preserve the last successful read when storage isn't available yet.
      if (current()) setLocalError(key);
    }
  }), [key, owner, planId]);

  const catalog = useMemo(() => {
    let retryAt = 0;
    return createInspectionReload(async current => {
      if (!isOnline || !owner || !planId || Date.now() < retryAt) return;
      try {
        if (!inspectionOrigin()) throw new InspectionError(503, {});
        const data = await inspectionApi<Catalog>(owner, { action: 'list', planId });
        if (!current()) return;
        if (!Array.isArray(data.inspections) || typeof data.enabled !== 'boolean') throw new InspectionError(503, {});
        const access = { enabled: data.enabled, aiAvailable: data.enabled && data.aiAvailable === true };
        const expires = data.enabled ? Date.now() + 7 * 86400_000 : 0;
        const remote = data.enabled ? data.inspections.filter(i => i?.planId === planId && validId(i.id)) : [];
        setView({ ...access, key, expires, remote, issue: data.enabled ? undefined : 'permission' });
        if (data.enabled) {
          void AsyncStorage.setItem(key, JSON.stringify({ ...access, expires })).catch(() => {});
        } else {
          void AsyncStorage.removeItem(key).catch(() => {});
        }
      } catch (error) {
        if (!current()) return;
        const issue = issueFor(error);
        const denied = issue === 'session' || issue === 'permission';
        if (issue === 'rate') retryAt = Date.now() + 60_000;
        setView(previous => {
          if (!denied && previous?.key === key) return { ...previous, issue };
          return { key, enabled: false, aiAvailable: false, remote: [], expires: 0, issue };
        });
        if (denied) void AsyncStorage.removeItem(key).catch(() => {});
      }
    });
  }, [owner, planId, key, isOnline]);

  useEffect(() => {
    let live = true;
    // Storage must not delay the network check or override a newer server decision.
    void AsyncStorage.getItem(key).then(raw => {
      if (!live || !raw) return;
      const cached = JSON.parse(raw);
      if (cached?.enabled !== true || !Number.isFinite(cached.expires) || cached.expires <= Date.now()) return;
      setView(previous => {
        if (previous?.key === key && (previous.enabled || previous.issue === 'session' || previous.issue === 'permission')) {
          return previous;
        }
        return {
          key, enabled: true, aiAvailable: cached.aiAvailable === true, expires: cached.expires,
          remote: [], issue: previous?.key === key ? previous.issue : undefined,
        };
      });
    }).catch(() => {});
    return () => { live = false; };
  }, [key]);

  useEffect(() => {
    void catalog.run();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void catalog.run(); });
    return () => { catalog.cancel(); sub.remove(); };
  }, [catalog]);

  useEffect(() => {
    if (!visible) return;
    void localReader.run();
    void catalog.run();
    const unsubscribe = watchRecordings(refreshRemote => {
      void localReader.run(true);
      if (refreshRemote) void catalog.run(true);
    });
    const unsubscribeProgress = watchTransfers(() => renderProgress(n => n + 1));
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void catalog.run();
    }, 14000);
    return () => { localReader.cancel(); unsubscribe(); unsubscribeProgress(); clearInterval(timer); };
  }, [localReader, visible, catalog]);

  const refresh = useCallback(async () => {
    if (refreshLock.current) return;
    refreshLock.current = true;
    setRefreshing(true);
    try {
      if (isOnline) void flushRecordings(owner);
      await Promise.all([localReader.run(), catalog.run()]);
    } finally {
      refreshLock.current = false;
      setRefreshing(false);
    }
  }, [isOnline, owner, localReader, catalog]);

  const retry = useCallback((id: string) => {
    if (!isOnline) return;
    void flushRecordings(owner, id);
    void catalog.run();
  }, [isOnline, owner, catalog]);

  const active = view?.key === key ? view : undefined;
  const enabled = !!active?.enabled && active.expires > Date.now();
  const rows = useMemo(() => inspectionRows(owner, planId, saved, enabled ? active?.remote ?? [] : []),
    [owner, planId, saved, enabled, active?.remote]);
  return {
    ...rows, enabled, aiAvailable: enabled && active?.aiAvailable === true,
    issue: active?.issue, localFailed: localError === key, refresh, refreshing, retry, isOnline,
  };
}
