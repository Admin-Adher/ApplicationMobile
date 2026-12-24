import { expect, it } from 'vitest';
import { groupReservesByCompany, reserveMatchesCompany } from '../lib/reserveVisibility';

it('matches individual dashboard filters without duplicating multi-company reservations', () => {
  const companies = [
    { id: 'A', name: 'Électricité  Nord' },
    { id: 'B', name: 'electricite nord' },
    { id: 'C', name: 'A' },
    { id: 'D', name: 'Plomberie' },
    { id: '', name: '' },
  ];
  const rows = [
    {company:'A', companies:[' A ', 'ÉLECTRICITÉ NORD', 'B']},
    {company:'  electricité    nord  '}, {company:'a'}, {company:'c'},
    {company:'C'}, {companies:[]}, {company:''}, {company:'inconnu'},
  ];
  const index = groupReservesByCompany(rows, companies);
  for (const co of companies) {
    expect(index.get(co) ?? []).toEqual(rows.filter(row => reserveMatchesCompany(row, co)));
  }
  expect(index.get(companies[0])).toHaveLength(2);
  expect(index.get(companies[2])).toHaveLength(3);
  expect(groupReservesByCompany([], companies).size).toBe(0);
  expect(groupReservesByCompany(rows, []).size).toBe(0);
});
