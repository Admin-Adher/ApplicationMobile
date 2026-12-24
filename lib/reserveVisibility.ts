import type { Company, Reserve, User } from '../constants/types';

function normalize(value?: string | null): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export function reserveCompanyTokens(reserve: Pick<Reserve, 'company' | 'companies'>): string[] {
  const tokens = [
    ...(Array.isArray(reserve.companies) ? reserve.companies : []),
    reserve.company,
  ]
    .map(value => String(value ?? '').trim())
    .filter(Boolean);

  return Array.from(new Set(tokens));
}

export function reserveMatchesCompany(
  reserve: Pick<Reserve, 'company' | 'companies'>,
  company?: Pick<Company, 'id' | 'name'> | null,
): boolean {
  if (!company) return false;
  const companyId = String(company.id ?? '').trim();
  const companyName = normalize(company.name);
  if (!companyId && !companyName) return false;

  return reserveCompanyTokens(reserve).some(token => {
    const raw = String(token ?? '').trim();
    return raw === companyId || normalize(raw) === companyName;
  });
}

/**
 * Index once per dashboard input instead of normalizing every reserve for
 * every company. Use object keys so duplicate names keep all matches.
 */
export function groupReservesByCompany<
  T extends Pick<Reserve, 'company' | 'companies'>,
  C extends Pick<Company, 'id' | 'name'>,
>(reserves: readonly T[], companies: readonly C[]): Map<C, T[]> {
  const groups = new Map<C, T[]>();
  const byId = new Map<string, C[]>();
  const byName = new Map<string, C[]>();
  for (const company of companies) {
    const id = String(company.id ?? '').trim();
    const name = normalize(company.name);
    if (!id && !name) continue;
    if (id) {
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id)!.push(company);
    }
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name)!.push(company);
  }
  for (const reserve of reserves) {
    const matches = new Set<C>();
    for (const token of reserveCompanyTokens(reserve)) {
      for (const company of byId.get(token) ?? []) matches.add(company);
      for (const company of byName.get(normalize(token)) ?? []) matches.add(company);
    }
    for (const company of matches) {
      if (!groups.has(company)) groups.set(company, []);
      groups.get(company)!.push(reserve);
    }
  }
  return groups;
}

type DeletableReserve = Pick<Reserve, 'company' | 'companies'> & {
  deletedAt?: string | null;
  deleted_at?: string | null;
};

export function isDeletedReserve(reserve: DeletableReserve): boolean {
  return Boolean(reserve.deletedAt ?? reserve.deleted_at);
}

function reservesForUserCompany<T extends Pick<Reserve, 'company' | 'companies'>>(
  reserves: T[],
  user: Pick<User, 'role' | 'companyId'> | null | undefined,
  companies: Array<Pick<Company, 'id' | 'name'>>,
): T[] {
  if (user?.role !== 'sous_traitant') return reserves;
  const company = companies.find(item => item.id === user.companyId);
  if (!company) return [];
  return reserves.filter(reserve => reserveMatchesCompany(reserve, company));
}

export function visibleReservesForUser<T extends DeletableReserve>(
  reserves: T[],
  user: Pick<User, 'role' | 'companyId'> | null | undefined,
  companies: Array<Pick<Company, 'id' | 'name'>>,
): T[] {
  return reservesForUserCompany(
    reserves.filter(reserve => !isDeletedReserve(reserve)),
    user,
    companies,
  );
}

export function deletedReservesForUser<T extends DeletableReserve>(
  reserves: T[],
  user: Pick<User, 'role' | 'companyId'> | null | undefined,
  companies: Array<Pick<Company, 'id' | 'name'>>,
): T[] {
  return reservesForUserCompany(
    reserves.filter(isDeletedReserve),
    user,
    companies,
  );
}
