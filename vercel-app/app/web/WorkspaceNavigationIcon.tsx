// Same destinations and selected/outline semantics as the mobile tabs.
// No icon font or asynchronous asset load is required by the web shell.
export const workspaceIcons = {
  admin: 'briefcase',
  dashboard: 'sunny',
  plans: 'map',
  reserves: 'warning',
  messages: 'chatbubbles',
  terrain: 'hammer',
  inventory: 'cube',
  settings: 'options',
} as const;

type IconName = typeof workspaceIcons[keyof typeof workspaceIcons];

export function WorkspaceNavigationIcon({ name, active }: { name: IconName; active: boolean }) {
  const ink = active ? 'currentColor' : 'none';
  const detail = active ? 'var(--chrome-active, #fff)' : 'currentColor';
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
      strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {name === 'briefcase' && <>
        <path d="M8.5 6V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5V6" />
        <rect x="2.5" y="6" width="19" height="14.5" rx="2.75" fill={ink} />
        <path d="M3 11c5.4 2.6 12.6 2.6 18 0M12 12v2.5" stroke={detail} />
      </>}
      {name === 'sunny' && <>
        <circle cx="12" cy="12" r="4.8" fill={ink} />
        <path d="M12 1.75v2.1M12 20.15v2.1M1.75 12h2.1m16.3 0h2.1M4.75 4.75l1.5 1.5m11.5 11.5 1.5 1.5m0-14.5-1.5 1.5M6.25 17.75l-1.5 1.5" />
      </>}
      {name === 'map' && <>
        <path d="m2.5 6 6.25-3 6.5 3 6.25-3v15l-6.25 3-6.5-3-6.25 3Z" fill={ink} />
        <path d="M8.75 3.5V18m6.5-12v14.5" stroke={detail} />
      </>}
      {name === 'warning' && <>
        <path d="M10.2 4.5a2.1 2.1 0 0 1 3.6 0l7.8 13.2a2 2 0 0 1-1.8 3H4.2a2 2 0 0 1-1.8-3Z" fill={ink} />
        <path d="M12 9v4.6" stroke={detail} strokeWidth="2" />
        <circle cx="12" cy="17" r="1.1" fill={detail} stroke="none" />
      </>}
      {name === 'chatbubbles' && <>
        <path d="M6 3.5h8a4 4 0 0 1 4 4V11a4 4 0 0 1-4 4H9l-5 3v-3.55A4 4 0 0 1 2 11V7.5a4 4 0 0 1 4-4Z" fill={ink} />
        <path d="M20.5 9.5A3.5 3.5 0 0 1 22 12.4v3.2a3.5 3.5 0 0 1-2 3.1V22l-4.8-3H12a3.5 3.5 0 0 1-2.7-1.3"
          fill={ink} opacity={active ? 0.7 : 1} />
      </>}
      {name === 'hammer' && <>
        <path d="M11 9 3.2 17a2.35 2.35 0 0 0 3.3 3.3l7.8-8.1" fill={ink} />
        <path d="M5.5 4.5c3.4-2.6 7.8-2.3 10.6.4l2.4 2.4 1.35-.1L22 9.35l-4.1 4.1-2.15-2.15.1-1.35-2-2-1.8 1.8-2.3-2.3.8-.8a8.6 8.6 0 0 0-5.05-2.15Z" fill={ink} />
      </>}
      {name === 'cube' && <>
        <path d="m12 2 9 5v10l-9 5-9-5V7Z" fill={ink} />
        <path d="m3.5 7.25 8.5 4.8 8.5-4.8M12 12v9.25" stroke={detail} />
      </>}
      {name === 'options' && <>
        <path d="M3 6h3m5 0h10M3 12h10m5 0h3M3 18h3m5 0h10" />
        <circle cx="8.5" cy="6" r="2.25" fill={ink} />
        <circle cx="15.5" cy="12" r="2.25" fill={ink} />
        <circle cx="8.5" cy="18" r="2.25" fill={ink} />
      </>}
    </svg>
  );
}
