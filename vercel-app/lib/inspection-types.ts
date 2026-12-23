export type InspectionLanguage = 'fr' | 'en' | 'es';
export type InspectionZone = { at: number; x: number; y: number; label: string };
export type InspectionStart = {
  id: string; planId: string; revision: string; duration: number; size: number;
  mime: 'video/mp4' | 'video/webm' | 'video/quicktime'; zones: InspectionZone[];
  language: InspectionLanguage; allowAI: boolean;
};
export type InspectionOption = { id: string; name: string };
export type InspectionContext = {
  // Optional editor metadata. Older saved drafts have no dependency on these lists.
  siteName?: string;
  zoneNames?: string[];
  manualCompanyIds?: string[];
  ambiguousCompanyIds?: string[];
  plan: InspectionOption & { building: string; level: string; revision: string; fileType: string; };
  companies: InspectionOption[];
  lots: (InspectionOption & { companyId?: string })[];
  rules: { lotId: string; companyId: string; building?: string; level?: string; zone?: string; responsible?: string }[];
  existing: { id: string; title: string; x: number; y: number; number?: number; lotId?: string; zone?: string }[];
  mep: { id: string; label: string; status: string }[];
};
export type InspectionItem = {
  source?: 'manual' | 'ai' | 'legacy';
  evidence?: { at: number; source: 'visual' | 'speech' | 'both'; checked: boolean; speechAt?: number };
  decision?: 'pending' | 'accepted' | 'edited' | 'rejected';
  wasEdited?: boolean;
  id: string; at: number; x: number; y: number; zone: string; title: string; description: string;
  trade: string; action: string; lotId: string; companyId: string; responsible: string;
  priority: 'low' | 'medium' | 'high' | 'critical'; deadline: string;
  warnings: string[]; duplicateIds: string[]; confirmed: boolean; selected: boolean;
  photoRef?: string;
  pointVerified?: boolean;
};
export type InspectionSummary = {
  aiQuota?: boolean;
  id: string; planId: string; status: 'uploading' | 'ready' | 'analyzing' | 'review' | 'failed' | 'committed';
  revision: string; createdAt: string; duration: number; language: InspectionLanguage; count: number;
};
export type CreatedInspectionReserve = { id: string; number: number; itemId: string };
export type InspectionAIBudget = {
  used: number; limit: number; remaining: number; blocked: boolean;
  measuredAt?: string; estimated?: boolean;
};
export type InspectionDetail = InspectionSummary & {
  version: number; zones: InspectionZone[]; context: InspectionContext;
  items: InspectionItem[]; videoUrl: string; planUrl: string; error: string;
  created: CreatedInspectionReserve[]; aiAvailable: boolean;
  aiBudget?: InspectionAIBudget; aiAttemptsRemaining?: number;
};
