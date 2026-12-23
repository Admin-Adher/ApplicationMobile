export type Row = Record<string, any>;
export type Snapshot = {
  site: Row; reserves: Row[]; visits: Row[]; tasks: Row[]; lots: Row[];
  companies: Row[]; plans: Row[]; documents: Row[];
};

