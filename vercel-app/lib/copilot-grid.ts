import type { Input } from '../../lib/copilot/contracts';

// Coordinates along the two families in PDF points. The end bubbles can
// move along their axes between disciplines, so discard that coordinate.
type Axis = [label:string, position:number];
export type Grid = { vertical:Axis[]; horizontal:Axis[] };
type Mark = { label:string; position:number; side:number };
type Band = { axes:Axis[]; side:number };
// Smaller than a printed point, with room for rounding on both pages.
const tolerance=.3;
const ordinal=(s:string)=>/^[A-Z]$/.test(s)?s.charCodeAt(0):Number(s);
const points=(axes:Axis[],size:number):Axis[]=>axes.map(([label,pos])=>[label,pos*size/100]);
const same=(a:Axis[],b:Axis[])=>a.length===b.length&&a.every(([label,pos],i)=>
  label===b[i][0]&&Math.abs(pos-b[i][1])<=tolerance);

// Only retain an ordered, contiguous family of principal labels. Isolated
// numbers, room codes, dimensions and secondary axes are not anchors.
function bands(marks:Mark[]):Band[] {
  const found:Band[]=[];
  marks.sort((a,b)=>a.side-b.side);
  for(let i=0;i<marks.length;){
    const side=marks[i].side;
    let end=i+1;
    while(end<marks.length&&marks[end].side-side<=.1)end++;
    const row=marks.slice(i,end).sort((a,b)=>a.position-b.position);
    i=end;
    if(row.length<4||row[row.length-1].position-row[0].position<15)continue;
    const step=ordinal(row[1].label)-ordinal(row[0].label);
    if(Math.abs(step)!==1||row.some((p,j)=>j>0&&(p.position-row[j-1].position<.5||
      ordinal(p.label)-ordinal(row[j-1].label)!==step)))continue;
    found.push({axes:row.map(p=>[p.label,p.position]),side});
  }
  return found;
}

// The two rows of labels must flank the same drawing, outside the span
// of the other family. A schedule or a distant detail is not a second axis.
function beside(side:number, axes:Axis[]) {
  const start=axes[0][1], end=axes[axes.length-1][1];
  const gap=Math.max(start-side,side-end);
  return gap>0&&gap<(end-start)/2;
}

// Regular rows and columns also occur in schedules and title blocks.
function distinctive(axes:Axis[]) {
  const gaps=axes.slice(1).map(([,pos],i)=>pos-axes[i][1]);
  return Math.max(...gaps)>1.05*Math.min(...gaps);
}

function residual(a:Axis[],b:Axis[]) {
  if(a.length!==b.length||a.length<4||a.some(([label],i)=>label!==b[i][0]))return Infinity;
  const shifts=a.map(([,pos],i)=>pos-b[i][1]);
  const translation=shifts.reduce((sum,n)=>sum+n,0)/shifts.length;
  return Math.max(...shifts.map(n=>Math.abs(n-translation)));
}

/** Match complete grids by translation alone. The maximum error is in PDF
 * points, not a length on site. A match does not establish room identity. */
export function matchGrids(a:Grid,b:Grid) {
  const error=Math.max(residual(a.vertical,b.vertical),residual(a.horizontal,b.horizontal));
  if(error<=tolerance)return {vertical:a.vertical.length,horizontal:a.horizontal.length,error};
}

export function gridOf(input:Input):Grid|undefined {
  const analysis=input.analysis;
  if(!analysis)return;
  const {width,height,lines}=analysis;
  if(!(Number.isFinite(width)&&width>0&&Number.isFinite(height)&&height>0))return;
  const marks=lines.filter(([x,y,text])=>x>=0&&x<=100&&y>=0&&y<=100&&/^(?:[A-Z]|\d{1,3})$/.test(text));
  let grid:Grid|undefined;
  for(const letters of [false,true]){
    const vertical=bands(marks.filter(([,,s])=>/^[A-Z]/.test(s)===letters)
      .map(([x,y,label])=>({label,position:x,side:y})));
    const horizontal=bands(marks.filter(([,,s])=>/^[A-Z]/.test(s)!==letters)
      .map(([x,y,label])=>({label,position:y,side:x})));
    for(const v of vertical)for(const h of horizontal){
      if(v.axes.length+h.axes.length<10||!beside(v.side,h.axes)||!beside(h.side,v.axes))continue;
      if(!distinctive(v.axes)&&!distinctive(h.axes))continue;
      const candidate={vertical:points(v.axes,width),horizontal:points(h.axes,height)};
      // Opposite borders can print the same axes twice. Reject competing
      // views, even identical layouts printed at different positions.
      if(grid&&(!same(grid.vertical,candidate.vertical)||!same(grid.horizontal,candidate.horizontal)))return;
      grid??=candidate;
    }
  }
  return grid;
}
