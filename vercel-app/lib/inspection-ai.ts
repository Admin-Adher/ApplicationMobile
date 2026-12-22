import { randomUUID } from 'node:crypto';
import type { InspectionContext, InspectionItem, InspectionStart } from './inspection-types';
import { matchInspection } from './inspection-matching';
import { checkVideoSignature, readStart } from './inspection-validation';

type Analysis = { video: Uint8Array; start: InspectionStart; context: InspectionContext };
const MAX_ITEMS = 20;
const REQUEST_TIMEOUT_MS = 75_000;

type Failure = 'ai_unavailable' | 'ai_input' | 'ai_rate' | 'ai_timeout' | 'ai_provider' | 'ai_result';

// Never forward provider payloads, headers, signed URLs or video details to clients or logs.
export class InspectionAIError extends Error {
  code: Failure;
  constructor(code: Failure) {
    super(code);
    this.name = 'InspectionAIError';
    this.code = code;
  }
}

function settings() {
  const secret = process.env.BUILDTRACK_INSPECTION_SECRET?.trim();
  const address = process.env.BUILDTRACK_INSPECTION_WORKER_URL?.trim();
  if (typeof window !== 'undefined' || !address || !secret || !/^[A-Za-z0-9._~+\/=-]{32,256}$/.test(secret)) return null;
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.workers.dev') || url.port
      || url.username || url.password || url.search || url.hash || url.pathname !== '/v1/inspect') return null;
    return { secret, url: url.href };
  } catch { return null; }
}

export function isInspectionAIConfigured(): boolean {
  return settings() !== null;
}

// Upper bound for an authorized clip. The actual usage replaces this hold
// only after a valid usage receipt. No estimate comes from the device.
export function inspectionMaxNeurons(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 90) throw new InspectionAIError('ai_input');
  return 350;
}

function checkedStart({ video, start, context }: Analysis) {
  try {
    const capture = readStart(start);
    if (!capture.allowAI || capture.planId !== context.plan.id || capture.revision !== context.plan.revision) {
      throw new InspectionAIError('ai_input');
    }
    checkVideoSignature(video, capture);
    // WebM and other Matroska files have the same EBML magic.
    if (capture.mime === 'video/webm' && !Buffer.from(video.subarray(0, 256)).includes('webm')) {
      throw new InspectionAIError('ai_input');
    }
    return capture;
  } catch {
    throw new InspectionAIError('ai_input');
  }
}

