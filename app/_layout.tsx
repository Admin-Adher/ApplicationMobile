import { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Platform, LogBox, Animated } from 'react-native';
import LoadingScreen from '@/components/LoadingScreen';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Stack, useRouter, useSegments } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary as AppErrorBoundary } from '@/components/ErrorBoundary';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { Ionicons } from '@expo/vector-icons';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import '@/lib/i18n';

import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { queryClient } from '@/lib/queryClient';
import { asyncStoragePersister } from '@/lib/queryPersister';
import { ADMIN_HOME_ROUTE, canAdminRestoreTab, canConducteurRestoreTab, canWarehouseRoleAccessRootSegment, isConducteurRole, isOrgAdminRole, isPlatformAdminRole, isWarehouseRole, SUPERADMIN_HOME_ROUTE, WAREHOUSE_HOME_ROUTE } from '@/lib/roleNavigation';
import { AppProvider, useApp } from '@/context/AppContext';
import { AppAlertHost } from '@/lib/appAlert';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { SettingsProvider } from '@/context/SettingsContext';
import { IncidentsProvider } from '@/context/IncidentsContext';
import { PointageProvider } from '@/context/PointageContext';
import { ReglementaireProvider } from '@/context/ReglementaireContext';
import { SubscriptionProvider } from '@/context/SubscriptionContext';
import { SupportSessionProvider, useSupportSession } from '@/context/SupportSessionContext';
import InspectionQueueWorker from '@/components/inspection/InspectionQueueWorker';
import { NetworkProvider } from '@/context/NetworkContext';
import { NotificationsProvider } from '@/context/NotificationsContext';
import { NotificationPreferencesProvider } from '@/context/NotificationPreferencesContext';
import { PushNotificationsProvider } from '@/context/PushNotificationsContext';
import { LanguageProvider } from '@/context/LanguageContext';
import NotificationBanner from '@/components/NotificationBanner';
import OfflineBanner from '@/components/OfflineBanner';
import OtaUpdateBanner from '@/components/OtaUpdateBanner';
import ConflictModal from '@/components/ConflictModal';
import ChantierSwitcherSheet from '@/components/ChantierSwitcherSheet';
import SessionExpiredModal from '@/components/SessionExpiredModal';
import MandatoryUpdateGate from '@/components/MandatoryUpdateGate';
import { loadBundledPdfJsSources } from '@/lib/pdfjsAsset';

function reloadApp() {
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.reload();
}

if (Platform.OS === 'web') {
  LogBox.ignoreLogs([
    "Couldn't find real values for `KeyboardContext`",
    'useNativeDriver is not supported',
    '"shadow*" style props are deprecated',
  ]);
}

if (Platform.OS !== 'web') {
  SplashScreen.preventAutoHideAsync();
}

function SafeKeyboardProvider({ children }: { children: React.ReactNode }) {
  if (Platform.OS === 'web') {
    return <>{children}</>;
  }
  try {
    const { KeyboardProvider } = require('react-native-keyboard-controller');
    return <KeyboardProvider>{children}</KeyboardProvider>;
  } catch {
    return <>{children}</>;
  }
}

export function ErrorBoundary({ error, retry }: { error: Error; retry: () => void }) {
  const { t } = useTranslation();
  const handleRestart = () => {
    if (Platform.OS !== 'web') {
      retry();
    } else {
      reloadApp();
    }
  };
  const title = error?.name ? `${error.name}` : t('common.error');
  const message = error?.message ?? t('app.startupUnknownError');
  const stack = (error as any)?.stack ? String((error as any).stack) : '';
  const stackPreview = stack.length > 1200 ? stack.slice(0, 1200) + '\n…' : stack;
  return (
    <View style={eb.container}>
      <Text style={eb.title}>{t('app.unexpectedError')}</Text>
      <Text style={eb.message}>{title}</Text>
      <Text style={eb.message}>{message}</Text>
      {stackPreview ? <Text style={eb.stack}>{stackPreview}</Text> : null}
      <TouchableOpacity style={eb.button} onPress={handleRestart}>
        <Text style={eb.buttonText}>{t('app.restart')}</Text>
      </TouchableOpacity>
    </View>
  );
}

const eb = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F1117', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 },
  title: { fontSize: 20, fontWeight: '700', color: '#FFFFFF', textAlign: 'center' },
  message: { fontSize: 13, color: '#9CA3AF', textAlign: 'center', lineHeight: 20 },
  stack: { fontSize: 11, color: '#6B7280', textAlign: 'left', lineHeight: 16, alignSelf: 'stretch' },
  button: { backgroundColor: '#1D4ED8', paddingVertical: 14, paddingHorizontal: 32, borderRadius: 12, marginTop: 8 },
  buttonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
});

