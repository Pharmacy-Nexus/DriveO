import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME=dirname(fileURLToPath(import.meta.url));
const FILE_RE=/^[A-Za-z0-9_-]{10,200}$/;
const RK_RE=/^[A-Za-z0-9_-]{1,240}$/;
const FOLDER='application/vnd.google-apps.folder';
const EXPORTS={'application/vnd.google-apps.document':'application/pdf','application/vnd.google-apps.spreadsheet':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.google-apps.presentation':'application/pdf'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const rand=()=>randomBytes(32).toString('hex');
const clean=(v,max=200)=>String(v??'').trim().slice(0,max);
const httpError=(status,message)=>Object.assign(new Error(message),{status});
export function parseDriveLink(raw) {
  let u; try{u=new URL(raw.trim())}catch{throw httpError(400,'Invalid Google Drive URL.')}
  if(u.protocol!=='https:'||!['drive.google.com','docs.google.com'].includes(u.hostname)||u.username||u.password||u.port)throw httpError(400,'Only official HTTPS Google Drive and Docs links are supported.');
  const m=u.pathname.match(/\/(?:folders|d)\/([A-Za-z0-9_-]+)/), id=m?.[1]||u.searchParams.get('id');
  if(!id||!FILE_RE.test(id))throw httpError(400,'Could not find a valid Drive file or folder ID.');
  const resourceKey=u.searchParams.get('resourcekey')||u.searchParams.get('resourceKey')||'';
  if(resourceKey&&!RK_RE.test(resourceKey))throw httpError(400,'Invalid resource key.');
  return {id,resourceKey};
}
function uniqueSecret(s){return typeof s==='string'&&s.length===64&&/^[a-fA-F0-9]+$/.test(s)}
function encrypt(data,key){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);const enc=Buffer.concat([c.update(JSON.stringify(data)),c.final()]);return Buffer.concat([iv,c.getAuthTag(),enc]).toString('base64')}
function decrypt(s,key){const b=Buffer.from(s,'base64'),d=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString())}
// Never proxy, fetch, or store file bytes. Only accept official Google browser links.
export function safeGoogleLink(raw){
  if(typeof raw!=='string'||raw.length>4096)return '';
  try{const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.port)return '';
    if(!['drive.google.com','docs.google.com','drive.usercontent.google.com'].includes(u.hostname))return '';
    return u.href;
  }catch{return ''}
}
function directLink(m){
  if(m.capabilities?.canDownload!==true)return '';
  return safeGoogleLink(m.webContentLink)||safeGoogleLink(m.exportLinks?.[EXPORTS[m.mimeType]])||'';
}
const escapeQ=s=>s.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
const MIME_FIELDS='id,name,mimeType,size,modifiedTime,resourceKey,webViewLink,webContentLink,exportLinks,capabilities(canDownload),trashed';
export async function createApp(opts={}) {
  const origin=new URL(opts.origin||process.env.APP_ORIGIN||'http://localhost:3000').origin;
  const data=resolve(opts.dataDir||process.env.DATA_DIR||join(HOME,'data'));
  const googleKey=opts.googleKey??process.env.GOOGLE_API_KEY??'';
  const clientId=process.env.GOOGLE_CLIENT_ID||'', clientSecret=process.env.GOOGLE_CLIENT_SECRET||'', encKey=process.env.OAUTH_ENCRYPTION_KEY||'';
  const oauthReady=!!(clientId&&clientSecret&&uniqueSecret(encKey));
  const upstream=opts.fetch||fetch;
  await mkdir(data,{recursive:true,mode:0o700}); 
  const db=new DatabaseSync(join(data,'organizer.sqlite')); 
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,root_id TEXT NOT NULL,rkey TEXT NOT NULL DEFAULT '',name TEXT NOT NULL,created INTEGER NOT NULL,UNIQUE(user_id,root_id));
  CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,drive_id TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER,modified TEXT,rkey TEXT NOT NULL DEFAULT '',can_download INTEGER NOT NULL DEFAULT 0,access_mode TEXT NOT NULL,direct_url TEXT NOT NULL DEFAULT '',view_url TEXT NOT NULL DEFAULT '',study_status TEXT NOT NULL DEFAULT 'new',starred INTEGER NOT NULL DEFAULT 0,tag TEXT NOT NULL DEFAULT '',UNIQUE(user_id,source_id,drive_id));
  CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,file_id TEXT REFERENCES files(id) ON DELETE CASCADE,title TEXT NOT NULL,body TEXT NOT NULL,updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS google_tokens(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS oauth_states(state TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,session_digest TEXT NOT NULL,verifier TEXT NOT NULL,expires INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS file_owner ON files(user_id,source_id);
  CREATE INDEX IF NOT EXISTS notes_owner ON notes(user_id,updated);
  `);
  // Non-destructive migration for v0.1 metadata databases. No file byte storage is created.
  const cols=db.prepare('PRAGMA table_info(files)').all().map(x=>x.name);
  if(!cols.includes('direct_url'))db.exec("ALTER TABLE files ADD COLUMN direct_url TEXT NOT NULL DEFAULT ''");
  if(!cols.includes('view_url'))db.exec("ALTER TABLE files ADD COLUMN view_url TEXT NOT NULL DEFAULT ''");
  if(!cols.includes('study_status'))db.exec("ALTER TABLE files ADD COLUMN study_status TEXT NOT NULL DEFAULT 'new'");
  const q=(sql,...args)=>db.prepare(sql).get(...args), rows=(sql,...args)=>db.prepare(sql).all(...args), run=(sql,...args)=>db.prepare(sql).run(...args);
  const rate=new Map(), importBusy=new Set();
  function limit(key,n,ms){const now=Date.now(); if(rate.size>10000)for(const [k,v] of rate)if(v.until<now)rate.delete(k);let r=rate.get(key);if(!r||r.until<now)r={count:0,until:now+ms}; r.count++;rate.set(key,r);if(r.count>n)throw httpError(429,'Too many requests. Please try again later.')}
  function json(res,code,data){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
  function issueSession(res,uid){const token=rand(); run('INSERT INTO sessions VALUES(?,?,?)',hash(token),uid,Date.now()+7*86400000);res.setHeader('Set-Cookie',`do_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800${origin.startsWith('https:')?'; Secure':''}`)}
  function session(req){const m=(req.headers.cookie||'').match(/(?:^|;\s*)do_session=([a-f0-9]{64})(?:;|$)/);return m&&q('SELECT s.digest,u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires>?',hash(m[1]),Date.now())}
  function auth(req){const s=session(req);if(!s)throw httpError(401,'Sign in to access your private library.');return s}
  const checkOrigin=req=>{if(req.headers.origin!==origin)throw httpError(403,'Invalid request origin.')};
  async function body(req){let total=0;const chunks=[];for await(const c of req){total+=c.length;if(total>262144)throw httpError(413,'Request is too large.');chunks.push(c)}try{return JSON.parse(Buffer.concat(chunks).toString()||'{}')}catch{throw httpError(400,'Invalid JSON.')}}
  function ownerFile(uid,id){const f=q('SELECT * FROM files WHERE id=? AND user_id=?',id,uid);if(!f)throw httpError(404,'File not found.');return f}
  function googleToken(uid){const r=q('SELECT payload FROM google_tokens WHERE user_id=?',uid);if(!r||!oauthReady)return null;try{const t=decrypt(r.payload,encKey);return t.expires>Date.now()+15000?t.access:null}catch{return null}}
  async function drive(url,mode,uid,rkeys=[]){
    const u=new URL(url,'https://www.googleapis.com/drive/v3/');
    if(u.origin!=='https://www.googleapis.com'||!u.pathname.startsWith('/drive/v3/'))throw httpError(500,'Unexpected Drive endpoint.');
    const headers={};if(mode==='private'){const t=googleToken(uid);if(!t)throw httpError(403,'Connect Google Drive first, then retry.');headers.Authorization='Bearer '+t}else{if(!googleKey)throw httpError(503,'Public import requires a Google Drive API key on the server. See Setup.');u.searchParams.set('key',googleKey)}
    const valid=rkeys.filter(x=>FILE_RE.test(x.id)&&RK_RE.test(x.resourceKey));if(valid.length)headers['X-Goog-Drive-Resource-Keys']=valid.map(x=>x.id+'/'+x.resourceKey).join(',');
    let r;try{r=await upstream(u,{headers,signal:AbortSignal.timeout(30000),redirect:'error'})}catch{throw httpError(502,'Google Drive could not be reached.')}
    if(!r.ok){if(r.status===401||r.status===403||r.status===404)throw httpError(403,'Drive access denied or unavailable. Check the link, permissions, API configuration or Google connection.');if(r.status===429)throw httpError(429,'Google Drive rate limit reached. Try later.');throw httpError(502,'Google Drive returned an error.')}
    return r;
  }
  async function details(id,mode,uid,keys){return (await drive('files/'+id+'?supportsAllDrives=true&fields='+encodeURIComponent(MIME_FIELDS),mode,uid,keys)).json()}
  async function traverse(root,uid,mode){
    const rootKeys=root.resourceKey?[root]:[], rootMeta=await details(root.id,mode,uid,rootKeys);
    if(rootMeta.trashed)throw httpError(404,'File is in trash.');
    const collected=[],seen=new Set(),queue=[];
    if(rootMeta.mimeType===FOLDER)queue.push({meta:rootMeta,path:'',depth:0,keys:rootKeys});else collected.push({meta:rootMeta,path:''});
    while(queue.length){
      const e=queue.shift();if(seen.has(e.meta.id))continue;seen.add(e.meta.id);if(e.depth>12||seen.size+collected.length>1000)throw httpError(413,'This folder exceeds the 1,000-item or 12-level import limit. Import smaller subfolders.');
      let page='';do{
        const query=new URLSearchParams({q:"'"+escapeQ(e.meta.id)+"' in parents and trashed = false",fields:'nextPageToken,files('+MIME_FIELDS+')',pageSize:'100',supportsAllDrives:'true',includeItemsFromAllDrives:'true'});
        if(page)query.set('pageToken',page);
        const result=await(await drive('files?'+query,mode,uid,e.keys)).json();
        for(const m of result.files||[]){if(!FILE_RE.test(m.id)||m.trashed)continue;if(m.mimeType===FOLDER){let k=m.resourceKey&&RK_RE.test(m.resourceKey)?[{id:m.id,resourceKey:m.resourceKey}]:[];queue.push({meta:m,path:[e.path,m.name].filter(Boolean).join('/'),depth:e.depth+1,keys:[...e.keys,...k]})}else collected.push({meta:m,path:e.path});if(queue.length+seen.size+collected.length>1000)throw httpError(413,'Import limit: 1,000 items. Import fewer files.')}
        page=result.nextPageToken||'';
      }while(page);
    }
    return {rootMeta,collected,mode};
  }
  async function importSource(uid,link){
    const root=parseDriveLink(link);let out;
    try{out=await traverse(root,uid,'public')}catch(e){if(![403,503].includes(e.status)||!googleToken(uid))throw e;out=await traverse(root,uid,'private')}
    const source=q('SELECT id FROM sources WHERE user_id=? AND root_id=?',uid,root.id)?.id||randomUUID();
    db.exec('BEGIN');try{
      run('INSERT INTO sources(id,user_id,root_id,rkey,name,created) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,root_id) DO UPDATE SET name=excluded.name,rkey=excluded.rkey',source,uid,root.id,root.resourceKey,clean(out.rootMeta.name),Date.now());
      for(const {meta:m,path} of out.collected){if(!FILE_RE.test(m.id))continue;run(`INSERT INTO files(id,user_id,source_id,drive_id,name,path,mime,size,modified,rkey,can_download,access_mode,direct_url,view_url) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,source_id,drive_id) DO UPDATE SET name=excluded.name,path=excluded.path,mime=excluded.mime,size=excluded.size,modified=excluded.modified,rkey=excluded.rkey,can_download=excluded.can_download,access_mode=excluded.access_mode,direct_url=excluded.direct_url,view_url=excluded.view_url`,randomUUID(),uid,source,m.id,clean(m.name,250),clean(path,1000),clean(m.mimeType,200),Number.isSafeInteger(Number(m.size))&&m.size!=null?Number(m.size):null,clean(m.modifiedTime,50),RK_RE.test(m.resourceKey||'')?m.resourceKey:'',m.capabilities?.canDownload===true?1:0,out.mode,directLink(m),safeGoogleLink(m.webViewLink))}
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    return {source,count:out.collected.length,mode:out.mode};
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://drive.google.com https://docs.google.com https://drive.usercontent.google.com https://*.googleusercontent.com; frame-src https://drive.google.com https://docs.google.com blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try{
      const u=new URL(req.url,origin),p=u.pathname,method=req.method;
      if(!['GET','HEAD'].includes(method))checkOrigin(req);
      if(p==='/api/auth/signup'||p==='/api/auth/login'){
        if(method!=='POST')throw httpError(405,'Method not allowed.');
        limit('auth:'+req.socket.remoteAddress,12,60000);
        const b=await body(req),email=clean(b.email,160).toLowerCase(),password=String(b.password||'');if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<10||password.length>128)throw httpError(400,'Use a valid email and a password of 10–128 characters.');
        if(p.endsWith('signup')){if(q('SELECT id FROM users WHERE email=?',email))throw httpError(409,'Account already exists.');const salt=rand(),id=randomUUID();run('INSERT INTO users VALUES(?,?,?,?)',id,email,salt+':'+scryptSync(password,salt,64).toString('hex'),Date.now());issueSession(res,id);return json(res,201,{email})}
        const user=q('SELECT * FROM users WHERE email=?',email),[salt,stored]=(user?.password||rand()+':'+rand()+rand()).split(':');const digest=scryptSync(password,salt,64);if(!user||!timingSafeEqual(digest,Buffer.from(stored,'hex')))throw httpError(401,'Invalid email or password.');issueSession(res,user.id);return json(res,200,{email});
      }
      if(p==='/api/me'){const s=session(req);return json(res,200,{user:s?{id:s.id,email:s.email}:null,publicReady:!!googleKey,oauthReady,googleConnected:!!(s&&googleToken(s.id))})}
      if(p==='/api/google/start'){const s=auth(req);if(!oauthReady)throw httpError(503,'Google OAuth is not configured. See Setup.');const state=rand(),verifier=rand()+rand();run('INSERT INTO oauth_states VALUES(?,?,?,?,?)',state,s.id,s.digest,verifier,Date.now()+600000);const params=new URLSearchParams({client_id:clientId,redirect_uri:origin+'/oauth/google/callback',response_type:'code',scope:'https://www.googleapis.com/auth/drive.readonly',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',access_type:'online',prompt:'consent'});res.writeHead(302,{Location:'https://accounts.google.com/o/oauth2/v2/auth?'+params});return res.end()}
      if(p==='/oauth/google/callback'){const s=auth(req),state=u.searchParams.get('state')||'',code=u.searchParams.get('code');const row=q('SELECT * FROM oauth_states WHERE state=? AND user_id=? AND session_digest=? AND expires>?',state,s.id,s.digest,Date.now());if(!row||!code||!oauthReady)throw httpError(403,'Google authorization was cancelled or expired.');run('DELETE FROM oauth_states WHERE state=?',state);const resp=await upstream('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,code,code_verifier:row.verifier,grant_type:'authorization_code',redirect_uri:origin+'/oauth/google/callback'}),redirect:'error',signal:AbortSignal.timeout(20000)});if(!resp.ok)throw httpError(403,'Google authorization failed.');const t=await resp.json();if(!t.access_token)throw httpError(403,'Google did not issue an access token.');run('INSERT INTO google_tokens VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET payload=excluded.payload',s.id,encrypt({access:t.access_token,expires:Date.now()+Number(t.expires_in||3600)*1000},encKey));res.writeHead(302,{Location:'/'});return res.end()}
      if(p.startsWith('/api/')){
        const s=auth(req),uid=s.id;
        limit('api:'+uid,180,60000);
        if(p==='/api/auth/logout'&&method==='POST'){run('DELETE FROM sessions WHERE digest=?',s.digest);run('DELETE FROM google_tokens WHERE user_id=?',uid);res.setHeader('Set-Cookie','do_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');return json(res,200,{ok:true})}
        if(p==='/api/google/disconnect'&&method==='POST'){const t=googleToken(uid);run('DELETE FROM google_tokens WHERE user_id=?',uid);if(t)await upstream('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:t}),signal:AbortSignal.timeout(10000)}).catch(()=>{});return json(res,200,{ok:true})}
        if(p==='/api/library'&&method==='GET')return json(res,200,{sources:rows('SELECT id,name,created FROM sources WHERE user_id=? ORDER BY created DESC',uid),files:rows(`SELECT f.id,f.source_id,f.drive_id,f.name,f.path,f.mime,f.size,f.modified,f.rkey,f.can_download,f.access_mode,f.starred,f.tag,f.direct_url,f.view_url,f.study_status FROM files f WHERE f.user_id=? ORDER BY f.name COLLATE NOCASE`,uid),notes:rows('SELECT * FROM notes WHERE user_id=? ORDER BY updated DESC',uid).map(({user_id,...n})=>n)});
        if(p==='/api/import'&&method==='POST'){limit('import:'+uid,8,60000);if(importBusy.has(uid))throw httpError(409,'An import is already running.');const b=await body(req);const links=String(b.links||'').split(/[\s,]+/).filter(Boolean);if(!links.length||links.length>10)throw httpError(400,'Paste 1–10 Drive links.');importBusy.add(uid);try{const results=[];for(let i=0;i<links.length;i+=3){const batch=await Promise.all(links.slice(i,i+3).map(async link=>{try{return {ok:true,...await importSource(uid,link)}}catch(e){return {ok:false,error:e.status?e.message:'Import failed.'}}}));results.push(...batch)}return json(res,200,{results})}finally{importBusy.delete(uid)}}
        const fm=p.match(/^\/api\/files\/([a-f0-9-]+)$/);
        if(fm&&method==='PATCH'){
          const f=ownerFile(uid,fm[1]),b=await body(req);
          const study=b.study_status===undefined?f.study_status:b.study_status;if(!['new','studying','done'].includes(study))throw httpError(400,'Invalid study status.');run('UPDATE files SET starred=?,tag=?,study_status=? WHERE id=? AND user_id=?',b.starred===undefined?f.starred:b.starred?1:0,b.tag===undefined?f.tag:clean(b.tag,80),study,f.id,uid);return json(res,200,{ok:true});
        }
        const refreshMatch=p.match(/^\/api\/sources\/([a-f0-9-]+)\/refresh$/);if(refreshMatch&&method==='POST'){limit('import:'+uid,8,60000);if(importBusy.has(uid))throw httpError(409,'An import is already running.');const src=q('SELECT * FROM sources WHERE id=? AND user_id=?',refreshMatch[1],uid);if(!src)throw httpError(404,'Source not found.');importBusy.add(uid);try{const url='https://drive.google.com/open?id='+encodeURIComponent(src.root_id)+(src.rkey?'&resourcekey='+encodeURIComponent(src.rkey):'');return json(res,200,await importSource(uid,url))}finally{importBusy.delete(uid)}}
        const sm=p.match(/^\/api\/sources\/([a-f0-9-]+)$/);if(sm&&method==='DELETE'){if(importBusy.has(uid))throw httpError(409,'Wait for current job.');const src=q('SELECT * FROM sources WHERE id=? AND user_id=?',sm[1],uid);if(!src)throw httpError(404,'Source not found.');run('DELETE FROM sources WHERE id=? AND user_id=?',src.id,uid);return json(res,200,{ok:true})}
        if(p==='/api/notes'&&method==='POST'){const b=await body(req),id=randomUUID();if(b.fileId)ownerFile(uid,b.fileId);run('INSERT INTO notes VALUES(?,?,?,?,?,?)',id,uid,b.fileId||null,clean(b.title,120)||'Untitled',clean(b.body,18000),Date.now());return json(res,201,{id})}
        const nm=p.match(/^\/api\/notes\/([a-f0-9-]+)$/);if(nm){const n=q('SELECT * FROM notes WHERE id=? AND user_id=?',nm[1],uid);if(!n)throw httpError(404,'Note not found.');if(method==='PATCH'){const b=await body(req);run('UPDATE notes SET title=?,body=?,updated=? WHERE id=? AND user_id=?',clean(b.title,120)||'Untitled',clean(b.body,18000),Date.now(),n.id,uid);return json(res,200,{ok:true})}if(method==='DELETE'){run('DELETE FROM notes WHERE id=? AND user_id=?',n.id,uid);return json(res,200,{ok:true})}}
        throw httpError(404,'Endpoint not found.');
      }
      if(method!=='GET')throw httpError(405,'Method not allowed.');
      const assets={'/':'index.html','/app.js':'app.js','/styles.css':'styles.css'};
      if(!assets[p])throw httpError(404,'Not found.');res.writeHead(200,{'content-type':p.endsWith('.js')?'text/javascript; charset=utf-8':p.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8','cache-control':'no-store'});res.end(await readFile(join(HOME,'public',assets[p])));
    }catch(e){if(res.headersSent){res.destroy();return}json(res,e.status||500,{error:e.status?e.message:'Unexpected server error.'})}
  });
  return {server,db,close:()=>new Promise(resolve=>server.close(()=>{db.close();resolve()}))};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const app=await createApp();app.server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1',()=>console.log('Drive Organizer: '+(process.env.APP_ORIGIN||'http://localhost:3000')));
}
