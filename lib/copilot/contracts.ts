export const tasks = ['summary','dictate','photo','visit','duplicates','verify','plan','delays','chat','reminder','search'] as const;
export type Task = typeof tasks[number];
export type Lang = 'fr' | 'en' | 'es';
export type ScanTarget = 'walls' | 'networks' | 'structure';
export function isScanTarget(value: unknown): value is ScanTarget {
  return value === 'walls' || value === 'networks' || value === 'structure';
}
// Plan coordinates use the entire, unzoomed page, in percent from top left.
export type PlanPin = { id?: string; number: number; x: number; y: number; title: string; status: string; page?: number };
export type SourceKind = 'reserve' | 'visit' | 'task' | 'plan' | 'document' | 'company';
export type Choice = { id: string; label: string; detail?: string };
export type Source = Choice & { kind: SourceKind; page?: number; score?: number; progress?: number; expected?: number };
export type Draft = {
  title: string; description: string; priority: 'low'|'medium'|'high'|'critical';
  zone?: string; building?: string; level?: string; deadline?: string;
  lotId?: string; company?: string;
};
export type Catalog = {
  project: string; enabled: boolean; canCreate: boolean; canExport: boolean;
  remaining?: number; limit?: number;
  reserves: Choice[]; visits: Choice[]; companies: Choice[]; documents: Choice[]; plans: Choice[];
};
export type Input = {
  projectId: string; lang: Lang; task: Task | 'catalog';
  catalogFor?: 'plan';
  question?: string;
  analysis?: import('./plan-intelligence').PlanAnalysis;
  conversation?: import('./conversations').ConversationAction;
  // The server resolves this reference again within the authorized project.
  focus?: { kind: SourceKind; id: string };
  tone?: 'warm' | 'brief' | 'firm';
  brief?: { excerpt: string; items: { kind: SourceKind; id: string }[] };
  history?: { role: 'user' | 'assistant'; text: string }[];
  reserveId?: string; visitId?: string; companyId?: string;
  ductScanRef?: string;
  // Only for explicit snapping assistance. Omitting it keeps the HVAC scan.
  target?: ScanTarget;
  planId?: string; documentId?: string; page?: number; assetId?: string; pageCount?: number;
  // JPEG data URLs only. One photograph for photo, before and after (in order)
  // for verify. One optional rendered page for plan/search. Never a URL to fetch.
  images?: string[];
  // Extracted text from the chosen file's pages. Page numbers start at 1.
  pages?: { page: number; text: string }[];
  // ISO civil date at the site, independent of server UTC.
  today?: string;
};
export type Result = {
  reliability?: 'anchored'|'review'|'ambiguous'; evidence?: {label:string; x:number; y:number}[];
  text: string; sources: Source[]; draft?: Draft;
  // Percentages of the source image, before fitting it into the preview.
  marker?: { x: number; y: number };
  priorities?: { label: string; source: Source; date?: string; location?: string }[];
  stats?: { active: number; closed: number; overdue: number; verification: number; lateTasks: number };
  verdict?: 'visible' | 'partial' | 'persists' | 'inconclusive';
  mode: 'model' | 'rules'; remaining?: number; limit?: number;
  warning?: string;
};
export type Failure = { code: 'MISSING'|'CONFLICT'|'SESSION'|'FORBIDDEN'|'INVALID'|'UNAVAILABLE'|'LIMIT'|'RATE'|'INPUT'|'TOO_LARGE'|'MODEL'|'NETWORK' };
