import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RegulatoryDoc } from '@/constants/types';
import { genId, formatDateFR } from '@/lib/utils';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { nativeSyncV2 } from '@/lib/nativeSyncV2';
import { wakeSubscriptionRecovery } from '@/lib/wakeSubscriptions';
import { useAuth } from '@/context/AuthContext';
import { useNetwork } from '@/context/NetworkContext';
import { mergeWithCache, pendingIdsForTable, isSupabaseSessionValid } from '@/lib/offlineCache';
import { uploadLocalPhotosInPayload } from '@/lib/storage';

const REG_DOCS_PREFIX = 'buildtrack_reglementaire_v2_';
const REALTIME_PREFIX = 'realtime-regulatory-docs-v2-';

interface ReglementaireContextValue {
  docs: RegulatoryDoc[];
  addDoc: (doc: Omit<RegulatoryDoc, 'id' | 'createdAt'>) => Promise<void>;
  updateDoc: (id: string, updates: Partial<RegulatoryDoc>) => Promise<void>;
  deleteDoc: (id: string) => Promise<void>;
}

const ReglementaireContext = createContext<ReglementaireContextValue | null>(null);

function toDoc(row: any): RegulatoryDoc {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    company: row.company ?? undefined,
    reference: row.reference ?? undefined,
    issueDate: row.issue_date ?? undefined,
    expiryDate: row.expiry_date ?? undefined,
    status: row.status,
    notes: row.notes ?? undefined,
    uri: row.uri ?? undefined,
    createdAt: row.created_at ?? row.createdAt ?? '',
    createdBy: row.created_by ?? row.createdBy ?? '',
  };
}

function fromDoc(doc: RegulatoryDoc): Record<string, any> {
  return {
    id: doc.id,
    type: doc.type,
    title: doc.title,
    company: doc.company ?? null,
    reference: doc.reference ?? null,
    issue_date: doc.issueDate ?? null,
    expiry_date: doc.expiryDate ?? null,
    status: doc.status,
    notes: doc.notes ?? null,
    uri: doc.uri ?? null,
    created_at: doc.createdAt,
    created_by: doc.createdBy,
  };
}

