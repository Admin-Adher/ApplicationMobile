import type { InspectionItem, InspectionLanguage } from '../../lib/inspection-types';

const labels = {
  review: ['Propositions IA', 'Propuestas de IA', 'AI suggestions'],
  visual: ['Image', 'Imagen', 'Image'],
  speech: ['Commentaire oral', 'Comentario oral', 'Spoken comment'],
  both: ['Image et commentaire', 'Imagen y comentario', 'Image and voice'],
  checked: ['Seconde lecture IA', 'Segunda revisión de IA', 'Second AI review'],
  accept: ['Accepter', 'Aceptar', 'Accept'],
  reject: ['Refuser', 'Rechazar', 'Reject'],
  reopen: ['Réexaminer', 'Revisar de nuevo', 'Reopen'],
  pending: ['En attente', 'Pendiente', 'Pending'],
  accepted: ['Acceptée', 'Aceptada', 'Accepted'],
  edited: ['Modifiée', 'Modificada', 'Edited'],
  rejected: ['Refusée', 'Rechazada', 'Rejected'],
  pendingCount: ['En attente', 'Pendientes', 'Pending'],
  acceptedCount: ['Acceptées', 'Aceptadas', 'Accepted'],
  editedCount: ['Modifiées', 'Modificadas', 'Edited'],
  rejectedCount: ['Refusées', 'Rechazadas', 'Rejected'],
  unselect: ['Désélectionner', 'Quitar selección', 'Deselect'],
  exceptRejected: ['Sélectionner hors refus', 'Seleccionar salvo rechazadas', 'Select all except rejected'],
  recorded: ['Zone filmée', 'Zona grabada', 'Recorded area'],
  replay: ['Revoir', 'Volver a ver', 'Replay'],
  listen: ['Écouter', 'Escuchar', 'Listen'],
} as const;

export function evidenceCopy(language: InspectionLanguage) {
  const index = language === 'fr' ? 0 : language === 'es' ? 1 : 2;
  return Object.fromEntries(Object.entries(labels).map(([k, values]) => [k, values[index]])) as Record<keyof typeof labels, string>;
}

// An untouched, unselected proposal is pending. Rejection requires a deliberate
// action, and a bulk selection must never silently override that choice.
export function decisionOf(item: InspectionItem): NonNullable<InspectionItem['decision']> {
  if (!item.selected && item.decision === 'rejected') return 'rejected';
  if (item.wasEdited || item.decision === 'edited') return 'edited';
  return item.selected ? 'accepted' : 'pending';
}

export function chooseSuggestion(item: InspectionItem, selected: boolean, reject = false): InspectionItem {
  if (item.source !== 'ai') return { ...item, selected };
  const wasEdited = !!item.wasEdited || item.decision === 'edited';
  return {
    ...item, wasEdited, selected: selected && !reject, confirmed: reject ? false : item.confirmed,
    decision: reject ? 'rejected' : wasEdited ? 'edited' : selected ? 'accepted' : 'pending',
  };
}

// Completing routing details such as the assignee or due date is not a
// correction to the observation. Editing a suggestion never selects it.
export function recordEdit(before: InspectionItem, after: InspectionItem, saved: InspectionItem = before): InspectionItem {
  const fields = ['title', 'description', 'action', 'at', 'x', 'y', 'zone', 'trade', 'priority', 'lotId'] as const;
  if (before.source !== 'ai') return after;
  // Match the server's normalized, net edit. Retyping the same text must
  // not create a temporary "edited" badge, nor clear an earlier saved edit.
  const normalize = (value: string | number) => typeof value === 'string' ? value.trim() : value;
  const wasEdited = !!saved.wasEdited || saved.decision === 'edited' ||
    fields.some(key => normalize(saved[key]) !== normalize(after[key]));
  // Only reopening a dismissed finding should make it eligible for bulk selection.
  return { ...after, wasEdited, decision: decisionOf(before) === 'rejected' ? 'rejected' :
    wasEdited ? 'edited' : after.selected ? 'accepted' : 'pending' };
}
