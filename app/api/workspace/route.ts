import { env } from 'cloudflare:workers';
import { seed, qualityPass, type State, type Job } from '../../../lib/model';
import {legacyCustomer, normalize, readCustomer} from '../../../lib/customers';

import {phoneNumber,payment} from '../../../lib/receiving';
async function access(req:Request,user:string){
 const defaults=['Nitriding','Gas nitriding','Plasma nitriding','FNC','Induction hardening','Quench & temper','Annealing'];
 await env.DB!.prepare('INSERT OR IGNORE INTO process_master(name) SELECT value FROM json_each(?) WHERE NOT EXISTS(SELECT 1 FROM process_master)').bind(JSON.stringify(defaults)).run();
 const [grant,master]=await Promise.all([env.DB!.prepare('SELECT owner FROM secondary_access WHERE owner=?').bind(user).first(),env.DB!.prepare('SELECT name FROM process_master ORDER BY rowid').all<{name:string}>()]);
 return {canSecondary:!!grant||user==='a9a50fa8-2382-46c5-a4c6-b7d6e06c756f',staff:req.headers.get('oai-authenticated-user-email')||user,processes:master.results.map(p=>p.name)};
}
function loadState(data:string): State {
 const state:State = JSON.parse(data);
 state.customers ??= [];
 const byName = new Map(state.customers.map(c => [normalize(c['Ledger Name']), c]));
 for (const job of state.jobs) {
   if (job.customerId || job.mode==='No DC') continue;
   const key = normalize(job.customer);
   const customer = byName.get(key) || legacyCustomer(job.customer);
   if (!byName.has(key)) {state.customers.push(customer); byName.set(key, customer);}
   job.customerId = customer.id;
 }
 return state;
}
function clientState(state:State,rights:Awaited<ReturnType<typeof access>>) {
 return {...state,...rights, customers:state.customers.map(c => ({
   id:c.id, 'Ledger Name':c['Ledger Name'], 'Group Name':c['Group Name'], 'Short Name':c['Short Name'],
   'Mobile No':c['Mobile No'], 'TIN No':c['TIN No'], 'CST No':c['CST No'], 'ECC No':c['ECC No']
 }))};
}
export const dynamic = 'force-dynamic';
const json = (data: unknown, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
function owner(req:Request) { return req.headers.get('oai-authenticated-user-id'); }
function validJob(j:Job) {
 const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
 const optionalText = (value: unknown) => value === undefined || (typeof value === 'string' && value.length <= 200);
 const validDate = !j.dcDate || (typeof j.dcDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.dcDate) &&
   Number.isFinite(Date.parse(j.dcDate)) && new Date(j.dcDate).toISOString().slice(0,10) === j.dcDate);
 return validDate && optionalText(j.poNumber)
 && [j.receivedWeight,j.whiteLayerMax,j.coreHardness].every(value=>value===undefined||nonnegative(value))
 && j.customer?.trim() && j.parts?.length>0 && j.parts.length<=100 && j.parts.every(p=>p.name?.trim()&&Number.isInteger(p.qty)&&p.qty>0 && [p.partNumber,p.drawingNumber,p.materialCondition].every(optionalText) && (p.receivedQty===undefined || (Number.isInteger(p.receivedQty)&&p.receivedQty>=0)))
 && Number.isFinite(j.weight)&&j.weight>0 && Number.isFinite(j.rate)&&j.rate>=0
 && j.packages?.length>0 && j.packages.every(p=>p.type?.trim()&&Number.isInteger(p.count)&&p.count>0)
 && [j.hardnessMin,j.hardnessMax,j.depthMin,j.depthMax,j.tolerance].every(v=>Number.isFinite(v)&&v>=0)
 && j.hardnessMin<=j.hardnessMax && j.depthMin<=j.depthMax && j.process?.trim();
}
export async function GET(req:Request) {
 const user=owner(req); if(!user) return json({error:'Sign in to open your workspace.'},401);
 const initial=seed();
 await env.DB!.prepare('INSERT OR IGNORE INTO workspace (owner,version,data) VALUES (?,0,?)').bind(user,JSON.stringify(initial)).run();
 const row=await env.DB!.prepare('SELECT data,version FROM workspace WHERE owner=?').bind(user).first<{data:string;version:number}>();
 const state=loadState(row!.data); const rights=await access(req,user); if(!rights.canSecondary && state.jobs.some(j=>j.mode==='No DC'))return json({error:'Workspace access requires administrator review.'},403);
 return json({state:clientState(state,rights),version:row!.version});
}
export async function POST(req:Request) {
 const user=owner(req); if(!user) return json({error:'Sign in required.'},401);
 if(req.headers.get('origin') && req.headers.get('origin')!==new URL(req.url).origin) return json({error:'Invalid origin.'},403);
 try {
 const body=await req.json() as any;
 const row=await env.DB!.prepare('SELECT data,version FROM workspace WHERE owner=?').bind(user).first<{data:string;version:number}>();
 if(!row||row.version!==body.version) return json({error:'This workspace changed on another device. Refresh and try again.'},409);
 const s=loadState(row.data); let customerId:string|undefined; let message='';
 const rights=await access(req,user);
 if(!rights.canSecondary && (body.job?.mode==='No DC'||s.jobs.some(j=>j.mode==='No DC')))return json({error:'Secondary inward access required.'},403);
 const before=new Map(s.jobs.map(j=>[j.id,j.status]));
 const writes:D1PreparedStatement[]=[];
 const conditional=(sql:string,...args:(string|number)[])=>env.DB!.prepare(sql+' AND EXISTS(SELECT 1 FROM workspace WHERE owner=? AND version=?)').bind(...args,user,row.version);
 const job=s.jobs.find(j=>j.id===body.id);
 if (body.action==='createCustomer') {
 const details=readCustomer(body.customer);
 if (s.customers.some(c=>normalize(c['Ledger Name'])===normalize(details['Ledger Name']))) throw Error('This ledger name already exists. Select the existing customer.');
 customerId=crypto.randomUUID();
 s.customers.push({...details,id:customerId});
 message=details['Ledger Name']+' saved and selected.';
 } else if(body.action==='create') {
 const j={...body.job,id:'FF-'+crypto.randomUUID().slice(0,8).toUpperCase(),status:'Received',batch:'',readings:[],depth:null,dispatchedWeight:null,received:new Date().toISOString().slice(0,10)} as Job;
 delete j.trackingToken;
 j.mode=body.job.mode==='No DC'?'No DC':'DC';
 j.receivedBy=rights.staff;
 j.payments=body.job.payment?[payment(body.job.payment,'Drop-off',rights.staff)]:[];
 delete (j as any).payment;
 j.phone=body.job.phone?phoneNumber(body.job.phone):undefined;
 j.consent=!!j.phone&&body.job.consent===true;
 if(body.job.receiptDate){
   const date=String(body.job.receiptDate);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||new Date(date).toISOString().slice(0,10)!==date)throw Error('Invalid receipt date.');
   j.received=date;
 }
 if(!rights.processes.includes(j.process))throw Error('Select a process from the process master.');
 if(j.mode==='No DC'){
   if(!j.phone||!body.job.receiptDate)throw Error('Mobile number and receipt date are required.');
   j.id='SI-'+crypto.randomUUID().slice(0,8).toUpperCase(); delete j.customerId; delete j.dcDate; j.reference='';
   writes.push(conditional('INSERT INTO secondary_inward(job_id,owner,received_by,received_at) SELECT ?,?,?,? WHERE 1=1',j.id,user,rights.staff,new Date().toISOString()));
 }
 if(j.customerId) {
   const master=s.customers.find(c=>c.id===j.customerId);
   if(!master) throw Error('Select a customer from this workspace.');
   j.customer=master['Ledger Name'];
 }
 if(!validJob(j)) throw new Error('Check component counts, packaging, weight and specification limits.');
 if(!j.customerId && j.mode!=='No DC') {
   const existing=s.customers.find(c=>normalize(c['Ledger Name'])===normalize(j.customer));
   const master=existing || legacyCustomer(j.customer);
   if(!existing) s.customers.push(master);
   j.customerId=master.id; j.customer=master['Ledger Name'];
 }
 s.jobs.unshift(j); message=j.id+' received from '+j.customer;
 } else if(body.action==='contact' && job){
   const old=job.phone||'unset';job.phone=phoneNumber(body.phone);job.consent=body.consent===true;
   writes.push(conditional("UPDATE message_outbox SET state='cancelled' WHERE owner=? AND job_id=? AND state IN ('pending','retry')",user,job.id));
   message=rights.staff+' updated '+job.id+' contact from '+old+' to '+job.phone;
 } else if(body.action==='batch') {
 const jobs=s.jobs.filter(j=>body.ids?.includes(j.id));
 if(!jobs.length||jobs.some(j=>j.status!=='Received')||jobs.some(j=>j.process!==jobs[0].process)) throw new Error('Select received groups with the same process.');
 const id='B-'+crypto.randomUUID().slice(0,6).toUpperCase();
 s.batches.unshift({id,furnace:String(body.furnace||'Furnace 01'),process:jobs[0].process,jobs:jobs.map(j=>j.id),status:'Running'});
 jobs.forEach(j=>{j.batch=id;j.status='Processing';}); message=id+' loaded with '+jobs.length+' groups';
 } else if(body.action==='complete') {
 const b=s.batches.find(b=>b.id===body.id); if(!b||b.status!=='Running') throw new Error('Batch is not running.');
 b.status='Completed'; s.jobs.filter(j=>j.batch===b.id&&j.status==='Processing').forEach(j=>j.status='Inspection'); message=b.id+' sent to inspection';
 } else if(body.action==='inspect') {
 if(!job||job.status!=='Inspection') throw new Error('Job must be awaiting inspection.');
 if(!Array.isArray(body.readings)||!body.readings.length||body.readings.some((v:unknown)=>typeof v!=='number'||!Number.isFinite(v)||v<0)||!Number.isFinite(body.depth)||body.depth<0) throw new Error('Enter valid hardness readings and case depth.');
 job.readings=body.readings; job.depth=body.depth; job.status=qualityPass(job)?'Ready':'Inspection'; message=job.id+(job.status==='Ready'?' passed inspection':' held for out-of-range results');
 } else if(body.action==='dispatch') {
 if(!job||job.status!=='Ready'||!qualityPass(job)) throw new Error('Quality release is required.');
 if(!Number.isFinite(body.weight)||body.weight<=0||Math.abs(body.weight-job.weight)>job.tolerance+1e-8) throw new Error('Dispatch weight exceeds the approved variance.');
 if(body.payment)job.payments=[...(job.payments||[]),payment(body.payment,'Pickup',rights.staff)];
 job.dispatchedWeight=body.weight;job.status='Dispatched';message=job.id+' dispatched with all components reconciled';
 } else throw new Error('Unknown action.');
 s.activity.unshift({text:message,time:new Date().toISOString()});s.activity=s.activity.slice(0,100);
 for(const updated of s.jobs){
   const changed=before.get(updated.id)!==updated.status;
   const contactEdit=body.action==='contact'&&body.id===updated.id;
   if(changed || contactEdit){
     if(!updated.trackingToken||contactEdit)updated.trackingToken=crypto.randomUUID().replaceAll('-','');
     writes.push(conditional('INSERT OR REPLACE INTO job_tracking(token,owner,job_id,status,pieces,updated) SELECT ?,?,?,?,?,? WHERE 1=1',updated.trackingToken,user,updated.id,updated.status,updated.parts.reduce((n,p)=>n+p.qty,0),new Date().toISOString()));
   }
   if(updated.phone && (before.get(updated.id)!==updated.status || (body.action==='contact'&&updated.id===body.id))){
     writes.push(conditional('INSERT OR REPLACE INTO job_contact(owner,job_id,phone,status,consent) SELECT ?,?,?,?,? WHERE 1=1',user,updated.id,updated.phone,updated.status,Number(!!updated.consent)));
   }
   const resend=body.action==='contact'&&updated.id===body.id&&body.resend===true;
   if(!updated.phone||!updated.consent||(!resend&&(before.get(updated.id)===updated.status||updated.status==='Inspection')))continue;
   writes.push(conditional('INSERT INTO message_outbox(id,owner,job_id,phone,event) SELECT ?,?,?,?,? WHERE 1=1',crypto.randomUUID(),user,updated.id,updated.phone,updated.status));
 }
 writes.push(env.DB!.prepare('UPDATE workspace SET data=?,version=version+1 WHERE owner=? AND version=?').bind(JSON.stringify(s),user,row.version));
 const results=await env.DB!.batch(writes);const result=results[results.length-1];
 if(!result.meta.changes) return json({error:'Concurrent update. Refresh and try again.'},409);
 return json({state:clientState(s,rights),customerId,version:row.version+1,message});
 } catch(e) {return json({error:e instanceof Error?e.message:'Unable to save.'},400);}
}
