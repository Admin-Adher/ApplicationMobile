import { wakeSubscriptionRecovery } from '@/lib/wakeSubscriptions';
import { nativeSyncV2 } from '@/lib/nativeSyncV2';
import { wakeMessages, messageSubscription } from '@/lib/androidWakeReceipt';
import * as Crypto from 'expo-crypto';
import { projectMessageReactions } from '@/lib/messageReactions';
import { showAlert } from '@/lib/appAlert';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { planWakeRefresh } from '@/lib/planWakeRefresh';
import { AppState, AppStateStatus, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { useNetwork } from '@/context/NetworkContext';
import { Message } from '@/constants/types';
import { genId, nowTimestampFR } from '@/lib/utils';
import { toMessage, fromMessage, isSameUserName, normalizeMessageReadBy, getMessageTimeMs } from '@/lib/mappers';
import { isSupabaseSessionValid } from '@/lib/offlineCache';
import { triggerMessagePush } from '@/lib/push/client';

const MOCK_MESSAGES_KEY = 'buildtrack_mock_messages_v2';
const MESSAGES_CACHE_PREFIX = 'buildtrack_messages_cache_v1_';
const READ_RECEIPT_SYNC_LIMIT = 300;
const MAX_MESSAGES_PER_CHANNEL_CACHE = 220;
const MAX_TOTAL_MESSAGES_CACHE = 2500;

function sortMessagesAsc(a: Message, b: Message): number {
  const timeDiff = getMessageTimeMs(a) - getMessageTimeMs(b);
  return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id);
}

function trimMessagesForClient(input: Message[]): Message[] {
  const byChannel = new Map<string, Message[]>();
  const protectedMessages: Message[] = [];

  for (const msg of input) {
    if (!msg.channelId) {
      protectedMessages.push(msg);
      continue;
    }
    if (msg.isPinned) {
      protectedMessages.push(msg);
    }
    const arr = byChannel.get(msg.channelId) ?? [];
    arr.push(msg);
    byChannel.set(msg.channelId, arr);
  }

  const keep = new Map<string, Message>();
  for (const msg of protectedMessages) keep.set(msg.id, msg);

  for (const arr of byChannel.values()) {
    arr.sort((a, b) => {
      const timeDiff = getMessageTimeMs(b) - getMessageTimeMs(a);
      return timeDiff !== 0 ? timeDiff : b.id.localeCompare(a.id);
    });
    for (const msg of arr.slice(0, MAX_MESSAGES_PER_CHANNEL_CACHE)) {
      keep.set(msg.id, msg);
    }
  }

  const trimmed = Array.from(keep.values())
    .sort(sortMessagesAsc)
    .slice(-MAX_TOTAL_MESSAGES_CACHE);
  if (trimmed.length === input.length) return input;
  return trimmed;
}

