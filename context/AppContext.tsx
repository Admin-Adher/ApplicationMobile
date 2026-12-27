import { nativeSyncV2 } from '@/lib/nativeSyncV2';
import { planCommandPending } from '@/lib/nativePlanCommandsV3';
import type { EvidenceAction } from '@/lib/nativeReserveEvidenceV3';
import { useNativePlanWriteScopeV3 } from '@/lib/useNativePlanWriteScopeV3';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, AppStateStatus, InteractionManager, Platform } from 'react-native';
import { useIsFetching, useQueryClient, type QueryFilters } from '@tanstack/react-query';
import {
  Reserve, Company, Task, Document, Photo, Message, Channel, Profile, ChannelMemberIdentity,
  Comment, ReserveStatus, Chantier, SitePlan, Visite, Lot, Opr,
} from '@/constants/types';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { consumeIntentionalLogout } from '@/lib/authIntent';
import { useAuth, globalSeedingRef, registerInProgressRef, loginInProgressRef } from '@/context/AuthContext';
import { useNetwork } from '@/context/NetworkContext';
import { useNotificationPreferences } from '@/context/NotificationPreferencesContext';
import { initStorageBuckets } from '@/lib/storage';
import { clearPersistedRqCache } from '@/lib/queryPersister';
import { C } from '@/constants/colors';
import { genId, nowTimestampFR } from '@/lib/utils';
import { createResumeClock, isStartupBlockingQueryKey, STARTUP_BLOCKING_QUERY_KEYS } from '@/lib/startupQueries';
import { backgroundRead, refreshInBackground, refreshOnAndroidWake } from '@/lib/backgroundReads';
import { beginStartupLists } from '@/lib/androidWakeReceipt';
import { joinAndroidWake } from '@/lib/androidWakeHandoff';
import { readCache } from '@/lib/offlineCache';

import { useChantiers } from '@/hooks/queries/useChantiers';
import { useReserves } from '@/hooks/queries/useReserves';
import { useCompanies } from '@/hooks/queries/useCompanies';
import { useTasks } from '@/hooks/queries/useTasks';
import { useDocuments } from '@/hooks/queries/useDocuments';
import { usePhotos } from '@/hooks/queries/usePhotos';
import { useProfiles } from '@/hooks/queries/useProfiles';
import { useVisites } from '@/hooks/queries/useVisites';
import { useLots } from '@/hooks/queries/useLots';
import { useOprs } from '@/hooks/queries/useOprs';
import { useChannels, getDmDisplayName, getDmParticipants } from '@/hooks/queries/useChannels';
import { useMessages } from '@/hooks/queries/useMessages';
import { useRealtimeSync } from '@/hooks/useRealtimeSync';
import { notifyReserveStatusChanged } from '@/lib/email/notifyReserveCreated';
import { triggerReserveStatusPush } from '@/lib/push/client';
import { isSameUserName } from '@/lib/mappers';
import { deletedReservesForUser, visibleReservesForUser } from '@/lib/reserveVisibility';
import { currentMediaCacheUserId, isManagedMediaRef, resolveMediaRefs } from '@/lib/media';
import { planWarmup } from '@/lib/planReadPriority';
import { nativePlanMediaV3 } from '@/lib/nativePlanMediaV3';
import { syncPilotPdfs, syncPlansForOffline } from '@/lib/planCache';

export { STANDARD_LOTS } from '@/hooks/queries/useLots';
export const STATIC_CHANNELS: Channel[] = [];

const ACTIVE_CHANTIER_PREFIX = 'buildtrack_active_chantier_v3_';
const CHANTIERS_CACHE_KEY = 'buildtrack_chantiers_cache_v1';
const SERVER_REFRESH_MAX_WAIT_MS = 8_000;
const BACKGROUND_REFRESH_DEFER_MS = 1200;
function getMessageTimeMs(msg: Message): number {
  if (msg.dbCreatedAt) return new Date(msg.dbCreatedAt).getTime();
  const m = msg.timestamp?.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]).getTime();
  return 0;
}