const LAST_TAB_KEY = 'buildtrack_last_tab';
const APP_LOADING_OVERLAY_MAX_MS = 2500;

function AuthGuard({ children, fontsLoaded }: { children: React.ReactNode; fontsLoaded: boolean }) {
  const { isAuthenticated, isLoading: authLoading, user } = useAuth();
  const { isLoading: appLoading } = useApp();
  const { session: supportSession, ready: supportReady, exit: exitSupport } = useSupportSession();
  const segments = useSegments();
  const router = useRouter();
  const hasRestoredTab = useRef(false);
  const [appOverlayTimedOut, setAppOverlayTimedOut] = useState(false);

  useEffect(() => {
    if (!appLoading) {
      setAppOverlayTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setAppOverlayTimedOut(true), APP_LOADING_OVERLAY_MAX_MS);
    return () => clearTimeout(timer);
  }, [appLoading]);

  const shouldBlockForAppData = isAuthenticated && appLoading && !appOverlayTimedOut;
  const routeBlocking = authLoading || shouldBlockForAppData;
  // Auth and startup data own the overlay lifetime. A cosmetic minimum made
  // every warm start slower even when the user-scoped cache was already ready.
  const isLoading = routeBlocking;

  // ── Overlay fade logic ───────────────────────────────────────────────────
  const [overlayMounted, setOverlayMounted] = useState(true);
  const overlayOpacity  = useRef(new Animated.Value(1)).current;
  const overlayStateRef = useRef<'visible' | 'fading-out' | 'hidden'>('visible');

  // Main loading → overlay orchestration
  useEffect(() => {
    const state = overlayStateRef.current;

    // Loading restarted (startup/foreground refresh) -> show the overlay
    // immediately. No fade-in here: even one transparent frame lets stale
    // cached data appear underneath.
    if (isLoading && (state === 'hidden' || state === 'fading-out' || !overlayMounted)) {
      overlayOpacity.stopAnimation();
      overlayOpacity.setValue(1);
      overlayStateRef.current = 'visible';
      if (!overlayMounted) setOverlayMounted(true);
      return;
    }

    // Data ready → fade out
    if (!isLoading && overlayMounted && state === 'visible') {
      overlayStateRef.current = 'fading-out';
      Animated.timing(overlayOpacity, {
        toValue: 0,
        duration: 480,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          overlayStateRef.current = 'hidden';
          setOverlayMounted(false);
        }
      });
    }

  }, [isLoading, overlayMounted]);

  // Reset tab-restore flag on each new login so the saved tab is honoured
  const prevAuthenticated = useRef(isAuthenticated);
  useEffect(() => {
    if (!prevAuthenticated.current && isAuthenticated) {
      hasRestoredTab.current = false;
    }
    prevAuthenticated.current = isAuthenticated;
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated || routeBlocking || isWarehouseRole(user?.role)) return;
    const routeSegments = segments as string[];
    const seg0 = routeSegments[0];
    const seg1 = routeSegments[1];
    if (seg0 === '(tabs)') {
      const tab = seg1 ? `/(tabs)/${seg1}` : '/(tabs)';
      AsyncStorage.setItem(LAST_TAB_KEY, tab).catch(() => {});
    }
  }, [segments, isAuthenticated, routeBlocking, user?.role]);

  useEffect(() => {
    if (routeBlocking || !isAuthenticated || hasRestoredTab.current || !supportReady) return;
    hasRestoredTab.current = true;
    if (isWarehouseRole(user?.role)) return;
    AsyncStorage.getItem(LAST_TAB_KEY).then((savedTab) => {
      if (isPlatformAdminRole(user?.role)) {
        if (supportSession) return;
        router.replace(SUPERADMIN_HOME_ROUTE as any);
        return;
      }
      if (isOrgAdminRole(user?.role)) {
        if (savedTab && canAdminRestoreTab(savedTab) && savedTab !== ADMIN_HOME_ROUTE) {
          router.replace(savedTab as any);
        } else {
          router.replace(ADMIN_HOME_ROUTE as any);
        }
        return;
      }
      if (isConducteurRole(user?.role) && !canConducteurRestoreTab(savedTab)) return;
      if (savedTab && savedTab !== '/(tabs)' && savedTab !== '/(tabs)/index') {
        router.replace(savedTab as any);
      }
    }).catch(() => {});
  }, [routeBlocking, isAuthenticated, user?.role, supportReady, supportSession]);

  useEffect(() => {
    if (authLoading) return;
    const PUBLIC_SEGMENTS = ['login', 'register', 'portal', 'opr-session', 'pending-invite', 'invite', 'reset-password'];
    const seg0 = segments.length > 0 ? (segments[0] as string) : undefined;
    const inPublic = seg0 ? PUBLIC_SEGMENTS.includes(seg0) : true;

    if (!isAuthenticated && !inPublic) {
      router.replace('/login');
    } else if (
      isAuthenticated &&
      user &&
      !user.organizationId &&
      user.role !== 'super_admin' &&
      seg0 !== 'pending-invite'
    ) {
      router.replace('/pending-invite');
    } else if (
      isAuthenticated &&
      user?.organizationId &&
      isWarehouseRole(user.role) &&
      !canWarehouseRoleAccessRootSegment(seg0)
    ) {
      router.replace(WAREHOUSE_HOME_ROUTE);
    } else if (isAuthenticated && isPlatformAdminRole(user?.role) && supportReady && seg0 === '(tabs)' && !supportSession) {
      router.replace(SUPERADMIN_HOME_ROUTE);
    } else if (isAuthenticated && seg0 === 'login') {
      router.replace(isPlatformAdminRole(user?.role) ? SUPERADMIN_HOME_ROUTE : '/(tabs)');
    } else if (isAuthenticated && seg0 === 'pending-invite' && user?.organizationId) {
      router.replace(isPlatformAdminRole(user?.role) ? SUPERADMIN_HOME_ROUTE : '/(tabs)');
    }
  }, [isAuthenticated, authLoading, segments, user?.organizationId, user?.role]);

  // Render children as soon as auth is resolved (underneath the overlay),
  // so the UI is fully ready when the overlay finishes fading out.
  const shouldRenderOverlay = overlayMounted || isLoading;
  const immediateOverlayOpacity = isLoading && !overlayMounted ? 1 : overlayOpacity;

  return (
    <View style={agStyles.root}>
      {!authLoading && (
        <View style={{ flex: 1 }}>
          {isPlatformAdminRole(user?.role) && supportSession ? (
            <View style={supportBannerStyles.bar}>
              <Ionicons name="shield" size={14} color="#fff" />
              <Text style={supportBannerStyles.txt} numberOfLines={1}>
                Support · {supportSession.orgName}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  void exitSupport().then(() => router.replace(SUPERADMIN_HOME_ROUTE as any));
                }}
              >
                <Text style={supportBannerStyles.exit}>Sortir</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          {children}
        </View>
      )}
      <StatusBar style={shouldRenderOverlay ? 'dark' : 'light'} />
      {shouldRenderOverlay && (
        <Animated.View
          style={[
            agStyles.overlay,
            { opacity: immediateOverlayOpacity, pointerEvents: isLoading ? 'auto' : 'none' },
          ]}
        >
          <LoadingScreen fontsLoaded={fontsLoaded} />
        </Animated.View>
      )}
    </View>
  );
}

