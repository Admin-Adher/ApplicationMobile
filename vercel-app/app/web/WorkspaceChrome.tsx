'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { BuildTrackBrand } from '../_components/BuildTrackBrand';
import styles from './WorkspaceChrome.module.css';

export type WorkspaceNavigationItem = {
  id: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  badge?: string | number;
  badgeLabel?: string;
  onSelect: () => void;
};

export type WorkspaceNavigationGroup = {
  id: string;
  label: string;
  items: WorkspaceNavigationItem[];
};

export type WorkspaceProject = {
  id: string | number;
  name?: string | null;
  location?: string | null;
  city?: string | null;
  address?: string | null;
};

export type WorkspaceChromeAction = {
  id: string;
  label: string;
  icon: 'reserve' | 'visit' | 'sync' | 'notification' | 'search' | 'assistant';
  variant?: 'primary' | 'secondary' | 'quiet';
  disabled?: boolean;
  busy?: boolean;
  onClick: () => void;
};

type WorkspaceProjectLabels = {
  allProjects: string;
  activeProject: string;
  projectCount: string;
};

type WorkspaceChromeProps = {
  title: string;
  eyebrow: string;
  navigationLabel: string;
  navigationGroups: WorkspaceNavigationGroup[];
  projects: WorkspaceProject[];
  selectedProjectId: string;
  projectLabels: WorkspaceProjectLabels;
  userName: string;
  userRole: string;
  logoutLabel: string;
  openMenuLabel: string;
  closeMenuLabel: string;
  expandSidebarLabel: string;
  collapseSidebarLabel: string;
  collapsed: boolean;
  mobileOpen: boolean;
  actions: WorkspaceChromeAction[];
  workspaceClassName?: string;
  containedWorkspace?: boolean;
  operationalMobile?: boolean;
  children: ReactNode;
  onProjectSelect: (projectId: string) => void;
  onCollapsedChange: (collapsed: boolean) => void;
  onMobileOpenChange: (open: boolean) => void;
  onLogout: () => void;
};

