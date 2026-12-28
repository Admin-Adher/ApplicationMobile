import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { useTranslation } from 'react-i18next';
import { C } from '../constants/colors';
import type { Reserve, User } from '../constants/types';
import { supabaseRestRpc } from '../lib/supabaseRest';
import { coverDiagnostic, type CoverResult } from '../lib/reserveCoverDiagnostic';

export default function AndroidCoverDiagnostic({ owner, reserves, expires }: {
  owner: User; reserves: Reserve[]; expires: number;
}) {
  const { t } = useTranslation();
  const revision = useSyncExternalStore(coverDiagnostic.subscribe, coverDiagnostic.revision);
  const scope = useMemo(() => ({}), [owner, reserves, expires, revision]);
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<{ scope: object; value: CoverResult | 'loading' }>();
  useLayoutEffect(() => {
    const timer = setTimeout(() => {
      active.current?.abort();
      setState(undefined);
    }, Math.max(0, expires - Date.now()));
    return () => { clearTimeout(timer); active.current?.abort(); active.current = null; };
  }, [scope, expires]);

  async function inspect() {
    active.current?.abort();
    const ctrl = new AbortController();
    active.current = ctrl;
    const current = () => !ctrl.signal.aborted && active.current === ctrl && Date.now() < expires;
    if (!current()) return;
    setState({ scope, value: 'loading' });
    const timer = setTimeout(() => {
      if (current()) setState({ scope, value: 'unavailable' });
      ctrl.abort();
    }, 10000);
    try {
      const value = await coverDiagnostic.check(owner, reserves, revision, {
        current,
        async profile() {
          const result = await supabaseRestRpc('get_profile_for_current_user', {}, { signal: ctrl.signal });
          return result.error ? null : result.data;
        },
        documentDirectory: FileSystem.documentDirectory,
        list: FileSystem.readDirectoryAsync,
      });
      if (value && current()) setState({ scope, value });
    } finally { clearTimeout(timer); }
  }

  if (Date.now() >= expires) return null;
  const result = state?.scope === scope ? state.value : undefined;
  return (
    <View style={{ marginTop: 12 }}>
      <TouchableOpacity onPress={inspect} disabled={result === 'loading'} accessibilityRole="button"
        style={{ minHeight: 44, justifyContent: 'center', padding: 10, borderRadius: 8, backgroundColor: C.primaryBg }}>
        <Text style={{ color: C.primary, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>
          {t('settings.diagnostic.checkCovers')}
        </Text>
      </TouchableOpacity>
      {result && <Text accessibilityLiveRegion="polite" style={{ color: C.textSub, marginTop: 8, fontSize: 13, lineHeight: 19 }}>
        {result === 'loading' ? t('settings.diagnostic.checking')
          : result === 'unavailable' ? t('settings.diagnostic.coversUnavailable')
          : result.total === 0 ? t('settings.diagnostic.noCovers')
          : t('settings.diagnostic.coverMatches', { matched: result.matched, total: result.total })}
      </Text>}
    </View>
  );
}
