'use client';
import {useState,useEffect,useRef, type FormEvent} from 'react';
import './inward.css';
import {QRCodeSVG} from 'qrcode.react';
import {CustomerPicker, type SaveCustomer} from './customer-picker';
import type {Customer} from '../lib/customers';
import {Flame,LayoutDashboard,PackageOpen,Boxes,Thermometer,ClipboardCheck,Truck,Smartphone,Plus,Search,ArrowUpRight,ArrowRight,ChevronRight,X,Camera,Printer,Check,RefreshCw,FileText,Layers,Clock,ScanLine,AlertCircle} from 'lucide-react';
import {type State,type Job,packaging,quantity,qualityPass} from '../lib/model';

const views=[['Overview',LayoutDashboard],['Inward',PackageOpen],['Inventory',Boxes],['Treatment',Thermometer],['Quality',ClipboardCheck],['Dispatch',Truck],['Documents',FileText],['Mobile',Smartphone]] as const;
const statuses=['Received','Processing','Inspection','Ready','Dispatched'];
function Badge({value}:{value:string}){return <span className={'badge '+value.toLowerCase()}>{value}</span>;}
function ReceiptCode({value}:{value:string}){
 return <figure aria-label={'Job QR code '+value}><QRCodeSVG value={value} size={128} marginSize={4}/><figcaption>{value}</figcaption></figure>;
}
export default function App(){
 const [state,setState]=useState<State|null>(null),[version,setVersion]=useState(0),[view,setView]=useState('Overview'),[query,setQuery]=useState(''),[filter,setFilter]=useState('All'),[selected,setSelected]=useState<string|null>(null),[create,setCreate]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[photos,setPhotos]=useState<any[]>([]),[checked,setChecked]=useState<string[]>([]),[doc,setDoc]=useState('Delivery Challan'),[showDoc,setShowDoc]=useState(false);
 const job=state?.jobs.find(j=>j.id===selected);
 async function refresh(){setError('');try{const r=await fetch('/api/workspace');const d=await r.json() as {state:State;version:number;message:string;error:string};if(!r.ok)throw Error(d.error);setState(d.state);setVersion(d.version);const p=await fetch('/api/photos');if(p.ok)setPhotos(await p.json());}catch(e){setError(String(e instanceof Error?e.message:e));}}
 useEffect(()=>{refresh();},[]);
 async function act(action:string,data:any={}){
 setBusy(true);setError('');try{const r=await fetch('/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,version,...data})});const d=await r.json() as {state:State;version:number;message:string;error:string};if(!r.ok)throw Error(d.error);setState(d.state);setVersion(d.version);setNotice(d.message);setCreate(false);setChecked([]);return true;}catch(e){setError(e instanceof Error?e.message:'Unable to save.');return false;}finally{setBusy(false);}
 }
 const saveCustomer:SaveCustomer=async customer=>{
   const response=await fetch('/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'createCustomer',version,customer})});
   const data=await response.json() as {state:State;version:number;message:string;error:string;customerId:string};
   if(!response.ok){if(response.status===409) await refresh();throw Error(data.error);}
   setState(data.state);setVersion(data.version);setNotice(data.message);return data.customerId;
 };
 async function upload(file:File,j:Job){setBusy(true);try{const fd=new FormData();fd.set('file',file);fd.set('jobId',j.id);const r=await fetch('/api/photos',{method:'POST',body:fd});if(!r.ok)throw Error(await r.text());const photo=await r.json();setPhotos(p=>[...p,photo]);setNotice('Photo uploaded to '+j.id);}catch(e){setError(e instanceof Error?e.message:'Upload failed.');}finally{setBusy(false);}}

 function open(j:Job){setSelected(j.id);setShowDoc(false);setError('');}
 const jobs=state?.jobs||[],active=jobs.filter(j=>j.status!=='Dispatched');
 const [register,setRegister]=useState('DC');
 const filtered=jobs.filter(j=>view!=='Inward'||(j.mode||'DC')===register).filter(j=>(filter==='All'||j.status===filter)&&([j.customer,j.phone,j.reference,j.received].join(' ')+' '+j.id+' '+j.parts.map(p=>p.name).join(' ')).toLowerCase().includes(query.toLowerCase()));
 function table(list:Job[],selectable=false){return <div className="table-scroll"><table><thead><tr>{selectable&&<th></th>}<th>Job / customer</th><th>Components</th><th>Net weight</th><th>Process</th><th>Status</th><th>Due date</th><th></th></tr></thead><tbody>{list.map(j=><tr key={j.id} onClick={()=>open(j)}>{selectable&&<td onClick={e=>e.stopPropagation()}><input aria-label={'Select '+j.id} type="checkbox" checked={checked.includes(j.id)} onChange={e=>setChecked(v=>e.target.checked?[...v,j.id]:v.filter(id=>id!==j.id))}/></td>}<td><b className="mono">{j.id}</b><small>{j.customer}</small></td><td>{quantity(j)} pcs<small>{j.parts.length} component {j.parts.length===1?'type':'types'}</small></td><td>{j.weight.toFixed(3)} <span className="muted">kg</span></td><td>{j.process}</td><td><Badge value={j.status}/></td><td>{j.due}<small className={j.priority==='Urgent'?'orange':''}>{j.priority}</small></td><td><ChevronRight size={16}/></td></tr>)}</tbody></table>{!list.length&&<div className="empty">No jobs match this view.</div>}</div>;}
 return <div className="shell">
 <aside className="sidebar"><a className="brand" href="/"><span><Flame size={23}/></span>ForgeFlow<span className="brand-dot">.</span></a><div className="workspace-label">WORKSPACE</div><div className="company"><div className="avatar">FH</div><div>Forge Heatworks<small>Demo operations</small></div></div><div className="workspace-label">OPERATIONS</div><nav>{views.map(([name,Icon])=><button key={name} className={view===name?'active':''} onClick={()=>{setView(name);setFilter('All');setQuery('');}}><Icon size={18}/>{name}{name==='Quality'&&<em>{jobs.filter(j=>j.status==='Inspection').length}</em>}</button>)}</nav><div className="sidebar-bottom"><span className="live-dot"/> Private demo workspace<p>Your jobs sync across devices.</p><div className="profile"><div className="avatar">OP</div><div>Operations team<small>Prototype workspace</small></div></div></div></aside>
 <main><header className="topbar"><div>Workspace <ChevronRight size={14}/> <b>{view}</b></div><div className="top-actions"><span className="demo-pill">PROTOTYPE</span><button className="icon-button" aria-label="Refresh workspace" onClick={refresh}><RefreshCw size={17}/></button><div className="avatar small">OP</div></div></header>
 <div className="content">
 {error&&<div className="alert"><AlertCircle size={18}/>{error}{!state&&<a href="/signin-with-chatgpt?return_to=/" target="_top">Sign in</a>}<button onClick={()=>setError('')} aria-label="Dismiss error"><X size={15}/></button></div>}
 {notice&&<div className="notice"><Check size={16}/>{notice}<button onClick={()=>setNotice('')} aria-label="Dismiss message"><X size={15}/></button></div>}
 <div className="page-heading"><div><div className="eyebrow">HEAT TREATMENT OPERATIONS</div><h1>{view==='Overview'?'Every part. Every process.':view==='Mobile'?'Shop floor, in your pocket.':view}</h1><p>{({Overview:'A clear view of your floor, from arrival to release.',Inward:'Receive customer-owned parts and establish their identity.',Inventory:'Follow every group, container and component.',Treatment:'Bring compatible customer groups into one furnace load.',Quality:'Verify specifications before releasing a job.',Dispatch:'Reconcile and return every customer component.',Documents:'Prepare the paperwork that travels with each job.',Mobile:'Receive, identify and photograph parts on the go.'} as any)[view]}</p></div><button className="primary" onClick={()=>setCreate(true)}><Plus size={17}/> New inward</button></div>
 {!state?<div className="panel empty">Connecting to your workspace…</div>:<>
 {view==='Overview'&&<>
 <div className="stats">{[{label:'Active jobs',value:active.length,unit:'groups',icon:Layers,foot:'Across the treatment lifecycle'},{label:'Material on floor',value:active.reduce((n,j)=>n+j.weight,0).toFixed(1),unit:'kg',icon:Boxes,foot:active.reduce((n,j)=>n+quantity(j),0)+' customer-owned pieces'},{label:'Awaiting inspection',value:jobs.filter(j=>j.status==='Inspection').length,unit:'jobs',icon:ClipboardCheck,foot:'Quality review required'},{label:'Ready to dispatch',value:jobs.filter(j=>j.status==='Ready').length,unit:'jobs',icon:Truck,foot:'Inspected and released'}].map((s,i)=><div className={'stat stat-'+i} key={s.label}><div>{s.label}<s.icon size={19}/></div><strong>{s.value}<span>{s.unit}</span></strong><small>{s.foot}</small></div>)}</div>
 <div className="overview-grid"><section className="panel pipeline"><div className="section-title"><h2>Production flow</h2><span className="muted">Live workspace</span></div><div className="stages">{statuses.map((s,i)=><button key={s} onClick={()=>{setView('Inventory');setFilter(s);}}><span className={'stage-num stage-'+i}>{jobs.filter(j=>j.status===s).length}</span><b>{s}</b><small>{i===0?'Checked in':i===1?'In the furnace':i===2?'Quality review':i===3?'Ready for return':'Returned to customer'}</small>{i<4&&<ArrowRight className="stage-arrow" size={15}/>}</button>)}</div></section><section className="next-card"><div className="eyebrow">NEXT ON THE FLOOR</div><h2>{jobs.find(j=>j.status==='Inspection')?.id||'All caught up'}</h2><p>{jobs.find(j=>j.status==='Inspection')?.customer||'Your production flow is clear.'}</p><button onClick={()=>{const j=jobs.find(j=>j.status==='Inspection');if(j)open(j);else setView('Quality');}}>Open quality review <ArrowUpRight size={18}/></button></section></div>
 <section className="panel"><div className="section-title"><div><h2>Recent jobs</h2><p>Customer material currently moving through your facility</p></div><button className="text-button" onClick={()=>setView('Inventory')}>View inventory <ArrowRight size={16}/></button></div>{table(jobs.slice(0,6))}</section>
 <div className="bottom-grid"><section className="panel"><div className="section-title"><h2>Activity log</h2><Clock size={17}/></div>{state.activity.slice(0,4).map((a,i)=><div className="activity" key={i}><span className="activity-dot"/><div>{a.text}<small>{new Date(a.time).toLocaleString()}</small></div></div>)}</section><section className="floor-card"><Smartphone size={29}/><h2>Receiving from the floor?</h2><p>Capture photos, identify groups and record packaging from your phone.</p><button className="secondary" onClick={()=>setView('Mobile')}>Open mobile workspace <ArrowUpRight size={16}/></button></section></div>
 </>}
 {['Inward','Inventory'].includes(view)&&<section className="panel"><div className="toolbar"><div className="tabs">{['All',...statuses].map(s=><button className={filter===s?'selected':''} onClick={()=>setFilter(s)} key={s}>{s}</button>)}</div><label className="search"><Search size={16}/><input placeholder="Search job or customer" value={query} onChange={e=>setQuery(e.target.value)}/></label></div>{view==='Inward'&&state.canSecondary&&<label>Register<select value={register} onChange={e=>setRegister(e.target.value)}><option>DC</option><option>No DC</option></select></label>}{table(filtered)}</section>}
 {view==='Treatment'&&<><section className="panel"><div className="section-title"><div><h2>Ready for treatment</h2><p>Select compatible groups to create a shared furnace load.</p></div><button className="primary" disabled={!checked.length||busy} onClick={()=>act('batch',{ids:checked,furnace:'Furnace 01'})}><Flame size={16}/> Load {checked.length||''} groups</button></div>{table(jobs.filter(j=>j.status==='Received'),true)}</section><div className="batch-grid">{state.batches.map(b=><section className="panel batch" key={b.id}><div className="section-title"><Thermometer size={22}/><Badge value={b.status}/></div><h2>{b.id}</h2><p>{b.furnace} · {b.process}</p><div className="batch-jobs">{b.jobs.map(id=><button key={id} onClick={()=>{setSelected(id);setShowDoc(false);}}>{id}<ArrowUpRight size={14}/></button>)}</div><button className="secondary" disabled={b.status!=='Running'||busy} onClick={()=>act('complete',{id:b.id})}>{b.status==='Running'?'Complete → send to inspection':'Treatment completed'}</button></section>)}</div></>}
 {view==='Quality'&&<section className="panel"><div className="section-title"><h2>Inspection & release queue</h2><Badge value="Inspection"/></div>{table(jobs.filter(j=>['Inspection','Ready'].includes(j.status)))}</section>}
 {view==='Dispatch'&&<section className="panel"><div className="section-title"><h2>Ready and dispatched groups</h2><Truck size={20}/></div>{table(jobs.filter(j=>['Ready','Dispatched'].includes(j.status)))}</section>}
 {view==='Documents'&&<div className="document-grid">{['Delivery Challan','Invoice','Test Certificate'].map((name,i)=><section className="panel document-card" key={name}><div className="document-icon"><FileText size={28}/></div><span className="eyebrow">DOCUMENT 0{i+1}</span><h2>{name}</h2><p>{['Return details with component-level quantities and combined group weight.','Group-based service charges, tax breakdown and total.','Full group coverage with requirements, observed results and readings.'][i]}</p><label>Choose job<select onChange={e=>{setSelected(e.target.value);setDoc(name);setShowDoc(true);}} value=""><option value="" disabled>Select a job to preview</option>{jobs.filter(j=>j.mode!=='No DC').map(j=><option key={j.id} value={j.id}>{j.id} · {j.customer}</option>)}</select></label></section>)}</div>}
 {view==='Mobile'&&<div className="mobile-layout"><div className="phone"><div className="phone-top"><Flame size={22}/><b>ForgeFlow</b><span className="live-dot"/></div><h2>On the floor</h2><p>Find a job. Capture the details.</p><label className="search"><ScanLine size={19}/><input placeholder="Scan or enter job ID" value={query} onChange={e=>setQuery(e.target.value)}/></label><button className="primary wide" onClick={()=>setCreate(true)}><Plus size={18}/> Receive new components</button><div className="eyebrow">YOUR JOBS</div>{filtered.map(j=><button className="mobile-job" key={j.id} onClick={()=>open(j)}><div><b>{j.id}</b><small>{j.customer}</small><span>{quantity(j)} pcs · {j.weight} kg</span></div><ChevronRight size={20}/></button>)}</div><div className="mobile-explain"><span className="eyebrow">BUILT FOR RECEIVING</span><h2>One group.<br/>A complete history.</h2><p>Open a job to photograph components, view its barcode and verify its packaging.</p><div><Check size={18}/> Shared packaging dropdowns</div><div><Check size={18}/> Camera capture and persistent uploads</div><div><Check size={18}/> Barcode scanner keyboard input</div><div><Check size={18}/> Synced with the desktop workspace</div><small>Open this site on your phone and sign in to the same account.</small></div></div>}
 </>}
 <footer>ForgeFlow <span>Heat treatment, connected.</span><span className="footer-right">Demo data · Private workspace</span></footer>
 </div></main>
 {create&&state&&<NewInward workspace={state!} error={error} customers={state?.customers||[]} saveCustomer={saveCustomer} busy={busy} close={()=>setCreate(false)} submit={j=>act('create',{job:j})}/>}
 {job&&!create&&<div className="overlay" onClick={()=>setSelected(null)}><section className={'drawer '+(showDoc?'document-drawer':'')} onClick={e=>e.stopPropagation()}><div className="drawer-top"><div><span className="eyebrow">{showDoc?'DOCUMENT PREVIEW':'COMPONENT GROUP'}</span><h2>{job.id} <Badge value={job.status}/></h2></div><button className="icon-button" aria-label="Close job" onClick={()=>setSelected(null)}><X/></button></div>{error&&<div className="alert">{error}</div>}{showDoc?<><div className="toolbar no-print"><select value={doc} onChange={e=>setDoc(e.target.value)}>{['Delivery Challan','Invoice','Test Certificate'].map(v=><option key={v}>{v}</option>)}</select><button className="secondary" onClick={()=>window.print()}><Printer size={16}/> Print / save PDF</button></div><Document job={job} type={doc}/></>:<>
 <div className="detail-summary"><h3>{job.customer}</h3><p>Customer DC {job.reference||'—'} · Received {job.received}</p><div className="detail-metrics"><div><strong>{quantity(job)}</strong><small>Total pieces</small></div><div><strong>{job.weight.toFixed(3)} <em>kg</em></strong><small>Combined net weight</small></div><div><strong>{job.parts.length}</strong><small>Component types</small></div></div></div>
 <div className="detail-section"><h3>Components in this group</h3>{job.parts.map((p,i)=><div className="component-row" key={i}><div className="component-icon"><Boxes size={18}/></div><div><b>{p.name}</b><small>{p.material||'Material not specified'}</small></div><span>{p.qty} pcs</span></div>)}<p className="helper">Weight belongs to the complete group. Individual component weights have not been allocated.</p></div>
 <div className="detail-section"><h3>Contact & payments</h3><form key={job.id+job.phone} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);act('contact',{id:job.id,phone:f.get('phone'),consent:f.has('consent'),resend:f.has('resend')});}}><label>WhatsApp mobile<input name="phone" type="tel" required defaultValue={job.phone}/></label><label><input type="checkbox" name="consent" defaultChecked={job.consent}/> Customer agrees to updates</label><label><input type="checkbox" name="resend"/> Send current status to this number</label><button className="secondary" disabled={busy}>Save contact</button></form>{(job.payments||[]).map((p,i)=><p key={i}>{p.stage} · {p.method} · ₹{p.amount} · {p.staff} {p.reference}</p>)}<h3>Packaging & identification</h3><div className="chips">{job.packages.map((p,i)=><span key={i}>{p.count} × {p.type}</span>)}</div><ReceiptCode value={job.id}/>{job.trackingToken&&<a href={'/track/'+job.trackingToken} target="_blank" rel="noreferrer">Preview customer tracking page</a>}</div>
 <div className="detail-section"><h3>Receiving photos</h3><div className="photo-grid">{photos.filter(p=>p.job_id===job.id).map(p=><img key={p.id} src={'/api/photos?id='+p.id} alt={'Received components for '+job.id}/>)}</div><label className="upload"><Camera size={20}/>{busy?'Uploading…':'Capture or upload a photo'}<input disabled={busy} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={e=>{const f=e.target.files?.[0];if(f)upload(f,job);}}/></label><small className="muted">JPG, PNG or WebP · up to 8 MB</small></div>
 <div className="detail-section"><h3>Treatment specification</h3><div className="spec-grid"><div><small>Process</small>{job.process}</div><div><small>Surface hardness</small>{job.hardnessMin}–{job.hardnessMax} HV</div><div><small>Case depth</small>{job.depthMin}–{job.depthMax} mm</div><div><small>Furnace batch</small>{job.batch||'Awaiting allocation'}</div></div></div>
 {job.status==='Received'&&<button disabled={busy} className="primary wide" onClick={()=>act('batch',{ids:[job.id],furnace:'Furnace 01'})}><Flame size={18}/> Start treatment in Furnace 01</button>}
 {job.status==='Inspection'&&<form className="detail-section inspection-form" key={job.id+'inspection'} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);act('inspect',{id:job.id,readings:String(f.get('readings')).split(/[,\s]+/).filter(Boolean).map(Number),depth:Number(f.get('depth'))});}}><h3>Record inspection</h3><label>Hardness readings (HV)<input name="readings" required placeholder="968, 973, 977, 980, 982" defaultValue={job.readings.join(', ')}/></label><label>Observed case depth (mm)<input name="depth" type="number" min="0" step=".001" required defaultValue={job.depth??''}/></label><p className="helper">All readings must meet the recorded specification for release.</p><button disabled={busy} className="primary"><ClipboardCheck size={16}/> Save & evaluate results</button></form>}
 {job.readings.length>0&&<div className="detail-section"><h3>Recorded results</h3><p>Hardness {job.readings.join(', ')} HV</p><p>Case depth {job.depth} mm</p><Badge value={qualityPass(job)?'Ready':'Inspection'}/></div>}
 {job.status==='Ready'&&<form className="detail-section" onSubmit={e=>{e.preventDefault();act('dispatch',{id:job.id,payment:paymentData(new FormData(e.currentTarget)),weight:Number(new FormData(e.currentTarget).get('weight'))});}}><PaymentFields/><h3>Dispatch all {quantity(job)} pieces</h3><label>Outbound combined net weight (kg)<input type="number" name="weight" step=".001" min=".001" required defaultValue={job.weight}/></label><p className="helper">Approved weight variance ±{job.tolerance} kg. This prototype dispatches the entire group.</p><button disabled={busy} className="primary"><Truck size={16}/> Confirm dispatch</button></form>}
 {job.mode!=='No DC'&&<div className="detail-section"><button className="secondary wide" onClick={()=>setShowDoc(true)}><FileText size={17}/> Preview documents</button></div>}
 </>}</section></div>}
 </div>;
}
function paymentData(f:FormData){
 const amount=f.get('paymentAmount');
 return amount?{amount:Number(amount),method:String(f.get('paymentMethod')),reference:String(f.get('upiRef')||'')}:undefined;
}
function PaymentFields(){const [method,setMethod]=useState('Cash');return <fieldset><legend>Payment collected (optional)</legend><div className="form-grid"><label>Amount (INR)<input name="paymentAmount" type="number" min=".01" step=".01"/></label><label>Method<select name="paymentMethod" value={method} onChange={e=>setMethod(e.target.value)}><option>Cash</option><option>UPI</option></select></label>{method==='UPI'&&<label>UPI reference (optional)<input name="upiRef"/></label>}</div></fieldset>}
function NewInward({workspace,close,submit,busy,customers,saveCustomer,error}:{workspace:State;customers:Customer[];saveCustomer:SaveCustomer;close:()=>void;submit:(j:Partial<Job>&{payment?:ReturnType<typeof paymentData>;receiptDate?:string})=>void;busy:boolean;error:string}){
 const [mode,setMode]=useState<'DC'|'No DC'>('DC'),[phone,setPhone]=useState(''),[name,setName]=useState('');
 const prior=workspace.jobs.filter(j=>phone.trim() && j.phone===phone.trim());
 const [parts,setParts]=useState([0]), nextPart=useRef(1);
 const [packs,setPacks]=useState([{type:'Tray',count:1}]);
 const [section,setSection]=useState(0);
 const [summary,setSummary]=useState({pieces:0,weight:'',reference:''});
 function updateSummary(form:HTMLFormElement){
   const values=new FormData(form);
   setSummary({pieces:parts.reduce((total,id)=>total+Number(values.get('actual'+id)||0),0),
     weight:String(values.get('weight')||''),reference:String(values.get('reference')||'')});
 }
 const [formError,setFormError]=useState('');
 const names=['Customer & challan','Components & receiving','Process & acceptance limits','Review'];
 function numberField(label:string,name:string,value?:number,step='any',required=true,min=0){
   return <label>{label}<input name={name} type="number" min={min} step={step} defaultValue={value} required={required}/></label>;
 }
 function checkSection(form:HTMLFormElement,index:number){
   const invalid=form.querySelector<HTMLInputElement>('[data-section="'+index+'"] :invalid');
   if(!invalid)return true;
   setSection(index);
   requestAnimationFrame(()=>invalid.reportValidity());
   return false;
 }
 function save(e:FormEvent<HTMLFormElement>){
   e.preventDefault();
   const form=e.currentTarget;
   setFormError('');
   if(!names.every((_,i)=>checkSection(form,i)))return;
   const f=new FormData(form);
   const value=(key:string)=>String(f.get(key)??'').trim();
   const num=(key:string)=>Number(value(key));
   const optional=(key:string)=>value(key)===''?undefined:num(key);
   if(num('hmin')>num('hmax')||num('dmin')>num('dmax')){
     setSection(2);setFormError('Each minimum must be less than or equal to its maximum.');return;
   }
   submit({mode,phone:phone.trim(),customer:name,receiptDate:value('receiptDate'),consent:f.has('notify'),payment:paymentData(f),customerId:mode==='DC'?value('customerId'):undefined,reference:value('reference'),dcDate:value('dcDate')||undefined,
     poNumber:value('poNumber')||undefined,due:value('due'),priority:value('priority'),
     process:value('process'),weight:num('weight'),receivedWeight:mode==='DC'?num('receivedWeight'):undefined,rate:num('rate'),
     hardnessMin:num('hmin'),hardnessMax:num('hmax'),depthMin:num('dmin'),depthMax:num('dmax'),
     whiteLayerMax:optional('whiteLayerMax'),coreHardness:optional('coreHardness'),tolerance:num('tolerance'),
     parts:parts.map(id=>({name:value('name'+id),partNumber:value('part'+id),drawingNumber:value('drawing'+id),
       material:value('grade'+id),materialCondition:value('condition'+id),receivedQty:mode==='DC'?num('received'+id):undefined,qty:num('actual'+id)})),
     packages:packs,notes:value('notes')});
 }
 return <div className="overlay inward-overlay"><form className="drawer inward-page" noValidate onSubmit={save} onChange={e=>updateSummary(e.currentTarget)}>
   <header className="drawer-top"><div><span className="eyebrow">RECEIVING</span><h2>New inward entry</h2><a href="/receiving-help.txt" target="_blank" rel="noreferrer">Receiving help</a></div>
   <button type="button" className="icon-button" aria-label="Close inward form" onClick={close}><X/></button></header>
   <nav className="inward-steps" aria-label="Inward entry sections">{names.map((name,i)=>
     <button key={name} type="button" className={section===i?'primary':'secondary'} aria-current={section===i?'step':undefined} onClick={()=>setSection(i)}>{name}</button>)}</nav>
   <div className="inward-body"><div className="inward-fields">
   <section className="inward-section" data-section="0" data-active={section===0}>
     <h3>{names[0]}</h3>
     <div className="form-grid">
       {workspace.canSecondary&&<label>Delivery challan<select value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option>DC</option><option>No DC</option></select></label>}
       <label>Receipt date<input type="date" name="receiptDate" required defaultValue={new Date().toLocaleDateString('en-CA')}/></label>
       <label>Received by<input readOnly value={workspace.staff||''}/></label>
       <label>WhatsApp mobile<input type="tel" placeholder="+91…" required={mode==='No DC'} value={phone} onChange={e=>setPhone(e.target.value.replace(/[\\s()-]/g,''))}/></label>
       <label><input type="checkbox" name="notify"/> Customer agrees to WhatsApp updates</label>
       {prior.length>0&&<label>Returning customer / previous receipt<select value="" onChange={e=>{const j=prior.find(x=>x.id===e.target.value);if(!j)return;setName(j.customer);const form=e.target.form!;const grade=form.elements.namedItem('grade'+parts[0]) as HTMLInputElement;grade.value=j.parts[0].material;(form.elements.namedItem('process') as unknown as HTMLSelectElement).value=j.process;}}><option value="">Reuse customer, material and process</option>{prior.map(j=><option key={j.id} value={j.id}>{j.customer} · {j.id}</option>)}</select></label>}
       {mode==='No DC'?<label>Customer name<input required value={name} onChange={e=>setName(e.target.value)}/></label>:<><CustomerPicker onSelect={c=>setPhone(c['Mobile No']||'')} customers={customers} save={saveCustomer}/>
       <label>Customer DC / reference<input name="reference" placeholder="Delivery challan number"/></label>
       <label>Customer DC date<input name="dcDate" type="date"/></label>
       <label>PO no. (optional)<input name="poNumber" maxLength={200}/></label></>}
       <label>Required delivery date<input name="due" type="date" required defaultValue={new Date().toISOString().slice(0,10)}/></label>
       <label>Priority<select name="priority"><option>Normal</option><option>Urgent</option><option>Very Urgent</option></select></label>
     </div>
   </section>
   <section className="inward-section" data-section="1" data-active={section===1}>
     <h3>{names[1]}</h3>
     {parts.map((id,i)=><fieldset className="inward-part" key={id}>
       <legend>Part {i+1}</legend>
       <div className="form-grid">
         <label>Part name<input name={'name'+id} required/></label>
         <label>Part number<input name={'part'+id} maxLength={200}/></label>
         <label>Drawing number<input name={'drawing'+id} maxLength={200}/></label>
         <label>Material grade<input name={'grade'+id}/></label>
         <label>Material condition<input name={'condition'+id} maxLength={200} placeholder="Prior process or condition"/></label>
       </div>
       <div className="inward-pair">
         {mode==='DC'&&numberField('Received quantity','received'+id,undefined,'1')}
         {numberField('Actual quantity','actual'+id,undefined,'1',true,1)}
       </div>
       {parts.length>1&&<button type="button" className="text-button" onClick={e=>{const form=e.currentTarget.form!;setParts(v=>v.filter(k=>k!==id));requestAnimationFrame(()=>updateSummary(form));}}>Remove part {i+1}</button>}
     </fieldset>)}
     <button className="text-button" type="button" disabled={parts.length>=100} onClick={()=>{const id=nextPart.current++;setParts(v=>[...v,id]);}}><Plus size={15}/> Add part</button>
     <h3>Group weight</h3>
     <div className="inward-pair">
       {mode==='DC'&&numberField('Received weight (kg)','receivedWeight',undefined,'.001')}
       {numberField('Actual net weight (kg)','weight',undefined,'.001',true,.001)}
     </div>
     {numberField('Approved weight variance (kg)','tolerance',.1,'.001')}
 <div className="detail-section"><h3>Receiving packaging</h3>{packs.map((p,i)=><div className="entry-row packaging-row" key={i}><select aria-label={'Packaging type '+(i+1)} value={packaging.includes(p.type)?p.type:'Other'} onChange={e=>setPacks(v=>v.map((p,k)=>k===i?{...p,type:e.target.value}:p))}>{packaging.map(p=><option key={p}>{p}</option>)}</select><input aria-label={'Container count '+(i+1)} type="number" min="1" required value={p.count} onChange={e=>setPacks(v=>v.map((p,k)=>k===i?{...p,count:Number(e.target.value)}:p))}/>{(p.type==='Other'||!packaging.includes(p.type))&&<input aria-label="Other packaging description" required placeholder="Describe packaging" onChange={e=>setPacks(v=>v.map((p,k)=>k===i?{...p,type:'Other: '+e.target.value}:p))}/>}</div>)}<button type="button" className="text-button" onClick={()=>setPacks(v=>[...v,{type:'Box',count:1}])}><Plus size={15}/> Add packaging type</button></div>
   </section>
   <section className="inward-section" data-section="2" data-active={section===2}>
     <h3>{names[2]}</h3>
     <label>Process<select name="process">{(workspace.processes||[]).map(p=><option key={p}>{p}</option>)}</select></label>
     <div className="inward-pair">{numberField('Min Required Hardness (HV)','hmin',950)}{numberField('Max Required Hardness (HV)','hmax',1050)}</div>
     <div className="inward-pair">{numberField('Min Case Depth (mm)','dmin',.2)}{numberField('Max Case Depth (mm)','dmax',.3)}</div>
     <div className="inward-pair">{numberField('White Layer (µm), max','whiteLayerMax',undefined,'any',false)}{numberField('Core Hardness (HV)','coreHardness',undefined,'any',false)}</div>
     <div className="form-grid">{numberField('Rate per kg (INR)','rate',50,'.01')}<label>Receiving observations<textarea name="notes"/></label></div>
   </section>
   </div>
   <aside className="inward-summary" data-section="3" data-active={section===3}>
     <h3>Receipt summary</h3><PaymentFields/>
     {summary.reference&&<p>Customer DC {summary.reference}</p>}
     <p>{summary.pieces} actual pieces</p><p>{summary.weight||'—'} kg actual net</p>
   </aside></div>
   <footer className="inward-actions">
     {(formError||error)&&<p role="alert">{formError||error}</p>}
     {section>0&&<button type="button" className="secondary inward-back" onClick={()=>setSection(section-1)}>Back</button>}
     {section<3&&<button type="button" className="primary inward-next" onClick={e=>{if(checkSection(e.currentTarget.form!,section))setSection(section+1);}}>Continue</button>}
     <button disabled={busy} className="primary inward-submit" data-final={section===3} type="submit">{busy?'Saving…':'Create inward & generate QR'}</button>
   </footer>
 </form></div>;
}
function Document({job:j,type}:{job:Job;type:string}){
 const amount=Math.round(j.weight*j.rate*100)/100,tax=Math.round(amount*.06*100)/100,total=Math.round(amount+tax*2),date=new Date().toLocaleDateString();
 return <article className="paper"><div className="paper-header"><div><Flame size={30}/><h2>FORGE HEATWORKS</h2><p>Precision heat treatment services</p></div><div><b>{type.toUpperCase()}</b><p>DEMO / {j.id}</p><small>{date}</small></div></div><div className="draft">PROTOTYPE PREVIEW · SAMPLE DOCUMENT</div><div className="paper-info"><div><small>CUSTOMER</small><h3>{j.customer}</h3><p>Customer DC {j.reference||'—'}</p></div><div><p>Job {j.id}</p><p>Batch {j.batch||'Pending'}</p><p>Process {j.process}</p></div></div><table><thead><tr><th>#</th><th>Component / drawing</th><th>Material</th><th>Qty</th></tr></thead><tbody>{j.parts.map((p,i)=><tr key={i}><td>{i+1}</td><td>{p.name}</td><td>{p.material||'—'}</td><td>{p.qty}</td></tr>)}</tbody></table><div className="paper-total"><span>Total {quantity(j)} pieces</span><b>Combined group weight {(j.dispatchedWeight??j.weight).toFixed(3)} kg</b></div>
 {type==='Test Certificate'&&<><h3>Required and observed results</h3><table><thead><tr><th>Specification</th><th>Required</th><th>Observed</th></tr></thead><tbody><tr><td>Surface hardness</td><td>{j.hardnessMin}–{j.hardnessMax} HV</td><td>{j.readings.length?Math.min(...j.readings)+'–'+Math.max(...j.readings)+' HV':'Pending'}</td></tr><tr><td>Case / diffusion depth</td><td>{j.depthMin}–{j.depthMax} mm</td><td>{j.depth===null?'Pending':j.depth+' mm'}</td></tr></tbody></table><p><b>Individual hardness readings</b></p><p>{j.readings.length?j.readings.join(' · ')+' HV':'Inspection not yet recorded.'}</p><p>This certificate preview covers all {j.parts.length} component types listed above.</p></>}
 {type==='Invoice'&&<><h3>Group service charge</h3><table><thead><tr><th>Description</th><th>Weight</th><th>Rate / kg</th><th>Amount</th></tr></thead><tbody><tr><td>{j.process} · all listed components</td><td>{j.weight} kg</td><td>₹{j.rate.toFixed(2)}</td><td>₹{amount.toFixed(2)}</td></tr></tbody></table><div className="invoice-totals"><p>Subtotal <b>₹{amount.toFixed(2)}</b></p><p>Illustrative CGST 6% <b>₹{tax.toFixed(2)}</b></p><p>Illustrative SGST 6% <b>₹{tax.toFixed(2)}</b></p><p>Round off <b>₹{(total-amount-tax*2).toFixed(2)}</b></p><h3>Total <b>₹{total.toFixed(2)}</b></h3></div><small>Demo tax calculation based on the supplied sample. Commercial terms require confirmation.</small></>}
 {type==='Delivery Challan'&&<><p>Customer-owned components returned after heat treatment.</p><p>Packaging {j.packages.map(p=>p.count+' × '+p.type).join(', ')}</p><p>Dispatch status <b>{j.status}</b></p></>}
 <div className="signatures"><span>Prepared by<br/><small>________________</small></span><span>{type==='Test Certificate'?'Inspected by':'Received by'}<br/><small>________________</small></span><span>Authorized by<br/><small>________________</small></span></div><div className="paper-footer">ForgeFlow · Demonstration copy · Form revision 1</div></article>;
}