export function ReglementaireProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { isOnline, enqueueOperation, queue, queueLoaded } = useNetwork();
  const [docs, setDocs] = useState<RegulatoryDoc[]>([]);
  const regDocsKey = REG_DOCS_PREFIX + (user?.id ?? 'anon');
  const [foregroundReloadSeq, setForegroundReloadSeq] = useState(0);
  // Refresh rows on every eligible wake, even if this channel can stay joined.
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const subscriptionSeq = nativeSyncV2 ? reconnectSeq : foregroundReloadSeq;
  const subscriptionOwner = nativeSyncV2 ? user : undefined;
  const wakeOwner = useRef(subscriptionOwner);
  wakeOwner.current = subscriptionOwner;
  const recovery = React.useMemo(() =>
    wakeSubscriptionRecovery(() => setReconnectSeq(seq => seq + 1), [REALTIME_PREFIX]), []);

  const docsRef = useRef(docs);
  const orgIdRef = useRef<string | null>(user?.organizationId ?? null);
  const isOnlineRef = useRef(isOnline);
  const queueRef = useRef(queue);
  useEffect(() => { docsRef.current = docs; }, [docs]);
  useEffect(() => { orgIdRef.current = user?.organizationId ?? null; }, [user?.organizationId]);
  useEffect(() => { isOnlineRef.current = isOnline; }, [isOnline]);
  useEffect(() => { queueRef.current = queue; }, [queue]);

  useEffect(() => {
    async function load() {
      if (user?.role === 'magasinier') {
        setDocs([]);
        return;
      }
      // Always read cache first so offline-created docs survive.
      let cached: RegulatoryDoc[] | null = null;
      try {
        const raw = await AsyncStorage.getItem(regDocsKey);
        if (raw) cached = JSON.parse(raw);
      } catch {}

      if (isSupabaseConfigured && user && queueLoaded && await isSupabaseSessionValid()) {
        try {
          let q = (supabase as any)
            .from('regulatory_docs')
            .select('*')
            .order('created_at', { ascending: false });
          if (user.role !== 'super_admin' && user.organizationId) {
            q = q.eq('organization_id', user.organizationId);
          }
          const { data, error } = await q;
          if (!error && data) {
            const fresh = data.map(toDoc);
            const pendingIds = pendingIdsForTable(queueRef.current ?? [], 'regulatory_docs');
            const merged = mergeWithCache<RegulatoryDoc>(fresh, cached, pendingIds, { queueLoaded });
            setDocs(merged);
            AsyncStorage.setItem(regDocsKey, JSON.stringify(merged)).catch(() => {});
            return;
          }
        } catch {}
      }
      // Fallback to cache
      if (cached) setDocs(cached);
    }
    load();
  }, [user?.id, user?.role, queueLoaded, foregroundReloadSeq]);

  useEffect(() => {
    if (!isSupabaseConfigured || Platform.OS === 'web' || !user || user.role === 'magasinier') return;
    let backgroundAt = 0;
    let lastReloadAt = 0;
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        const sleptMs = backgroundAt > 0 ? Date.now() - backgroundAt : 0;
        if (sleptMs > 5000 && Date.now() - lastReloadAt > 2000) {
          lastReloadAt = Date.now();
          setForegroundReloadSeq(seq => seq + 1);
          if (nativeSyncV2) recovery.resume(sleptMs <= 30_000 ? wakeOwner.current : undefined);
        }
      } else if (state === 'background' || state === 'inactive') {
        recovery.cancel();
        backgroundAt = Date.now();
      }
    });
    return () => { recovery.cancel(); sub.remove(); };
  }, [user?.id, user?.role, recovery]);

  useEffect(() => {
    if (!isSupabaseConfigured || !user || user.role === 'magasinier') return;
    let listening = true;
    const sub = supabase
      .channel(REALTIME_PREFIX + user.id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'regulatory_docs' }, (payload: any) => {
        if (!listening) return;
        const doc = toDoc(payload.new);
        setDocs(prev => {
          if (prev.find(d => d.id === doc.id)) return prev;
          const updated = [doc, ...prev];
          AsyncStorage.setItem(regDocsKey, JSON.stringify(updated)).catch(() => {});
          return updated;
        });
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'regulatory_docs' }, (payload: any) => {
        if (!listening) return;
        const doc = toDoc(payload.new);
        setDocs(prev => {
          const updated = prev.map(d => d.id === doc.id ? doc : d);
          AsyncStorage.setItem(regDocsKey, JSON.stringify(updated)).catch(() => {});
          return updated;
        });
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'regulatory_docs' }, (payload: any) => {
        if (!listening) return;
        const id = payload.old.id;
        setDocs(prev => {
          const updated = prev.filter(d => d.id !== id);
          AsyncStorage.setItem(regDocsKey, JSON.stringify(updated)).catch(() => {});
          return updated;
        });
      })
      .subscribe();
    return () => {
      listening = false;
      recovery.cancel();
      supabase.removeChannel(sub);
    };
  }, [user?.id, user?.role, subscriptionOwner, subscriptionSeq, recovery]);

  async function persistLocal(data: RegulatoryDoc[]) {
    setDocs(data);
    try { await AsyncStorage.setItem(regDocsKey, JSON.stringify(data)); } catch {}
  }

  const addDoc = useCallback(async (doc: Omit<RegulatoryDoc, 'id' | 'createdAt'>) => {
    const newDoc: RegulatoryDoc = { ...doc, id: genId(), createdAt: formatDateFR(new Date()) };
    await persistLocal([newDoc, ...docsRef.current]);
    if (isSupabaseConfigured) {
      const payload = { ...fromDoc(newDoc), organization_id: orgIdRef.current };
      if (!isOnlineRef.current) {
        enqueueOperation({ table: 'regulatory_docs', op: 'insert', data: payload });
        return;
      }
      const prep = await uploadLocalPhotosInPayload('regulatory_docs', payload);
      if (!prep.allOk) {
        console.warn('Erreur upload doc reglementaire, mise en file:', prep.uploadErrors.join('; '));
        enqueueOperation({ table: 'regulatory_docs', op: 'insert', data: payload });
        return;
      }
      (supabase as any).from('regulatory_docs').insert(prep.data!).then(({ error }: { error: any }) => {
        if (error) {
          console.warn('Erreur sauvegarde doc réglementaire:', error.message);
          enqueueOperation({ table: 'regulatory_docs', op: 'insert', data: payload });
        }
      }).catch((e: any) => {
        console.warn('Erreur sauvegarde doc réglementaire:', e?.message ?? e);
        enqueueOperation({ table: 'regulatory_docs', op: 'insert', data: payload });
      });
    }
  }, [enqueueOperation, regDocsKey]);

  const updateDoc = useCallback(async (id: string, updates: Partial<RegulatoryDoc>) => {
    const updated = docsRef.current.map(d => d.id === id ? { ...d, ...updates } : d);
    await persistLocal(updated);
    if (isSupabaseConfigured) {
      const full = updated.find(d => d.id === id);
      if (full) {
        const payload = fromDoc(full);
        if (!isOnlineRef.current) {
          enqueueOperation({ table: 'regulatory_docs', op: 'update', filter: { column: 'id', value: id }, data: payload });
          return;
        }
        const prep = await uploadLocalPhotosInPayload('regulatory_docs', payload);
        if (!prep.allOk) {
          console.warn('Erreur upload doc reglementaire, mise en file:', prep.uploadErrors.join('; '));
          enqueueOperation({ table: 'regulatory_docs', op: 'update', filter: { column: 'id', value: id }, data: payload });
          return;
        }
        (supabase as any).from('regulatory_docs').update(prep.data!).eq('id', id).then(({ error }: { error: any }) => {
          if (error) {
            console.warn('Erreur mise à jour doc réglementaire:', error.message);
            enqueueOperation({ table: 'regulatory_docs', op: 'update', filter: { column: 'id', value: id }, data: payload });
          }
        }).catch((err: any) => {
          console.warn('Erreur réseau mise à jour doc réglementaire (données sauvegardées localement):', err?.message ?? err);
          enqueueOperation({ table: 'regulatory_docs', op: 'update', filter: { column: 'id', value: id }, data: payload });
        });
      }
    }
  }, [enqueueOperation, regDocsKey]);

  const deleteDoc = useCallback(async (id: string) => {
    await persistLocal(docsRef.current.filter(d => d.id !== id));
    if (isSupabaseConfigured) {
      if (!isOnlineRef.current) {
        enqueueOperation({ table: 'regulatory_docs', op: 'delete', filter: { column: 'id', value: id } });
        return;
      }
      (supabase as any).from('regulatory_docs').delete().eq('id', id).then(({ error }: { error: any }) => {
        if (error) {
          console.warn('Erreur suppression doc réglementaire:', error.message);
          enqueueOperation({ table: 'regulatory_docs', op: 'delete', filter: { column: 'id', value: id } });
        }
      }).catch((err: any) => {
        console.warn('Erreur réseau suppression doc réglementaire (supprimé localement):', err?.message ?? err);
        enqueueOperation({ table: 'regulatory_docs', op: 'delete', filter: { column: 'id', value: id } });
      });
    }
  }, [enqueueOperation, regDocsKey]);

  return (
    <ReglementaireContext.Provider value={{ docs, addDoc, updateDoc, deleteDoc }}>
      {children}
    </ReglementaireContext.Provider>
  );
}

export function useReglementaire() {
  const ctx = useContext(ReglementaireContext);
  if (!ctx) throw new Error('useReglementaire must be used inside ReglementaireProvider');
  return ctx;
}
