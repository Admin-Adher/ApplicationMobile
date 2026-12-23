// Same lexical ranking for the on-device document reader and the server.
// A room number is significant even when it is a single digit.
export function fold(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const ignored = new Set(('le les une un des du de dans pour par la sur et au aux avec quelle quel quelles quels sont est ce mon ou en il a qui que ' +
  'the and what which is of on show me for in at to i are a an los las el la en una un de que para del por como y ' +
  'chantier reserve reserves travaux trouver recherche montre voir tous toutes please').split(' '));
const vocabulary: Record<string, string> = {};
for (const group of [
  'fuite fuites leaking leak fuite infiltrations infiltration fuga',
  'electricite electrique electricien electrical electrico electricidad',
  'plomberie plombier plomberie plumbing plumber fontaneria fontanero',
  'peinture peintre paint painting pintura pintor',
  'porte door puerta', 'fenetre window ventana', 'carrelage carreau carreaux tile tiles baldosa',
  'manque manquant manquante manquants manquantes absent absente missing falta faltante',
  'casse cassee brise endommage endommagee broken damaged roto rota',
  'fissure fissures fissurees fissure crack cracks grieta',
  'douche shower ducha', 'prise socket enchufe', 'cablage cable cables wiring',
  'chambre bedroom habitacion', 'appartement apartment piso appart apt',
  'retard retards overdue delayed retraso', 'ferme fermee cloturee closed cerrada',
]) {
  const values = group.split(' ');
  for (const word of values) vocabulary[word] = values[0];
}

export function terms(value: string) {
  return [...new Set(fold(value).split(' ').filter(x => x && !ignored.has(x) && (x.length > 1 || /\d/.test(x)))
    .map(x => vocabulary[x] ?? x))];
}

export function relevance(query: string[], text: string) {
  if (!query.length) return 0;
  const keys = new Set(terms(text));
  let sum = 0;
  for (const word of query) {
    if (keys.has(word)) sum += /\d/.test(word) ? 2 : 1;
    else if (word.length >= 5 && (keys.has(word + 's') || (word.endsWith('s') && keys.has(word.slice(0, -1))))) sum += 0.9;
  }
  return sum;
}

export type PageText = {page: number; text: string};
// Pick the best passage instead of clipping the start of every long PDF.
export function passages(pages: PageText[], question: string, preferred: number) {
  const query = terms(question).slice(0, 40);
  return pages.map(({ page, text }) => {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 120000);
    let excerpt = '', best = -1;
    for (let i = 0; i < clean.length; i += 1100) {
      const window = clean.slice(i, i + 1600);
      const score = relevance(query, window);
      if (score > best) { excerpt = window; best = score; }
    }
    return { page, text: excerpt, score: best };
  }).filter(row => row.text && (row.score > 0 || row.page === preferred))
    .sort((a,b) => b.score - a.score || Number(b.page === preferred) - Number(a.page === preferred) || a.page - b.page)
    .slice(0, 7).map(({page,text}) => ({page,text}));
}