export function useMessages() {
  const { user } = useAuth();
  const wakeOwner = useRef(user);
  wakeOwner.current = user;
  const { isOnline, enqueueOperation, enqueueOperationDurable, registerReloadHandler, queue } = useNetwork();
  const [messages, setMessages] = useState<Message[]>([]);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [wakeRecent] = useState(planWakeRefresh);
  useLayoutEffect(() => wakeRecent.retire, [wakeRecent, user?.id, user?.role, user?.organizationId]);

  const userNameRef = useRef<string>(user?.name ?? '');
  useEffect(() => { userNameRef.current = user?.name ?? ''; }, [user?.name]);

  useEffect(() => {
    const myName = user?.name ?? '';
    if (!myName) return;
    setMessages(prev => trimMessagesForClient(prev.map(m => {
      const readBy = normalizeMessageReadBy(m.readBy);
      const isMe = isSameUserName(m.sender, myName);
      const hasRead = isMe || readBy.some((u: string) => isSameUserName(u, myName));
      const readByChanged = JSON.stringify(readBy) !== JSON.stringify(m.readBy ?? []);
      if (m.isMe === isMe && m.read === hasRead && !readByChanged) return m;
      return { ...m, isMe, read: hasRead, readBy };
    })));
  }, [user?.name]);
  // Bug 7: track orgId for filtering messages by organization
  const orgIdRef = useRef<string | null>(user?.organizationId ?? null);
  useEffect(() => { orgIdRef.current = user?.organizationId ?? null; }, [user?.organizationId]);

  const isOnlineRef = useRef(isOnline);
  useEffect(() => { isOnlineRef.current = isOnline; }, [isOnline]);

  const loadedChannelIdsRef = useRef<Set<string>>(new Set());
  const dmUpsertPromisesRef = useRef<Map<string, Promise<void>>>(new Map());
  const messagesRef = useRef<Message[]>(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const realtimeWasConnectedRef = useRef(false);
  // Bug 4: callback ref for AppContext to receive incoming messages without duplicate realtime subscription
  const incomingMessageHandlerRef = useRef<((msg: Message, raw: any) => void) | null>(null);

  // A socket restart is not a new account. On Android keep the live list
  // (including offline work) instead of clearing it and rereading a possibly
  // older 2,500-message disk snapshot while the same account reconnects.
  const hydrateSequence = (Platform.OS === 'android' || nativeSyncV2) ? 0 : reconnectSeq;
  useEffect(() => {
    if (!user) return;
    // Clear stale messages from previous account immediately
    setMessages([]);
    loadedChannelIdsRef.current.clear();
    if (user.role === 'magasinier') return;
    // Bug 6: namespace cache by userId so different accounts don't share cached messages
    const cacheKey = isSupabaseConfigured ? MESSAGES_CACHE_PREFIX + user.id : MOCK_MESSAGES_KEY;
    let live = true;
    AsyncStorage.getItem(cacheKey).then(raw => {
      if (live && raw) {
        try {
          const cached: Message[] = JSON.parse(raw);
          // Bug 3 (already fixed): recalculate isMe based on current user
          const currentUserName = userNameRef.current;
          const fixed = cached.map(m => ({
            ...m,
            readBy: normalizeMessageReadBy(m.readBy),
            isMe: currentUserName ? isSameUserName(m.sender, currentUserName) : m.isMe,
            // Recompute read from readBy + isMe so it's consistent with toMessage
            read: currentUserName
              ? (isSameUserName(m.sender, currentUserName) || normalizeMessageReadBy(m.readBy).some((u: string) => isSameUserName(u, currentUserName)))
              : m.read,
          }));
          setMessages(trimMessagesForClient(fixed));
        } catch {}
      }
    }).catch(() => {});
    if (isSupabaseConfigured) loadRecentMessages();
    return () => { live = false; };
  }, [user?.id, user?.role, hydrateSequence]);

  async function loadRecentMessages() {
    const current = wakeRecent.current();
    if (!isSupabaseConfigured || !user || user.role === 'magasinier') return;
    // Guard: don't hit Supabase with an expired JWT — it returns [] under RLS
    // and would clear all cached messages. Also avoids a pointless round-trip.
    if (!(await isSupabaseSessionValid()) || !current()) return;
    try {
      // Bug 7: filter by organization_id when available to avoid cross-org messages
      let query = supabase
        .from('messages')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(300);
      const orgId = orgIdRef.current;
      if (orgId) query = query.eq('organization_id', orgId);
      // A new authorized post-write or recovery read supersedes an
      // unsent wake, never an older request sent before reconnection.
      wakeRecent.cancel();
      const confirm = wakeMessages(user);
      const { data, error } = await query;
      if (!current()) return;
      if (error) {
        console.warn('[useMessages] loadRecentMessages error:', error.code, error.message);
        return;
      }
      if (data && data.length > 0) {
        const userName = userNameRef.current;
        const msgs = data.map((r: any) => toMessage(r, userName));
        setMessages(prev => {
          if (!current()) return prev;
          // Merge: prefer fresh Supabase data for existing messages
          // (readBy, read, reactions may have changed server-side)
          // but keep cached-only messages (offline creates, older than 200 limit)
          const freshMap = new Map(msgs.map(m => [m.id, m]));
          let changed = false;
          const updated = prev.map(m => {
            const fresh = freshMap.get(m.id);
            if (!fresh) return m;
            freshMap.delete(m.id);
            changed = true;
            return { ...m, ...fresh };
          });
          const newOnes = Array.from(freshMap.values());
          if (!changed && newOnes.length === 0) return prev;
          const merged = [...updated, ...newOnes];
          merged.sort((a, b) => {
            const timeDiff = getMessageTimeMs(a) - getMessageTimeMs(b);
            return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id);
          });
          return trimMessagesForClient(merged);
        });
      } else {
        console.warn('[useMessages] loadRecentMessages returned empty. data:', data);
      }
      if (Array.isArray(data)) confirm?.();
    } catch (err) {
      console.warn('[useMessages] loadRecentMessages exception:', err);
    }
  }

  // Persistance locale : mock mode ET cache Supabase (pour fonctionnement hors ligne)
  // Bug 6: namespace cache by userId
  useEffect(() => {
    const timer = setTimeout(() => {
      const userId = user?.id;
      if (!userId) return;
      const key = isSupabaseConfigured ? MESSAGES_CACHE_PREFIX + userId : MOCK_MESSAGES_KEY;
      AsyncStorage.setItem(key, JSON.stringify(trimMessagesForClient(messages))).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [messages, user?.id]);

  // Garde une ref vers loadRecentMessages pour l'appeler depuis le callback de reconnexion
  const loadRecentMessagesRef = useRef<() => void>(() => {});
  loadRecentMessagesRef.current = () => { loadRecentMessages(); };

  useEffect(() => {
    if (!isSupabaseConfigured || !user || user.role === 'magasinier') return;

    const channelName = `messages-realtime-v2-${user.id}`;
    const watched = messageSubscription(user);
    const globalSub = supabase
      .channel(channelName)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload: any) => {
        const userName = userNameRef.current;
        const msg = toMessage(payload.new, userName);
        // Filter: only accept messages for channels we should see
        // (RLS already filters server-side, but this is a safety net)
        const orgId = orgIdRef.current;
        const incomingOrgId = payload.new.organization_id;
        if (orgId && incomingOrgId && incomingOrgId !== orgId) return;
        setMessages(prev => {
          if (prev.find(m => m.id === msg.id)) return prev;
          return trimMessagesForClient([...prev, msg]);
        });
        // Bug 4: notify AppContext of incoming message (replaces duplicate realtime subscription)
        if (incomingMessageHandlerRef.current) {
          incomingMessageHandlerRef.current(msg, payload.new);
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (payload: any) => {
        const userName = userNameRef.current;
        const incoming = toMessage(payload.new, userName);
        if (incoming.isMe) {
          setMessages(prev => {
            const current = prev.find(m => m.id === incoming.id);
            if (current) {
              const reactionsChanged = JSON.stringify(incoming.reactions) !== JSON.stringify(current.reactions);
              const readByChanged = (incoming.readBy?.length ?? 0) !== (current.readBy?.length ?? 0);
              if (!reactionsChanged && !readByChanged) return prev;
            }
            return prev.map(m => m.id === incoming.id ? incoming : m);
          });
        } else {
          setMessages(prev => prev.map(m => m.id === incoming.id ? incoming : m));
        }
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, (payload: any) => {
        setMessages(prev => prev.filter(m => m.id !== payload.old.id));
      })
      .subscribe((status: string) => {
        watched.status(status);
        const isNowConnected = status === 'SUBSCRIBED';
        setRealtimeConnected(isNowConnected);
        // Reconnexion : recharger les messages manqués pendant la déconnexion
        // An unsent foreground read will include the gap. A read already
        // in flight cannot cover it, so reconnect immediately as before.
        if (isNowConnected && realtimeWasConnectedRef.current && !wakeRecent.pending()) {
          console.log('[useMessages] Realtime reconnected — reloading recent messages');
          loadRecentMessagesRef.current();
        }
        if (isNowConnected) {
          realtimeWasConnectedRef.current = true;
        }
      });

    return () => { watched.close(); supabase.removeChannel(globalSub); };
  }, [user?.id, user?.role, reconnectSeq, wakeRecent]);

  const addMessage = useCallback((
    channelId: string,
    content: string,
    options: Partial<Pick<Message, 'replyToId' | 'replyToContent' | 'replyToSender' | 'attachmentUri' | 'mentions' | 'reserveId' | 'linkedItemType' | 'linkedItemId' | 'linkedItemTitle'>> = {},
    sender = 'Moi',
    getDmUpsertPromise?: (id: string) => Promise<void> | undefined,
  ) => {
    const ts = nowTimestampFR();
    const actualSender = userNameRef.current || sender;
    const msg: Message = {
      id: genId(), channelId, sender: actualSender, content, timestamp: ts,
      type: 'message', read: true, isMe: true,
      reactions: {}, isPinned: false, readBy: [actualSender], mentions: options.mentions ?? [],
      replyToId: options.replyToId, replyToContent: options.replyToContent,
      replyToSender: options.replyToSender, attachmentUri: options.attachmentUri,
      reserveId: options.reserveId,
      linkedItemType: options.linkedItemType,
      linkedItemId: options.linkedItemId,
      linkedItemTitle: options.linkedItemTitle,
      dbCreatedAt: new Date().toISOString(),
    };
    setMessages(prev => trimMessagesForClient([...prev, msg]));
    if (isSupabaseConfigured) {
      // Bug 7: include organization_id in insert data
      const insertData = { ...fromMessage(msg), organization_id: orgIdRef.current ?? null };
      if (!isOnlineRef.current) {
        enqueueOperation({ table: 'messages', op: 'insert', data: insertData });
        return;
      }
      const pendingUpsert = channelId.startsWith('dm-') && getDmUpsertPromise
        ? getDmUpsertPromise(channelId)
        : undefined;
      const doInsert = () => {
        (supabase as any).from('messages').insert(insertData).then(({ error }: { error: any }) => {
          if (error) {
            console.warn('[sync] addMessage error:', error.code, error.message, error.details);
            enqueueOperation({ table: 'messages', op: 'insert', data: insertData });
          } else {
            triggerMessagePush(msg.id, channelId);
          }
        }).catch((err: any) => {
          console.warn('[sync] addMessage network error:', err?.message ?? err);
          enqueueOperation({ table: 'messages', op: 'insert', data: insertData });
        });
      };
      if (pendingUpsert) {
        pendingUpsert.then(doInsert).catch(doInsert);
      } else {
        doInsert();
      }
    }
  }, [enqueueOperation]);

  const deleteMessage = useCallback((id: string) => {
    setMessages(prev => prev.filter(m => m.id !== id));
    if (isSupabaseConfigured) {
      if (!isOnlineRef.current) {
        enqueueOperation({ table: 'messages', op: 'delete', filter: { column: 'id', value: id } });
        return;
      }
      void (async () => {
        try {
          const { error } = await (supabase as any).from('messages').delete().eq('id', id);
          if (error) {
            console.warn('[sync] deleteMessage error:', error.message);
            enqueueOperation({ table: 'messages', op: 'delete', filter: { column: 'id', value: id } });
          }
        } catch (err: any) {
          console.warn('[sync] deleteMessage network error:', err?.message ?? err);
          enqueueOperation({ table: 'messages', op: 'delete', filter: { column: 'id', value: id } });
        }
      })();
    }
  }, [enqueueOperation]);

  const updateMessage = useCallback((msg: Message) => {
    setMessages(prev => prev.map(m => m.id === msg.id ? { ...m, isPinned: msg.isPinned } : m));
    if (isSupabaseConfigured) {
      if (!isOnlineRef.current) {
        enqueueOperation({ table: 'messages', op: 'update', filter: { column: 'id', value: msg.id }, data: { is_pinned: msg.isPinned } });
        return;
      }
      void (async () => {
        try {
          const data = { is_pinned: msg.isPinned };
          const { error } = await (supabase as any).from('messages').update(data).eq('id', msg.id);
          if (error) {
            console.warn('[sync] updateMessage error:', error.message);
            enqueueOperation({ table: 'messages', op: 'update', filter: { column: 'id', value: msg.id }, data });
          }
        } catch (err: any) {
          console.warn('[sync] updateMessage network error:', err?.message ?? err);
          enqueueOperation({ table: 'messages', op: 'update', filter: { column: 'id', value: msg.id }, data: { is_pinned: msg.isPinned } });
        }
      })();
    }
  }, [enqueueOperation]);

  const toggleReaction = useCallback(async (emoji: string, msg: Message, userName: string) => {
    const active = !(msg.reactions[emoji] ?? []).includes(userName);
    if (isSupabaseConfigured) {
      try {
        await enqueueOperationDurable({ table: 'messages', op: 'rpc', data: { id: msg.id }, rpc: {
          fn: 'set_message_reaction', args: { p_operation_id: Crypto.randomUUID(), p_message_id: msg.id, p_emoji: emoji, p_active: active },
        } });
      } catch (error: any) {
        showAlert('Réaction non enregistrée', error?.message ?? 'Enregistrement local non confirmé.');
        return;
      }
    }
    setMessages(prev => prev.map(m => {
      if (m.id !== msg.id) return m;
      const reactions = { ...m.reactions };
      const names = (reactions[emoji] ?? []).filter(name => name !== userName);
      if (active) names.push(userName);
      if (names.length) reactions[emoji] = names; else delete reactions[emoji];
      return { ...m, reactions };
    }));
  }, [enqueueOperationDurable]);

  // Bug 11: markMessagesRead now takes optional channelId to only mark that channel's messages
  const markMessagesRead = useCallback((channelId?: string) => {
    setMessages(prev => prev.map(m => {
      if (channelId && m.channelId !== channelId) return m;
      return { ...m, read: true };
    }));
  }, []);

  const setChannelRead = useCallback((channelId: string, userName: string) => {
    const idsToMark: string[] = [];
    for (let i = messagesRef.current.length - 1; i >= 0 && idsToMark.length < READ_RECEIPT_SYNC_LIMIT; i -= 1) {
      const m = messagesRef.current[i];
      if (m.channelId !== channelId) continue;
      if (m.isMe || isSameUserName(m.sender, userName)) continue;
      const readBy = normalizeMessageReadBy(m.readBy);
      if (readBy.some(name => isSameUserName(name, userName))) continue;
      idsToMark.push(m.id);
    }
    const idsToMarkSet = new Set(idsToMark);
    let unreadIds: string[] = idsToMark;
    setMessages(prev => {
      let changed = false;
      const updated = prev.map(m => {
        if (m.channelId !== channelId) return m;
        if (m.isMe || isSameUserName(m.sender, userName)) {
          if (m.isMe && m.read) return m;
          changed = true;
          return { ...m, isMe: true, read: true };
        }
        const readBy = normalizeMessageReadBy(m.readBy);
        if (readBy.some(name => isSameUserName(name, userName))) {
          if (JSON.stringify(readBy) === JSON.stringify(m.readBy ?? [])) return m;
          changed = true;
          return { ...m, readBy };
        }
        if (!idsToMarkSet.has(m.id)) return m;
        changed = true;
        return { ...m, readBy: [...readBy, userName], read: true };
      });
      return changed ? updated : prev;
    });
    if (isSupabaseConfigured && userName && unreadIds.length > 0) {
      if (!isOnlineRef.current) {
        // Keep the optimistic local read state. Server-side read markers are
        // merged through the RPC when online; queuing read_by would overwrite
        // other users' read state.
        return;
      }
      const BATCH_SIZE = 100;
      for (let i = 0; i < unreadIds.length; i += BATCH_SIZE) {
        const batch = unreadIds.slice(i, i + BATCH_SIZE);
        void (async () => {
          try {
            await (supabase as any).rpc('mark_messages_read_by', {
              p_message_ids: batch, p_user_name: userName,
            });
          } catch {}
        })();
      }
    }
  }, [enqueueOperation]);

  const addNotificationMessage = useCallback((msg: Message) => {
    const normalizedMsg = msg.dbCreatedAt ? msg : { ...msg, dbCreatedAt: new Date().toISOString() };
    setMessages(prev => {
      if (prev.find(m => m.id === normalizedMsg.id)) return prev;
      return trimMessagesForClient([...prev, normalizedMsg]);
    });
    if (isSupabaseConfigured) {
      const insertData = { ...fromMessage(normalizedMsg), organization_id: orgIdRef.current ?? null };
      if (!isOnlineRef.current) {
        enqueueOperation({ table: 'messages', op: 'insert', data: insertData });
        return;
      }
      void (async () => {
        try {
          const { error } = await (supabase as any).from('messages').insert(insertData);
          if (error) {
            console.warn('[sync] addNotificationMessage error:', error.message);
            enqueueOperation({ table: 'messages', op: 'insert', data: insertData });
          }
        } catch (err: any) {
          console.warn('[sync] addNotificationMessage network error:', err?.message ?? err);
          enqueueOperation({ table: 'messages', op: 'insert', data: insertData });
        }
      })();
    }
  }, [enqueueOperation]);

  const fetchOlderMessages = useCallback(async (channelId: string, beforeCreatedAt: string): Promise<boolean> => {
    if (!isSupabaseConfigured) return false;
    try {
      let query = (supabase as any)
        .from('messages').select('*')
        .eq('channel_id', channelId)
        .lt('created_at', beforeCreatedAt)
        .order('created_at', { ascending: false })
        .limit(50);
      const orgId = orgIdRef.current;
      if (orgId) query = query.eq('organization_id', orgId);
      const { data, error } = await query;
      if (error || !data?.length) return false;
      const userName = userNameRef.current;
      const older = (data as any[]).map(r => toMessage(r, userName)).reverse();
      setMessages(prev => {
        const existingIds = new Set(prev.map(m => m.id));
        const newOnes = older.filter(m => !existingIds.has(m.id));
        if (newOnes.length === 0) return prev;
        return trimMessagesForClient([...newOnes, ...prev]);
      });
      return data.length === 50;
    } catch { return false; }
  }, []);

  const fetchChannelMessages = useCallback(async (channelId: string): Promise<void> => {
    if (!isSupabaseConfigured) return;
    if (loadedChannelIdsRef.current.has(channelId)) return;
    loadedChannelIdsRef.current.add(channelId);
    try {
      let query = supabase
        .from('messages').select('*')
        .eq('channel_id', channelId)
        .order('created_at', { ascending: false })
        .limit(50);
      const orgId = orgIdRef.current;
      if (orgId) query = query.eq('organization_id', orgId);
      const { data, error } = await query;
      if (error) { loadedChannelIdsRef.current.delete(channelId); return; }
      const userName = userNameRef.current;
      const msgs = (data ?? []).map((r: any) => toMessage(r, userName)).reverse();
      setMessages(prev => {
        const otherChannel = prev.filter(m => m.channelId !== channelId);
        const newIds = new Set(msgs.map(m => m.id));
        const realtimeExtras = prev.filter(m => m.channelId === channelId && !newIds.has(m.id));
        return trimMessagesForClient([...otherChannel, ...msgs, ...realtimeExtras]);
      });
    } catch { loadedChannelIdsRef.current.delete(channelId); }
  }, []);

  const refreshChannelMessages = useCallback(async (channelId: string): Promise<void> => {
    loadedChannelIdsRef.current.delete(channelId);
    await fetchChannelMessages(channelId);
  }, [fetchChannelMessages]);

  const clearMessages = useCallback(() => {
    setMessages([]);
    loadedChannelIdsRef.current.clear();
  }, []);

  // Recharger les messages quand l'app revient en premier plan
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const recovery = wakeSubscriptionRecovery(() => setReconnectSeq(seq => seq + 1));
    let backgroundAt = 0;
    let lastReconnectAt = 0;
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        const sleptMs = backgroundAt > 0 ? Date.now() - backgroundAt : 0;
        backgroundAt = 0;
        if (sleptMs <= 5000) return;
        if (sleptMs > 5000 && Date.now() - lastReconnectAt > 2000) {
          lastReconnectAt = Date.now();
          if ((Platform.OS === 'android' || nativeSyncV2)) {
            loadedChannelIdsRef.current.clear();
            if (nativeSyncV2) wakeRecent.request(() => loadRecentMessagesRef.current());
            else loadRecentMessagesRef.current();
          }
          recovery.resume(nativeSyncV2 && sleptMs <= 30_000 ? wakeOwner.current : undefined);
        }
      } else if (nextState === 'background' || nextState === 'inactive') {
        recovery.cancel();
        backgroundAt = Date.now();
      }
    });
    return () => { recovery.cancel(); subscription.remove(); };
  }, [wakeRecent]);

  // Enregistrer le handler de rechargement auprès du NetworkContext
  // pour recharger les messages après la synchronisation de la file offline
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    registerReloadHandler(() => { loadRecentMessagesRef.current(); });
  }, [registerReloadHandler]);

  return {
    messages: projectMessageReactions(messages, queue, user?.name ?? ''),
    realtimeConnected,
    addMessage,
    deleteMessage,
    updateMessage,
    toggleReaction,
    markMessagesRead,
    setChannelRead,
    addNotificationMessage,
    fetchOlderMessages,
    fetchChannelMessages,
    refreshChannelMessages,
    reloadMessages: loadRecentMessages,
    clearMessages,
    // Bug 4: expose handler registration so AppContext can receive incoming messages
    registerIncomingMessageHandler: useCallback((handler: ((msg: Message, raw: any) => void) | null) => {
      incomingMessageHandlerRef.current = handler;
    }, []),
    // Bug 12: setLastRead now actually persists the map
    setLastRead: useCallback((map: Record<string, string>) => {
      AsyncStorage.setItem('lastReadByChannel', JSON.stringify(map)).catch(() => {});
    }, []),
  };
}
