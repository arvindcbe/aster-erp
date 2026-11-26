import {trackingPage} from '../lib/tracking.mjs';
const labels={Received:'Received',Processing:'In progress',Inspection:'Awaiting quality check',Ready:'Ready for pickup',Dispatched:'Collected'};
async function verify(request,bytes,secret){
 const hex=request.headers.get('x-hub-signature-256')?.match(/^sha256=([a-f0-9]{64})$/)?.[1];
 if(!hex||!secret)return false;
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 return crypto.subtle.verify('HMAC',key,Uint8Array.from(hex.match(/../g),v=>parseInt(v,16)),bytes);
}
async function receive(request,env){
 const url=new URL(request.url);
 if(url.pathname.startsWith('/track/'))return request.method==='GET'?trackingPage(url.pathname.slice(7),env.DB):new Response(null,{status:405});
 if(url.pathname!=='/webhook')return new Response(null,{status:404});
 if(request.method==='GET'){
   if(env.VERIFY_TOKEN && url.searchParams.get('hub.verify_token')===env.VERIFY_TOKEN && url.searchParams.get('hub.mode')==='subscribe')return new Response(url.searchParams.get('hub.challenge'));
   return new Response(null,{status:403});
 }
 if(request.method!=='POST')return new Response(null,{status:405});
 const bytes=await request.arrayBuffer();
 if(!await verify(request,bytes,env.APP_SECRET))return new Response(null,{status:403});
 const inserts=[];
 for(const entry of JSON.parse(new TextDecoder().decode(bytes)).entry||[])for(const change of entry.changes||[]){
   if(change.value?.metadata?.phone_number_id!==env.PHONE_NUMBER_ID)continue;
   for(const status of change.value.statuses||[]){
     if(status.status==='delivered'||status.status==='read')inserts.push(env.DB.prepare("UPDATE message_outbox SET state='delivered' WHERE provider_id=?").bind(status.id));
     if(status.status==='failed')inserts.push(env.DB.prepare("UPDATE message_outbox SET state='failed' WHERE provider_id=? AND state!='delivered'").bind(status.id));
   }
   if(env.ENABLE_STATUS_REPLIES!=='true')continue;
   for(const m of change.value.messages||[]){
     const command=m.text?.body?.trim().toUpperCase().match(/^STATUS(?:\s+([A-Z0-9-]+))?$/);
     if(!command)continue;
     inserts.push(env.DB.prepare("INSERT OR IGNORE INTO message_outbox(id,owner,job_id,phone,event) VALUES (?,'',?,?, 'lookup')").bind(m.id,command[1]||'', '+'+m.from));
   }
 }
 if(inserts.length)await env.DB.batch(inserts);
 return new Response('OK');
}
async function deliver(row,env){
 const claim=await env.DB.prepare("UPDATE message_outbox SET state='sending',available=unixepoch()+180,attempts=attempts+1 WHERE id=? AND available<=unixepoch() AND state IN ('pending','retry','sending')").bind(row.id).run();
 if(!claim.meta.changes)return;
 let state='sent',providerId=null;
 try{
   let payload;
   if(row.event==='lookup'){
     if(env.ENABLE_STATUS_REPLIES!=='true'){await env.DB.prepare("UPDATE message_outbox SET state='cancelled' WHERE id=?").bind(row.id).run();return;}
     const sql='SELECT job_id,status FROM job_contact WHERE phone=? AND consent=1 AND '+(row.job_id?'job_id=?':"status!='Dispatched'")+' LIMIT 2';
     const records=(await env.DB.prepare(sql).bind(...(row.job_id?[row.phone,row.job_id]:[row.phone])).all()).results;
     const body=records.length===1?records[0].job_id+' · '+labels[records[0].status]:records.length?'Please reply STATUS followed by the job reference from your receipt.':'No matching active receipt. Reply STATUS followed by your receipt reference.';
     payload={type:'text',text:{body}};
   }else{
     const contact=await env.DB.prepare('SELECT token FROM job_contact JOIN job_tracking USING(owner,job_id) WHERE owner=? AND job_id=? AND phone=? AND consent=1').bind(row.owner,row.job_id,row.phone).first();
     if(!contact){await env.DB.prepare("UPDATE message_outbox SET state='cancelled' WHERE id=?").bind(row.id).run();return;}
     payload={type:'template',template:{name:env.TEMPLATE_NAME,language:{code:env.TEMPLATE_LANGUAGE},components:[{type:'body',parameters:[{type:'text',text:row.job_id},{type:'text',text:labels[row.event]}]},{type:'button',sub_type:'url',index:'0',parameters:[{type:'text',text:contact.token}]}]}};
   }
   const response=await fetch('https://graph.facebook.com/'+env.GRAPH_VERSION+'/'+env.PHONE_NUMBER_ID+'/messages',{method:'POST',headers:{Authorization:'Bearer '+env.WHATSAPP_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to:row.phone.slice(1),...payload})});
   if(!response.ok)throw Error('Provider rejected submission');
   providerId=(await response.json()).messages?.[0]?.id||null;
 }catch{state=row.attempts>=4?'failed':'retry';}
 await env.DB.prepare('UPDATE message_outbox SET state=?,provider_id=?,available=unixepoch()+? WHERE id=? AND state=\'sending\'').bind(state,providerId,60*2**row.attempts,row.id).run();
}
export default {fetch:receive,async scheduled(_,env){
 const rows=(await env.DB.prepare("SELECT * FROM message_outbox WHERE state IN ('pending','retry','sending') AND available<=unixepoch() ORDER BY rowid LIMIT 20").all()).results;
 for(const row of rows)await deliver(row,env);
}};
