import {content,validateAnchor} from './content.mjs';
import {streamAudio} from './audio.mjs';
import {createHash,randomBytes,timingSafeEqual,createCipheriv,createDecipheriv} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {init} from './schema.mjs';
import {importSource,clean,httpError} from './drive.mjs';

const digest=s=>createHash('sha256').update(s).digest('hex');
const rand=()=>randomBytes(32).toString('hex');
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'};
const json=(data,status=200,extra={})=>Response.json(data,{status,headers:{...headers,...extra}});
const redirect=location=>new Response(null,{status:303,headers:{...headers,Location:location}});
const fail=(status,msg)=>{throw httpError(status,msg)};
const missing=()=>fail(404,'العنصر غير موجود.');
const period=7*86400;
async function parseBody(req){
  if(req.headers.get('content-type')?.split(';')[0]!=='application/json')fail(415,'JSON required.');
  const reader=req.body?.getReader();
  if(!reader)fail(400,'Missing body.');
  let size=0,raw='';
  const decoder=new TextDecoder();
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>100000){await reader.cancel();fail(413,'الطلب كبير جدًا.')}
    raw+=decoder.decode(value,{stream:true});
  }
  try{
    const data=JSON.parse(raw+decoder.decode());
    if(data&&typeof data==='object'&&!Array.isArray(data))return data;
  }catch{}
  fail(400,'Invalid JSON.');
}
async function throttle(binding,key){
  if(binding&&!(await binding.limit({key})).success)fail(429,'طلبات كتير. حاول بعد دقيقة.');
}
function seal(token,key,session){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);
  cipher.setAAD(Buffer.from(session));
  const data=Buffer.concat([cipher.update(JSON.stringify(token)),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
}
function unseal(payload,key,session){
  if(!payload)return null;
  try{
    const b=Buffer.from(payload,'base64'),cipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),b.subarray(0,12));
    cipher.setAAD(Buffer.from(session));
    cipher.setAuthTag(b.subarray(12,28));
    const t=JSON.parse(Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]).toString());
    if(t.expires>Date.now()+15000)return t.access;
  }catch{}
  return null;
}
async function route(req,env){
  const url=new URL(req.url),p=url.pathname,method=req.method,origin=url.origin;
  const net=env.testFetch||fetch;
  const db=env.DB;
  if(!db)fail(503,'قاعدة D1 غير متصلة. راجع ربط DB في Cloudflare.');
  if(!['GET','PATCH','DELETE','POST'].includes(method))fail(405,'Method not allowed.');
  if(method!=='GET'&&req.headers.get('Origin')!==origin)fail(403,'Invalid origin.');
  const ip=req.headers.get('CF-Connecting-IP')||'local';
  await throttle(env.API_LIMIT,'driveo:'+ip);
  if(p.startsWith('/api/auth/'))await throttle(env.AUTH_LIMIT,'auth:'+ip);
  await init(db);
  const stmt=(sql,...values)=>db.prepare(sql).bind(...values);
  const one=(...args)=>stmt(...args).first();
  const run=(...args)=>stmt(...args).run();
  const secure=url.protocol==='https:';
  const cookieName=secure?'__Host-driveo':'driveo_dev';
  const cookie=(value,expires)=>cookieName+'='+value+'; HttpOnly; Path=/; SameSite=Lax; Max-Age='+expires+(secure?'; Secure':'');
  const raw=req.headers.get('cookie')?.split(/;\s*/).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  const session=raw&&/^[a-f0-9]{64}$/.test(raw)?digest(raw):'';
  const s=session?await one(`SELECT u.id,u.email,t.payload FROM sessions s JOIN users u ON u.id=s.user_id
    LEFT JOIN google_tokens t ON t.session_digest=s.digest WHERE s.digest=? AND s.expires>?`,session,Date.now()):null;
  const oauth=!!(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&/^[0-9a-f]{64}$/i.test(env.OAUTH_ENCRYPTION_KEY||''));
  const token=oauth&&s?unseal(s.payload,env.OAUTH_ENCRYPTION_KEY,session):null;
  if(p==='/api/me'&&method==='GET'){
    return json({user:s?{id:s.id,email:s.email}:null,publicReady:!!env.GOOGLE_API_KEY,oauthReady:oauth,
      googleConnected:!!token,authFormat:'browser-v1',version:'0.6.0',reader:true,audioSync:true});
  }
  if((p==='/api/auth/signup'||p==='/api/auth/login')&&method==='POST'){
    const b=await parseBody(req),email=clean(b.email,160).toLowerCase();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof b.proof!=='string'||!/^[a-f0-9]{64}$/.test(b.proof))fail(400,'راجع البريد وكلمة المرور وحدّث الصفحة.');
    const user=await one('SELECT id,password FROM users WHERE email=?',email);
    const signup=p.endsWith('/signup');
    let id=user?.id;
    if(signup){
      if(user)fail(409,'الحساب موجود بالفعل.');
      id=crypto.randomUUID();
      const salt=rand();
      const saved=await run('INSERT OR IGNORE INTO users VALUES(?,?,?,?)',id,email,salt+':'+digest(salt+b.proof),Date.now());
      if(!saved.meta.changes)fail(409,'الحساب موجود بالفعل.');
    }else{
      const [salt,stored]=(user?.password||rand()+':'+rand()).split(':');
      const match=timingSafeEqual(Buffer.from(digest(salt+b.proof),'hex'),Buffer.from(stored,'hex'));
      if(!match||!user)fail(401,'البريد أو كلمة المرور غير صحيحة.');
    }
    const key=rand(),now=Date.now();
    await db.batch([
      stmt('DELETE FROM sessions WHERE expires<=? OR digest=?',now,session),
      stmt('DELETE FROM oauth_states WHERE expires<=?',now),
      stmt('INSERT INTO sessions VALUES(?,?,?)',digest(key),id,now+period*1000)
    ]);
    return json({email},signup?201:200,{'Set-Cookie':cookie(key,period)});
  }
  if(!s)fail(401,'سجّل الدخول أولًا.');
  const uid=s.id;
  if(req.headers.has('X-DriveO-User')&&req.headers.get('X-DriveO-User')!==uid)fail(409,'تغير الحساب. حدّث الصفحة.');
  if(p==='/api/auth/logout'&&method==='POST'){
    await run('DELETE FROM sessions WHERE digest=?',session);
    return json({ok:true},200,{'Set-Cookie':cookie('',0)});
  }
  const callback=origin+'/oauth/google/callback';
  if(p==='/api/google/start'&&method==='GET'){
    if(!oauth)fail(503,'الربط الخاص غير مفعّل.');
    const state=rand(),verifier=rand();
    await run('INSERT INTO oauth_states VALUES(?,?,?,?,?)',state,uid,session,verifier,Date.now()+600000);
    const params=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:callback,response_type:'code',
      scope:'https://www.googleapis.com/auth/drive.metadata.readonly',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method:'S256',access_type:'online',prompt:'consent'});
    return redirect('https://accounts.google.com/o/oauth2/v2/auth?'+params);
  }
  if(p==='/oauth/google/callback'&&method==='GET'){
    if(!oauth)fail(503,'Google OAuth disabled.');
    const row=await one('DELETE FROM oauth_states WHERE state=? AND user_id=? AND session_digest=? AND expires>? RETURNING verifier',
      url.searchParams.get('state')||'',uid,session,Date.now());
    if(!row)fail(403,'انتهت صلاحية طلب الربط.');
    const code=url.searchParams.get('code');
    if(!code)return redirect('/?google=cancelled');
    const r=await net('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({
      client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,code,code_verifier:row.verifier,
      grant_type:'authorization_code',redirect_uri:callback}),redirect:'error',signal:AbortSignal.timeout(18000)});
    if(!r.ok)fail(403,'تعذر ربط الحساب.');
    const t=await r.json();
    if(!t.access_token)fail(403,'تعذر ربط الحساب.');
    const payload=seal({access:t.access_token,expires:Date.now()+Number(t.expires_in||3600)*1000},env.OAUTH_ENCRYPTION_KEY,session);
    await run('INSERT INTO google_tokens VALUES(?,?) ON CONFLICT(session_digest) DO UPDATE SET payload=excluded.payload',session,payload);
    return redirect('/');
  }
  if(p==='/api/google/disconnect'&&method==='POST'){
    await run('DELETE FROM google_tokens WHERE session_digest=?',session);
    if(token)await net('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token}),redirect:'error',signal:AbortSignal.timeout(8000)}).catch(()=>{});
    return json({ok:true});
  }
  if(p==='/api/library'&&method==='GET'){
    const after=Number(url.searchParams.get('after')||0);
    if(!Number.isSafeInteger(after)||after<0)fail(400,'مؤشر غير صالح.');
    const filePage=stmt(`SELECT f.rowid AS cursor,f.id,f.source_id,f.drive_id,f.name,f.path,f.mime,f.size,f.modified,f.rkey,
      f.can_download,f.access_mode,f.starred,f.tag,f.direct_url,f.view_url,f.study_status,
      l.position,l.duration,l.finished,l.updated AS listened
      FROM files f LEFT JOIN listening l ON l.file_id=f.id AND l.modified IS f.modified
      WHERE f.user_id=? AND f.rowid>? ORDER BY f.rowid LIMIT 250`,uid,after);
    const [files,sources,notes]=await db.batch(after?[filePage]:[
      filePage,
      stmt(`SELECT s.id,s.name,s.created,r.scanned,r.folders,r.skipped,
        CASE WHEN r.finished=0 THEN 1 ELSE 0 END AS pending
        FROM sources s LEFT JOIN drive_runs r ON s.id=r.source_id
        WHERE s.user_id=? ORDER BY s.created DESC`,uid),
      stmt('SELECT n.id,n.file_id,n.title,n.body,n.updated,t.seconds,a.metadata,a.audio_id,a.audio_time FROM notes n LEFT JOIN note_times t ON t.note_id=n.id LEFT JOIN note_anchors a ON a.note_id=n.id WHERE n.user_id=? ORDER BY n.updated DESC',uid)
    ]);
    return json({sources:sources?.results,files:files.results,notes:notes?.results,
      next:files.results.length===250?files.results.at(-1).cursor:null});
  }
  const source=p.match(/^\/api\/sources\/([a-f0-9-]+)(\/refresh|\/continue)?$/);
  if(source){
    if(source[2]==='/continue'&&method==='POST'){
      await throttle(env.IMPORT_LIMIT,uid);
      return json(await importSource(db,uid,null,env.GOOGLE_API_KEY,token,net,source[1]));
    }
    const src=await one('SELECT root_id,rkey FROM sources WHERE id=? AND user_id=?',source[1],uid);
    if(!src)missing();
    if(source[2]&&method==='POST'){
      await throttle(env.IMPORT_LIMIT,uid);
      const link='https://drive.google.com/open?id='+src.root_id+'&resourcekey='+src.rkey;
      return json(await importSource(db,uid,link,env.GOOGLE_API_KEY,token,net));
    }
    if(!source[2]&&method==='DELETE'){
      await run('DELETE FROM sources WHERE id=? AND user_id=?',source[1],uid);
      return json({ok:true});
    }
  }
  if(p==='/api/import'&&method==='POST'){
    await throttle(env.IMPORT_LIMIT,uid);
    const b=await parseBody(req);
    const links=String(b.links||'').trim().split(/[\s,]+/).filter(Boolean);
    if(links.length!==1||links[0].length>4096)fail(400,'أرسل رابطًا واحدًا لكل طلب.');
    try{return json({results:[await importSource(db,uid,links[0],env.GOOGLE_API_KEY,token,net)]})}
    catch(e){if(!e.status)throw e;return json({results:[{ok:false,error:e.message,status:e.status}]})}
  }
  const bytes=p.match(/^\/api\/files\/([a-f0-9-]+)\/content$/);
  if(bytes&&method==='GET')return content(req,db,uid,bytes[1],env.GOOGLE_API_KEY,net);
  const audio=p.match(/^\/api\/files\/([a-f0-9-]+)\/(audio|progress)$/);
  if(audio&&audio[2]==='audio'&&method==='GET'){
    return streamAudio(req,db,uid,audio[1],env.GOOGLE_API_KEY,net);
  }
  if(audio&&audio[2]==='progress'&&method==='POST'){
    const b=await parseBody(req);
    const {position,duration,finished}=b;
    if(!Number.isFinite(position)||!Number.isFinite(duration)||duration<=0||duration>31536000||
      position<0||position>duration||typeof finished!=='boolean')fail(400,'توقيت غير صالح.');
    const updated=Date.now();
    const r=await run(`INSERT INTO listening(file_id,position,duration,finished,modified,updated)
      SELECT id,?,?,?,modified,? FROM files WHERE id=? AND user_id=? AND modified IS ?
      ON CONFLICT(file_id) DO UPDATE SET position=excluded.position,duration=excluded.duration,
        finished=excluded.finished,updated=excluded.updated,modified=excluded.modified`,
      position,duration,+finished,updated,audio[1],uid,b.modified??null);
    if(!r.meta.changes)missing();
    return json({ok:true,updated});
  }
  const file=p.match(/^\/api\/files\/([a-f0-9-]+)$/);
  if(file&&method==='PATCH'){
    const b=await parseBody(req);
    if(b.study_status!==undefined&&!['new','studying','done'].includes(b.study_status))fail(400,'حالة غير صالحة.');
    const r=await run(`UPDATE files SET starred=coalesce(?,starred),tag=coalesce(?,tag),study_status=coalesce(?,study_status)
      WHERE id=? AND user_id=?`,b.starred===undefined?null:Number(!!b.starred),b.tag===undefined?null:clean(b.tag,80),b.study_status??null,file[1],uid);
    if(!r.meta.changes)missing();
    return json({ok:true});
  }
  if(p==='/api/notes'&&method==='POST'){
    const b=await parseBody(req),id=crypto.randomUUID();
    if(b.fileId&&!await one('SELECT id FROM files WHERE id=? AND user_id=?',String(b.fileId),uid))missing();
    const writes=[stmt('INSERT INTO notes VALUES(?,?,?,?,?,?)',id,uid,b.fileId||null,clean(b.title,120)||'بدون عنوان',clean(b.body,18000),Date.now())];
    if(b.seconds!=null){
      if(!b.fileId||!Number.isFinite(b.seconds)||b.seconds<0||b.seconds>31536000)fail(400,'توقيت غير صالح.');
      writes.push(stmt('INSERT INTO note_times(note_id,seconds) VALUES(?,?)',id,b.seconds));
    }
    if(b.anchor!=null){
      if(!b.fileId||b.seconds!=null)fail(400,'حدّد ملف الملاحظة.');
      const anchor=validateAnchor(b.anchor);
      const file=await one('SELECT modified FROM files WHERE id=? AND user_id=?',b.fileId,uid);
      if(!file)missing();
      anchor.modified=file.modified;
      if(b.audioId!=null){
        if(!Number.isFinite(b.audioTime)||b.audioTime<0||b.audioTime>31536000)fail(400,'وقت الصوت غير صالح.');
        if(!await one('SELECT id FROM files WHERE id=? AND user_id=?',String(b.audioId),uid))missing();
      }
      writes.push(stmt('INSERT INTO note_anchors(note_id,metadata,audio_id,audio_time) VALUES(?,?,?,?)',id,JSON.stringify(anchor),b.audioId||null,b.audioId?b.audioTime:null));
    }
    await db.batch(writes);
    return json({id},201);
  }
  const note=p.match(/^\/api\/notes\/([a-f0-9-]+)$/);
  if(note&&['PATCH','DELETE'].includes(method)){
    let r;
    if(method==='DELETE')r=await run('DELETE FROM notes WHERE id=? AND user_id=?',note[1],uid);
    else {
      const b=await parseBody(req);
      r=await run('UPDATE notes SET title=?,body=?,updated=? WHERE id=? AND user_id=?',clean(b.title,120)||'بدون عنوان',clean(b.body,18000),Date.now(),note[1],uid);
    }
    if(!r.meta.changes)missing();
    return json({ok:true});
  }
  missing();
}
export default {
  async fetch(req,env){
    try{return await route(req,env)}
    catch(e){
      if(e.status>=400&&e.status<=599)return json({error:e.message},e.status);
      return json({error:'تعذر إكمال الطلب. راجع ربط قاعدة البيانات أو أعد المحاولة.'},500);
    }
  }
};
