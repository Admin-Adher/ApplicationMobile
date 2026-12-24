import type { Point } from './plan-intelligence';
export type InkRun={fittings?:Point[];a:Point;b:Point;service:string;code?:string;tag?:Point;tags?:(Point&{code:string;target?:Point})[];group:string};
export type InkEvidence={runs:InkRun[];devices:{at:Point;port?:Point;radius?:number;fixture?:string;label:string;group:string}[]};
export type InkMark=Point&{id:string;code:string;service:string;target:Point};
