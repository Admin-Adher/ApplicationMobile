import { reservePriorityLabel, reserveStatusLabel, type TFunc } from './reportLabels';
import { activeReportReserves } from './reportReserveScope';
import { getReserveCompanyNames } from './planPinColor';

const extra = {
  fr: ['ID du plan', 'Plan', 'Révision', 'N° sur le plan', 'Version de la réserve', 'Description'],
  en: ['Plan ID', 'Plan', 'Revision', 'Pin number', 'Issue version', 'Description'],
  es: ['ID del plano', 'Plano', 'Revisión', 'N.º en el plano', 'Versión de la reserva', 'Descripción'],
};

export function buildCsvReport(reserves: any[], t: TFunc, locale: string, planLanguage?: keyof typeof extra): string {
  const localizedDate = (value?: string | null) => {
    if (!value || value === '—') return value ?? '';
    const frenchDate = value.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    const parsed = frenchDate
      ? new Date(Number(frenchDate[3]), Number(frenchDate[2]) - 1, Number(frenchDate[1]))
      : new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString(locale);
  };
  const header = ['ID', t('reportsPdf.title'), t('reportsPdf.status'), t('reportsPdf.priority'), t('reportsPdf.building'), t('reportsPdf.zone'), t('reportsPdf.level'), t('reportsPdf.company'), t('reportsPdf.createdDate'), t('reportsPdf.deadline'), t('reportsPdf.closedDate'), t('reportsPdf.closedBy')];
  // Preserve the original column order and the leading quoted ID expected
  // by native CSV sharing. Extra columns are specific to D1 exports.
  if (planLanguage) header.push(...extra[planLanguage]);
  const rows = activeReportReserves(reserves).map(r => [
    r.id, r.title, reserveStatusLabel(t, r.status), reservePriorityLabel(t, r.priority),
    r.building, r.zone, r.level, planLanguage ? getReserveCompanyNames(r).join(', ') : r.company, localizedDate(r.createdAt), localizedDate(r.deadline),
    localizedDate(r.closedAt), r.closedBy,
    ...(planLanguage ? [r.plan_id, r.plan_name, r.plan_revision, r.plan_number, r.version, r.description] : []),
  ]);
  const escapeCell = (value: unknown) => {
    const text = String(value ?? '');
    const safe = /^[\s\u0000-\u001f\u200b-\u200f]*[=+@\-＝＋＠－]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  return [header, ...rows].map(row => row.map(escapeCell).join(';')).join('\r\n');
}