function ChromeIcon({ name }: { name: WorkspaceChromeAction['icon'] | 'close' | 'logout' | 'menu' | 'check' }) {
  const paths = {
    search: <><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5"/></>,
    assistant: <path d="m10 3 2.4 6.6L19 12l-6.6 2.4L10 21l-2.4-6.6L1 12l6.6-2.4L10 3ZM19 2v6m-3-3h6M20 17v4m-2-2h4"/>,
    notification: <>
      <path d="M18 9a6 6 0 1 0-12 0c0 3.6-.9 5.2-2 6.7a1 1 0 0 0 .8 1.6h14.4a1 1 0 0 0 .8-1.6c-1.1-1.5-2-3.1-2-6.7Z" />
      <path d="M10 20.5a2.5 2.5 0 0 0 4 0M12 2v1" />
    </>,
    reserve: <path d="M12 4.5v15M4.5 12h15" />,
    visit: <>
      <rect x="4" y="5" width="16" height="16" rx="2.5" />
      <path d="M8 3v4m8-4v4M4 10h16m-11 5.5 2 2 4-4" />
    </>,
    sync: <>
      <path d="M20 5v5h-5M4 19v-5h5" />
      <path d="M4.7 9a8 8 0 0 1 13.1-2.6L20 10M4 14l2.2 3.6A8 8 0 0 0 19.3 15" />
    </>,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    logout: <path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m6-13 5 5-5 5m5-5H9" />,
    menu: <path d="M3.5 6h17M3.5 12h17M3.5 18h17" />,
    check: <path d="m5 12 4.5 4.5L19 7" />,
  };
  return (
    <svg className={styles.icon} width="20" height="20" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}

function RailMark() {
  return (
    <svg className={styles.railMark} width="36" height="44" viewBox="0 0 36 44"
      aria-hidden="true" focusable="false">
      <path d="M4 20 24 11l6 3a5 5 0 0 1 0 9L4 34Z" fill="#1156f9" />
      <path d="M4 17.5 30 27a5 5 0 0 1 0 9L7.8 43A3 3 0 0 1 4 40Z" fill="#268cff" />
      <path d="M4 17.5 30 27q2.9 1.1 3 4L4 26Z" fill="#0750ea" />
      <path d="M4 4a3 3 0 0 1 4-2.8l17 6.3a4.2 4.2 0 0 1 0 8L4 23.2Z" fill="#fff" />
    </svg>
  );
}

function HeaderAction({ action }: { action: WorkspaceChromeAction }) {
  const unread = action.icon === 'notification' ? /\s+\(([0-9]+)\)$/.exec(action.label) : null;
  const label = unread ? action.label.slice(0, unread.index) : action.label;
  return (
    <button
      type="button"
      className={`${styles.action} ${styles[`action_${action.variant ?? 'secondary'}`]}`}
      data-action={action.icon}
      aria-label={action.label}
      title={action.label}
      disabled={action.disabled}
      aria-busy={action.busy || undefined}
      onClick={action.onClick}
    >
      <span className={action.busy ? styles.spinning : styles.actionIcon}>
        <ChromeIcon name={action.icon} />
      </span>
      <span className={styles.actionLabel}>{label}</span>
      {unread && (
        <span className={styles.unread} aria-hidden="true">
          {unread[1].length > 3 ? '999+' : unread[1]}
        </span>
      )}
    </button>
  );
}

function WorkspaceProjectPicker({
  projects,
  selectedProjectId,
  labels,
  onSelect,
}: {
  projects: WorkspaceProject[];
  selectedProjectId: string;
  labels: WorkspaceProjectLabels;
  onSelect: (projectId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const selectedProject = selectedProjectId === 'all'
    ? null
    : projects.find(project => String(project.id) === String(selectedProjectId)) ?? null;
  const selectedLabel = selectedProject?.name ?? labels.allProjects;
  const selectedMeta = selectedProject ? labels.activeProject : labels.projectCount;
  const options = [
    { id: 'all', name: labels.allProjects, meta: labels.projectCount },
    ...projects.map(project => ({
      id: String(project.id),
      name: project.name ?? labels.activeProject,
      meta: String(project.location ?? project.city ?? project.address ?? labels.activeProject),
    })),
  ];

  useEffect(() => {
    if (!open) return undefined;
    const menu = dropdownRef.current;
    const active = menu?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')
      ?? menu?.querySelector<HTMLButtonElement>('[role="option"]');
    active?.focus({ preventScroll: true });
    active?.scrollIntoView({ block: 'nearest' });
    const closeOnOutside = (event: PointerEvent) => {
      if (!menu?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open]);

  function closePicker() {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  return (
    <div
      className={styles.projectPicker}
      ref={dropdownRef}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          closePicker();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        if (!open && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (!open) { setOpen(true); return; }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : current + (event.key === 'ArrowDown' ? 1 : -1);
        items[(next + items.length) % items.length]?.focus();
      }}
    >
      <button
        type="button"
        ref={triggerRef}
        className={styles.projectTrigger}
        aria-controls={open ? listId : undefined}
        title={selectedLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <span className={styles.projectIndicator} aria-hidden="true" />
        <span className={styles.projectValue}>
          <strong>{selectedLabel}</strong>
          <small>{selectedMeta}</small>
        </span>
        <span className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`} aria-hidden="true" />
      </button>
      {open ? (
        <div id={listId} className={styles.projectMenu} role="listbox" aria-label={labels.allProjects}>
          {options.map(option => {
            const active = option.id === selectedProjectId;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={active}
                className={`${styles.projectOption} ${active ? styles.projectOptionActive : ''}`}
                onClick={() => {
                  closePicker();
                  onSelect(option.id);
                }}
              >
                <span className={styles.projectIndicator} aria-hidden="true" />
                <span>
                  <strong>{option.name}</strong>
                  <small>{option.meta}</small>
                </span>
                {active ? <ChromeIcon name="check" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function WorkspaceChrome({
  title,
  eyebrow,
  navigationLabel,
  navigationGroups,
  projects,
  selectedProjectId,
  projectLabels,
  userName,
  userRole,
  logoutLabel,
  openMenuLabel,
  closeMenuLabel,
  expandSidebarLabel,
  collapseSidebarLabel,
  collapsed,
  mobileOpen,
  actions,
  workspaceClassName = '',
  containedWorkspace = false,
  operationalMobile = false,
  children,
  onProjectSelect,
  onCollapsedChange,
  onMobileOpenChange,
  onLogout,
}: WorkspaceChromeProps) {
  const initials = userName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part.charAt(0).toUpperCase())
    .join('') || 'BT';

  // Keep the keyboard sequence aligned with the visual one. The primary action
  // stays at the right edge, even for roles with fewer available actions.
  const orderedActions = [...actions.filter(item => item.variant !== 'primary'),
    ...actions.filter(item => item.variant === 'primary')];
  const sidebarId = useId();
  const sidebarRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const drawer = sidebarRef.current;
    if (!mobileOpen || !drawer) return;
    const compact = window.matchMedia('(max-width: 1180px)');
    const onResize = () => {
      if (!compact.matches) onMobileOpenChange(false);
    };
    if (!compact.matches) { onResize(); return; }
    const opener = openerRef.current;
    const target = drawer.querySelector<HTMLButtonElement>('button[aria-current="page"]')
      ?? drawer.querySelector<HTMLButtonElement>('nav button');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onMobileOpenChange(false);
      } else if (event.key === 'Tab') {
        const items = Array.from(drawer.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
          .filter(button => button.getClientRects().length);
        const first = items[0], last = items[items.length - 1];
        if (!first || !last) return;
        if (!drawer.contains(document.activeElement) ||
            document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    compact.addEventListener('change', onResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      compact.removeEventListener('change', onResize);
      if (compact.matches && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [mobileOpen, onMobileOpenChange]);

  return (
    <main className={`${styles.shell} ${collapsed ? styles.shellCollapsed : ''} ${mobileOpen ? styles.shellMobileOpen : ''}`}>
      {mobileOpen ? (
        <button
          type="button"
          className={styles.scrim}
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => onMobileOpenChange(false)}
        />
      ) : null}

      <aside
        id={sidebarId}
        ref={sidebarRef}
        role={mobileOpen ? 'dialog' : undefined}
        aria-modal={mobileOpen || undefined}
        aria-label={navigationLabel}
        className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ''} ${mobileOpen ? styles.sidebarMobileOpen : ''}`}
        data-bt-i18n-skip="true"
      >
        <div className={styles.brandRow}>
          <div className={styles.brandWordmark}>
            <RailMark />
            <span>BuildTrack</span>
          </div>
          <button
            type="button"
            className={styles.collapseButton}
            aria-expanded={!collapsed}
            aria-label={collapsed ? expandSidebarLabel : collapseSidebarLabel}
            title={collapsed ? expandSidebarLabel : collapseSidebarLabel}
            onClick={() => onCollapsedChange(!collapsed)}
          >
            {collapsed ? <RailMark /> : <span className={styles.collapseChevron} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className={styles.mobileClose}
            aria-label={closeMenuLabel}
            onClick={() => onMobileOpenChange(false)}
          >
            <ChromeIcon name="close" />
          </button>
        </div>

        <nav className={styles.navigation} aria-label={navigationLabel}>
          {navigationGroups.map(group => (
            <div className={styles.navigationGroup} key={group.id}>
              <span className={styles.navigationGroupLabel}>{group.label}</span>
              <div className={styles.navigationItems}>
                {group.items.map(item => (
                  <button
                    type="button"
                    key={item.id}
                    className={`${styles.navigationItem} ${item.active ? styles.navigationItemActive : ''}`}
                    title={item.badgeLabel || item.label}
                    aria-current={item.active ? 'page' : undefined}
                    aria-label={item.badgeLabel || item.label}
                    onClick={item.onSelect}
                  >
                    <span className={styles.navigationIcon}>{item.icon}</span>
                    <span className={styles.navigationText}>{item.label}</span>
                    {item.badge !== undefined ? (
                      <span className={styles.navigationBadge} aria-hidden="true">
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className={styles.accountCard}>
          <span className={styles.accountAvatar} title={userName} aria-hidden="true">{initials}</span>
          <span className={styles.accountIdentity}>
            <strong>{userName}</strong>
            <small>{userRole}</small>
          </span>
          <button type="button" className={styles.logoutButton} onClick={onLogout} aria-label={logoutLabel} title={logoutLabel}>
            <ChromeIcon name="logout" />
            <span>{logoutLabel}</span>
          </button>
        </div>
      </aside>

      <section
        className={`${styles.workspace} ${containedWorkspace ? styles.workspaceContained : ''} ${workspaceClassName}`}
        inert={mobileOpen || undefined}
        data-operational-mobile={operationalMobile}
      >
        <header className={styles.topbar} data-bt-i18n-skip="true">
          <div className={styles.headingRow}>
            <button
              type="button"
              ref={openerRef}
              className={styles.mobileMenu}
              aria-controls={sidebarId}
              aria-expanded={mobileOpen}
              aria-label={openMenuLabel}
              onClick={() => onMobileOpenChange(true)}
            >
              <ChromeIcon name="menu" />
            </button>
            <div className={styles.desktopWordmark}>
              <BuildTrackBrand variant="wordmark" size="sm" />
            </div>
            <div className={styles.heading}>
              <p>{eyebrow}</p>
              <h1 title={title}>{title}</h1>
            </div>
          </div>

          <div className={styles.controls}>
            <WorkspaceProjectPicker
              projects={projects}
              selectedProjectId={selectedProjectId}
              labels={projectLabels}
              onSelect={onProjectSelect}
            />
            <div className={styles.actions}>
              {orderedActions.map(action => <HeaderAction action={action} key={action.id} />)}
            </div>
          </div>
        </header>

        {children}
      </section>
    </main>
  );
}
