import { foregroundRead } from '../../../lib/plan-read-priority';

// Keep background sync pages and thumbnail grants away from a quick
// selection. No document is read by this timer. A long search must not
// starve the rest of the workspace.
const windowMs = 1500;

export function beginPlanChoice() {
  let release!: () => void;
  void foregroundRead(() => new Promise<void>(resolve => { release = resolve; }));
  const timer = setTimeout(release, windowMs);
  return () => { clearTimeout(timer); release(); };
}

// Rows can enter and leave the viewport many times during filtering. A
// thumbnail in a running background batch cannot be promoted on click.
export function stableThumbnail(show: (visible: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  return {
    update(visible: boolean) {
      if (!active) return;
      clearTimeout(timer);
      if (!visible) show(false);
      else timer = setTimeout(() => show(true), windowMs);
    },
    close() { active = false; clearTimeout(timer); },
  };
}
