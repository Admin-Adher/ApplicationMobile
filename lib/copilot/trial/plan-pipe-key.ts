// Keys belong to one sheet. A drawing can use the same short code as
// an unrelated project. Never store an inferred key in a global dictionary.
type Tag={x:number;y:number;u:number;v:number;w:number;h:number;text:string};
const supply='Eau glacée départ',back='Eau glacée retour';
const meanings=new Map<string,string>([
  ['EAU REFROIDIE SECONDAIRE ALIMENTATION','Eau refroidie secondaire aller'],
  ['EAU REFROIDIE SECONDAIRE RETOUR','Eau refroidie secondaire retour'],
  ['EAU GLACEE','Eau glacée'],['EAU GLACEE DEPART',supply],['DEPART EAU GLACEE',supply],
  ['EAU GLACEE ALLER',supply],['CHILLED WATER SUPPLY',supply],['EAU GLACEE RETOUR',back],
  ['RETOUR EAU GLACEE',back],['CHILLED WATER RETURN',back],
  ['EAU CHAUDE','Eau chaude'],['EAU CHAUDE RETOUR','Eau chaude retour'],
  ['EAU CHAUDE SANITAIRE','Eau chaude'],['DOMESTIC HOT WATER','Eau chaude'],
  ['EAU FROIDE SANITAIRE','Eau froide'],['EAU FROIDE','Eau froide'],['DOMESTIC COLD WATER','Eau froide'],
  ['BOUCLAGE EAU CHAUDE SANITAIRE','Bouclage ECS'],['RETOUR ECS','Bouclage ECS'],
  ['HOT WATER RETURN','Bouclage ECS'],['DOMESTIC HOT WATER RETURN','Bouclage ECS'],
  ["ADDUCTION D'EAU POTABLE",'Eau potable'],['EAU POTABLE','Eau potable'],
  ['EAUX USEES','Évacuation sanitaire'],['EAUX VANNES','Eaux vannes'],['EAUX PLUVIALES','Eaux pluviales'],
  ['RESEAU SPRINKLER','Réseau sprinklers'],['RESEAU SPRINKLERS','Réseau sprinklers'],
  ['SPRINKLER PIPING','Réseau sprinklers'],['SPRINKLER PIPING MAIN','Réseau sprinklers'],
  ['RESEAU INCENDIE ARME','Réseau RIA'],['ROBINET INCENDIE ARME','Réseau RIA'],
  ['COLONNE SECHE','Colonne sèche'],['CONDENSAT','Condensats'],['LIAISON FRIGORIFIQUE','Fluide frigorigène'],
]);
export const keyText=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
  .replace(/[’]/g,"'").replace(/[‐‑–—-]/g,' ').replace(/\s+/g,' ').trim();
const undot=(s:string)=>s.replace(/\b([A-Z])\.([A-Z])\.([A-Z])\.?/g,'$1$2$3');
const short=/^[A-Z]{2,6}$/;

export function sheetKey(labels:Tag[]){
  const codes=new Map<string,string>(),legend=new Set<Tag>();
  function define(code:string,value:string){
    codes.set(code,codes.has(code)&&codes.get(code)!==value?'':value);
  }
  const descriptions:Tag[]=[],marks:Tag[]=[];
  for(const p of labels){
    if(p.text.length>95)continue;
    const t=undot(keyText(p.text));
    if(short.test(t))marks.push(p);
    if(meanings.has(t))descriptions.push(p);
    const explicit=t.match(/^([A-Z]{2,6})\s*[:=]\s*(.+)$/)||
      undot(p.text.toUpperCase()).match(/^([A-Z]{2,6})\s+[-–—]\s+(.+)$/);
    if(explicit){
      const value=meanings.get(keyText(explicit[2]));
      if(value||/^(?:EFS?|ECS|EGR|EGD|OGR|CHWS|CHWR|SPRK|SPK|RIA)$/.test(explicit[1])){
        define(explicit[1],value??'');legend.add(p);
      }
    }
  }
  // Accept separated legend columns only when at least two different rows
  // repeat the column geometry. Use local text axes, also for rotated pages.
  if(descriptions.length<=160&&marks.length<=800){
    const pairs:{p:Tag;d:Tag;offset:number}[]=[];
    for(const d of descriptions){
      const candidates=marks.filter(p=>{
        const dx=d.x-p.x,dy=d.y-p.y,gap=dx*d.u+dy*d.v-(d.w+p.w)/2;
        return d.u*p.u+d.v*p.v>.99&&p.h>=.65*d.h&&p.h<=1.5*d.h&&
          Math.abs(dy*d.u-dx*d.v)<.55*d.h&&gap>=-.2*d.h&&gap<18*d.h;
      });
      if(candidates.length!==1)continue;
      const p=candidates[0];
      pairs.push({p,d,offset:(d.x-p.x)*d.u+(d.y-p.y)*d.v-d.w/2});
    }
    for(const r of pairs){
      const {p,d}=r;
      if(!pairs.some(({p:q,d:e,offset})=>{
        const dx=q.x-p.x,dy=q.y-p.y,h=Math.max(p.h,q.h);
        const row=Math.abs(dx*p.v-dy*p.u);
        return p.text!==q.text&&e.text!==d.text&&p.u*q.u+p.v*q.v>.99&&row>h&&row<32*h&&
          Math.abs(dx*p.u+dy*p.v)<h&&Math.abs(offset-r.offset)<1.5*h;
      }))continue;
      define(undot(keyText(p.text)),meanings.get(keyText(d.text))!);
      legend.add(p);legend.add(d);
    }
  }
  return {codes,legend};
}
export type SheetKey=ReturnType<typeof sheetKey>;

