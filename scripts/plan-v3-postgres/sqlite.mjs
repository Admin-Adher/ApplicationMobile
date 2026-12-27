// The local shim implements the D1 call surface. All SQL, transactions
// and trigger behavior below run through SQLite using the checked-in schemas.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
export function memoryD1(beforeCoordinator) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for(const name of ['projection','coordinator']) {
    if(name==='coordinator') beforeCoordinator?.(sqlite);
    sqlite.exec(readFileSync(new URL('../../cloudflare/plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  }
  const db={
    withSession(policy) {
      if(policy!=='first-primary') throw Error('Expected primary session');
      return db;
    },
    prepare(text) {
      const statement=sqlite.prepare(text);
      return {bind(...values){
        const args=text.includes('?1') ? [Object.fromEntries(values.map((v,i)=>['?'+(i+1),v]))] : values;
        return {
          run:()=>({success:true,meta:statement.run(...args)}),
          first:()=>statement.get(...args)??null,
        };
      }};
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results=statements.map(s=>s.run());
        sqlite.exec('COMMIT');
        return results;
      } catch(error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return {db,sqlite};
}
