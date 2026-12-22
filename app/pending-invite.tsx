import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { View, Text, StyleSheet, TouchableOpacity, Platform, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { useAuth } from '@/context/AuthContext';

export default function PendingInviteScreen() {
  const { t } = useTranslation();
  const bottomInset = useBottomNavigationInset();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, logout } = useAuth();

  const topPad = Platform.OS === 'web' ? 67 : insets.top;
  const bottomPad = Platform.OS === 'web' ? 34 : bottomInset;

  return (
    <ScrollView contentContainerStyle={[styles.container, { paddingTop: topPad + 16, paddingBottom: bottomPad + 16 }]}>
      <View style={styles.content}>
        <View style={styles.iconWrap}>
          <Ionicons name="mail-unread-outline" size={52} color={C.primary} />
        </View>

        <Text style={styles.title}>{t('pendingInvite.title')}</Text>

        <Text style={styles.body}>
          {t('pendingInvite.body1')}
        </Text>
        <Text style={styles.body}>
          {t('pendingInvite.body2')}
        </Text>

        <View style={styles.emailBox}>
          <Ionicons name="person-outline" size={15} color={C.primary} />
          <Text style={styles.emailText}>{user?.email ?? '—'}</Text>
        </View>

        <View style={styles.steps}>
          <View style={styles.step}>
            <View style={styles.stepBullet}>
              <Text style={styles.stepNum}>1</Text>
            </View>
            <Text style={styles.stepText}>
              {t('pendingInvite.step1')}
            </Text>
          </View>
          <View style={styles.step}>
            <View style={styles.stepBullet}>
              <Text style={styles.stepNum}>2</Text>
            </View>
            <Text style={styles.stepText}>
              {t('pendingInvite.step2')}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={styles.refreshBtn}
          onPress={() => router.replace('/login')}
          activeOpacity={0.8}
        >
          <Ionicons name="refresh-outline" size={17} color="#fff" />
          <Text style={styles.refreshBtnText}>{t('pendingInvite.reconnect')}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.logoutLink} onPress={logout} activeOpacity={0.7}>
          <Text style={styles.logoutLinkText}>{t('pendingInvite.logout')}</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    backgroundColor: C.bg,
    justifyContent: 'center',
  },
  content: {
    marginHorizontal: 28,
    alignItems: 'center',
  },
  iconWrap: {
    width: 88,
    height: 88,
    borderRadius: 24,
    backgroundColor: C.primaryBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 28,
    borderWidth: 1,
    borderColor: C.primary + '30',
  },
  title: {
    fontSize: 22,
    fontFamily: 'Inter_700Bold',
    color: C.text,
    textAlign: 'center',
    marginBottom: 14,
  },
  body: {
    fontSize: 14,
    fontFamily: 'Inter_400Regular',
    color: C.textSub,
    textAlign: 'center',
    lineHeight: 21,
    marginBottom: 8,
  },
  emailBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.primaryBg,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: C.primary + '40',
    marginTop: 8,
    marginBottom: 28,
  },
  emailText: {
    fontSize: 14,
    fontFamily: 'Inter_600SemiBold',
    color: C.primary,
  },
  steps: {
    width: '100%',
    gap: 14,
    marginBottom: 32,
  },
  step: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: C.surface,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: C.border,
  },
  stepBullet: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: C.primary,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  stepNum: {
    fontSize: 12,
    fontFamily: 'Inter_700Bold',
    color: '#fff',
  },
  stepText: {
    fontSize: 13,
    fontFamily: 'Inter_400Regular',
    color: C.textSub,
    flex: 1,
    lineHeight: 19,
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.primary,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 28,
    width: '100%',
    justifyContent: 'center',
    marginBottom: 14,
  },
  refreshBtnText: {
    fontSize: 15,
    fontFamily: 'Inter_600SemiBold',
    color: '#fff',
  },
  logoutLink: { justifyContent: 'center', minHeight: 48,
    paddingVertical: 8,
  },
  logoutLinkText: {
    fontSize: 13,
    fontFamily: 'Inter_400Regular',
    color: C.textMuted,
    textDecorationLine: 'underline',
  },
});
