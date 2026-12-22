import { View, Text, StyleSheet, TouchableOpacity, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { useAppTabBadges } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { useIncidents } from '@/context/IncidentsContext';
import { visibleTabItems, tabBadge } from '@/lib/fieldNavigation';

interface Props {
  activeTab?: 'dashboard' | 'reserves' | 'plans' | 'messages' | 'more';
}

export default function BottomNavBar({ activeTab = 'more' }: Props) {
  const { t } = useTranslation();
  const bottomInset = useBottomNavigationInset();
  const router = useRouter();
  const { openReserveCount, unreadMessagesCount } = useAppTabBadges();
  const { incidents } = useIncidents();
  const openIncidents = incidents.filter(i => i.status !== 'resolved').length;
  const { user } = useAuth();
  const tabs = visibleTabItems(user?.role);
  const selected = activeTab === 'dashboard' ? 'index' : activeTab;
  const bottomPad = Platform.OS === 'web' ? 34 : bottomInset + 12;
  const barHeight = Platform.OS === 'web' ? 90 : 72 + bottomInset;

  const activeIndex = tabs.findIndex(tab => tab.name === selected);

  return (
    <View style={[styles.container, { height: barHeight, paddingBottom: bottomPad }]}>
      {tabs.map((tab, i) => {
        const isActive = i === activeIndex;
        const count = tabBadge(tab.name, openReserveCount, unreadMessagesCount, openIncidents);
        const hasBadge = count > 0;
        return (
          <TouchableOpacity
            key={tab.name}
            style={styles.tab}
            onPress={() => router.navigate(tab.path as any)}
            activeOpacity={0.7}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
            accessibilityLabel={t(tab.titleKey) + (hasBadge ? ' · ' + count : '')}
          >
            <View style={styles.iconWrap}>
              <Ionicons
                name={isActive ? tab.icon : tab.iconOutline}
                size={26}
                color={isActive ? C.primary : C.textMuted}
              />
              {hasBadge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{count > 9 ? '9+' : count}</Text>
                </View>
              ) : null}
            </View>
            <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3} style={[styles.label, isActive && styles.labelActive]}>{t(tab.titleKey)}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    backgroundColor: C.tabBar,
    borderTopWidth: 1,
    borderTopColor: C.tabBorder,
    ...Platform.select({
      web: { boxShadow: '0px -2px 8px rgba(0,0,0,0.06)' } as any,
      default: { shadowColor: '#000', shadowOffset: { width: 0, height: -2 }, shadowOpacity: 0.06, shadowRadius: 8 },
    }),
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 8,
  },
  iconWrap: { position: 'relative' },
  label: {
    fontSize: 11,
    fontFamily: 'Inter_600SemiBold',
    color: C.textMuted,
    marginTop: 3,
  },
  labelActive: { color: C.primary },
  badge: {
    position: 'absolute',
    top: -4,
    right: -8,
    backgroundColor: C.open,
    borderRadius: 8,
    minWidth: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: { color: '#fff', fontSize: 9, fontFamily: 'Inter_700Bold' },
});
