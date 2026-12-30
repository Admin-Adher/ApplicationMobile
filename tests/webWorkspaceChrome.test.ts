import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repositoryRoot = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(repositoryRoot, path), 'utf8');

describe('BuildTrack authenticated web workspace', () => {
  it('owns the authenticated shell in one dedicated component', () => {
    const page = read('vercel-app/app/web/page.tsx');
    const chrome = read('vercel-app/app/web/WorkspaceChrome.tsx');

    expect(page).toContain("import { WorkspaceChrome } from './WorkspaceChrome'");
    expect(page).toContain('<WorkspaceChrome');
    expect(page).not.toContain('function ProjectDropdown');
    expect(page).toContain('userRole={workspaceRoleLabel(profile, t)}');
    expect(chrome).toContain('<BuildTrackBrand variant="wordmark"');
    expect(chrome).toContain('WorkspaceProjectPicker');
    expect(chrome).toContain('aria-current={item.active');
    expect(chrome.match(/data-bt-i18n-skip="true"/g)).toHaveLength(2);
  });

  it('keeps the product chrome restrained, accessible and touch friendly', () => {
    const css = read('vercel-app/app/web/WorkspaceChrome.module.css');

    expect(css).toContain('var(--font-buildtrack-body)');
    expect(css).toContain('var(--font-buildtrack-display)');
    expect(css).toContain('min-height: 44px');
    expect(css).toContain('@media (max-width: 620px)');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).not.toMatch(/linear-gradient|radial-gradient|backdrop-filter/);
    expect(css).toMatch(/\.sidebarCollapsed \.accountIdentity,\s*\.sidebarCollapsed \.accountAvatar \{\s*display: grid;/);
    expect(css).not.toMatch(/\.sidebarCollapsed \.accountIdentity,\s*\.sidebarCollapsed \.accountAvatar \{\s*display: initial;/);
  });

  it('uses the original BuildTrack mark in both sizes of the blue navigation rail', () => {
    const chrome = read('vercel-app/app/web/WorkspaceChrome.tsx');
    const css = read('vercel-app/app/web/WorkspaceChrome.module.css');
    const mark = chrome.slice(chrome.indexOf('function RailMark()'), chrome.indexOf('function HeaderAction('));
    expect(mark).toContain('<BuildTrackBrand variant="mark"');
    expect(mark).not.toContain('<svg');
    expect(chrome).toMatch(/className=\{styles\.brandWordmark\}>\s*<RailMark \/>/);
    expect(chrome).toContain('collapsed ? <RailMark />');
    expect(css).toContain('--chrome-rail: #0b182c');
    expect(css).toMatch(/\.sidebar \{[^}]*background: var\(--chrome-rail\)/);
  });

  it('keeps desktop plan actions in context and respects assistant permissions', () => {
    const page = read('vercel-app/app/web/page.tsx');
    const actions = page.slice(page.indexOf('<WorkspaceChrome'), page.indexOf("id: 'notifications'", page.indexOf('<WorkspaceChrome')));
    expect(actions).toContain('<WorkspaceNavigationIcon');
    expect(actions).toMatch(/desktopTools && activeTab === 'plans' && selectedPlan[\s\S]*id: 'find-drawing'/);
    expect(actions).toMatch(/canAssist \? \[\{[\s\S]*id: 'plan-assistant'[\s\S]*openPageAction\('chat', planChatContext\(/);
    expect(actions).toContain("'Assistant IA'");
  });

  it('keeps the full names of compact header controls and uses scalable reader icons', () => {
    const chrome = read('vercel-app/app/web/WorkspaceChrome.tsx');
    const page = read('vercel-app/app/web/page.tsx');
    expect(chrome).toContain('aria-label={action.label}');
    expect(chrome).toContain('title={action.label}');
    expect(chrome).toContain('data-action={action.icon}');
    expect(chrome).toContain("unread[1].length > 3 ? '999+' : unread[1]");
    const reader = page.slice(page.indexOf('const pdfShell = ('), page.indexOf('createPortal(pdfShell'));
    expect(reader).toContain('workspaceStyles.reader');
    expect(reader).toContain("aria-label={t('plans.moreActions')}");
    expect(reader).toContain('<WorkspaceIcon name="fit"');
    expect(reader).toContain("name={isFullscreen ? 'shrink' : 'expand'}");
    expect(reader).not.toMatch(/>[↔⛶‹›]|>•••/);
  });

  it('owns the Dashboard in a deep, localized and accessible feature module', () => {
    const page = read('vercel-app/app/web/page.tsx');
    const dashboard = read('vercel-app/app/web/dashboard/DashboardWebView.tsx');
    const dashboardModel = read('vercel-app/app/web/dashboard/dashboard-model.ts');
    const dashboardCss = read('vercel-app/app/web/dashboard/DashboardWebView.module.css');

    expect(page).toContain("import { DashboardWebView");
    expect(page).toContain('<DashboardWebView');
    expect(page).not.toContain('function Dashboard({');
    expect(dashboard).not.toContain('dashboardLogo');
    expect(dashboard).not.toContain('dashboardQuickActions');
    expect(dashboard).not.toContain('onCreateReserve');
    expect(dashboard).not.toContain('onCreateVisit');
    expect(dashboard).toContain('data-bt-i18n-skip="true"');
    expect(dashboard).toContain('role="img"');
    expect(dashboard).toContain('<div className={styles.srOnly}>');
    expect(dashboard.match(/greeting: name =>/g)).toHaveLength(3);
    expect(dashboardModel).toContain('buildDashboardModel');
    expect(dashboardModel).toContain('selectedProjectId === \'all\'');
    expect(dashboardCss).toContain('min-height: 2.75rem');
    expect(dashboardCss).toContain('@media (max-width: 520px)');
    expect(dashboardCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(dashboardCss).not.toMatch(/linear-gradient|radial-gradient|backdrop-filter/);
  });

  it('localizes the personalized Dashboard greeting in all supported languages', () => {
    const i18n = read('vercel-app/lib/i18n.ts');
    expect(i18n.match(/'dashboard\.welcome'/g)).toHaveLength(3);
    expect(i18n).toContain("'dashboard.welcome': 'Bonjour, {name}'");
    expect(i18n).toContain("'dashboard.welcome': 'Hello, {name}'");
    expect(i18n).toContain("'dashboard.welcome': 'Hola, {name}'");
    expect(i18n.match(/'role\.admin'/g)).toHaveLength(3);
  });
});
