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

export async function importSource(db,uid,link,googleKey,access,upstream=fetch) {
  let remaining=30;
  async function drive(url,mode,uid,rkeys=[]){
    const u=new URL(url,'https://www.googleapis.com/drive/v3/');
    if(u.origin!=='https://www.googleapis.com'||!u.pathname.startsWith('/drive/v3/'))throw httpError(500,'Unexpected Drive endpoint.');
    const headers={};if(mode==='private'){const t=access;if(!t)throw httpError(403,'Connect Google Drive first, then retry.');headers.Authorization='Bearer '+t}else{if(!googleKey)throw httpError(503,'استيراد الروابط العامة يحتاج إعداد مفتاح Google Drive من صاحب الموقع.');headers['X-Goog-Api-Key']=googleKey}
    const valid=rkeys.filter(x=>FILE_RE.test(x.id)&&RK_RE.test(x.resourceKey));if(valid.length)headers['X-Goog-Drive-Resource-Keys']=valid.map(x=>x.id+'/'+x.resourceKey).join(',');
    if(--remaining<0)throw httpError(413,"المجلد فيه فروع كتير. جرّب رابط مجلد أصغر.");
    let r;try{r=await upstream(u,{headers,signal:AbortSignal.timeout(30000),redirect:'error'})}catch{throw httpError(502,'Google Drive could not be reached.')}
    if(!r.ok){if(r.status===401||r.status===403||r.status===404)throw httpError(403,'تعذر الوصول. راجع صلاحية الرابط أو اربط حساب Google المصرح له.');if(r.status===429)throw httpError(429,'Google Drive rate limit reached. Try later.');throw httpError(502,'Google Drive returned an error.')}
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
  const root=parseDriveLink(link);
  let result;
  try { result=await traverse(root,uid,'public') }
  catch(e){
    if(!access||![403,503].includes(e.status))throw e;
    result=await traverse(root,uid,'private');
  }
  // The source is looked up inside each statement to handle concurrent imports.
  const sourceId=crypto.randomUUID();
  const statements=[db.prepare(`INSERT INTO sources(id,user_id,root_id,rkey,name,created)
    VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,root_id) DO UPDATE SET
    name=excluded.name,rkey=excluded.rkey`).bind(sourceId,uid,root.id,root.resourceKey,clean(result.rootMeta.name),Date.now())];
  const files=[];
  for(const {meta:m,path} of result.collected){
    if(!FILE_RE.test(m.id))continue;
    files.push([crypto.randomUUID(),m.id,clean(m.name,250),clean(path,1000),clean(m.mimeType),
      m.size!=null&&Number.isSafeInteger(+m.size)?+m.size:null,clean(m.modifiedTime,50),
      RK_RE.test(m.resourceKey||'')?m.resourceKey:m.id===root.id?root.resourceKey:'',
      m.capabilities?.canDownload===true?1:0,result.mode,directLink(m),safeGoogleLink(m.webViewLink)]);
  }
  const upsert=`INSERT INTO files(id,user_id,source_id,drive_id,name,path,mime,size,modified,rkey,can_download,access_mode,direct_url,view_url)
    SELECT j.value->>0,s.user_id,s.id,j.value->>1,j.value->>2,j.value->>3,j.value->>4,j.value->>5,
    j.value->>6,j.value->>7,j.value->>8,j.value->>9,j.value->>10,j.value->>11
    FROM sources s, json_each(?) j WHERE s.user_id=? AND s.root_id=?
    ON CONFLICT(user_id,source_id,drive_id) DO UPDATE SET
    name=excluded.name,path=excluded.path,mime=excluded.mime,size=excluded.size,
    modified=excluded.modified,rkey=excluded.rkey,can_download=excluded.can_download,
    access_mode=excluded.access_mode,direct_url=excluded.direct_url,view_url=excluded.view_url`;
  for(let i=0;i<files.length;i+=40){
    statements.push(db.prepare(upsert).bind(JSON.stringify(files.slice(i,i+40)),uid,root.id));
  }
  await db.batch(statements);
  return {ok:true,count:files.length,mode:result.mode};
}
