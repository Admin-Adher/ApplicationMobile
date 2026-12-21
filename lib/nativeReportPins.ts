import type { Reserve } from '../constants/types';

type PlanIssue = Pick<Reserve, 'id' | 'planId' | 'planNumber'>;

// The server owns the sequence. A draft, an unsynced placement or an old
// offline cache must not guess a number from the currently visible reserves.
export function storedPlanNumber(issue: Pick<PlanIssue, 'planId' | 'planNumber'>): number | undefined {
  const n = issue.planNumber;
  return issue.planId && typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function nativePlanNumbers(issues: readonly PlanIssue[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const issue of issues) {
    const n = storedPlanNumber(issue);
    if (n !== undefined) numbers.set(issue.id, n);
  }
  return numbers;
}

// A report uses exactly the same assignments as the viewer, including
// filtered, archived or closed reserves. The same number can exist on two plans.
export const nativeReportNumbers = nativePlanNumbers;

export function planReference(issue: PlanIssue) {
  return issue.planId ? `${issue.id} · #${storedPlanNumber(issue) ?? '…'}` : issue.id;
}

export function numberAfterPlacement(issue: PlanIssue, destination: string | null | undefined) {
  return destination && destination === issue.planId ? storedPlanNumber(issue) ?? null : null;
}

export function hasPendingPlanNumbers(issues: readonly PlanIssue[]) {
  return issues.some(issue => !!issue.planId && storedPlanNumber(issue) === undefined);
}

export function pendingPlanNumberMessage(language?: string | null) {
  const lang = language?.toLowerCase().split(/[-_]/)[0];
  if (lang === 'es') return 'Hay reservas sin número de plano confirmado. Conéctate a internet, espera a que termine la sincronización y vuelve a intentar el envío.';
  if (lang === 'en') return 'Some plan pin numbers are pending. Connect to the internet, wait for the sync to finish and try sending again.';
  return 'Certains numéros de repère sont en attente. Connectez-vous à Internet, attendez la fin de la synchronisation, puis réessayez l’envoi.';
}