const agStyles = StyleSheet.create({
  root: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 999 },
});

const supportBannerStyles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#5B21B6', paddingHorizontal: 12, paddingVertical: 8 },
  txt: { flex: 1, color: '#fff', fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  exit: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 12, textDecorationLine: 'underline' },
});

export default function RootLayout() {
  const { t } = useTranslation();
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    ...Ionicons.font,
  });
  const [timedOut, setTimedOut] = useState(Platform.OS === 'web');

  const fontsReady = fontsLoaded || !!fontError || timedOut;

  useEffect(() => {
    if (Platform.OS !== 'web') {
      // Static viewer runtime: start during the splash/font window. It neither
      // needs a user nor a role, and must not sit behind session validation.
      void loadBundledPdfJsSources().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      const timer = setTimeout(() => {
        setTimedOut(true);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    if (fontsReady) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsReady]);

  // Restore the user-scoped cache and session while native fonts load.
  // Keep the splash and the existing guards in front of every application screen.
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{ persister: asyncStoragePersister, maxAge: 24 * 60 * 60 * 1000 }}
    >
      <AuthProvider>
        {!fontsReady ? <StatusBar style="dark" /> : (
        <LanguageProvider>
        <SubscriptionProvider>
        <SupportSessionProvider>
        <NetworkProvider>
        <InspectionQueueWorker />
        <NotificationPreferencesProvider>
        <AppProvider>
          <SettingsProvider>
            <IncidentsProvider>
            <PointageProvider>
            <ReglementaireProvider>
            <NotificationsProvider>
            <PushNotificationsProvider>
              <GestureHandlerRootView style={{ flex: 1 }}>
                <SafeAreaProvider initialMetrics={initialWindowMetrics}>
                  <SafeKeyboardProvider>
                    <AuthGuard fontsLoaded={fontsLoaded}>
                      <AppErrorBoundary>
                      <Stack>
                        <Stack.Screen name="login" options={{ headerShown: false }} />
                        <Stack.Screen name="reset-password" options={{ headerShown: false }} />
                        <Stack.Screen name="register" options={{ headerShown: false }} />
                        <Stack.Screen name="invite" options={{ headerShown: false }} />
                        <Stack.Screen name="pending-invite" options={{ headerShown: false }} />
                        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                        <Stack.Screen name="incident/new" options={{ headerShown: false }} />
                        <Stack.Screen name="incident/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="reserve/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="reserve/new" options={{ headerShown: false }} />
                        <Stack.Screen name="documents" options={{ headerShown: false }} />
                        <Stack.Screen name="planning" options={{ headerShown: false }} />
                        <Stack.Screen name="task/new" options={{ headerShown: false }} />
                        <Stack.Screen name="task/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="photos" options={{ headerShown: false }} />
                        <Stack.Screen name="rapports" options={{ headerShown: false }} />
                        <Stack.Screen name="messages" options={{ headerShown: false }} />
                        <Stack.Screen name="channel/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="incidents" options={{ headerShown: false }} />
                        <Stack.Screen name="search" options={{ headerShown: false }} />
                        <Stack.Screen name="settings" options={{ headerShown: false }} />
                        <Stack.Screen name="pointage" options={{ headerShown: false }} />
                        <Stack.Screen name="reglementaire" options={{ headerShown: false }} />
                        <Stack.Screen name="subscription" options={{ headerShown: false }} />
                        <Stack.Screen name="superadmin" options={{ headerShown: false }} />
                        <Stack.Screen name="checklist" options={{ headerShown: false, title: 'Checklists' }} />
                        <Stack.Screen name="journal" options={{ headerShown: false, title: t('app.screenTitles.journal') }} />
                        <Stack.Screen name="meeting-report" options={{ headerShown: false, title: t('app.screenTitles.meetingReport') }} />
                        <Stack.Screen name="notifications" options={{ headerShown: false, title: 'Notifications' }} />
                        <Stack.Screen name="portal/[companyId]" options={{ headerShown: false }} />
                        <Stack.Screen name="opr-session/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="analytics" options={{ headerShown: false }} />
                        <Stack.Screen name="chantier/manage" options={{ headerShown: false }} />
                        <Stack.Screen name="chantier/new" options={{ headerShown: false }} />
                        <Stack.Screen name="integrations" options={{ headerShown: false }} />
                        <Stack.Screen name="lots" options={{ headerShown: false }} />
                        <Stack.Screen name="opr" options={{ headerShown: false }} />
                        <Stack.Screen name="sous-traitant" options={{ headerShown: false }} />
                        <Stack.Screen name="visites" options={{ headerShown: false }} />
                        <Stack.Screen name="visite/new" options={{ headerShown: false }} />
                        <Stack.Screen name="visite/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="admin/user/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="inventory/index" options={{ headerShown: false }} />
                        <Stack.Screen name="inventory/scan" options={{ headerShown: false }} />
                        <Stack.Screen name="inventory/movement" options={{ headerShown: false }} />
                        <Stack.Screen name="inventory/stock" options={{ headerShown: false }} />
                        <Stack.Screen name="inventory/history" options={{ headerShown: false }} />
                        <Stack.Screen name="inventory/product/[id]" options={{ headerShown: false }} />
                        <Stack.Screen name="+not-found" />
                      </Stack>
                      </AppErrorBoundary>
                    </AuthGuard>
                    <NotificationBanner />
                    <OfflineBanner />
                    <OtaUpdateBanner />
                    <ConflictModal />
                    <ChantierSwitcherSheet />
                    <SessionExpiredModal />
                    <MandatoryUpdateGate />
                    <AppAlertHost />
                  </SafeKeyboardProvider>
                </SafeAreaProvider>
              </GestureHandlerRootView>
            </PushNotificationsProvider>
            </NotificationsProvider>
            </ReglementaireProvider>
            </PointageProvider>
            </IncidentsProvider>
          </SettingsProvider>
        </AppProvider>
        </NotificationPreferencesProvider>
        </NetworkProvider>
        </SupportSessionProvider>
        </SubscriptionProvider>
        </LanguageProvider>
        )}
      </AuthProvider>
    </PersistQueryClientProvider>
  );
}
