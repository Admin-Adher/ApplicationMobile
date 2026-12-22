import type { ComponentProps } from 'react';
import type { Ionicons } from '@expo/vector-icons';
import { isConducteurRole, isOrgAdminRole } from './roleNavigation';

type TabIconName = ComponentProps<typeof Ionicons>['name'];
type TabItem = {
  name: string;
  titleKey: string;
  icon: TabIconName;
  iconOutline: TabIconName;
  path: string;
};

export const TAB_ITEMS: TabItem[] = [
  { name: 'index',    titleKey: 'tabs.dashboard', icon: 'sunny',         iconOutline: 'sunny-outline',       path: '/(tabs)/' },
  { name: 'plans',    titleKey: 'tabs.plans',     icon: 'map',           iconOutline: 'map-outline',         path: '/(tabs)/plans' },
  { name: 'reserves', titleKey: 'tabs.reserves',  icon: 'warning',       iconOutline: 'warning-outline',     path: '/(tabs)/reserves' },
  { name: 'messages', titleKey: 'tabs.messages',  icon: 'chatbubbles',   iconOutline: 'chatbubbles-outline', path: '/(tabs)/messages' },
  { name: 'more',     titleKey: 'tabs.more',      icon: 'hammer',        iconOutline: 'hammer-outline',      path: '/(tabs)/more' },
];

export function visibleTabItems(role?: string | null): TabItem[] {
  if (isOrgAdminRole(role)) {
    return [
      { name: 'admin', titleKey: 'tabs.pilotage', icon: 'briefcase', iconOutline: 'briefcase-outline', path: '/(tabs)/admin' },
      ...TAB_ITEMS.filter(tab => tab.name !== 'messages'),
    ];
  }
  return isConducteurRole(role) ? TAB_ITEMS.filter(tab => tab.name !== 'messages') : TAB_ITEMS;
}

export function tabBadge(name: string, openReserves: number, unreadMessages: number, openIncidents: number): number {
  if (name === 'reserves') return openReserves;
  if (name === 'messages') return unreadMessages;
  if (name === 'more') return openIncidents;
  return 0;
}
