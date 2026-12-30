import { wakeSubscriptionRecovery } from '@/lib/wakeSubscriptions';
import { nativePlanSyncV3 } from '@/lib/nativePlanSyncV3';
import { observeDelegatedPlanLists } from '@/lib/nativePlanRefreshV3';
import { useNetwork } from '@/context/NetworkContext';
import { nativeSyncV2 } from '@/lib/nativeSyncV2';
import { subscribeTableGroup } from '@/lib/androidTableGroup';
import { wakeSubscription } from '@/lib/androidWakeReceipt';
import { useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { queryKeys } from '@/lib/queryKeys';
import { planBackgroundRefresh } from '@/lib/planReadPriority';
import { useAuth } from '@/context/AuthContext';

const REALTIME_STARTUP_DELAY_MS = 1500;

// Tables that have organization_id and should be filtered per-org
const ORG_TABLES = [
  'reserves', 'tasks', 'chantiers', 'site_plans', 'visites',
  'lots', 'oprs', 'companies', 'photos', 'documents',
] as const;

// Tables without organization_id (global or user-scoped)
const GLOBAL_TABLES = ['profiles'] as const;

export function useRealtimeSync() {
  const queryClient = useQueryClient();
  const { user, isLoading, isSessionValidationPending } = useAuth();
  const { isOnline, queueLoaded, syncAuthBlocked, backendReachable } = useNetwork();
  const delegated = user?.role !== 'magasinier' && nativePlanSyncV3(user);
  const ready = !!user && !isLoading && !isSessionValidationPending && isOnline &&
    queueLoaded && !syncAuthBlocked && backendReachable !== false;
  const canRefresh = useRef(ready);
  canRefresh.current = ready;
  const planRefresh = useRef<ReturnType<typeof observeDelegatedPlanLists> | null>(null);
  // Wake receipts belong to the exact authenticated profile. Rebind
  // subscriptions when a provisional profile is replaced at startup.
  const subscriptionOwner = nativeSyncV2 ? user : undefined;
  const wakeOwner = useRef(user);
  wakeOwner.current = user;
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [profileSeq, setProfileSeq] = useState(0);

  // Keep the D1 cadence independent of unrelated SQL reconnects. A replaced
  // profile or an inactive app retires all pending speculative list reads.
  useEffect(() => {
    if (!isSupabaseConfigured || !delegated || !user) return;
    const loop = observeDelegatedPlanLists(queryClient, () => wakeOwner.current === user &&
      canRefresh.current && AppState.currentState === 'active' && nativePlanSyncV3(user));
    planRefresh.current = loop;
    loop.update(AppState.currentState === 'active' && canRefresh.current);
    const sub = AppState.addEventListener('change', state => {
      loop.update(state === 'active' && canRefresh.current);
    });
    return () => { loop.close(); planRefresh.current = null; sub.remove(); };
  }, [delegated, queryClient, user]);
  useEffect(() => {
    planRefresh.current?.update(ready && AppState.currentState === 'active');
  }, [ready]);

  useEffect(() => {
    if (!isSupabaseConfigured || Platform.OS === 'web') return;
    const recovery = wakeSubscriptionRecovery(() => setReconnectSeq(seq => seq + 1),
      delegated ? ['rq-site-tables-v1-'] : ['rq-reserves-v2-', 'rq-site-tables-v1-']);
    const profileRecovery = wakeSubscriptionRecovery(() => setProfileSeq(seq => seq + 1),
      ['rq-profiles-v2-']);
    let backgroundAt = 0;
    let lastReconnectAt = 0;
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        const sleptMs = backgroundAt > 0 ? Date.now() - backgroundAt : 0;
        if (sleptMs > 5000 && Date.now() - lastReconnectAt > 2000) {
          lastReconnectAt = Date.now();
          const owner = nativeSyncV2 && sleptMs <= 30_000 ? wakeOwner.current : undefined;
          recovery.resume(owner);
          profileRecovery.resume(owner);
        }
      } else if (state === 'background' || state === 'inactive') {
        recovery.cancel();
        profileRecovery.cancel();
        backgroundAt = Date.now();
      }
    });
    return () => { recovery.cancel(); profileRecovery.cancel(); sub.remove(); };
  }, [delegated]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    if (!user?.id) return;

    let cleanupFn: (() => void) | null = null;

    const timer = setTimeout(() => {
      const uid = user?.id ?? 'anon';
      const orgId = user?.organizationId ?? null;
      const isSuperAdmin = user?.role === 'super_admin';

      // Helper: build a postgres_changes filter object, adding org filter for non-super_admin
      const orgFilter = (table: string) =>
        !isSuperAdmin && orgId
          ? { event: '*' as const, schema: 'public', table, filter: `organization_id=eq.${orgId}` }
          : { event: '*' as const, schema: 'public', table };

      const channels: ReturnType<typeof supabase.channel>[] = [];

      if (user?.role === 'magasinier') {
        const warehouseTables = [
          { table: 'chantiers', queryKey: queryKeys.chantiers() },
          { table: 'companies', queryKey: queryKeys.companies() },
          { table: 'inventory_products', queryKey: ['inventory', 'products'] as const },
          { table: 'inventory_movements', queryKey: ['inventory', 'movements'] as const },
        ];
        for (const item of warehouseTables) {
          const channel = supabase
            .channel(`rq-warehouse-${item.table}-v1-${uid}`)
            .on('postgres_changes', orgFilter(item.table), () => {
              queryClient.invalidateQueries({ queryKey: item.queryKey });
              if (item.table === 'inventory_movements') {
                queryClient.invalidateQueries({ queryKey: ['inventory', 'products'] });
              }
            })
            .subscribe();
          channels.push(channel);
        }
        cleanupFn = () => channels.forEach(channel => supabase.removeChannel(channel));
        return;
      }

      // Org-scoped table subscriptions
      let listening = true;
      const watched = {
        reserves: wakeSubscription(user, queryKeys.reserves()),
        chantiers: wakeSubscription(user, queryKeys.chantiers()),
        sitePlans: wakeSubscription(user, queryKeys.sitePlans()),
        photos: wakeSubscription(user, queryKeys.photos()),
        visites: wakeSubscription(user, queryKeys.visites()),
        lots: wakeSubscription(user, queryKeys.lots()),
        oprs: wakeSubscription(user, queryKeys.oprs()),
      };
      const reconcileReserves = planBackgroundRefresh(() => {
        void queryClient.refetchQueries({ queryKey: queryKeys.reserves(), type: 'active' });
      });
      if (!delegated) {
        const reserveSub = supabase
          .channel(`rq-reserves-v2-${uid}`)
          .on('postgres_changes', orgFilter('reserves'), () => {
            if (!listening) return;
            // An actual change already triggers a complete, immediate refresh.
            reconcileReserves.cancel();
            queryClient.invalidateQueries({ queryKey: queryKeys.reserves() });
          })
          .subscribe(status => {
            watched.reserves.status(status);
            if (!listening || status !== 'SUBSCRIBED') return;
            // Realtime does not replay changes missed while its database
            // connection was down. Reconcile the full server snapshot whenever
            // the channel (re)subscribes so delayed offline inserts cannot remain
            // hidden behind an older local cache.
            reconcileReserves.request();
          });
        channels.push(reserveSub);
      }

      // Keep reserves independent, including their immediate reconnect
      // reconciliation. Profiles do not use the project filter and stay
      // on their existing dedicated topic.
      const bindings = [
        { topic: `rq-tasks-v2-${uid}`, table: 'tasks', refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.tasks() });
        } },
        { topic: `rq-chantiers-v2-${uid}`, table: 'chantiers', status: watched.chantiers.status, refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.chantiers() });
        } },
        { topic: `rq-site-plans-v2-${uid}`, table: 'site_plans', status: watched.sitePlans.status, refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.sitePlans() });
        } },
        { topic: `rq-visites-v2-${uid}`, table: 'visites', status: watched.visites.status, refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.visites() });
        } },
        { topic: `rq-lots-v2-${uid}`, table: 'lots', status: watched.lots.status, refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.lots() });
        } },
        { topic: `rq-oprs-v2-${uid}`, table: 'oprs', status: watched.oprs.status, refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.oprs() });
        } },
        { topic: `rq-companies-v2-${uid}`, table: 'companies', refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.companies() });
        } },
        { topic: `rq-photos-v2-${uid}`, table: 'photos', status: watched.photos.status, refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.photos() });
        } },
        { topic: `rq-documents-v2-${uid}`, table: 'documents', refresh: () => {
          queryClient.invalidateQueries({ queryKey: queryKeys.documents() });
        } },
        { topic: `rq-inventory-products-v1-${uid}`, table: 'inventory_products', refresh: () => {
          queryClient.invalidateQueries({ queryKey: ['inventory', 'products'] });
        } },
        { topic: `rq-inventory-movements-v1-${uid}`, table: 'inventory_movements', refresh: () => {
          queryClient.invalidateQueries({ queryKey: ['inventory', 'movements'] });
          queryClient.invalidateQueries({ queryKey: ['inventory', 'products'] });
        } },
      ];
      type Live = ReturnType<typeof supabase.channel>;
      const stopTables = subscribeTableGroup<Live>({
        open: topic => supabase.channel(topic),
        join: (channel, status) => { channel.subscribe(status); },
        close: channel => { void supabase.removeChannel(channel); },
      }, (Platform.OS === 'android' || nativeSyncV2) ? `rq-site-tables-v1-${uid}` : undefined,
      bindings.filter(binding => !delegated || binding.table !== 'site_plans').map(binding => ({
        topic: binding.topic,
        attach: (channel, current) => {
          channel.on('postgres_changes', orgFilter(binding.table), () => {
            if (listening && current()) binding.refresh();
          });
        },
        status: binding.status,
        recover: binding.refresh,
      })));

      cleanupFn = () => {
        listening = false;
        stopTables();
        Object.values(watched).forEach(item => item.close());
        reconcileReserves.cancel();
        channels.forEach(ch => supabase.removeChannel(ch));
      };
    }, REALTIME_STARTUP_DELAY_MS);

    return () => {
      clearTimeout(timer);
      cleanupFn?.();
    };
  }, [queryClient, user?.id, user?.organizationId, user?.role, reconnectSeq, subscriptionOwner, delegated]);

  // The profile stream has its own lifecycle. A failed profile join must
  // not restart a confirmed site subscription or trigger a reserve scan.
  useEffect(() => {
    if (!isSupabaseConfigured || !user?.id || user.role === 'magasinier') return;
    const uid = user.id;
    let profile: ReturnType<typeof supabase.channel> | undefined;
    let live = true;
    const timer = setTimeout(() => {
      if (!live) return;
      profile = supabase
        .channel(`rq-profiles-v2-${uid}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => {
          if (live) queryClient.invalidateQueries({ queryKey: queryKeys.profiles() });
        })
        .subscribe();
    }, REALTIME_STARTUP_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      if (profile) void supabase.removeChannel(profile);
    };
  }, [queryClient, user?.id, user?.organizationId, user?.role, profileSeq, subscriptionOwner]);
}