const copy = {
  fr: {
    audio: 'Son indisponible sur une partie de la vidéo. Vérifiez le commentaire.', voice: 'Observation orale. Vérifiez la photo.',
    uncertain: 'Constat à vérifier sur la vidéo.', location: 'Vérifiez le repère de chaque défaut dans la zone.',
    limit: 'Limite de 20 propositions. Vérifiez les autres passages.',
  },
  en: {
    audio: 'Audio unavailable for part of the recording. Check the commentary.', voice: 'Spoken observation. Check the photo.',
    uncertain: 'Check the observation in the video.', location: 'Check each issue’s location within the area.',
    limit: 'Limited to 20 suggestions. Review the remaining footage.',
  },
  es: {
    audio: 'Audio no disponible en parte del vídeo. Revise el comentario.', voice: 'Observación oral. Revise la foto.',
    uncertain: 'Verifique la observación en el vídeo.', location: 'Compruebe la ubicación de cada defecto en la zona.',
    limit: 'Límite de 20 propuestas. Revise el resto del vídeo.',
  },
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never { throw new InspectionAIError('ai_result'); }

function clean(value: unknown, limit: number, optional = false) {
  if (typeof value !== 'string') invalid();
  const text = value.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if ((!text && !optional) || /https?:\/\/|(?:javascript|btmedia|data):|<\/?[a-z][^>]*>/i.test(text)) invalid();
  return text.slice(0, limit);
}

// Only a generic discipline code leaves the model. Project-specific labels, rules,
// people, location and existing reservations remain on the BuildTrack side.
const specialties: Record<string, RegExp> = {
  hvac: /\b(cvc|hvac|climatisation|climatizacion|ventilation|ventilacion|aire acondicionado|air conditioning|chauffage|heating)\b/,
  plumbing: /\b(plomberie|plumbing|fontaneria|plomeria|sanitary|sanitaire|sanitaria)\b/,
  drainage: /\b(drainage|drenaje|desague|evacuation des eaux|wastewater|saneamiento)\b/,
  sprinklers: /\b(sprinklers?|rociadores?)\b/,
  power: /\b(cfo|courants? forts?|electricite|electricidad|electrical|power|fuerza)\b/,
  low_voltage: /\b(cfa|courants? faibles?|low voltage|corrientes? debiles?|baja tension)\b/,
  fire_alarm: /\b(ssi|deteccion de incendios?|alarma de incendio|fire alarm|detection incendie|fire detection)\b/,
  architecture: /\b(architecture|arquitectura)\b/,
  partitions: /\b(cloisons?|partitions?|tabiqueria|drywall|tabiques?)\b/,
  ceilings: /\b(faux plafonds?|falsos? techos?|cielos? rasos?|ceilings?)\b/,
  paint: /\b(peinture|pintura|painting|paint)\b/,
  joinery: /\b(menuiseries?|carpinteria|joinery|carpentry)\b/,
  tiling: /\b(carrelage|tiling|tiles?|azulejos?|alicatado)\b/,
  structure: /\b(gros oeuvre|structure|structural|estructura)\b/,
};

const reviewLanguage = {
  fr: { ask:'à vérifier', description:'Comparer le détail visible sur la capture avec le plan ou le descriptif du chantier.',
    action:'Vérifier sur place si une intervention est nécessaire.' },
  en: { ask:'to review', description:'Compare the detail in the image with the project plan or specification.',
    action:'Check on site whether any work is needed.' },
  es: { ask:'por verificar', description:'Comparar el detalle visible con el plano o la especificación de la obra.',
    action:'Comprobar en obra si se necesita una intervención.' },
};
const unsupported = /\b(?:non[ -]?conformes?|non[ -]?conformit[ée]s?|non[ -]?compliant|not to code|code violation|no conformes?|incumple|fuera de norma)\b/giu;
const directive = /\b(?:n[ée]cessite|doit|doivent|remplac\w*|installer|r[ée]parer|requires?|must|needs?|replace|debe[n]?|reemplazar|instalar)\b/iu;
const verifyOnly = /^(?:v[ée]rifier|confirmer|contr[ôo]ler|comparer|check|verify|confirm|compare|inspect|verificar|comprobar|confirmar|revisar)\b/iu;

// A visual cue is a question, never a compliance verdict or a work order.
// Discard speculative replacement instructions, including proposed brands.
function visualCheck(title:string, description:string, action:string, lang:InspectionStart['language']) {
  const local=reviewLanguage[lang];
  const neutral=title.replace(unsupported,local.ask);
  const unsupportedDetail = neutral!==title || description.replace(unsupported,'')!==description || directive.test(description);
  return {
    title:neutral.slice(0,150),
    description:unsupportedDetail ? local.description : description,
    action:!unsupportedDetail && verifyOnly.test(action) && !directive.test(action) && action.replace(unsupported,'')===action
      ? action : local.action,
  };
}

function normalize(payload: unknown, start: InspectionStart, context: InspectionContext): InspectionItem[] {
  if (!record(payload) || !Array.isArray(payload.items) || payload.items.length > MAX_ITEMS
    || typeof payload.missingAudio !== 'boolean' || typeof payload.overflow !== 'boolean' || (payload.overflow && !payload.items.length)) invalid();
  const t = copy[start.language];
  const items = payload.items.map((row: unknown): InspectionItem => {
    if (!record(row)) invalid();
    const { at, discipline, priority, source, uncertain, speechAt, checked } = row;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > start.duration
      || typeof discipline !== 'string' || (discipline !== 'other' && !Object.prototype.hasOwnProperty.call(specialties, discipline))
      || typeof uncertain !== 'boolean' || typeof source !== 'string' || !['visual', 'speech', 'both'].includes(source)
      || (priority !== 'low' && priority !== 'medium' && priority !== 'high' && priority !== 'critical')) invalid();
    if (checked !== undefined && typeof checked !== 'boolean') invalid();
    if (speechAt !== undefined && (source === 'visual' || typeof speechAt !== 'number'
      || !Number.isFinite(speechAt) || speechAt < 0 || speechAt > start.duration)) invalid();
    const evidence: InspectionItem['evidence'] = {
      at, source: source as 'visual' | 'speech' | 'both', checked: checked === true,
      ...(typeof speechAt === 'number' ? { speechAt } : {}),
    };

    // Only the operator's timestamped points may determine a plan location.
    const zone = start.zones.reduce((active, point) => point.at <= at ? point : active);
    const pattern = specialties[discipline];
    const trade = clean(row.trade, 120, true);
    const tradeLabel = trade.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const mismatch = pattern && !pattern.test(tradeLabel) && Object.values(specialties).some(p => p.test(tradeLabel));
    const reviewOnly = uncertain || source === 'visual' || !!mismatch;
    const matches = !reviewOnly && pattern ? context.lots.filter(row => pattern.test(row.name.toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' '))) : [];
    const lot = matches.length === 1 ? matches[0] : undefined;
    const title = clean(row.title, 150), description = clean(row.description, 1500), action = clean(row.action, 600, true);
    const draft = {
      at, x: zone.x, y: zone.y, zone: zone.label.slice(0, 120), lotId: lot?.id ?? '',
      ...(source === 'visual' ? visualCheck(title,description,action,start.language) : {title,description,action}),
    };
    const match = matchInspection(draft, context, start.language);
    const warnings = [...match.warnings];
    if (reviewOnly) warnings.push(t.uncertain);
    if (source === 'speech') warnings.push(t.voice);
    if (payload.overflow) warnings.push(t.limit);
    if (payload.missingAudio) warnings.push(t.audio);
    return {
      ...draft, ...match, evidence, id: randomUUID(), trade:source === 'visual' ? '' : trade,
      priority:source === 'visual' ? 'low' : priority, deadline: '', selected: true, confirmed: false, warnings,
    };
  });
  for (const item of items) {
    if (items.some(other => other !== item && other.x === item.x && other.y === item.y)) {
      item.warnings.push(t.location);
    }
  }
  return items.sort((a, b) => a.at - b.at);
}

