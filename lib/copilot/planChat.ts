import type { Lang } from './contracts';
import { fold } from './retrieval';

// The label helps distinguish sheets with the same title. Only the ID goes
// to the chat API, which checks access and loads the plan on the server.
export function planChatContext(plan: { id: string; name: string; building?: string; level?: string }) {
  return {
    focus: { kind: 'plan' as const, id: plan.id },
    label: [plan.building, plan.level, plan.name].map(value => value?.trim()).filter(Boolean).join(' · '),
  };
}

// Chat has no page field. Make the current sheet explicit in the visible
// question, just as when the user types a page number of their own.
export function planChatPrompt(lang: Lang, page: number | undefined, draft: string) {
  const text = draft.trim();
  const query = page ? fold(text) : '';
  const acrossSheets = /\b(tout ce batiment|tous niveaux confondus|tous (?:les )?batiments|tous les plans)\b/.test(query)
    || /\b(entire building|all floors|all buildings|all (?:project )?plans)\b/.test(query)
    || /\b(todo este edificio|todas las plantas|todos los edificios|todos los planos|toda la obra)\b/.test(query);
  const active = !acrossSheets && page && Number.isInteger(page) && page >= 1 && page <= 9999 ? page : undefined;
  const explicit = active && query.match(/\b(?:page|pagina|sheet|feuille) (\d{1,4})\b/);
  const pageLabel = active ? (lang === 'es' ? 'Página ' : 'Page ') + (explicit ? explicit[1] : active) : '';
  const prefix = pageLabel && !explicit ? pageLabel + ' · ' : '';
  return { pageLabel, question: text && prefix + text, maxLength: 4000 - prefix.length };
}

export const planChatSuggestions: Record<Lang, { label: string; question: string }[]> = {
  fr: [
    { label: 'Nombre de pièces', question: 'Combien de pièces y a-t-il sur ce plan ?' },
    { label: 'Réserves ouvertes', question: 'Quelles réserves restent ouvertes sur ce plan ?' },
    { label: 'Dimensions', question: 'Quelles dimensions peut-on vérifier sur ce plan ?' },
    { label: 'Avant réception', question: 'Quels points techniques faut-il contrôler avant réception ?' },
    { label: 'Bâtiment entier', question: 'Combien de chambres ou pièces numérotées y a-t-il dans tout ce bâtiment, tous niveaux confondus ?' },
    { label: 'Chantier entier', question: 'Combien de chambres au total sur tous les plans du chantier, tous bâtiments confondus ?' },
  ],
  en: [
    { label: 'Room count', question: 'How many rooms are on this plan?' },
    { label: 'Open issues', question: 'Which issues are still open on this plan?' },
    { label: 'Dimensions', question: 'Which dimensions can be verified on this plan?' },
    { label: 'Handover checks', question: 'What technical details should be checked before handover?' },
    { label: 'Entire building', question: 'How many numbered bedrooms or rooms are there in this entire building, across all floors?' },
    { label: 'Entire project', question: 'How many bedrooms are there in total across all project plans and all buildings?' },
  ],
  es: [
    { label: 'Habitaciones', question: '¿Cuántas habitaciones hay en este plano?' },
    { label: 'Incidencias', question: '¿Qué incidencias siguen abiertas en este plano?' },
    { label: 'Dimensiones', question: '¿Qué dimensiones se pueden verificar en este plano?' },
    { label: 'Antes de la entrega', question: '¿Qué aspectos técnicos hay que revisar antes de la entrega?' },
    { label: 'Edificio completo', question: '¿Cuántas habitaciones o estancias numeradas hay en todo este edificio, en todas las plantas?' },
    { label: 'Toda la obra', question: '¿Cuántas habitaciones hay en total en los planos de toda la obra, incluidos todos los edificios?' },
  ],
};
