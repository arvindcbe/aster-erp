import { env } from 'cloudflare:workers';
import { seed, qualityPass, type State, type Job } from '../../../lib/model';
export const dynamic = 'force-dynamic';
const json = (data: unknown, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
function owner(req:Request) { return req.headers.get('oai-authenticated-user-id'); }
function validJob(j:Job) {
 return j.customer?.trim() && j.parts?.length>0 && j.parts.length<=100 && j.parts.every(p=>p.name?.trim()&&Number.isInteger(p.qty)&&p.qty>0)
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
 return json({state:JSON.parse(row!.data),version:row!.version});
}
export async function POST(req:Request) {
 const user=owner(req); if(!user) return json({error:'Sign in required.'},401);
 if(req.headers.get('origin') && req.headers.get('origin')!==new URL(req.url).origin) return json({error:'Invalid origin.'},403);
 try {
 const body=await req.json() as any;
 const row=await env.DB!.prepare('SELECT data,version FROM workspace WHERE owner=?').bind(user).first<{data:string;version:number}>();
 if(!row||row.version!==body.version) return json({error:'This workspace changed on another device. Refresh and try again.'},409);
 const s:State=JSON.parse(row.data); let message='';
 const job=s.jobs.find(j=>j.id===body.id);
 if(body.action==='create') {
 const j={...body.job,id:'FF-'+crypto.randomUUID().slice(0,8).toUpperCase(),status:'Received',batch:'',readings:[],depth:null,dispatchedWeight:null,received:new Date().toISOString().slice(0,10)} as Job;
 if(!validJob(j)) throw new Error('Check component counts, packaging, weight and specification limits.');
 s.jobs.unshift(j); message=j.id+' received from '+j.customer;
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
 job.dispatchedWeight=body.weight;job.status='Dispatched';message=job.id+' dispatched with all components reconciled';
 } else throw new Error('Unknown action.');
 s.activity.unshift({text:message,time:new Date().toISOString()});s.activity=s.activity.slice(0,100);
 const result=await env.DB!.prepare('UPDATE workspace SET data=?,version=version+1 WHERE owner=? AND version=?').bind(JSON.stringify(s),user,row.version).run();
 if(!result.meta.changes) return json({error:'Concurrent update. Refresh and try again.'},409);
 return json({state:s,version:row.version+1,message});
 } catch(e) {return json({error:e instanceof Error?e.message:'Unable to save.'},400);}
}
