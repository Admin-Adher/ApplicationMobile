import {describe,expect,it} from 'vitest';
import {spaceUse} from '../vercel-app/lib/copilot-space-use';
import {spaceUseValidation} from './fixtures/spaceUseValidation';

// The independent set still contains ambiguous or unseen vocabulary.
// Keep each category and false sleeping-room predictions bounded separately.
const knownErrors:Record<string,number>={
  fixtures:4,storage:1,technical:3,bedroom:1,circulation:1,
};

describe('Room use on unseen multilingual labels',()=>{
  for(const {round,category,expected,groups} of spaceUseValidation){
    it(round+' / '+category,()=>{
      const limit=round==='blind'?knownErrors[category]??0:0;
      const errors=groups.flatMap(group=>group.split('|'))
        .map(label=>({label,predicted:spaceUse(label)}))
        .filter(row=>row.predicted!==expected);
      expect(errors.length,JSON.stringify(errors)).toBeLessThanOrEqual(limit);
      if(category!=='fixtures'&&category!=='storage'){
        expect(errors.filter(e=>e.predicted==='bedroom')).toEqual([]);
      }
    });
  }
});