interface AppContextValue {
  reserves: Reserve[];
  deletedReserves: Reserve[];
  companies: Company[];
  tasks: Task[];
  documents: Document[];
  photos: Photo[];
  messages: Message[];
  lastReadByChannel: Record<string, string>;
  isLoading: boolean;
  profiles: Profile[];
  generalChannels: Channel[];
  customChannels: Channel[];
  groupChannels: Channel[];
  persistedDmChannels: Channel[];
  pinnedChannelIds: string[];
  channelMembersOverride: Record<string, string[]>;
  hiddenDmChannelIds: Record<string, string>;
  chantiers: Chantier[];
  sitePlans: SitePlan[];
  activeChantierId: string | null;
  visites: Visite[];
  lots: Lot[];
  oprs: Opr[];
  channels: Channel[];
  unreadByChannel: Record<string, number>;
  notification: { msg: Message; channelName: string; channelColor: string; channelIcon: string } | null;
  activeChantier: Chantier | null;
  addChantier: (c: Chantier, plans: SitePlan[]) => void;
  updateChantier: (c: Chantier) => void;
  deleteChantier: (id: string) => void;
  setActiveChantier: (id: string) => void;
  addSitePlan: (p: SitePlan) => void;
  updateSitePlan: (p: SitePlan) => void;
  deleteSitePlan: (id: string) => void;
  addReserve: (r: Reserve) => void | Promise<Reserve | void>;
  updateReserve: (r: Reserve) => void;
  updateReserveFields: (r: Reserve, intent?: 'placement' | EvidenceAction) => void | Promise<void | 'draft' | 'queued'>;
  deleteReserve: (id: string) => void;
  restoreReserve: (id: string, author?: string) => void;
  permanentlyDeleteReserve: (id: string) => Promise<void>;
  updateReserveStatus: (id: string, status: ReserveStatus, author?: string) => void | Promise<void>;
  archiveReserve: (id: string, author?: string) => void;
  unarchiveReserve: (id: string, author?: string) => void;
  addComment: (reserveId: string, content: string, author?: string) => void | Promise<void | boolean>;
  updateComment: (reserveId: string, commentId: string, newContent: string) => void | Promise<void | boolean>;
  deleteComment: (reserveId: string, commentId: string) => void | Promise<void | boolean>;
  addCompany: (c: Company) => void;
  updateCompanyWorkers: (id: string, actual: number) => void;
  updateCompanyFull: (c: Company) => void;
  deleteCompany: (id: string) => void;
  updateCompanyHours: (id: string, hours: number) => void;
  reload: () => void;
  setCurrentUser: (name: string) => void;
  addMessage: (channelId: string, content: string, options?: Partial<Pick<Message, 'replyToId' | 'replyToContent' | 'replyToSender' | 'attachmentUri' | 'mentions' | 'reserveId' | 'linkedItemType' | 'linkedItemId' | 'linkedItemTitle'>>, sender?: string) => void;
  incomingMessage: (msg: Message) => void;
  deleteMessage: (id: string) => void;
  updateMessage: (msg: Message) => void;
  toggleReaction: (emoji: string, msg: Message, userName: string) => void;
  markMessagesRead: (channelId?: string) => void;
  setChannelRead: (channelId: string) => void;
  setActiveChannelId: (id: string | null) => void;
  dismissNotification: () => void;
  addTask: (t: Task) => void;
  updateTask: (t: Task) => void;
  deleteTask: (id: string) => void;
  addTaskComment: (taskId: string, content: string, author?: string) => void;
  updateTaskComment: (taskId: string, commentId: string, newContent: string) => void;
  deleteTaskComment: (taskId: string, commentId: string) => void;
  addPhoto: (p: Photo) => void;
  deletePhoto: (id: string) => void;
  addDocument: (d: Document) => void;
  deleteDocument: (id: string) => void;
  addCustomChannel: (name: string, description: string, icon: string, color: string) => Channel;
  removeCustomChannel: (id: string) => void;
  addGroupChannel: (name: string, members: ChannelMemberIdentity[], color: string) => Channel;
  removeGroupChannel: (id: string) => void;
  renameChannel: (id: string, newName: string) => void;
  updateCustomChannel: (id: string, updates: Partial<Pick<Channel, 'name' | 'description' | 'icon' | 'color'>>) => void;
  addChannelMember: (id: string, member: ChannelMemberIdentity) => void;
  removeChannelMember: (id: string, member: ChannelMemberIdentity) => void;
  pinChannel: (id: string) => { success: boolean; reason?: string };
  unpinChannel: (id: string) => void;
  hideDmChannel: (id: string) => void;
  unhideDmChannel: (id: string) => void;
  maxPinnedChannels: number;
  getOrCreateDMChannel: (other: ChannelMemberIdentity) => Channel;
  fetchOlderMessages: (channelId: string, beforeCreatedAt: string) => Promise<boolean>;
  fetchChannelMessages: (channelId: string) => Promise<void>;
  refreshChannelMessages: (channelId: string) => Promise<void>;
  unreadCount: number;
  stats: {
    total: number; open: number; inProgress: number;
    waiting: number; verification: number; closed: number;
    progress: number; totalWorkers: number; plannedWorkers: number;
  };
  addVisite: (v: Visite) => void;
  updateVisite: (v: Visite, previous: Visite) => Promise<void>;
  deleteVisite: (id: string) => void;
  attachReservesToVisite: (visiteId: string, reserveIds: string[]) => Promise<{ success: boolean; queued?: boolean; movedCount?: number; error?: string }>;
  unlinkReservesFromVisite: (visiteId: string, reserveIds: string[]) => Promise<{ success: boolean; queued?: boolean; updatedCount?: number; error?: string }>;
  linkReserveToVisite: (reserveId: string, visiteId: string) => void;
  addLot: (l: Lot) => void;
  updateLot: (l: Lot) => void;
  deleteLot: (id: string) => void;
  addOpr: (o: Opr) => void;
  updateOpr: (o: Opr, previous: Opr) => Promise<void>;
  deleteOpr: (id: string) => void;
  batchUpdateReserves: (ids: string[], updates: Partial<Pick<Reserve, 'status' | 'company' | 'companies' | 'deadline' | 'priority'>>, author?: string) => void;
  addSitePlanVersion: (parentPlanId: string, newPlan: SitePlan) => void;
  migrateReservesToPlan: (fromPlanId: string, toPlanId: string) => number;
  realtimeConnected: boolean;
  isOfflineSession: boolean;
}

interface AppTabBadgesValue {
  openReserveCount: number;
  unreadMessagesCount: number;
}

const AppContext = createContext<AppContextValue | null>(null);
const AppTabBadgesContext = createContext<AppTabBadgesValue>({
  openReserveCount: 0,
  unreadMessagesCount: 0,
});

