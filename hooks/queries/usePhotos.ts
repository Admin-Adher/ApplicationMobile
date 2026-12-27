import { startupListRead, wakeRead } from '@/lib/androidWakeReceipt';
import { useNativePlanWriteScopeV3 } from '@/lib/useNativePlanWriteScopeV3';
import { linkedOrUnknownPhoto } from '@/lib/nativePlanCommandsV3';
import { Alert } from 'react-native';
import { useIsRestoring, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { useNetwork } from '@/context/NetworkContext';
import { queryKeys } from '@/lib/queryKeys';
import { toPhoto } from '@/lib/mappers';
import { Photo } from '@/constants/types';
import { useStartupDelay } from '@/hooks/useStartupDelay';
import { mergeWithCache, readCache, writeCache, pendingIdsForTable, isSupabaseSessionValid } from '@/lib/offlineCache';
import { uploadLocalPhotosInPayload } from '@/lib/storage';

const PHOTOS_CACHE_KEY = 'buildtrack_photos_cache_v1';

export function usePhotos() {
  const { user } = useAuth();
  const planSqlBlocked = useNativePlanWriteScopeV3(user);
  const userId = user?.id;
  const { isOnline, enqueueOperation, queue, queueLoaded } = useNetwork();
  const queryClient = useQueryClient();
  const isOnlineRef = useRef(isOnline);
  useEffect(() => { isOnlineRef.current = isOnline; }, [isOnline]);
  const queueRef = useRef(queue);
  useEffect(() => { queueRef.current = queue; }, [queue]);
  const startupReady = useStartupDelay(!!user);

  const restoring = useIsRestoring();
  useEffect(() => {
    if (!userId || restoring) return;
    const key = queryKeys.photos();
    const snapshot = queryClient.getQueryData<Photo[]>(key);
    // This effect only prunes restored rows. The normal query still reads
    // the offline cache even on a first launch or without a connection.
    if (!snapshot?.length) return;
    let cancelled = false;
    readCache<Photo>(PHOTOS_CACHE_KEY, userId).then(manualCached => {
      if (cancelled || !manualCached?.length || queryClient.getQueryData(key) !== snapshot) return;
      const manualIds = new Set(manualCached.map(p => p.id));
      if (snapshot.some(p => !manualIds.has(p.id))) {
        queryClient.setQueryData<Photo[]>(key, snapshot.filter(p => manualIds.has(p.id)));
      }
    });
    return () => { cancelled = true; };
  }, [userId, restoring, queryClient]);

  const query = useQuery({
    queryKey: queryKeys.photos(),
    queryFn: async ({ signal }): Promise<Photo[]> => {
      let cached = await readCache<Photo>(PHOTOS_CACHE_KEY, userId);
      const rqCached = queryClient.getQueryData<Photo[]>(queryKeys.photos());
      if (!cached && rqCached?.length) cached = rqCached;

      // No backend (mock mode)
      if (!isSupabaseConfigured) {
        return cached ?? [];
      }
      if (!(await isSupabaseSessionValid())) return cached ?? [];
      if (!queueLoaded || signal.aborted) return cached ?? [];

      // Try online fetch; merge with cache to keep local-only (offline-created) items.
      try {
        // RLS already scopes photos by organization and by linked reserve.
        // Avoid a direct organization_id filter so legacy reserve photos with a
        // null organization_id still sync correctly.
        const q = ((supabase as any).from('photos') as any).select('*').order('taken_at', { ascending: false });
        const startup = startupListRead(queryClient, user, queryKeys.photos(), signal);
        const confirm = wakeRead(queryClient, user, queryKeys.photos(), signal);
        const { data, error } = await q.abortSignal(signal);
        if (signal.aborted) return cached ?? [];
        if (error) throw error;
        const fresh = (data ?? []).map(toPhoto).filter((photo: Photo) => !photo.deletedAt);
        const pendingIds = pendingIdsForTable(queueRef.current ?? [], 'photos');
        const merged = mergeWithCache<Photo>(fresh, cached, pendingIds, { queueLoaded });
        await writeCache(PHOTOS_CACHE_KEY, merged, userId);
        if (Array.isArray(data) && !queueRef.current?.length) { confirm?.(); startup?.(); }
        return merged;
      } catch (err) {
        if (signal.aborted) return cached ?? [];
        // If fetch fails (offline), fall back to cache.
        console.warn(`[usePhotos] fetch failed, using cache`, err);
        return cached ?? [];
      }
    },
    enabled: !!user && user.role !== 'magasinier' && startupReady,
  });

  const persist = useCallback((photos: Photo[]) => {
    writeCache(PHOTOS_CACHE_KEY, photos, userId);
  }, [userId]);

  const addPhoto = useCallback(async (p: Photo) => {
    if (p.reserveId && planSqlBlocked()) {
      Alert.alert('Ajout suspendu', 'Les photos de réserves ne sont pas modifiables sur ce chantier.');
      return;
    }
    const orgId = user?.organizationId ?? null;
    queryClient.setQueryData<Photo[]>(queryKeys.photos(), old => {
      if ((old ?? []).some(x => x.id === p.id)) return old ?? [];
      return [p, ...(old ?? [])];
    });
    persist(queryClient.getQueryData<Photo[]>(queryKeys.photos()) ?? []);
    const payload = {
      id: p.id, comment: p.comment, location: p.location,
      taken_at: p.takenAt, taken_by: p.takenBy, color_code: p.colorCode, uri: p.uri ?? null,
      reserve_id: p.reserveId ?? null, organization_id: orgId,
    };
    if (!isOnlineRef.current && isSupabaseConfigured) {
      enqueueOperation({ table: 'photos', op: 'insert', data: payload });
      return;
    }
    if (isSupabaseConfigured) {
      // Upload the local file to Supabase Storage first; if that fails,
      // queue the row for a later sync attempt instead of pushing a broken
      // local URI into the photos table.
      const prep = await uploadLocalPhotosInPayload('photos', payload);
      if (!prep.allOk) {
        console.warn('[sync] addPhoto: upload failed, queuing for later sync');
        enqueueOperation({ table: 'photos', op: 'insert', data: payload });
        return;
      }
      const finalPayload = prep.data!;
      if (prep.hadLocal && typeof finalPayload.uri === 'string') {
        queryClient.setQueryData<Photo[]>(queryKeys.photos(), old =>
          (old ?? []).map(photo => photo.id === p.id ? { ...photo, uri: finalPayload.uri } : photo)
        );
        persist(queryClient.getQueryData<Photo[]>(queryKeys.photos()) ?? []);
      }
      const { error } = await (supabase as any).from('photos').insert(finalPayload);
      if (error) {
        console.warn('[sync] addPhoto error, queuing for retry:', error.message);
        enqueueOperation({ table: 'photos', op: 'insert', data: finalPayload });
      }
    }
  }, [queryClient, user, isOnlineRef, enqueueOperation, persist, planSqlBlocked]);

  const deletePhoto = useCallback(async (id: string) => {
    const prev = queryClient.getQueryData<Photo[]>(queryKeys.photos()) ?? [];
    const pilot = planSqlBlocked();
    if (pilot && linkedOrUnknownPhoto(prev, id)) {
      Alert.alert('Suppression suspendue', 'Vérifiez que la photo est présente dans la galerie et sans lien avec une réserve.');
      return;
    }
    const removeCached = () => {
      const next = prev.filter(p => p.id !== id);
      queryClient.setQueryData<Photo[]>(queryKeys.photos(), next);
      persist(next);
    };
    // The pilot outbox rechecks the row at dispatch. Removing it here
    // would turn our own valid offline action into an unverified delete.
    if (!pilot) removeCached();
    if (!isOnlineRef.current && isSupabaseConfigured) {
      enqueueOperation({ table: 'photos', op: 'delete', filter: { column: 'id', value: id }, data: { deleted_reason: 'mobile_offline_delete_photo' } });
      return;
    }
    if (isSupabaseConfigured) {
      const { error } = await (supabase as any).rpc('soft_delete_photo', {
        p_photo_id: id,
        p_reason: 'mobile_delete_photo',
      });
      if (error) {
        console.warn('[sync] deletePhoto error, queuing for retry:', error.message);
        enqueueOperation({ table: 'photos', op: 'delete', filter: { column: 'id', value: id }, data: { deleted_reason: 'mobile_delete_photo' } });
      } else if (pilot && queryClient.getQueryData<Photo[]>(queryKeys.photos()) === prev) {
        removeCached();
      }
    }
  }, [queryClient, isOnlineRef, enqueueOperation, persist, planSqlBlocked]);

  return {
    photos: query.data ?? [],
    isLoadingPhotos: query.isLoading,
    addPhoto,
    deletePhoto,
    invalidatePhotos: () => queryClient.invalidateQueries({ queryKey: queryKeys.photos() }),
  };
}
