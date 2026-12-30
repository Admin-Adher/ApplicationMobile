import { describe, expect, it } from 'vitest';
import { workspaceIcons } from '../vercel-app/app/web/WorkspaceNavigationIcon';
import { tabBadge, visibleTabItems } from '../lib/fieldNavigation';

describe('field navigation on tablet and detail screens', () => {
  it.each([
    ['admin', ['admin', 'index', 'plans', 'reserves', 'more']],
    ['conducteur', ['index', 'plans', 'reserves', 'more']],
    ['chef_equipe', ['index', 'plans', 'reserves', 'messages', 'more']],
  ] as const)('keeps destinations and order for %s', (role, expected) => {
    const tabs = visibleTabItems(role);
    expect(tabs.map(tab => tab.name)).toEqual(expected);
    expect(new Set(tabs.map(tab => tab.path)).size).toBe(tabs.length);
    const webKey: Record<string, keyof typeof workspaceIcons> = {
      admin: 'admin', index: 'dashboard', plans: 'plans', reserves: 'reserves', messages: 'messages', more: 'terrain',
    };
    expect(tabs.map(tab => workspaceIcons[webKey[tab.name]])).toEqual(tabs.map(tab => tab.icon));
    for (const tab of tabs) expect(tab.path).toBe('/(tabs)/' + (tab.name === 'index' ? '' : tab.name));
  });

  it('uses the same counts for reserves, discussions and unresolved incidents', () => {
    const badges = (role: string) => visibleTabItems(role).map(tab => tabBadge(tab.name, 24, 8, 3));
    expect(badges('chef_equipe')).toEqual([0, 0, 24, 8, 3]);
    expect(badges('admin')).toEqual([0, 0, 0, 24, 3]);
    expect(badges('conducteur')).toEqual([0, 0, 24, 3]);
  });
});
