import type { Failure, Lang, Task } from '../../../../lib/copilot/contracts';

type Localized = readonly [string, string, string];
export const toolNames = {
  chat: ['Assistant chantier', 'Site assistant', 'Asistente de obra'],
  summary: ['Synthèse du chantier', 'Site summary', 'Resumen de obra'],
  delays: ['Risques de retard', 'Delay risks', 'Riesgos de retraso'],
  visit: ['Compte rendu de visite', 'Visit report', 'Informe de visita'],
  reminder: ['Relance entreprise', 'Follow-up email', 'Recordatorio por correo'],
  dictate: ['Dicter une réserve', 'Dictate a snag', 'Dictar una incidencia'],
  photo: ['Analyser une photo', 'Analyze a photo', 'Analizar una foto'],
  duplicates: ['Chercher des doublons', 'Find duplicates', 'Buscar duplicados'],
  verify: ['Vérifier une reprise', 'Review a repair', 'Revisar una reparación'],
  plan: ['Lire un plan', 'Read a plan', 'Leer un plano'],
  search: ['Explorer les documents', 'Search documents', 'Buscar en documentos'],
} satisfies Record<Task, Localized>;

export const hints = {
  chat: ['Sur quoi veux-tu faire le point ?', 'What do you need to check?', '¿Qué necesitas consultar?'],
  summary: ['Faire le point sur les réserves et les échéances du chantier.', 'Review snags and upcoming site deadlines.', 'Revisar las incidencias y los próximos plazos de la obra.'],
  delays: ['Repérer les retards et les points à surveiller. Ce sont des estimations.', 'Identify delays and risks. These are estimates.', 'Detectar retrasos y riesgos. Son estimaciones.'],
  visit: ['Préparer un brouillon à partir des informations de la visite et des réserves associées.', 'Draft a report using the visit details and linked snags.', 'Preparar un borrador a partir de la visita y las incidencias vinculadas.'],
  reminder: ['Préparer un e-mail modifiable. Aucun message ne sera envoyé.', 'Draft an editable email. No message will be sent.', 'Redactar un correo editable. No se enviará ningún mensaje.'],
  dictate: ['Indique le lieu précis, le défaut et le lot concerné. Tu pourras vérifier la fiche avant de l’enregistrer.', 'Specify the location, defect and trade. Review the draft before saving.', 'Indica la ubicación, el defecto y el oficio. Podrás revisar la ficha antes de guardarla.'],
  photo: ['Choisis une vue nette du défaut, de préférence sans personne identifiable.', 'Choose a clear photo of the defect, preferably without identifiable people.', 'Elige una imagen clara del defecto, si es posible sin personas identificables.'],
  duplicates: ['Compare les réserves entre elles ou décris un nouveau défaut pour chercher une correspondance.', 'Compare existing snags or describe a new defect to find matches.', 'Compara las incidencias o describe un defecto nuevo para buscar coincidencias.'],
  verify: ['Compare deux photos du même point, prises sous le même angle. La réserve restera inchangée.', 'Compare two photos from the same angle. The snag will remain unchanged.', 'Compara dos fotos desde el mismo ángulo. La incidencia seguirá sin cambios.'],
  plan: ['Sélectionne la page à examiner. Confirme les cotes et les symboles sur le plan original.', 'Choose a page. Verify dimensions and symbols on the original drawing.', 'Elige la página. Confirma las cotas y los símbolos en el plano original.'],
  search: ['Cherche par nom dans le catalogue ou choisis un document pour interroger son contenu.', 'Search the catalog by name or select a document to search its contents.', 'Busca por nombre en el catálogo o elige un documento para consultar su contenido.'],
} satisfies Record<Task, Localized>;

