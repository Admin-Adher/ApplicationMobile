import type { MemoryRequest, PlanMemory, PlanScope } from './plan-intelligence';

// A single read from the same authorized file response. This is a closure so
// neither JSON serialization nor a copied page can replay the user's reviews.
export type InitialReviews = (owner:string, scope:PlanScope) => PlanMemory | undefined;

export function initialReviews(owner:string, scope:PlanScope, data:unknown): InitialReviews | undefined {
  if (!owner || !scope.projectId || !scope.planId || !scope.assetId || !scope.lang ||
      !Number.isSafeInteger(scope.page) || scope.page < 1 || scope.page > 9999 ||
      !data || typeof data !== 'object' || Array.isArray(data)) return;
  const { projectId, planId, assetId, page, lang } = scope;
  const matches = (other:PlanScope) => other.projectId === projectId && other.planId === planId &&
    other.assetId === assetId && other.page === page && other.lang === lang;
  const result = data as Partial<{owner:string; memory:PlanMemory}> & PlanScope;
  if (result.owner !== owner || !matches(result)) return;
  let memory = result.memory;
  if (!memory || !Number.isSafeInteger(memory.version) || memory.version < 0 ||
      !Array.isArray(memory.revisions) || !memory.revisions.every(r => r?.feature && typeof r.action === 'string') ||
      (memory.references !== undefined && !Array.isArray(memory.references)) ||
      (memory.examples !== undefined && (!Array.isArray(memory.examples) || !memory.examples.every(Array.isArray)))) return;
  return (user,target) => {
    const value = memory;
    memory = undefined;
    if (user === owner && matches(target) && target.pinLinks === true && target.roomExamples === true) return value;
  };
}

export function withInitialReviews(owner:string, initial:InitialReviews | undefined, request:MemoryRequest):MemoryRequest {
  if (!initial) return request;
  return async (scope,signal,change) => {
    // Drop even on a write or cancellation. Every subsequent read and all
    // writes use the usual endpoint with a new authorization check.
    const first = initial(owner,scope);
    if (signal.aborted) throw Error('NETWORK');
    if (!change && first) return first;
    return request(scope,signal,change);
  };
}
