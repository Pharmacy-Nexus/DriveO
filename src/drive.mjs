const FILE_RE=/^[A-Za-z0-9_-]{10,200}$/;
const RK_RE=/^[A-Za-z0-9_-]{1,240}$/;
const FOLDER='application/vnd.google-apps.folder';
const EXPORTS={'application/vnd.google-apps.document':'application/pdf','application/vnd.google-apps.spreadsheet':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.google-apps.presentation':'application/pdf'};
export const clean=(v,max=200)=>String(v??'').trim().slice(0,max);
export const httpError=(status,message)=>Object.assign(new Error(message),{status});
export function parseDriveLink(raw) {
  let u; try{u=new URL(raw.trim())}catch{throw httpError(400,'Invalid Google Drive URL.')}
  if(u.protocol!=='https:'||!['drive.google.com','docs.google.com'].includes(u.hostname)||u.username||u.password||u.port)throw httpError(400,'Only official HTTPS Google Drive and Docs links are supported.');
  const m=u.pathname.match(/\/(?:folders|d)\/([A-Za-z0-9_-]+)/), id=m?.[1]||u.searchParams.get('id');
  if(!id||!FILE_RE.test(id))throw httpError(400,'Could not find a valid Drive file or folder ID.');
  const resourceKey=u.searchParams.get('resourcekey')||u.searchParams.get('resourceKey')||'';
  if(resourceKey&&!RK_RE.test(resourceKey))throw httpError(400,'Invalid resource key.');
  return {id,resourceKey};
}
// Imports only collect metadata and official Google browser links. Playback is separate.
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

// A request only advances a bounded part of a scan. No credentials are stored in the queue.
const PAGES=12, PARALLEL=3, TARGET=100;
function googleClient(key,token,fetcher) {
  return async function request(path,mode,keys){
    const url=new URL(path,'https://www.googleapis.com/drive/v3/');
    if(url.origin!=='https://www.googleapis.com'||!url.pathname.startsWith('/drive/v3/'))throw httpError(500,'Unexpected Drive endpoint.');
    const headers={};
    if(mode==='private'){
      if(!token)throw httpError(424,'أعد ربط Google من الإعدادات ثم اضغط استكمال.');
      headers.Authorization='Bearer '+token;
    }else{
      if(!key)throw httpError(503,'مفتاح Google Drive غير متاح حاليًا. راجع إعدادات الموقع.');
      headers['X-Goog-Api-Key']=key.trim();
    }
    const valid=keys.filter(x=>FILE_RE.test(x.id)&&RK_RE.test(x.resourceKey));
    if(valid.length)headers['X-Goog-Drive-Resource-Keys']=valid.map(x=>x.id+'/'+x.resourceKey).join(',');
    let response;
    try{response=await fetcher(url,{headers,signal:AbortSignal.timeout(15000),redirect:'error'})}
    catch{throw httpError(502,'انقطع الاتصال بجوجل. حاول الاستكمال بعد قليل.')}
    if(!response.ok){
      const error=(await response.json().catch(()=>null))?.error;
      const reason=error?.errors?.[0]?.reason;
      if(response.status===429||['rateLimitExceeded','userRateLimitExceeded'].includes(reason))
        throw httpError(429,'جوجل طلبت تقليل سرعة الاستيراد.');
      if(response.status===400&&url.searchParams.has('pageToken'))
        throw httpError(410,'انتهت صلاحية صفحة جوجل.');
      if(response.status===401&&mode==='private')throw httpError(424,'أعد ربط Google ثم اضغط استكمال.');
      if([401,403,404].includes(response.status))throw httpError(403,'تعذر الوصول. راجع صلاحية الرابط أو اربط حساب Google المصرح له.');
      throw httpError(response.status>=500?502:400,'تعذّر قراءة البيانات من جوجل. راجع الرابط وإعدادات Drive API.');
    }
    const data=await response.json().catch(()=>null);
    if(!data||data.incompleteSearch)throw httpError(502,'نتيجة جوجل غير مكتملة. أعد المحاولة.');
    return data;
  };
}

const fileSQL=`INSERT INTO files(id,user_id,source_id,drive_id,name,path,mime,size,modified,rkey,can_download,access_mode,direct_url,view_url)
  SELECT j.value->>0,s.user_id,s.id,j.value->>1,j.value->>2,j.value->>3,j.value->>4,j.value->>5,
    j.value->>6,j.value->>7,j.value->>8,j.value->>9,j.value->>10,j.value->>11
  FROM sources s JOIN drive_runs r ON r.source_id=s.id, json_each(?) j
  WHERE s.user_id=? AND s.id=? AND r.ticket=?
  ON CONFLICT(user_id,source_id,drive_id) DO UPDATE SET
  name=excluded.name,path=excluded.path,mime=excluded.mime,size=excluded.size,
  modified=excluded.modified,rkey=excluded.rkey,can_download=excluded.can_download,
  access_mode=excluded.access_mode,direct_url=excluded.direct_url,view_url=excluded.view_url`;
function fileRow(m,path,mode,fallback=''){
  return [crypto.randomUUID(),m.id,clean(m.name,250),clean(path,1000),clean(m.mimeType),
    m.size!=null&&Number.isSafeInteger(+m.size)?+m.size:null,clean(m.modifiedTime,50),
    RK_RE.test(m.resourceKey||'')?m.resourceKey:fallback,
    m.capabilities?.canDownload===true?1:0,mode,directLink(m),safeGoogleLink(m.webViewLink)];
}
const getRun=`SELECT s.id,s.name,s.root_id,s.rkey,r.mode,r.ticket,r.finished,r.scanned,r.folders,r.skipped
  FROM sources s JOIN drive_runs r ON r.source_id=s.id WHERE s.user_id=? AND `;
function status(r){
  if(!r)throw httpError(404,'المصدر غير موجود في مكتبتك.');
  return {ok:true,sourceId:r.id,name:r.name,mode:r.mode,count:r.scanned,folders:r.folders,skipped:r.skipped,pending:!r.finished};
}

export async function importSource(db,uid,link,googleKey,access,upstream=fetch,resumeId=null){
  const sql=(q,...v)=>db.prepare(q).bind(...v);
  const drive=googleClient(googleKey,access,upstream);
  const lookup=id=>sql(getRun+'s.id=?',uid,id).first();
  const root=resumeId?null:parseDriveLink(link);
  let run=resumeId?await lookup(resumeId):await sql(getRun+'s.root_id=?',uid,root.id).first();
  if(resumeId&&(!run||run.finished))return status(run);
  if(!run||run.finished){
    let mode='public',meta;
    const details=()=>drive('files/'+root.id+'?supportsAllDrives=true&fields='+encodeURIComponent(MIME_FIELDS),mode,[root]);
    try{meta=await details()}
    catch(e){
      if(!access||![403,503].includes(e.status))throw e;
      mode='private';meta=await details();
    }
    if(meta.trashed||meta.id!==root.id)throw httpError(404,'الملف غير متاح أو في المهملات.');
    const ticket=crypto.randomUUID(),isDir=meta.mimeType===FOLDER;
    const resource=RK_RE.test(meta.resourceKey||'')?meta.resourceKey:root.resourceKey;
    const idSQL='SELECT id FROM sources WHERE user_id=? AND root_id=?';
    const init=[
      sql(`INSERT INTO sources(id,user_id,root_id,rkey,name,created) VALUES(?,?,?,?,?,?)
        ON CONFLICT(user_id,root_id) DO UPDATE SET name=excluded.name,rkey=excluded.rkey`,
        crypto.randomUUID(),uid,root.id,resource,clean(meta.name),Date.now()),
      sql(`INSERT INTO drive_runs(source_id,ticket,mode,finished,scanned) VALUES((${idSQL}),?,?,?,?)
        ON CONFLICT(source_id) DO UPDATE SET ticket=excluded.ticket,mode=excluded.mode,finished=excluded.finished,
        folders=0,scanned=excluded.scanned,skipped=0 WHERE drive_runs.finished=1`,
        uid,root.id,ticket,mode,+!isDir,+!isDir),
      isDir?sql(`INSERT OR IGNORE INTO drive_dirs(source_id,folder,path,resource)
        SELECT source_id,?,'',? FROM drive_runs WHERE source_id=(${idSQL}) AND ticket=?`,
        root.id,resource,uid,root.id,ticket):
        sql(fileSQL.replace('s.id=?','s.id=('+idSQL+')'),JSON.stringify([fileRow(meta,'',mode,resource)]),uid,uid,root.id,ticket),
      sql(getRun+'s.root_id=?',uid,root.id)
    ];
    run=(await db.batch(init)).at(-1).results[0];
    if(!run||run.finished)return status(run);
  }
  const sid=run.id;
  const queue=(await sql(`SELECT seq,folder,path,resource,page FROM drive_dirs
    WHERE source_id=? AND done=0 ORDER BY seq LIMIT ?`,sid,PAGES).all()).results;
  if(!queue.length)return status(await lookup(sid));
  const updates=new Map(),children=new Map(),files=new Map();
  let calls=0,folders=0,skipped=0,items=0,mode=run.mode;
  const started=Date.now();
  async function list(dir){
    const q=new URLSearchParams({q:"'"+escapeQ(dir.folder)+"' in parents and trashed = false",
      fields:'nextPageToken,incompleteSearch,files('+MIME_FIELDS+')',pageSize:'100',
      supportsAllDrives:'true',includeItemsFromAllDrives:'true'});
    if(dir.page)q.set('pageToken',dir.page);
    const keys=[{id:run.root_id,resourceKey:run.rkey}];
    if(dir.folder!==run.root_id)keys.push({id:dir.folder,resourceKey:dir.resource});
    try{return await drive('files?'+q,mode,keys)}
    catch(e){
      if(e.status===403&&mode==='public'&&access){
        mode='private';
        try{return await drive('files?'+q,mode,keys)}catch(next){e=next}
      }
      if(e.status===410&&dir.page)return {restart:true};
      if(e.status===403&&dir.folder!==run.root_id)return {denied:true};
      throw e;
    }
  }
  while(queue.length&&calls<PAGES&&items<TARGET&&(!calls||Date.now()-started<7000)){
    const group=queue.splice(0,Math.min(PARALLEL,PAGES-calls));
    calls+=group.length;
    const pages=await Promise.all(group.map(list));
    for(const [index,dir] of group.entries()){
      const page=pages[index];
      if(page.restart){updates.set(dir.seq,[dir.seq,'',0]);continue}
      if(page.denied)skipped++;
      else if(!Array.isArray(page.files))throw httpError(502,'نتيجة المجلد غير مكتملة.');
      for(const m of page.files||[]){
        if(!FILE_RE.test(m.id)||m.trashed)continue;
        items++;
        if(m.mimeType===FOLDER){
          const path=clean([dir.path,m.name].filter(Boolean).join('/'),1000);
          children.set(m.id,[m.id,path,RK_RE.test(m.resourceKey||'')?m.resourceKey:'']);
        }else files.set(m.id,fileRow(m,dir.path,mode));
      }
      const next=page.nextPageToken||'';
      if(next&&next===dir.page)throw httpError(502,'جوجل أعادت نفس الصفحة. حاول لاحقًا.');
      updates.set(dir.seq,[dir.seq,next,+!next]);
      if(next)queue.push({...dir,page:next});
      else folders++;
    }
  }

  // Only the winner of a concurrent advance can write any part of this transaction.
  const ticket=crypto.randomUUID();
  const guard='SELECT source_id FROM drive_runs WHERE source_id=? AND ticket=?';
  const writes=[
    sql(`UPDATE drive_runs SET ticket=?,folders=folders+?,scanned=scanned+?,skipped=skipped+?,mode=?
      WHERE source_id=? AND ticket=? AND finished=0 AND source_id IN (SELECT id FROM sources WHERE user_id=?)`,
      ticket,folders,files.size,skipped,mode,sid,run.ticket,uid),
    sql(`UPDATE drive_dirs SET page=j.value->>1,done=j.value->>2 FROM json_each(?) j
      WHERE seq=j.value->>0 AND source_id=(${guard})`,JSON.stringify([...updates.values()]),sid,ticket)
  ];
  function chunks(rows,query,args){
    const data=Array.from(rows);
    for(let i=0;i<data.length;i+=32)writes.push(sql(query,JSON.stringify(data.slice(i,i+32)),...args));
  }
  chunks(children.values(),`INSERT OR IGNORE INTO drive_dirs(source_id,folder,path,resource)
    SELECT r.source_id,j.value->>0,j.value->>1,j.value->>2 FROM json_each(?) j,drive_runs r
    WHERE r.source_id=? AND r.ticket=?`,[sid,ticket]);
  chunks(files.values(),fileSQL,[uid,sid,ticket]);
  writes.push(
    sql(`UPDATE drive_runs SET finished=1 WHERE source_id=? AND ticket=?
      AND NOT EXISTS (SELECT 1 FROM drive_dirs WHERE source_id=? AND done=0)`,sid,ticket,sid),
    sql(`DELETE FROM drive_dirs WHERE source_id=(${guard} AND finished=1)`,sid,ticket),
    sql(getRun+'s.id=?',uid,sid)
  );
  return status((await db.batch(writes)).at(-1).results[0]);
}
