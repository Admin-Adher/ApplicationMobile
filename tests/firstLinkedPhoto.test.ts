import { expect, it } from 'vitest';
import { firstLinkedPhoto } from '../lib/firstLinkedPhoto';

it('uses the first available thumbnail in the current visible gallery only', () => {
  const first = [{reserveId:'a'}, {reserveId:'a',uri:''}, {reserveId:'a',uri:'one'},
    {reserveId:'a',uri:'two'}, {reserveId:'b',uri:'three'}, {uri:'unassigned'}];
  expect(firstLinkedPhoto(first,'a')).toBe('one');
  expect(firstLinkedPhoto(first,'b')).toBe('three');
  expect(firstLinkedPhoto(first,'c')).toBeNull();
  expect(firstLinkedPhoto(first.slice(3),'a')).toBe('two');
  expect(firstLinkedPhoto([],'a')).toBeNull();
  expect(firstLinkedPhoto([{reserveId:'a',uri:'other'}],'a')).toBe('other');
  expect(firstLinkedPhoto(first,'a')).toBe('one');
});

it('scans a shared photo array once for repeated reserve cards', () => {
  let reads = 0;
  const rows = Array.from({length:100}, (_,i) => ({
    reserveId:String(i), get uri(){ reads++; return String(i); },
  }));
  expect(firstLinkedPhoto(rows,'99')).toBe('99');
  const firstPass = reads;
  for (const row of rows) expect(firstLinkedPhoto(rows,row.reserveId)).toBe(row.reserveId);
  expect(reads).toBe(firstPass);
});
