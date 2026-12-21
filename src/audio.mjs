import {httpError} from './drive.mjs';

// Only public, downloadable recordings already imported by the signed-in user.
// Neither a client URL nor a client-provided Drive identifier is accepted.
const media = {
  mp3:'audio/mpeg', wav:'audio/wav', m4a:'audio/mp4', mp4a:'audio/mp4',
  ogg:'audio/ogg', oga:'audio/ogg', opus:'audio/ogg', aac:'audio/aac',
  flac:'audio/flac', weba:'audio/webm', amr:'audio/amr', m4b:'audio/mp4'
};
const allowed=new Set([...Object.values(media),'audio/mp3','audio/x-m4a','audio/x-wav','audio/x-flac','audio/opus','audio/x-aac']);
function audioType(f){
  const mime=f.mime.toLowerCase().split(';')[0];
  if(allowed.has(mime))return mime;
  const ext=f.name.split('.').pop().toLowerCase();
  return ['application/octet-stream','application/ogg','video/mp4'].includes(mime)&&Object.hasOwn(media,ext)?media[ext]:null;
}
export async function streamAudio(req,db,uid,id,key,net){
  const dest=req.headers.get('Sec-Fetch-Dest');
  if((dest&&dest!=='audio')||req.headers.get('Sec-Fetch-Site')!=='same-origin')
    throw httpError(403,'استخدم مشغّل الموقع.');
  const f=await db.prepare(`SELECT drive_id,mime,name,rkey FROM files
    WHERE user_id=? AND id=? AND access_mode='public' AND can_download=1`).bind(uid,id).first();
  if(!f||!audioType(f)||!key||!/^[-\w]{10,200}$/.test(f.drive_id))throw httpError(404,'التسجيل غير متاح للبث.');
  const headers={'X-Goog-Api-Key':key.trim(),'Accept-Encoding':'identity'};
  if(f.rkey&&/^[-\w]{1,240}$/.test(f.rkey))headers['X-Goog-Drive-Resource-Keys']=f.drive_id+'/'+f.rkey;
  const range=req.headers.get('Range');
  if(range){
    if(!/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range))throw httpError(416,'نطاق غير صالح.');
    headers.Range=range;
  }
  let upstream;
  try {
    upstream=await net('https://www.googleapis.com/drive/v3/files/'+f.drive_id+'?alt=media&supportsAllDrives=true',
      {headers,redirect:'error',cache:'no-store',signal:req.signal});
  } catch {throw httpError(502,'تعذّر الاتصال بجوجل.')}
  const mime=(upstream.headers.get('content-type')||'').split(';')[0].toLowerCase();
  if(![200,206].includes(upstream.status)||!upstream.body||
    !(allowed.has(mime)||['application/octet-stream','application/ogg','video/mp4'].includes(mime))){
    await upstream.body?.cancel().catch(()=>{});
    throw httpError(upstream.status===416?416:403,'تعذّر تشغيل التسجيل بهذه الطريقة.');
  }
  const out=new Headers({
    'Content-Type':audioType(f),'Cache-Control':'private, no-store, no-transform',
    'X-Content-Type-Options':'nosniff','Content-Disposition':'inline; filename="recording"',
    'Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; sandbox",
    'Referrer-Policy':'no-referrer','Accept-Ranges':'bytes'
  });
  for(const k of ['Content-Length','Content-Range'])if(upstream.headers.has(k))out.set(k,upstream.headers.get(k));
  return new Response(upstream.body,{status:upstream.status,headers:out});
}