// A local alias is retained in the label for search and review. A diameter
// without a service, or a code printed alone, never establishes a pipe.
const metric='(?:(?:DN|Ø) ?[0-9]{2,4}|[0-9]{2,4} ?(?:Ø|MM))';
const inches=String.raw`(?:[1-9]\d?(?:[- ]\d{1,2}\/(?:2|4|8|16))?|\d{1,2}\/(?:2|4|8|16))\s*"`;
const pattern=new RegExp('^(?:([A-Z]{2,6}|CW/HW) ?('+metric+'|'+inches+')|('+metric+'|'+inches+') ?([A-Z]{2,6}|CW/HW))$');
export function printedService(text:string,key:SheetKey){
  const value=undot(text.toUpperCase()).replace(/(?:''|″|”)/g,'"').replace(/[⌀∅]/g,'Ø')
    .replace(/([A-Z])[-‐](?=DN|Ø|\d)/g,'$1 ').replace(/\s+/g,' ').trim();
  const match=value.replace(/"\s*Ø\s*/g,'" ').match(pattern);
  if(!match)return;
  const code=match[1]||match[4];
  const meaning=key.codes.get(code);
  if(meaning!==undefined)return meaning?text+' · '+meaning:null;
  if(/^(?:CW|HW|D?HWR|DCW|DHW|CW\/HW|HWC|CHWS|CHWR|EGD|EGR|EFS|ECS|RECS|BECS|SPK|SPRK|RIA)$/.test(code))
    return text;
}

// Some exports place both the riser diagram and the symbol table on
// the very same pipe layer. Table samples share a left edge across
// multiple rows, including split lines interrupted by valve symbols.
type Path={a:{x:number;y:number};b:{x:number;y:number};layer:string};
export function symbolTable(paths:Path[]){
  if(paths.length>1800)return [];
  const undot=(s:string)=>s.replace(/\b([A-Z])\.([A-Z])\.([A-Z])\.?/g,'$1$2$3');
const short=paths.filter(({a,b})=>Math.abs(a.y-b.y)<.01&&Math.abs(a.x-b.x)>.7&&Math.abs(a.x-b.x)<6);
  const x=(s:Path)=>Math.min(s.a.x,s.b.x);
  const boxes:{x:number;y:number;u:number;v:number}[]=[];
  for(const a of short){
    if(boxes.some(b=>x(a)>=b.x&&x(a)<=b.u&&a.a.y>=b.y&&a.a.y<=b.v))continue;
    const rows=short.filter(s=>Math.abs(x(s)-x(a))<.12&&Math.abs(s.a.y-a.a.y)<13);
    if(new Set(rows.map(s=>Math.round(s.a.y*4))).size<5)continue;
    const span=rows.map(s=>Math.abs(s.a.x-s.b.x));
    if(Math.max(...span)<Math.min(...span)*1.3)continue;
    const ys=rows.map(s=>s.a.y);
    boxes.push({x:x(a)-.2,u:x(a)+Math.max(...span)+.2,y:Math.min(...ys)-1.4,v:Math.max(...ys)+1.4});
  }
  return boxes;
}