export function AppProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();

  const chantiersH = useChantiers();
  const reservesH = useReserves();
  const companiesH = useCompanies();
  const tasksH = useTasks();
  const documentsH = useDocuments();
  const photosH = usePhotos();
  const profilesH = useProfiles();
  const visitesH = useVisites();
  const lotsH = useLots();
  const oprsH = useOprs();
  const channelsH = useChannels();
  const messagesH = useMessages();
  const authH = useAuth();
  const planSqlBlocked = useNativePlanWriteScopeV3(authH.user);
  const { isOnline, enqueueOperation, queueLoaded, queue } = useNetwork();
  const { preferences: notificationPreferences } = useNotificationPreferences();
  const startupFetchingCount = useIsFetching({
    predicate: query => isStartupBlockingQueryKey(query.queryKey),
  });

  useRealtimeSync();

  const [activeChantierId, setActiveChantierIdState] = useState<string | null>(null);
  const [activeChantierFallback, setActiveChantierFallback] = useState<Chantier | null>(null);
  const [lastReadByChannel, setLastReadByChannel] = useState<Record<string, string>>({});
  const [notification, setNotification] = useState<{ msg: Message; channelName: string; channelColor: string; channelIcon: string } | null>(null);
  const [serverRefreshToken, setServerRefreshToken] = useState(0);
  const wakeOwner = useRef(authH.user);
  wakeOwner.current = chantiersH.chantiers.length ? authH.user : null;
  const wakeRead = useRef<Promise<boolean> | undefined>(undefined);
  const [serverRefreshInProgress, setServerRefreshInProgress] = useState(false);

  const currentUserNameRef = useRef<string>('');
  const [currentUserName, setCurrentUserName] = useState('');
  const activeChannelIdRef = useRef<string | null>(null);
  const chantierInitializedRef = useRef(false);
  const chantierInitUserRef = useRef<string | null>(null);
  const refreshedServerKeyRef = useRef<{ key: string; owner: string } | null>(null);
  const reloadChannelsRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const reloadMessagesRef = useRef<(() => Promise<void>) | undefined>(undefined);
  // Fix 1: ref to always have latest lastReadByChannel without stale closure
  const lastReadByChannelRef = useRef<Record<string, string>>({});
  // Fix 4: ref to track if we have a cached profile (offline session), avoids async AsyncStorage in event handler
  const hasCachedProfileRef = useRef(false);
  reloadChannelsRef.current = channelsH.reloadChannels;
  reloadMessagesRef.current = messagesH.reloadMessages;

  const needsServerFreshness = Boolean(
    authH.user?.id &&
      isSupabaseConfigured &&
      isOnline &&
      !authH.isOfflineSession
  );
  const serverFreshnessKey = needsServerFreshness
    ? `${authH.user!.id}:${serverRefreshToken}`
    : null;
  // NB : volontairement NON conditionné à `isOnline`. Pendant la fenêtre de
  // validation initiale (instant-restore → getSession), on doit garder l'overlay
  // de chargement même si la sonde réseau bascule brièvement hors-ligne (DNS/TLS
  // froids au 1er démarrage du jour). Sinon, sur ce flicker isOnline true→false,
  // `appLoading` retombait à false avec un cache vide et l'écran « Aucun chantier
  // actif » s'affichait une fraction de seconde avant que le loading ne réapparaisse.
  // Borné par `&& !hasHydratedData` plus bas : ne force le chargement que lorsqu'il
  // n'y a réellement rien en cache à afficher. Garde-fou de 8 s côté AuthContext
  // (SESSION_VALIDATION_MAX_WAIT_MS) contre un hang.
  const sessionValidationBlocking = Boolean(
    authH.user?.id &&
      isSupabaseConfigured &&
      authH.isSessionValidationPending
  );
  const serverRefreshBlocking = sessionValidationBlocking || (needsServerFreshness && (
    !queueLoaded ||
      serverRefreshInProgress ||
      refreshedServerKeyRef.current?.key !== serverFreshnessKey
  ));

  useEffect(() => {
    if (
      Platform.OS === 'web'
      || !isOnline
      || !authH.user?.id
      || authH.isSessionValidationPending
      || !activeChantierId
    ) return;

    const owner = authH.user;
    if (process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG && !owner.organizationId) return;
    const pilot = nativePlanMediaV3(owner);
    const candidates = chantiersH.sitePlans
      .filter(plan => (
        plan.chantierId === activeChantierId
        && plan.fileType !== 'dxf'
        && !plan.deletedAt
        && !plan.fileDeletedAt
        && (isManagedMediaRef(plan.uri) || /^https?:\/\//i.test(plan.uri ?? '') ||
          (pilot && plan.fileType === 'pdf' && /^\/?documents\//i.test(plan.uri ?? '')))
      ));
    const pdfs = pilot ? candidates.filter(p => p.fileType !== 'image' && !p.replacedByPlanId &&
      p.isLatestRevision !== false) : [];
    const refs = candidates.filter(p => !pilot || p.fileType === 'image').map(p => p.uri as string);
    if (!refs.length && !pdfs.length) return;

    // Do not race an interactive opening or comparison for signed links.
    // The full offline pass already yields between its own transfers.
    const warmup = planWarmup(authH.user.id, currentMediaCacheUserId);
    // V2 prepares only the selected sheet. The automatic offline pass
    // below still processes every document that is missing on disk.
    if (refs.length && !nativeSyncV2) void warmup.run(() => resolveMediaRefs(refs.slice(0, 6), { cacheDisk: false })).catch(() => {});
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => {
      if (warmup.cancelled) return;
      syncTimer = setTimeout(() => {
        if (!warmup.active()) return;
        if (pdfs.length) void syncPilotPdfs(owner, pdfs, warmup.active).catch(() => {});
        if (!refs.length) return;
        void syncPlansForOffline(refs, nativeSyncV2
          ? { concurrency: 1, current: warmup.active } : { concurrency: 1 }).catch(error => {
          console.warn('[AppContext] offline plan sync failed:', (error as Error)?.message ?? error);
        });
      }, 15_000);
    });
    return () => {
      warmup.cancel();
      task.cancel();
      if (syncTimer) clearTimeout(syncTimer);
    };
  }, [activeChantierId, authH.isSessionValidationPending, authH.user?.id, authH.user?.organizationId,
    authH.user?.role, authH.user?.companyId, chantiersH.sitePlans, isOnline]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    if (!authH.user?.id) return;

    const resumed = createResumeClock();
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (!resumed(state)) return;
      const owner = wakeOwner.current;
      wakeRead.current = (Platform.OS === 'android' || nativeSyncV2) && owner
        ? joinAndroidWake(owner).then(ok => ok && owner === wakeOwner.current) : undefined;
      setServerRefreshToken(token => token + 1);
    });

    return () => sub.remove();
  }, [authH.user?.id]);

  useEffect(() => {
    if (!needsServerFreshness) {
      refreshedServerKeyRef.current = null;
      setServerRefreshInProgress(false);
      return;
    }
    if (!queueLoaded || !serverFreshnessKey) return;
    if (refreshedServerKeyRef.current?.key === serverFreshnessKey) return;
    const owner = authH.user!.id;
    const androidWake = (Platform.OS === 'android' || nativeSyncV2) && refreshedServerKeyRef.current?.owner === owner;
    const shared = androidWake ? wakeRead.current : undefined;
    const startingUser = authH.user!;
    const startup = !androidWake && nativeSyncV2 ? beginStartupLists(startingUser) : undefined;
    wakeRead.current = undefined;
    let covered = false;

    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let backgroundRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let interactionTask: ReturnType<typeof InteractionManager.runAfterInteractions> | null = null;

    setServerRefreshInProgress(true);

    const timeoutPromise = new Promise<void>((resolve) => {
      timeout = setTimeout(resolve, SERVER_REFRESH_MAX_WAIT_MS);
    });
    // Initial hydration, account switches and reconnects keep the full
    // startup path. An Android resume shares reads with network recovery.
    const refreshAndroid = async () => {
      if (shared && await Promise.race([shared, timeoutPromise])) { covered = true; return; }
      if (!cancelled) await refreshOnAndroidWake(queryClient, () => !cancelled);
    };
    const critical = androidWake
      ? refreshAndroid()
      : Promise.all(
          STARTUP_BLOCKING_QUERY_KEYS.map(queryKey =>
            queryClient.refetchQueries(
              { queryKey, exact: true },
              { cancelRefetch: false },
            )
          )
        );
    const blockingRefetchPromise = critical.then(() => undefined).catch((err) => {
      if (!cancelled) {
        console.warn('[AppContext] server freshness refresh failed:', (err as any)?.message ?? err);
      }
    });

    Promise.race([blockingRefetchPromise, timeoutPromise]).finally(() => {
      if (timeout) clearTimeout(timeout);
      if (cancelled) return;
      refreshedServerKeyRef.current = { key: serverFreshnessKey, owner };
      setServerRefreshInProgress(false);

      const runBackgroundRefresh = async () => {
        if (cancelled) return;
        const current = () => !cancelled;
        if (!covered) {
          const filters: QueryFilters = {
            type: 'active',
            predicate: query => !isStartupBlockingQueryKey(query.queryKey) &&
              (!startup || startingUser !== wakeOwner.current || startup.needsRead(query)),
          };
          const refresh = Platform.OS === 'web'
            ? queryClient.refetchQueries(filters, { cancelRefetch: false })
            : refreshInBackground(queryClient, filters, current);
          // refreshInBackground selects its targets synchronously.
          startup?.close();
          void refresh.catch((err) => {
            console.warn('[AppContext] background refresh failed:', (err as any)?.message ?? err);
          });
        }
        const enqueue = (run: () => Promise<void>) =>
          Platform.OS === 'web' ? run() : backgroundRead(run, current);
        void enqueue(() => reloadChannelsRef.current?.() ?? Promise.resolve()).catch((err) => {
          console.warn('[AppContext] background channels refresh failed:', (err as any)?.message ?? err);
        });
        // Channels have their own loader. Messages use the network pass.
        if (covered) return;
        void enqueue(() => reloadMessagesRef.current?.() ?? Promise.resolve()).catch((err) => {
          console.warn('[AppContext] background messages refresh failed:', (err as any)?.message ?? err);
        });
      };

      const scheduleBackgroundRefresh = () => {
        backgroundRefreshTimer = setTimeout(runBackgroundRefresh, BACKGROUND_REFRESH_DEFER_MS);
      };

      if (Platform.OS === 'web') {
        scheduleBackgroundRefresh();
      } else {
        interactionTask = InteractionManager.runAfterInteractions(scheduleBackgroundRefresh);
      }
    });

    return () => {
      cancelled = true;
      if (timeout) clearTimeout(timeout);
      startup?.close();
      if (backgroundRefreshTimer) clearTimeout(backgroundRefreshTimer);
      interactionTask?.cancel?.();
    };
  }, [needsServerFreshness, queueLoaded, queryClient, serverFreshnessKey, authH.user?.id]);

  // Fix 14: namespace lastReadByChannel by userId so different accounts don't share state
  const lastReadStorageKey = useMemo(() => `lastReadByChannel_${authH.user?.id ?? 'anon'}`, [authH.user?.id]);

  // Keep current user name consistent across the app.
  // Messages/readBy are keyed by profile.name, so using session metadata (email/full_name)
  // can cause false unread badges after restart.
  useEffect(() => {
    const name = authH.user?.name ?? '';
    if (!name) return;
    if (currentUserNameRef.current === name) return;
    currentUserNameRef.current = name;
    setCurrentUserName(name);
  }, [authH.user?.name]);

  useEffect(() => {
    AsyncStorage.getItem(lastReadStorageKey)
      .then(raw => {
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            setLastReadByChannel(parsed);
            lastReadByChannelRef.current = parsed;
          } catch {}
        }
      })
      .catch(() => {});
  }, [lastReadStorageKey]);

  useEffect(() => {
    const uid = authH.user?.id ?? null;
    const chantiers = chantiersH.chantiers;

    if (!uid) {
      chantierInitializedRef.current = false;
      chantierInitUserRef.current = null;
      return;
    }

    if (chantierInitUserRef.current !== uid) {
      chantierInitializedRef.current = false;
      chantierInitUserRef.current = uid;
    }

    const chKey = ACTIVE_CHANTIER_PREFIX + uid;
    const persistActiveChantier = (id: string) => {
      AsyncStorage.setItem(chKey, id).catch(() => {});
    };
    // The effect below owns the single cancellable fallback cache read.
    if (!chantierInitializedRef.current) {
      chantierInitializedRef.current = true;
      AsyncStorage.getItem(chKey).then(storedId => {
        if (chantierInitUserRef.current !== uid) return;
        if (storedId && (!chantiers.length || chantiers.some(c => c.id === storedId))) {
          setActiveChantierIdState(storedId);
        } else if (chantiers.length) {
          setActiveChantierFallback(chantiers[0]);
          setActiveChantierIdState(chantiers[0].id);
          persistActiveChantier(chantiers[0].id);
        }
      }).catch(() => {
        if (chantierInitUserRef.current !== uid) return;
        if (chantiers.length) {
          setActiveChantierFallback(chantiers[0]);
          setActiveChantierIdState(chantiers[0].id);
          persistActiveChantier(chantiers[0].id);
        }
      });
      return;
    }

    if (!chantiers.length) return;

    if (!activeChantierId || !chantiers.some(c => c.id === activeChantierId)) {
      setActiveChantierFallback(chantiers[0]);
      setActiveChantierIdState(chantiers[0].id);
      persistActiveChantier(chantiers[0].id);
    }
  }, [chantiersH.chantiers, activeChantierId, authH.user?.id]);

  useEffect(() => {
    const uid = authH.user?.id;
    if (!uid || !activeChantierId) {
      setActiveChantierFallback(null);
      return;
    }

    const fromQuery = chantiersH.chantiers.find(c => c.id === activeChantierId);
    if (fromQuery) {
      setActiveChantierFallback(fromQuery);
      return;
    }

    let cancelled = false;
    readCache<Chantier>(CHANTIERS_CACHE_KEY, uid)
      .then(cached => {
        if (cancelled) return;
        setActiveChantierFallback(cached?.find(c => c.id === activeChantierId) ?? null);
      })
      .catch(() => {
        if (!cancelled) setActiveChantierFallback(null);
      });

    return () => {
      cancelled = true;
    };
  }, [activeChantierId, authH.user?.id, chantiersH.chantiers]);

  useEffect(() => {
    if (!notification) return;
    const timer = setTimeout(() => setNotification(null), 4500);
    return () => clearTimeout(timer);
  }, [notification]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    initStorageBuckets().catch(() => {});
  }, []);

  // Fix 4: sync cached profile ref with AsyncStorage so SIGNED_OUT handler is synchronous
  useEffect(() => {
    AsyncStorage.getItem('buildtrack_cached_profile_v1').then(raw => {
      hasCachedProfileRef.current = !!raw;
    }).catch(() => {});
  }, [authH.user?.id]); // re-check when user changes

  useEffect(() => {
    if (!isSupabaseConfigured) return;

    let authListenerDisposed = false;
    let authEventGeneration = 0;
    const deferredAuthTimers = new Set<ReturnType<typeof setTimeout>>();

    const deferAuthWork = (work: () => void | Promise<void>) => {
      const timer = setTimeout(() => {
        deferredAuthTimers.delete(timer);
        if (authListenerDisposed) return;
        void Promise.resolve(work()).catch(() => {});
      }, 0);
      deferredAuthTimers.add(timer);
    };

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      // INITIAL_SESSION fires on app restart with existing session — must also
      // load lastReadByChannel from Supabase so unread state is correct.
      if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session) {
        const generation = ++authEventGeneration;
        if (globalSeedingRef.current) return;
        if (registerInProgressRef.current) return;
        if (loginInProgressRef.current) return;

        const userMeta = session.user.user_metadata;
        const userName = userMeta?.name ?? userMeta?.full_name ?? session.user.email ?? '';
        currentUserNameRef.current = userName;
        setCurrentUserName(userName);
        hasCachedProfileRef.current = true; // profile exists now

        // Fix 3: try Supabase first, fallback to AsyncStorage if offline
        // Supabase awaits auth callbacks while holding its session lock, so
        // the profile request must begin only after this callback returns.
        deferAuthWork(async () => {
          try {
            const { data: prof } = await (supabase as any)
              .from('profiles').select('last_read_by_channel')
              .eq('id', session.user.id).single();
            if (
              !authListenerDisposed &&
              generation === authEventGeneration &&
              prof?.last_read_by_channel
            ) {
              setLastReadByChannel(prof.last_read_by_channel);
              lastReadByChannelRef.current = prof.last_read_by_channel;
            }
          } catch {
            // Offline fallback: lastReadByChannel already loaded from AsyncStorage by the effect above
          }
        });
      }
      if (event === 'SIGNED_OUT') {
        authEventGeneration += 1;
        // Distinguish an intentional logout (the user tapped "Logout") from
        // an automatic SIGNED_OUT fired by supabase-js when a token refresh
        // fails or the session is invalidated. Only the intentional one
        // should wipe the per-user offline caches — automatic ones leave
        // them intact so the user keeps seeing their data while AuthContext
        // either recovers a fresh session or falls back to the cached profile.
        const intentional = consumeIntentionalLogout();
        if (intentional) {
          currentUserNameRef.current = '';
          setCurrentUserName('');
          setActiveChantierIdState(null);
          chantierInitializedRef.current = false;
          setLastReadByChannel({});
          lastReadByChannelRef.current = {};
          setNotification(null);
          // Clear both in-memory and persisted query cache so the next
          // user never sees stale data from a previous session. We clear
          // both the legacy global key and the per-user namespaced key
          // (introduced in queryPersister.ts) for the just-logged-out user.
          queryClient.clear();
          AsyncStorage.removeItem('buildtrack_rq_cache_v1').catch(() => {});
          const justSignedOutId = session?.user?.id ?? null;
          clearPersistedRqCache(justSignedOutId).catch(() => {});
          clearPersistedRqCache(null).catch(() => {});
          hasCachedProfileRef.current = false;
        }
      }
    });

    // Fix 2: removed duplicate getSession() call — onAuthStateChange already fires INITIAL_SESSION at mount

    return () => {
      authListenerDisposed = true;
      authEventGeneration += 1;
      deferredAuthTimers.forEach(timer => clearTimeout(timer));
      deferredAuthTimers.clear();
      authListener.subscription.unsubscribe();
    };
  }, [queryClient]);

  // Fix 11: Use refs for channel arrays so the handler registration is stable (no re-register on every channel change)
  const channelsRef = useRef<Channel[]>([]);
  channelsRef.current = [
    ...channelsH.generalChannels,
    ...channelsH.customChannels,
    ...channelsH.groupChannels,
    ...channelsH.persistedDmChannels,
    ...companiesH.companies.map(c => ({
      id: `company-${c.id}`,
      name: c.name,
      description: `Canal entreprise ${c.name}`,
      icon: 'business',
      color: c.color ?? '#10B981',
      type: 'company' as const,
      members: [],
    })),
  ];

  // Bug 4: Use incomingMessageHandler from useMessages instead of duplicate realtime subscription
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    messagesH.registerIncomingMessageHandler((msg: Message, raw: any) => {
      if (!notificationPreferences.inAppEnabled || !notificationPreferences.messagesInApp) return;
      if (msg.isMe) return;
      if (activeChannelIdRef.current === msg.channelId) return;
      const ch = channelsRef.current.find(c => c.id === msg.channelId);
      const isDM = (msg.channelId ?? '').startsWith('dm-');
      // Bug 9: for DM notifications, use channel name (interlocutor) not sender name
      const channelName = isDM
        ? getDmDisplayName(
            { id: msg.channelId ?? '', name: ch?.name ?? msg.sender, members: ch?.members, dmParticipants: ch?.dmParticipants },
            currentUserNameRef.current,
          )
        : (ch?.name ?? msg.channelId ?? '');
      setNotification({
        msg,
        channelName,
        channelColor: ch?.color ?? C.primary,
        channelIcon: isDM ? 'person-circle' : (ch?.icon ?? 'chatbubbles'),
      });
    });
    return () => { messagesH.registerIncomingMessageHandler(null); };
  }, [messagesH.registerIncomingMessageHandler, notificationPreferences.inAppEnabled, notificationPreferences.messagesInApp]);

  const setActiveChantier = useCallback((id: string) => {
    setActiveChantierIdState(id);
    const chKey = ACTIVE_CHANTIER_PREFIX + (authH.user?.id ?? 'anon');
    AsyncStorage.setItem(chKey, id).catch(() => {});
  }, [authH.user?.id]);

  const setCurrentUser = useCallback((name: string) => {
    currentUserNameRef.current = name;
    setCurrentUserName(name);
  }, []);

  const setActiveChannelId = useCallback((id: string | null) => {
    activeChannelIdRef.current = id;
    if (id) setNotification(prev => (prev?.msg.channelId === id ? null : prev));
  }, []);

  const dismissNotification = useCallback(() => setNotification(null), []);
  const markChannelMessagesRead = messagesH.setChannelRead;
  const sendMessageToStore = messagesH.addMessage;
  const addNotificationMessageToStore = messagesH.addNotificationMessage;
  const unhideDmChannel = channelsH.unhideDmChannel;
  const getDmUpsertPromise = channelsH.getDmUpsertPromise;

  const setChannelRead = useCallback((channelId: string) => {
    const timestamp = new Date().toISOString();
    const newLastRead = { ...lastReadByChannelRef.current, [channelId]: timestamp };
    lastReadByChannelRef.current = newLastRead;
    setLastReadByChannel(newLastRead);
    AsyncStorage.setItem(lastReadStorageKey, JSON.stringify(newLastRead)).catch(() => {});
    const userName = currentUserNameRef.current;
    markChannelMessagesRead(channelId, userName);
    if (isSupabaseConfigured && userName) {
      const userId = authH.user?.id;
      if (!userId) return;
      if (!isOnline) {
        // Offline: enqueue profile update for sync when network returns
        enqueueOperation({
          table: 'profiles',
          op: 'update',
          filter: { column: 'id', value: userId },
          data: { last_read_by_channel: newLastRead },
        });
        return;
      }
      void (async () => {
        try {
          const { error } = await (supabase as any).from('profiles').update({ last_read_by_channel: newLastRead }).eq('id', userId);
          if (error) {
            enqueueOperation({
              table: 'profiles',
              op: 'update',
              filter: { column: 'id', value: userId },
              data: { last_read_by_channel: newLastRead },
            });
          }
        } catch {
          enqueueOperation({
            table: 'profiles',
            op: 'update',
            filter: { column: 'id', value: userId },
            data: { last_read_by_channel: newLastRead },
          });
        }
      })();
    }
  }, [markChannelMessagesRead, lastReadStorageKey, authH.user?.id, isOnline, enqueueOperation]);

  const reload = useCallback(() => {
    queryClient.invalidateQueries();
    void reloadChannelsRef.current?.();
  }, [queryClient]);

  // Invalidate immediately on account changes. On native, the startup
  // pass above already owns both the critical and deferred live reads.
  const stagedLogin = useRef(needsServerFreshness);
  stagedLogin.current = needsServerFreshness;
  useEffect(() => {
    if (!authH.user?.id) return;
    if (Platform.OS !== 'web' && stagedLogin.current) {
      void queryClient.invalidateQueries({ refetchType: 'none' });
    } else {
      void queryClient.invalidateQueries();
    }
  }, [authH.user?.id, queryClient]);

  // Fix 9: addMessage uses currentUserNameRef as default sender instead of hardcoded 'Moi'
  const addMessage = useCallback((
    channelId: string,
    content: string,
    options: Partial<Pick<Message, 'replyToId' | 'replyToContent' | 'replyToSender' | 'attachmentUri' | 'mentions' | 'reserveId' | 'linkedItemType' | 'linkedItemId' | 'linkedItemTitle'>> = {},
    sender?: string
  ) => {
    const actualSender = sender ?? (currentUserNameRef.current || 'Moi');
    if (channelId.startsWith('dm-')) {
      unhideDmChannel(channelId);
    }
    sendMessageToStore(channelId, content, options, actualSender, getDmUpsertPromise);
    // Auto-mark channel as read when sending — updates lastReadByChannel timestamp
    // so the channel doesn't appear unread after app restart
    setChannelRead(channelId);
  }, [sendMessageToStore, unhideDmChannel, getDmUpsertPromise, setChannelRead]);

  // Fix 8: updateReserveStatusWithNotif uses reservesH.reserves and companiesH.companies instead of queryClient.getQueryData
  const updateReserveStatusWithNotif = useCallback((id: string, status: ReserveStatus, author?: string) => {
    const actualAuthor = author ?? currentUserNameRef.current ?? 'Système';
    const previousReserve = reservesH.reserves.find(r => r.id === id);
    const previousStatus = previousReserve?.status;
    const statusUpdate = reservesH.updateReserveStatus(id, status, actualAuthor);
    // A queued command is not evidence that the status changed. The D1
    // projection can even retain a more recent status for an offline event.
    if (planSqlBlocked() || planCommandPending(queue, id)) return statusUpdate;

    const reserve = reservesH.reserves.find(r => r.id === id);
    if (!reserve) return statusUpdate;

    if (previousStatus !== status) {
      notifyReserveStatusChanged({
        reserve: { ...reserve, status },
        newStatus: status,
        previousStatus,
        companies: companiesH.companies,
        profiles: profilesH.profiles,
        chantiers: chantiersH.chantiers,
        changedByName: actualAuthor,
      });
      triggerReserveStatusPush(id, status, previousStatus);
    }
    const companiesData = companiesH.companies;
    const reserveCompanyNames = reserve.companies ?? (reserve.company ? [reserve.company] : []);
    const notifiedCompanies = companiesData.filter(c =>
      reserveCompanyNames.some(name => isSameUserName(name, c.name))
    );
    const statusLabels: Record<string, string> = {
      open: 'Ouvert', in_progress: 'En cours', waiting: 'En attente',
      verification: 'Vérification', closed: 'Clôturé',
    };
    const ts = nowTimestampFR();
    for (const company of notifiedCompanies) {
      const notifMsg: Message = {
        id: genId(), channelId: `company-${company.id}`, sender: actualAuthor,
        content: `Réserve ${reserve.id} — "${reserve.title}" : statut modifié → ${statusLabels[status] ?? status}`,
        timestamp: ts, type: 'notification', read: false, isMe: false,
        reactions: {}, isPinned: false, readBy: [], mentions: [], reserveId: reserve.id,
      };
      addNotificationMessageToStore(notifMsg);
    }
    return statusUpdate;
  }, [reservesH.updateReserveStatus, reservesH.reserves, companiesH.companies, addNotificationMessageToStore, profilesH.profiles, chantiersH.chantiers, authH.user, queue, planSqlBlocked]);

  const addChantierWithChannel = useCallback((c: Chantier, plans: SitePlan[]) => {
    chantiersH.addChantier(c, plans, (buildingCh: Channel) => {
      channelsH.addGeneralChannel(buildingCh);
    });
  }, [chantiersH.addChantier, channelsH.addGeneralChannel]);

  const deleteChantierWithChannel = useCallback((id: string) => {
    channelsH.removeGeneralChannel(`building-${id}`);
    chantiersH.deleteChantier(id);
  }, [chantiersH.deleteChantier, channelsH.removeGeneralChannel]);

  // Fix 6: company channels memo — only recalculate when company ids/names/colors change
  const companyChannels = useMemo(() => {
    return companiesH.companies.map(c => ({
      id: `company-${c.id}`,
      name: c.name,
      description: `Canal entreprise ${c.name}`,
      icon: 'business',
      color: c.color ?? '#10B981',
      type: 'company' as any,
      members: [],
    }));
  }, [companiesH.companies]);

  const messageStateByChannel = useMemo(() => {
    const state = new Map<string, { count: number; latestTime: number }>();
    for (const msg of messagesH.messages) {
      if (!msg.channelId) continue;
      const current = state.get(msg.channelId) ?? { count: 0, latestTime: 0 };
      current.count += 1;
      current.latestTime = Math.max(current.latestTime, getMessageTimeMs(msg));
      state.set(msg.channelId, current);
    }
    return state;
  }, [messagesH.messages]);

  const allChannels = useMemo(() => {
    // Fix DM names: always show the interlocutor's name, not the current user's name
    const myName = currentUserName;
    const fixedDmChannels = channelsH.persistedDmChannels.flatMap(ch => {
      if (ch.type !== 'dm') return ch;
      const channelMessageState = messageStateByChannel.get(ch.id);
      const hasAnyMessage =
        (channelMessageState?.count ?? 0) > 0 ||
        channelsH.dmChannelIdsWithMessages.has(ch.id);
      if (!hasAnyMessage) return [];
      const hiddenAt = channelsH.hiddenDmChannelIds[ch.id];
      if (hiddenAt) {
        const hiddenAtMs = new Date(hiddenAt).getTime();
        const hasMessageAfterHidden = (channelMessageState?.latestTime ?? 0) > hiddenAtMs;
        if (!hasMessageAfterHidden) return [];
      }
      const participants = getDmParticipants(ch.id, ch.members, ch.dmParticipants);
      const otherName = getDmDisplayName(
        { id: ch.id, name: ch.name, members: participants, dmParticipants: participants },
        myName,
      );
      if (
        otherName === ch.name &&
        JSON.stringify(ch.members ?? []) === JSON.stringify(participants) &&
        JSON.stringify(ch.dmParticipants ?? []) === JSON.stringify(participants)
      ) {
        return [ch];
      }
      return [{
        ...ch,
        name: otherName,
        description: `Message direct avec ${otherName}`,
        members: participants,
        dmParticipants: participants,
      }];
    });
    return [
      ...channelsH.generalChannels,
      ...channelsH.customChannels,
      ...channelsH.groupChannels,
      ...fixedDmChannels,
      ...companyChannels,
    ];
  }, [
    channelsH.generalChannels, channelsH.customChannels,
    channelsH.groupChannels, channelsH.persistedDmChannels,
    channelsH.dmChannelIdsWithMessages, channelsH.hiddenDmChannelIds,
    messageStateByChannel, companyChannels, currentUserName,
  ]);

  // Fix 7: unreadByChannel uses lastReadByChannelRef to avoid stale closure issues
  // A message is unread if: it's from someone else AND current user is NOT in readBy
  // AND the message arrived after we last read the channel.
  const unreadByChannel = useMemo(() => {
    const result: Record<string, number> = {};
    const lastRead = lastReadByChannelRef.current;
    const myName = currentUserNameRef.current;
    const visibleChannelIds = new Set(allChannels.map(ch => ch.id));
    for (const msg of messagesH.messages) {
      if (!msg.channelId) continue;
      if (!visibleChannelIds.has(msg.channelId)) continue;
      if (myName && isSameUserName(msg.sender, myName)) continue;
      if (msg.isMe) continue;
      // Check readBy directly (more reliable than msg.read which can be stale)
      const iReadIt = myName && msg.readBy.some((u: string) => isSameUserName(u, myName));
      if (iReadIt) continue;
      const msgTime = getMessageTimeMs(msg);
      const hiddenAt = channelsH.hiddenDmChannelIds[msg.channelId];
      if (hiddenAt && msgTime <= new Date(hiddenAt).getTime()) continue;
      const lastReadTime = lastRead[msg.channelId] ? new Date(lastRead[msg.channelId]).getTime() : 0;
      if (msgTime > lastReadTime) {
        result[msg.channelId] = (result[msg.channelId] ?? 0) + 1;
      }
    }
    return result;
  }, [messagesH.messages, lastReadByChannel, channelsH.hiddenDmChannelIds, allChannels]);

  const unreadCount = useMemo(
    () => Object.values(unreadByChannel).reduce((a, b) => a + b, 0),
    [unreadByChannel]
  );

  const visibleReserves = useMemo(
    () => visibleReservesForUser(reservesH.reserves, authH.user, companiesH.companies),
    [reservesH.reserves, authH.user, companiesH.companies],
  );
  const deletedReserves = useMemo(
    () => deletedReservesForUser(reservesH.reserves, authH.user, companiesH.companies),
    [reservesH.reserves, authH.user, companiesH.companies],
  );

  const visiblePhotos = useMemo(() => {
    if (authH.user?.role !== 'sous_traitant') return photosH.photos;
    const visibleReserveIds = new Set(visibleReserves.map(reserve => reserve.id));
    return photosH.photos.filter(photo => Boolean(photo.reserveId && visibleReserveIds.has(photo.reserveId)));
  }, [authH.user?.role, photosH.photos, visibleReserves]);

  const visibleDocuments = useMemo(() => {
    // Documents are not linked to a reserve or company yet. Hide them from
    // subcontractors so cached app data cannot expose unrelated media.
    if (authH.user?.role === 'sous_traitant') return [];
    return documentsH.documents;
  }, [authH.user?.role, documentsH.documents]);

  // Fix 15: stats computed from pre-aggregated counts to reduce re-renders
  const stats = useMemo(() => {
    const r = visibleReserves.filter(reserve => !reserve.archivedAt);
    const total = r.length;
    const open = r.filter(x => x.status === 'open').length;
    const inProgress = r.filter(x => x.status === 'in_progress').length;
    const waiting = r.filter(x => x.status === 'waiting').length;
    const verification = r.filter(x => x.status === 'verification').length;
    const closed = r.filter(x => x.status === 'closed').length;
    const progress = total > 0 ? Math.round((closed / total) * 100) : 0;
    const totalWorkers = companiesH.companies.reduce((s, c) => s + (c.actualWorkers ?? 0), 0);
    const plannedWorkers = companiesH.companies.reduce((s, c) => s + (c.plannedWorkers ?? 0), 0);
    return { total, open, inProgress, waiting, verification, closed, progress, totalWorkers, plannedWorkers };
  }, [visibleReserves, companiesH.companies]);

  const tabBadges = useMemo<AppTabBadgesValue>(() => {
    let unreadMessagesCount = unreadCount;
    if (authH.user?.role === 'super_admin') {
      const myName = authH.user.name ?? '';
      unreadMessagesCount = allChannels
        .filter(channel => {
          const members = Array.isArray(channel.members) ? channel.members : [];
          if (channel.type === 'dm') {
            const dmParticipants = 'dmParticipants' in channel && Array.isArray(channel.dmParticipants)
              ? channel.dmParticipants
              : [];
            return members.some((name: string) => isSameUserName(name, myName)) ||
              dmParticipants.some((name: string) => isSameUserName(name, myName));
          }
          if (channel.type === 'group') {
            const createdBy = 'createdBy' in channel ? channel.createdBy : undefined;
            return members.some((name: string) => isSameUserName(name, myName)) ||
              isSameUserName(createdBy, myName);
          }
          return false;
        })
        .reduce((acc, channel) => acc + (unreadByChannel[channel.id] ?? 0), 0);
    }
    return {
      openReserveCount: stats.open,
      unreadMessagesCount,
    };
  }, [allChannels, authH.user?.name, authH.user?.role, stats.open, unreadByChannel, unreadCount]);

  const activeChantier = useMemo(
    () =>
      chantiersH.chantiers.find(c => c.id === activeChantierId) ??
      (activeChantierFallback?.id === activeChantierId ? activeChantierFallback : null),
    [chantiersH.chantiers, activeChantierFallback, activeChantierId]
  );

  // Startup blocks only on the data needed by the first screens. Heavier
  // secondary modules refresh in the background or show their own screen-level
  // loading state, which keeps Supabase sync from holding the whole app.
  //
  // L'overlay plein écran ne doit bloquer que lorsqu'on n'a RIEN à afficher
  // (premier login, cache vide). Dès que le cache local contient des données,
  // on rend l'UI immédiatement et le refresh serveur (serverRefreshBlocking)
  // continue en arrière-plan — c'est le même contrat que le mode hors-ligne
  // (file de mutations + ConflictModal), donc sans risque de perte. Avant ce
  // changement, CHAQUE ouverture de l'app (et chaque retour au premier plan
  // après > 5 s de veille) affichait l'écran de chargement jusqu'à 8 s, le
  // temps d'un aller-retour réseau complet.
  const hasHydratedData = chantiersH.chantiers.length > 0
    || reservesH.reserves.length > 0
    || companiesH.companies.length > 0
    || tasksH.tasks.length > 0
    || chantiersH.sitePlans.length > 0;
  const startupQueriesLoading = chantiersH.isLoadingChantiers || reservesH.isLoadingReserves
    || tasksH.isLoadingTasks || profilesH.isLoadingProfiles
    || chantiersH.isLoadingSitePlans || companiesH.isLoadingCompanies;
  const startupQueriesFetching = startupFetchingCount > 0;
  const isLoading = (serverRefreshBlocking && !hasHydratedData)
    || (!hasHydratedData && (startupQueriesLoading || startupQueriesFetching));

  const migrateReservesToPlan = useCallback((fromPlanId: string, toPlanId: string): number => {
    const result = chantiersH.migrateReservesToPlan(fromPlanId, toPlanId);
    return typeof result === 'number' ? result : 0;
  }, [chantiersH.migrateReservesToPlan]);

  const value = useMemo<AppContextValue>(() => ({
    reserves: visibleReserves,
    deletedReserves,
    companies: companiesH.companies,
    tasks: tasksH.tasks,
    documents: visibleDocuments,
    photos: visiblePhotos,
    messages: messagesH.messages,
    lastReadByChannel,
    isLoading,
    profiles: profilesH.profiles,
    generalChannels: channelsH.generalChannels,
    customChannels: channelsH.customChannels,
    groupChannels: channelsH.groupChannels,
    persistedDmChannels: channelsH.persistedDmChannels,
    pinnedChannelIds: channelsH.pinnedChannelIds,
    channelMembersOverride: channelsH.channelMembersOverride,
    hiddenDmChannelIds: channelsH.hiddenDmChannelIds,
    chantiers: chantiersH.chantiers,
    sitePlans: chantiersH.sitePlans,
    activeChantierId,
    visites: visitesH.visites,
    lots: lotsH.lots,
    oprs: oprsH.oprs,
    channels: allChannels,
    unreadByChannel,
    notification,
    activeChantier,
    addChantier: addChantierWithChannel,
    updateChantier: chantiersH.updateChantier,
    deleteChantier: deleteChantierWithChannel,
    setActiveChantier,
    addSitePlan: chantiersH.addSitePlan,
    updateSitePlan: chantiersH.updateSitePlan,
    deleteSitePlan: chantiersH.deleteSitePlan,
    addReserve: reservesH.addReserve,
    updateReserve: reservesH.updateReserve,
    updateReserveFields: reservesH.updateReserveFields,
    deleteReserve: reservesH.deleteReserve,
    restoreReserve: reservesH.restoreReserve,
    permanentlyDeleteReserve: reservesH.permanentlyDeleteReserve,
    updateReserveStatus: updateReserveStatusWithNotif,
    archiveReserve: reservesH.archiveReserve,
    unarchiveReserve: reservesH.unarchiveReserve,
    addComment: reservesH.addComment,
    updateComment: reservesH.updateComment,
    deleteComment: reservesH.deleteComment,
    addCompany: companiesH.addCompany,
    updateCompanyWorkers: companiesH.updateCompanyWorkers,
    updateCompanyFull: companiesH.updateCompanyFull,
    deleteCompany: companiesH.deleteCompany,
    updateCompanyHours: companiesH.updateCompanyHours,
    reload,
    setCurrentUser,
    addMessage,
    incomingMessage: messagesH.addNotificationMessage,
    deleteMessage: messagesH.deleteMessage,
    updateMessage: messagesH.updateMessage,
    toggleReaction: messagesH.toggleReaction,
    markMessagesRead: messagesH.markMessagesRead,
    setChannelRead,
    setActiveChannelId,
    dismissNotification,
    addTask: tasksH.addTask,
    updateTask: tasksH.updateTask,
    deleteTask: tasksH.deleteTask,
    addTaskComment: tasksH.addTaskComment,
    updateTaskComment: tasksH.updateTaskComment,
    deleteTaskComment: tasksH.deleteTaskComment,
    addPhoto: photosH.addPhoto,
    deletePhoto: photosH.deletePhoto,
    addDocument: documentsH.addDocument,
    deleteDocument: documentsH.deleteDocument,
    addCustomChannel: channelsH.addCustomChannel,
    removeCustomChannel: channelsH.removeCustomChannel,
    addGroupChannel: channelsH.addGroupChannel,
    removeGroupChannel: channelsH.removeGroupChannel,
    renameChannel: channelsH.renameChannel,
    updateCustomChannel: channelsH.updateCustomChannel,
    addChannelMember: channelsH.addChannelMember,
    removeChannelMember: channelsH.removeChannelMember,
    pinChannel: channelsH.pinChannel,
    unpinChannel: channelsH.unpinChannel,
    hideDmChannel: channelsH.hideDmChannel,
    unhideDmChannel: channelsH.unhideDmChannel,
    maxPinnedChannels: channelsH.maxPinnedChannels,
    getOrCreateDMChannel: channelsH.getOrCreateDMChannel,
    fetchOlderMessages: messagesH.fetchOlderMessages,
    fetchChannelMessages: messagesH.fetchChannelMessages,
    refreshChannelMessages: messagesH.refreshChannelMessages,
    unreadCount,
    stats,
    addVisite: visitesH.addVisite,
    updateVisite: visitesH.updateVisite,
    deleteVisite: visitesH.deleteVisite,
    attachReservesToVisite: visitesH.attachReservesToVisite,
    unlinkReservesFromVisite: visitesH.unlinkReservesFromVisite,
    linkReserveToVisite: visitesH.linkReserveToVisite,
    addLot: lotsH.addLot,
    updateLot: lotsH.updateLot,
    deleteLot: lotsH.deleteLot,
    addOpr: oprsH.addOpr,
    updateOpr: oprsH.updateOpr,
    deleteOpr: oprsH.deleteOpr,
    batchUpdateReserves: reservesH.batchUpdateReserves,
    addSitePlanVersion: chantiersH.addSitePlanVersion,
    migrateReservesToPlan,
    realtimeConnected: messagesH.realtimeConnected,
    isOfflineSession: authH.isOfflineSession,
  }), [
    visibleReserves, deletedReserves, companiesH.companies, tasksH.tasks,
    visibleDocuments, visiblePhotos, messagesH.messages,
    lastReadByChannel, isLoading, profilesH.profiles,
    channelsH.generalChannels, channelsH.customChannels,
    channelsH.groupChannels, channelsH.persistedDmChannels,
    channelsH.pinnedChannelIds, channelsH.channelMembersOverride,
    channelsH.hiddenDmChannelIds,
    chantiersH.chantiers, chantiersH.sitePlans,
    activeChantierId, visitesH.visites, lotsH.lots, oprsH.oprs,
    allChannels, unreadByChannel, notification, activeChantier,
    addChantierWithChannel, deleteChantierWithChannel, chantiersH.updateChantier,
    setActiveChantier, chantiersH.addSitePlan, chantiersH.updateSitePlan,
    chantiersH.deleteSitePlan, reservesH.addReserve, reservesH.updateReserve,
    reservesH.updateReserveFields, reservesH.deleteReserve, reservesH.restoreReserve, reservesH.permanentlyDeleteReserve,
    updateReserveStatusWithNotif, reservesH.archiveReserve, reservesH.unarchiveReserve, reservesH.addComment, reservesH.updateComment, reservesH.deleteComment,
    companiesH.addCompany, companiesH.updateCompanyWorkers,
    companiesH.updateCompanyFull, companiesH.deleteCompany,
    companiesH.updateCompanyHours, reload, setCurrentUser,
    addMessage, messagesH.addNotificationMessage,
    messagesH.deleteMessage, messagesH.updateMessage,
    messagesH.toggleReaction, messagesH.markMessagesRead,
    setChannelRead, setActiveChannelId, dismissNotification,
    tasksH.addTask, tasksH.updateTask, tasksH.deleteTask,
    tasksH.addTaskComment, tasksH.updateTaskComment, tasksH.deleteTaskComment,
    photosH.addPhoto, photosH.deletePhoto,
    documentsH.addDocument, documentsH.deleteDocument,
    channelsH.addCustomChannel, channelsH.removeCustomChannel,
    channelsH.addGroupChannel, channelsH.removeGroupChannel,
    channelsH.renameChannel, channelsH.updateCustomChannel,
    channelsH.addChannelMember, channelsH.removeChannelMember,
    channelsH.pinChannel, channelsH.unpinChannel,
    channelsH.hideDmChannel, channelsH.unhideDmChannel,
    channelsH.maxPinnedChannels, channelsH.getOrCreateDMChannel,
    messagesH.fetchOlderMessages, messagesH.fetchChannelMessages,
    messagesH.refreshChannelMessages, unreadCount, stats,
    visitesH.addVisite, visitesH.updateVisite, visitesH.deleteVisite,
    visitesH.attachReservesToVisite, visitesH.unlinkReservesFromVisite, visitesH.linkReserveToVisite, lotsH.addLot, lotsH.updateLot,
    lotsH.deleteLot, oprsH.addOpr, oprsH.updateOpr, oprsH.deleteOpr,
    reservesH.batchUpdateReserves, chantiersH.addSitePlanVersion,
    migrateReservesToPlan, messagesH.realtimeConnected,
    authH.isOfflineSession,
  ]);

  return (
    <AppTabBadgesContext.Provider value={tabBadges}>
      <AppContext.Provider value={value}>{children}</AppContext.Provider>
    </AppTabBadgesContext.Provider>
  );
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppContext must be used within AppProvider');
  return ctx;
}

export const useApp = useAppContext;

export function useAppTabBadges(): AppTabBadgesValue {
  return useContext(AppTabBadgesContext);
}

export { AppContext };
