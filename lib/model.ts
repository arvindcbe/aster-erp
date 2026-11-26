import type { Customer } from './customers';
export type Component = { name: string; material: string; qty: number; partNumber?: string; drawingNumber?: string; materialCondition?: string; receivedQty?: number };
export type Payment = {amount:number; method:'Cash'|'UPI'; reference?:string; stage:'Drop-off'|'Pickup'; staff:string; at:string};
export type Job = {
 trackingToken?:string;
 mode?: 'DC'|'No DC'; phone?:string; consent?:boolean; receivedBy?:string; payments?:Payment[];
 id: string; customerId?: string; customer: string; reference: string; dcDate?: string; poNumber?: string; receivedWeight?: number; whiteLayerMax?: number; coreHardness?: number; due: string; priority: string;
 parts: Component[]; weight: number; packages: {type:string; count:number}[];
 process: string; hardnessMin: number; hardnessMax: number; depthMin: number; depthMax: number;
 status: 'Received'|'Processing'|'Inspection'|'Ready'|'Dispatched';
 batch: string; readings: number[]; depth: number|null; rate: number;
 received: string; dispatchedWeight: number|null; tolerance: number; notes: string;
};
export type Batch = { id:string; furnace:string; process:string; jobs:string[]; status:string; };
export type State = {canSecondary?:boolean; staff?:string; processes?:string[];customers:Customer[]; jobs:Job[]; batches:Batch[]; activity:{text:string;time:string}[]};
export const packaging = ['Tray','Box','Gunny Bag','Pallet','Bin','Loose Pieces','Other'];
export function seed(): State {
 const date = new Date().toISOString().slice(0,10);
 const base = {reference:'DC-16525051',due:date,priority:'Normal',packages:[{type:'Tray',count:2}],process:'Nitriding',hardnessMin:950,hardnessMax:1050,depthMin:.2,depthMax:.3,rate:50,received:date,dispatchedWeight:null,tolerance:.1,notes:'Customer-owned components. Combined net weight.',batch:'',readings:[],depth:null};
 return {customers:[],jobs:[
 {...base,id:'FF-1001',customer:'Northstar Precision',parts:[{name:'Cavity pin · Ø55 × 63',material:'Tool steel',qty:1},{name:'Sleeve · Ø70 × 181',material:'Tool steel',qty:1},{name:'Stripper plate · 290 × 124 × 48',material:'Tool steel',qty:1},{name:'Core pin · Ø66 × 274',material:'Tool steel',qty:1}],weight:13.2,status:'Received'},
 {...base,id:'FF-1002',customer:'Atlas Motion Works',parts:[{name:'Drive shaft · Ø40 × 220',material:'42CrMo4',qty:24}],weight:48.6,status:'Processing',batch:'B-2401',priority:'Urgent'},
 {...base,id:'FF-1003',customer:'Vertex Tooling',parts:[{name:'Guide bush · Ø32 × 60',material:'20MnCr5',qty:40}],weight:21.8,status:'Inspection',batch:'B-2398'},
 {...base,id:'FF-1004',customer:'Northstar Precision',parts:[{name:'Locating pin · Ø18 × 80',material:'SS420',qty:60}],weight:16.4,status:'Ready',batch:'B-2397',readings:[968,973,977,980,982],depth:.2},
 ],batches:[{id:'B-2401',furnace:'Furnace 01',process:'Nitriding',jobs:['FF-1002'],status:'Running'},{id:'B-2398',furnace:'Furnace 02',process:'Nitriding',jobs:['FF-1003'],status:'Completed'}],activity:[{text:'Demo workspace created',time:new Date().toISOString()}]};
}
export function quantity(j:Job) { return j.parts.reduce((sum,p)=>sum+p.qty,0); }
export function qualityPass(j:Job) { return j.readings.length>0 && j.readings.every(v=>v>=j.hardnessMin&&v<=j.hardnessMax)&&j.depth!==null&&j.depth>=j.depthMin&&j.depth<=j.depthMax; }