const labels = {
  brand: ['Copilote IA', 'AI Copilot', 'Copiloto IA'],
  site: ['Chantier', 'Project', 'Obra'],
  chooseSite: ['Choisis un chantier pour commencer.', 'Choose a site to start.', 'Elige una obra para empezar.'],
  actions: ['Outils', 'Tools', 'Herramientas'],
  work: ['Suivi du chantier', 'Site management', 'Seguimiento'],
  snags: ['Réserves', 'Snags', 'Incidencias'],
  resources: ['Plans et documents', 'Plans and documents', 'Planos y documentos'],
  launch: ['Ouvrir le copilote', 'Open Copilot', 'Abrir el copiloto'],
  close: ['Fermer', 'Close', 'Cerrar'],
  retry: ['Réessayer', 'Try again', 'Reintentar'],
  stop: ['Arrêter', 'Stop', 'Detener'],
  loading: ['Chargement du chantier…', 'Loading site…', 'Cargando la obra…'],
  pending: ['Analyse en cours…', 'Analyzing…', 'Analizando…'],
  available: ['neurones restants', 'neurons left', 'neuronas disponibles'],
  restricted: ['Les outils en gris sont indisponibles pour ce chantier ou ce quota.', 'Dimmed tools are unavailable for this site or budget.', 'Las herramientas atenuadas no están disponibles para esta obra o cuota.'],
  consent: ['Autoriser ces analyses pour ce chantier jusqu’à la fermeture du copilote ?', 'Allow analysis for this project until you close Copilot?', '¿Autorizar este análisis de la obra hasta cerrar el copiloto?'],
  filter: ['Filtrer la liste', 'Filter list', 'Filtrar lista'],
  noMatch: ['Aucun résultat pour ce filtre.', 'No matching results.', 'Ningún resultado para este filtro.'],
  replace: ['Remplacer le brouillon que tu as modifié ?', 'Replace your edited draft?', '¿Reemplazar el borrador que editaste?'],
  repeat: ['Relancer l’analyse', 'Run again', 'Volver a analizar'],
  shorten: ['Raccourcis ta saisie à 4 000 caractères.', 'Shorten the input to 4,000 characters.', 'Acorta el texto a 4000 caracteres.'],
  review: ['À vérifier sur place avant toute décision.', 'Verify on site before making a decision.', 'Compruébalo en obra antes de decidir.'],
  privacy: ['En lançant l’analyse, tu autorises BuildTrack à transmettre à Cloudflare les éléments utiles du chantier et ta sélection.', 'Running this analysis allows BuildTrack to send relevant project data and your selection to Cloudflare.', 'Al iniciar el análisis autorizas a BuildTrack a enviar a Cloudflare los datos pertinentes de la obra y tu selección.'],
  voiceConfirm: ['La dictée de ton navigateur peut envoyer l’audio à son fournisseur. Autoriser la dictée maintenant ?', 'Your browser may send audio to its speech service. Start dictation now?', 'El navegador puede enviar el audio a su proveedor de voz. ¿Iniciar el dictado?'],
  voiceFallback: ['Dictée indisponible. Utilise le micro du clavier ou saisis le texte.', 'Dictation unavailable. Use keyboard dictation or type your text.', 'Dictado no disponible. Usa el micrófono del teclado o escribe el texto.'],
  voice: ['Dicter', 'Dictate', 'Dictar'],
  before: ['Avant', 'Before', 'Antes'],
  after: ['Après', 'After', 'Después'],
  add: ['Ajouter une photo', 'Add photo', 'Añadir una foto'],
  remove: ['Retirer', 'Remove', 'Quitar'],
  same: ['Choisis deux photos différentes.', 'Choose two different photos.', 'Elige dos fotos distintas.'],
  attached: ['Utiliser la photo de la fiche', 'Use photo from snag', 'Usar foto de la ficha'],
  choose: ['Sélectionner…', 'Select…', 'Seleccionar…'],
  allDocs: ['Tous les noms de documents', 'All document names', 'Todos los nombres de documentos'],
  allSnags: ['Toutes les réserves', 'All snags', 'Todas las incidencias'],
  empty: ['Aucun élément disponible pour ce chantier.', 'No items available for this site.', 'No hay elementos para esta obra.'],
  reserves: ['Réserve', 'Snag', 'Incidencia'],
  visits: ['Visite', 'Visit', 'Visita'],
  companies: ['Entreprise', 'Company', 'Empresa'],
  documents: ['Document', 'Document', 'Documento'],
  plans: ['Plan', 'Plan', 'Plano'],
  page: ['Page', 'Page', 'Página'],
  pages: ['PDF ou image. La recherche porte sur les 80 premières pages de texte. Pour un scan, précise la page.', 'PDF or image. Search covers the first 80 text pages. For a scan, specify the page.', 'PDF o imagen. La búsqueda cubre las primeras 80 páginas de texto. Para un escaneo, indica la página.'],
  question: ['Ta question', 'Your question', 'Tu pregunta'],
  notes: ['Précisions facultatives', 'Optional details', 'Detalles opcionales'],
  transcription: ['Dictée ou texte libre', 'Dictation or text', 'Dictado o texto'],
  example: ['Quelles entreprises ont des réserves en retard ?', 'Which companies have overdue snags?', '¿Qué empresas tienen incidencias vencidas?'],
  example2: ['Quelles sont les priorités cette semaine ?', 'What are this week’s priorities?', '¿Cuáles son las prioridades de esta semana?'],
  example3: ['Appartement 203, salle de bain, joint manquant autour du receveur…', 'Unit 203, bathroom, missing seal around the shower tray…', 'Apartamento 203, baño, falta sellado alrededor del plato de ducha…'],
  prompt: ['Écris ou dicte ta question…', 'Type or dictate your question…', 'Escribe o dicta tu pregunta…'],
  go: ['Lancer l’analyse', 'Run analysis', 'Iniciar análisis'],
  ask: ['Demander', 'Ask', 'Consultar'],
  prepare: ['Préparer le brouillon', 'Prepare draft', 'Preparar borrador'],
  newChat: ['Nouvelle discussion', 'New chat', 'Nueva conversación'],
  reset: ['Effacer la saisie', 'Clear input', 'Borrar los datos'],
  confirmClear: ['Effacer la saisie et le résultat de cet outil ?', 'Clear this tool’s input and results?', '¿Borrar la entrada y el resultado de esta herramienta?'],
  source: ['Sources', 'Sources', 'Fuentes'],
  similar: ['Réserves à comparer', 'Snags to compare', 'Incidencias para comparar'],
  mode: ['Analyse IA', 'AI analysis', 'Análisis IA'],
  rules: ['Calcul sur les données du chantier', 'Based on site records', 'Cálculo con los datos de obra'],
  edit: ['Brouillon modifiable', 'Editable draft', 'Borrador editable'],
  copied: ['Texte copié', 'Copied', 'Copiado'],
  copy: ['Copier', 'Copy', 'Copiar'],
  pdf: ['Imprimer / PDF', 'Print / PDF', 'Imprimir / PDF'],
  create: ['Vérifier la fiche', 'Review draft', 'Revisar ficha'],
  manual: ['Créer manuellement', 'Create manually', 'Crear manualmente'],
  visible: ['Reprise visible', 'Repair visible', 'Reparación visible'],
  partial: ['Reprise partielle', 'Partial repair', 'Reparación parcial'],
  persists: ['Défaut encore visible', 'Defect still visible', 'Defecto aún visible'],
  inconclusive: ['Comparaison non concluante', 'Inconclusive comparison', 'Comparación no concluyente'],
  stale: ['Fiche indisponible. Actualise le chantier avant de réessayer.', 'Record unavailable. Refresh the site and retry.', 'Ficha no disponible. Actualiza la obra y vuelve a intentarlo.'],
  failedCopy: ['Copie indisponible. Sélectionne le texte pour le copier.', 'Clipboard unavailable. Select the text to copy it.', 'Portapapeles no disponible. Selecciona el texto para copiarlo.'],
  SESSION: ['Reconnecte-toi pour continuer.', 'Sign in again to continue.', 'Vuelve a iniciar sesión para continuar.'],
  FORBIDDEN: ['Le copilote n’est pas activé pour ce chantier ou ce compte.', 'Copilot is not enabled for this site or account.', 'El copiloto no está habilitado para esta obra o cuenta.'],
  INVALID: ['Vérifie les champs et réessaie.', 'Check the fields and retry.', 'Revisa los campos y vuelve a intentarlo.'],
  UNAVAILABLE: ['Service indisponible. Réessaie dans un instant.', 'Service unavailable. Try again shortly.', 'Servicio no disponible. Inténtalo en un momento.'],
  LIMIT: ['Quota IA atteint. Réessaie après le renouvellement du quota.', 'AI limit reached. Retry after the quota resets.', 'Cuota de IA agotada. Vuelve a intentarlo cuando se renueve.'],
  RATE: ['Trop de tentatives. Patiente un instant.', 'Too many requests. Wait a moment.', 'Demasiadas solicitudes. Espera un momento.'],
  INPUT: ['Fichier illisible ou page incorrecte. Vérifie le numéro et le format du fichier.', 'Unreadable file or invalid page. Check the format and page number.', 'Archivo ilegible o página incorrecta. Comprueba el formato y la página.'],
  TOO_LARGE: ['Fichier trop volumineux. Choisis un extrait.', 'File too large. Choose a smaller file.', 'Archivo demasiado grande. Elige un fragmento.'],
  MODEL: ['L’IA n’a pas donné de réponse exploitable. Précise la demande et réessaie.', 'No usable AI answer. Add detail and try again.', 'La IA no ha dado una respuesta útil. Añade detalles e inténtalo de nuevo.'],
  NETWORK: ['Connexion interrompue. Ta saisie reste disponible dans cette fenêtre.', 'Connection interrupted. Your input is kept in this window.', 'Conexión interrumpida. Tus datos se conservan en esta ventana.'],
} satisfies Record<string | Failure['code'], Localized>;

export type Label = keyof typeof labels;

export function local(lang: Lang, strings: Localized) {
  return strings[lang === 'fr' ? 0 : lang === 'en' ? 1 : 2];
}

export function translate(lang: Lang) {
  return (key: Label) => local(lang, labels[key]);
}

export function errorLabel(error: unknown): Label {
  const key = error instanceof Error ? error.message : '';
  return /^(SESSION|FORBIDDEN|INVALID|UNAVAILABLE|LIMIT|RATE|INPUT|TOO_LARGE|MODEL|NETWORK)$/.test(key) ? key as Label : 'NETWORK';
}
