import type { Lang, PlanPin } from './contracts';

// Preview-only data, never part of Input. The server independently rechecks
// the plan and the user's access to each issue on every model request.
export type PlanPinLayer = { planPins?: PlanPin[]; planPinsPartial?: boolean };

// On compact views make room for nearby labels without shifting their centers.
// The list remains available even when two issues share the exact same point.
export function pinSize(width: number, height: number, expanded: boolean) {
  const edge = Math.max(width, height);
  return Math.max(14, Math.min(expanded ? 28 : 23, Math.round(edge / 24)));
}

// Keep the issue number legible when the AI highlights its exact position.
export function highlightsPin(marker: {x:number;y:number} | undefined, items: PlanPin[]) {
  return !!marker && items.some(pin => pin.x === marker.x && pin.y === marker.y);
}

export function pinsForPage(layer: PlanPinLayer | undefined, page: number, count: number) {
  const valid = Array.isArray(layer?.planPins) ? layer.planPins.filter(pin =>
    pin && Number.isSafeInteger(pin.number) && pin.number > 0 &&
    typeof pin.title === 'string' && typeof pin.status === 'string' &&
    [pin.x, pin.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100) &&
    (pin.page === undefined || (Number.isSafeInteger(pin.page) && pin.page > 0 && pin.page <= count))) : [];
  const items = valid.filter(pin => (pin.page ?? 1) === page).sort((a,b) => a.number - b.number);
  // Legacy BuildTrack markers are drawn on the first sheet. Never repeat
  // a marker on another PDF page merely because the same plan is selected.
  return {
    items, closed: items.filter(pin => pin.status === 'closed').length,
    unpaged: count > 1 && valid.some(pin => pin.page === undefined),
    partial: !!layer?.planPinsPartial,
  };
}

// Count only the markers the current preview can already display.
export function previewSummary(items: PlanPin[], lang: Lang) {
  const labels=pinLabels(lang);
  const counts=new Map<string,number>();
  for (const item of items) {
    const label=labels.status(item);
    if (label) counts.set(label, (counts.get(label) ?? 0)+1);
  }
  return Array.from(counts,([label,total])=>label+' ('+total+')').join(' · ');
}

export function pinLabels(lang: Lang) {
  const t = (fr:string, en:string, es:string) => lang === 'es' ? es : lang === 'en' ? en : fr;
  const statuses: Record<string, string> = {
    open: t('Ouverte','Open','Abierta'),
    in_progress: t('En cours','In progress','En curso'),
    waiting: t('En attente','Waiting','Pendiente'),
    verification: t('À vérifier','To verify','Por verificar'),
    closed: t('Clôturée','Closed','Cerrada'),
  };
  return {
    list: t('Choisir une réserve','Select an issue','Elegir una incidencia'),
    show: t('Afficher les réserves','Show issues','Mostrar incidencias'),
    hide: t('Masquer les réserves','Hide issues','Ocultar incidencias'),
    count: (n:number) => n + ' ' + (n === 1 ? t('réserve','issue','incidencia') : t('réserves','issues','incidencias')),
    closed: (n:number) => n + ' ' + (n === 1 ? t('clôturée en gris.', 'closed in grey.', 'cerrada en gris.')
      : t('clôturées en gris.', 'closed in grey.', 'cerradas en gris.')),
    status: (pin:PlanPin) => Object.prototype.hasOwnProperty.call(statuses,pin.status) ? statuses[pin.status] : '',
    label: (pin:PlanPin) => t('Réserve','Issue','Incidencia') + ' ' + pin.number + ' · ' + pin.title,
    ask: t('Expliquer','Explain','Explicar'),
    question: (n:number) => t('Explique la réserve n° ', 'Explain issue #', 'Explica la incidencia n.º ') + n,
    clusters: t('Où se concentrent les réserves ?', 'Where are the issues clustered?', '¿Dónde se concentran las incidencias?'),
    close: t('Fermer la fiche','Close details','Cerrar detalles'),
    unpaged: t('Repères sans page affichés en page 1.', 'Unassigned markers appear on page 1.', 'Marcadores sin página en la página 1.'),
    partial: t('Liste partielle.', 'Partial list.', 'Lista parcial.'),
  };
}
