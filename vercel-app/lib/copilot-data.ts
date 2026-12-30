export type Row = Record<string, any>;
export type TechnicalPassage = {
  source:'decision'|'action'|'work'|'materials'|'check'|'incident'|'handover'|'handoverItem';
  date?:string; text:string; status?:string; deadline?:string;
};
export type Snapshot = {
  site: Row; reserves: Row[]; visits: Row[]; tasks: Row[]; lots: Row[];
  companies: Row[]; plans: Row[]; documents: Row[];
  // Only aggregated results of optional, question-specific reads.
  siteTools?: Record<string, Record<string, number | string | Record<string, number>>>;
  // Bound to the current request. Never serialize the raw rows or the query.
  technicalReading?: (site:string,question:string,today:string) => TechnicalPassage[] | undefined;
  // Server-only binding. Never join progress from a previous PDF revision.
  progressBinding?: {planId:string; assetId?:string};
};