// One authenticated binary request. The Worker receives no record IDs, signed
// URLs, coordinates, companies, lot labels, or other project metadata.
export async function analyzeInspection(input: Analysis, onUsage?: (neurons: number) => void): Promise<InspectionItem[]> {
  const config = settings();
  if (!config) throw new InspectionAIError('ai_unavailable');
  const start = checkedStart(input);
  const { context, video } = input;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let result: unknown;
  try {
    const response = await fetch(config.url, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal,
      headers: {
        Authorization: 'Bearer ' + config.secret, 'Content-Type': start.mime, 'Content-Length': String(video.byteLength),
        'X-Inspection-Language': start.language, 'X-Inspection-Seconds': String(start.duration),
      },
      body: video.buffer instanceof ArrayBuffer && video.byteOffset === 0 && video.byteLength === video.buffer.byteLength
        ? video.buffer : new Uint8Array(video),
    });
    if (response.status === 401 || response.status === 503) throw new InspectionAIError('ai_unavailable');
    if (!response.ok && response.status !== 422) throw new InspectionAIError(response.status === 429 ? 'ai_rate' : 'ai_provider');
    const text = await response.text();
    if (text.length > 128000) invalid();
    try { result = JSON.parse(text); } catch { invalid(); }
    // A generation can be billed even when its suggestions are rejected.
    // Only the authenticated Worker's receipt can settle the hold.
    const neurons = record(result) && record(result.usage) ? result.usage.neurons : undefined;
    if (typeof neurons === 'number' && Number.isFinite(neurons) && neurons > 0 && neurons <= 1_000_000) {
      onUsage?.(neurons);
    }
    if (response.status === 422) invalid();
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) throw new InspectionAIError('ai_timeout');
    if (error instanceof InspectionAIError) throw error;
    throw new InspectionAIError('ai_provider');
  }
  return normalize(result, start, context);
}
