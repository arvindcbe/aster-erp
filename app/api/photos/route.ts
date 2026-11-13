import { env } from 'cloudflare:workers';
export const dynamic='force-dynamic';
export async function GET(req:Request) {
 const owner=req.headers.get('oai-authenticated-user-id');if(!owner)return new Response('Sign in required',{status:401});
 const url=new URL(req.url), id=url.searchParams.get('id');
 if(id) {
 const row=await env.DB!.prepare('SELECT content_type FROM photos WHERE id=? AND owner=?').bind(id,owner).first<{content_type:string}>();
 if(!row)return new Response('Not found',{status:404});
 const obj=await env.BUCKET!.get(id);if(!obj)return new Response('Not found',{status:404});
 return new Response(obj.body,{headers:{'Content-Type':row.content_type,'Cache-Control':'private, max-age=300','X-Content-Type-Options':'nosniff'}});
 }
 const rows=await env.DB!.prepare('SELECT id, job_id FROM photos WHERE owner=?').bind(owner).all();
 return Response.json(rows.results,{headers:{'Cache-Control':'no-store'}});
}
export async function POST(req:Request) {
 const owner=req.headers.get('oai-authenticated-user-id');if(!owner)return new Response('Sign in required',{status:401});
 if(req.headers.get('origin')&&req.headers.get('origin')!==new URL(req.url).origin)return new Response('Invalid origin',{status:403});
 const form=await req.formData(),file=form.get('file'),jobId=String(form.get('jobId')||'');
 if(!(file instanceof File)||file.size>8*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))return new Response('Choose a JPG, PNG or WebP image under 8 MB.',{status:400});
 const row=await env.DB!.prepare('SELECT data FROM workspace WHERE owner=?').bind(owner).first<{data:string}>();
 if(!row||!JSON.parse(row.data).jobs.some((j:any)=>j.id===jobId))return new Response('Unknown job',{status:400});
 const id=crypto.randomUUID();
 await env.BUCKET!.put(id,await file.arrayBuffer(),{httpMetadata:{contentType:file.type}});
 try {await env.DB!.prepare('INSERT INTO photos (id,owner,job_id,content_type) VALUES (?,?,?,?)').bind(id,owner,jobId,file.type).run();}
 catch(e){await env.BUCKET!.delete(id);throw e;}
 return Response.json({id,job_id:jobId});
}
