const $=id=>document.getElementById(id);
const state={me:null,files:[],sources:[],notes:[],limit:48,localIds:new Set(),localPass:null,localUrl:null,filter:'all',view:'grid',signup:false,currentFile:null,currentNote:null,noteFile:null};
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').hidden=true,3500)}
async function api(url,method='GET',data){const r=await fetch(url,{method,headers:{...(data!==undefined?{'content-type':'application/json'}:{}),...(state.me?.user?.id?{'X-DriveO-User':state.me.user.id}:{})},body:data!==undefined?JSON.stringify(data):undefined});let j;try{j=await r.json()}catch{throw Error('تعذر الاتصال بالخادم')}if(r.status===401&&state.me?.user)location.replace('/');if(!r.ok)throw Object.assign(Error(j.error||'حدث خطأ'),{status:r.status});return j}
const size=n=>n==null?'—':n>=1024**3?(n/1024**3).toFixed(1)+' GB':n>=1024**2?(n/1024**2).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
const kind=f=>isRecording(f)?'audio':f.mime==='application/pdf'?'pdf':f.mime.startsWith('video/')?'video':f.mime.startsWith('image/')?'image':f.mime.includes('document')||f.mime.includes('presentation')||f.mime.includes('spreadsheet')||f.mime.includes('officedocument')||f.mime.startsWith('text/')?'doc':'other';
const driveUrl=f=>f.view_url||'https://drive.google.com/file/d/'+encodeURIComponent(f.drive_id)+'/view'+(f.rkey?'?resourcekey='+encodeURIComponent(f.rkey):'');
const types={audio:'صوت',pdf:'PDF',video:'VIDEO',image:'IMAGE',doc:'DOC',other:'FILE'};
function showAuth(){ $('app').hidden=true;$('auth-screen').hidden=false}
function syncAuthForm(){ $('auth-title').textContent=state.signup?'اعمل حساب جديد':'أهلًا بيك';$('auth-caption').textContent=state.signup?'أنشئ مكتبتك الخاصة.':'سجل الدخول لمكتبتك الشخصية.';$('auth-submit').textContent=state.signup?'إنشاء حساب':'تسجيل الدخول';$('auth-toggle').textContent=state.signup?'عندك حساب؟ سجل الدخول':'معندكش حساب؟ اعمل حساب جديد';$('password').autocomplete=state.signup?'new-password':'current-password';$('auth-error').textContent=''}
$('auth-toggle').onclick=()=>{state.signup=!state.signup;syncAuthForm()};
async function credentials(){
  const email=$('email').value.trim().toLowerCase(),password=$('password').value;
  const config=state.me||await api('/api/me');
  if(config.authFormat!=='browser-v1')return {email,password}; // localhost Node 0.2
  if(password.length<10||password.length>128)throw Error('استخدم كلمة مرور من 10 إلى 128 حرفًا.');
  const text=new TextEncoder();
  const material=await crypto.subtle.importKey('raw',text.encode(password),'PBKDF2',false,['deriveBits']);
  const salt=text.encode('driveo-browser-v1/'+email);
  const bytes=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},material,256);
  return {email,proof:Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')};
}
$('auth-form').onsubmit=async e=>{
  e.preventDefault();
  const btn=$('auth-submit');btn.disabled=true;$('auth-error').textContent='';
  try{
    await api('/api/auth/'+(state.signup?'signup':'login'),'POST',await credentials());
    $('password').value='';
    await start();
  }catch(e){$('auth-error').textContent=e.message}
  finally{btn.disabled=false}
};
async function start(){state.me=await api('/api/me');if(!state.me.user){showAuth();return}$('auth-screen').hidden=true;$('app').hidden=false;$('user-avatar').textContent=state.me.user.email[0].toUpperCase();$('account-email').textContent=state.me.user.email;$('connection-status').textContent=state.me.googleConnected?'● Google متصل':state.me.publicReady?'● الروابط العامة جاهزة':'⚠ إعداد مفتاح Google مطلوب';$('public-config').textContent=state.me.publicReady?'استيراد الروابط العامة: جاهز':'استيراد الروابط العامة: يحتاج GOOGLE_API_KEY';$('oauth-config').textContent=state.me.googleConnected?'تم ربط حساب Google (ينتهي الاتصال بعد مدة قصيرة).':state.me.oauthReady?'الربط الخاص متاح، اختياري.':'الربط الخاص يحتاج إعداد Google OAuth.';$('connect-google').hidden=!state.me.oauthReady||state.me.googleConnected;$('disconnect-google').hidden=!state.me.googleConnected;await load();await syncLocal()}
let libraryLoad=0;
async function load(incremental=false){
  const owner=state.me?.user?.id,seq=++libraryLoad;
  const after=incremental?state.files.at(-1)?.cursor:0;
  const data=await api('/api/library'+(after?'?after='+after:''));
  const files=after?state.files.concat(data.files):data.files;
  let cursor=data.next;
  while(cursor){
    if(owner!==state.me?.user?.id||seq!==libraryLoad)return;
    const page=await api('/api/library?after='+cursor);
    files.push(...page.files);
    cursor=page.next;
  }
  if(owner&&state.me?.user?.id===owner&&seq===libraryLoad){
    if(!after){state.sources=data.sources;state.notes=data.notes}
    state.files=files;player.library();render();
  }
}
function filter(v){state.filter=v;state.limit=48;$('type').value='all';$('search').value='';document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.filter===v));if(v==='notes'){openNotes(null);state.filter='all'}$('sidebar').classList.remove('open');render()}
document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>filter(b.dataset.filter));
document.querySelectorAll('[data-stat]').forEach(b=>b.onclick=()=>{filter(['downloadable','audio'].includes(b.dataset.stat)?b.dataset.stat:'all');if(['pdf','video'].includes(b.dataset.stat)){$('type').value=b.dataset.stat;render()}});
function visible(){const term=$('search').value.toLowerCase().trim(),type=$('type').value,sort=$('sort').value;let v=state.files.filter(f=>{
 if(state.filter==='audio'&&kind(f)!=='audio'||state.filter==='star'&&!f.starred||state.filter==='downloadable'&&!f.direct_url||state.filter==='local'&&!state.localIds.has(f.id)||state.filter==='studying'&&f.study_status!=='studying'||state.filter==='done'&&f.study_status!=='done'||state.filter.startsWith('source:')&&f.source_id!==state.filter.slice(7))return false;
 if(type!=='all'&&kind(f)!==type)return false;
 return !term||[f.name,f.path,f.tag].some(s=>s?.toLowerCase().includes(term));
});return v.sort((a,b)=>sort==='listen'?(b.listened||0)-(a.listened||0):sort==='date'?String(b.modified||'').localeCompare(String(a.modified||'')):sort==='size'?(b.size||0)-(a.size||0):a.name.localeCompare(b.name,'ar',{numeric:true}))}
function render(){const count=v=>state.files.filter(v).length;$('audio-count').textContent=$('stat-audio').textContent=count(f=>kind(f)==='audio');$('nav-all').textContent=state.files.length;$('local-count').textContent=state.localIds.size;$('done-count').textContent=count(f=>f.study_status==='done');$('stat-total').textContent=state.files.length;$('stat-pdf').textContent=count(f=>kind(f)==='pdf');$('stat-video').textContent=count(f=>kind(f)==='video');$('stat-downloadable').textContent=count(f=>f.direct_url);$('source-count').textContent=state.sources.length;
 const sn=$('source-nav');sn.replaceChildren();for(const s of state.sources){const b=el('button','nav'+(state.filter==='source:'+s.id?' active':''));b.dataset.filter='source:'+s.id;b.append(icon('folder-closed'),document.createTextNode(s.name));b.onclick=()=>filter(b.dataset.filter);sn.append(b)}
 const title=state.filter==='audio'?'التسجيلات الصوتية':state.filter==='star'?'المفضلة':state.filter==='downloadable'?'القابلة للتنزيل':state.filter==='local'?'المحفوظة في هذا المتصفح':state.filter==='studying'?'قيد المذاكرة':state.filter==='done'?'تمت المذاكرة':state.filter.startsWith('source:')?state.sources.find(s=>s.id===state.filter.slice(7))?.name||'المصدر':'كل الملفات';$('page-title').textContent=title;$('library-title').textContent=title==='كل الملفات'?'مكتبة الملفات':title;
 const list=visible();$('result-count').textContent=list.length+' ملف';const holder=$('files');holder.replaceChildren();holder.classList.toggle('list-mode',state.view==='list');$('empty').hidden=!!list.length;$('more-files').hidden=list.length<=state.limit;
 const occurrences=new Map();for(const f of state.files)occurrences.set(f.drive_id,(occurrences.get(f.drive_id)||0)+1);
 for(const f of list.slice(0,state.limit)){const c=el('article','file-card');const top=el('div','file-display');const chip=el('span','file-type '+kind(f));chip.append(icon(({audio:'headphones',doc:'file-text',pdf:'file-text',video:'file-video-camera',image:'file-image'})[kind(f)]||'file'),document.createTextNode(types[kind(f)]));top.append(chip);const star=el('button','star'+(f.starred?' on':''),f.starred?'★':'☆');star.title='المفضلة';star.replaceChildren(icon('star'));star.setAttribute('aria-label','المفضلة');star.onclick=async()=>{try{await api('/api/files/'+f.id,'PATCH',{starred:!f.starred});await load()}catch(e){toast(e.message)}};top.append(star);const name=el('button','file-name',f.name);name.onclick=()=>openFile(f.id);const path=el('div','file-path',f.path||state.sources.find(s=>s.id===f.source_id)?.name||'Drive');path.title=path.textContent;const foot=el('div','file-foot');const label=el('span','tag',f.tag||(f.study_status==='done'?'✓ تمت المذاكرة':f.study_status==='studying'?'قيد المذاكرة':state.localIds.has(f.id)?'محفوظ محليًا':occurrences.get(f.drive_id)>1?'مكرر':'Drive'));foot.append(label,el('span','',size(f.size)));c.append(top,name,path,foot);if(isRecording(f))player.decorate(c,f);else if(f.direct_url){const d=el('a','quick-download','↓ تنزيل لجهازي');d.href=f.direct_url;d.target='_blank';d.rel='noopener noreferrer';c.append(d)}holder.append(c)}player.overview();renderNotes();renderSources();
}
let activeScan=null;
function showPending(){
  const box=$('pending-imports');
  box.replaceChildren();
  for(const s of state.sources){
    if(!s.pending||activeScan?.id===s.id)continue;
    const row=el('div','scan-resume'),info=el('div','scan-info');
    info.append(el('strong','',s.name),el('span','',`استيراد غير مكتمل · ${s.scanned} ملف · ${s.folders} مجلد`));
    const resume=el('button','ghost','استكمال');
    resume.disabled=!!activeScan;
    resume.onclick=()=>runScans([{id:s.id,name:s.name,pending:true}]);
    row.append(info,resume);box.append(row);
  }
}
function renderSources(){
  showPending();
  const m=$('manage-sources');m.replaceChildren();
  if(!state.sources.length)m.append(el('p','','لا توجد مصادر.'));
  for(const s of state.sources){
    const row=el('div','source-manage');
    row.append(el('span','',s.name));
    const b=el('button','ghost danger','حذف');
    b.disabled=!!activeScan;
    b.onclick=async()=>{
      if(activeScan||!confirm('حذف المصدر وملفاته وملاحظاتها من مكتبتك؟ لن يتغير Google Drive.'))return;
      try{await api('/api/sources/'+s.id,'DELETE',{});state.filter='all';await load();toast('تم حذف المصدر')}
      catch(e){toast(e.message)}
    };
    const refresh=el('button','ghost',s.pending?'استكمال':'↻ تحديث');
    refresh.disabled=!!activeScan;
    refresh.onclick=()=>{$('settings').close();runScans([s])};
    row.append(refresh,b);m.append(row);
  }
}
$('pause-import').onclick=()=>{
  if(!activeScan)return;
  activeScan.pause=true;
  $('pause-import').disabled=true;
  $('scan-count').textContent='جاري حفظ الدفعة الحالية…';
};
async function scanRequest(task,scan){
  let retries=0,waits=0;
  while(!scan.pause){
    if(currentOwner()!==scan.owner)throw Error('تغيّر الحساب. حدّث الصفحة.');
    try{
      let r;
      if(task.link)r=(await api('/api/import','POST',{links:task.link})).results[0];
      else r=await api('/api/sources/'+task.id+(task.pending?'/continue':'/refresh'),'POST',{});
      if(!r.ok)throw Object.assign(Error(r.error),{status:r.status||400});
      return r;
    }catch(e){
      let seconds;
      if(e.status===429&&waits++<3)seconds=61;
      else if((!e.status||[500,502,503,504].includes(e.status))&&retries<3)seconds=2**(++retries);
      else throw e;
      for(let n=seconds;n>0&&!scan.pause;n--){
        $('scan-count').textContent=(e.status===429?'استراحة قصيرة بسبب حد الطلبات':'تعذّر الاتصال')+' · هنكمّل تلقائيًا بعد '+n+' ثانية';
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
    }
  }
}
async function runScans(tasks){
  if(activeScan)return;
  const scan=activeScan={owner:currentOwner(),pause:false,id:tasks[0].id};
  const button=$('import-btn'),results=[],remaining=[];
  button.disabled=true;button.textContent='جاري الاستيراد…';
  $('links').readOnly=true;$('import-status').textContent='';
  $('scan-panel').hidden=false;$('pause-import').disabled=false;
  renderSources();
  try{
    for(const [i,initial] of tasks.entries()){
      if(scan.pause){if(initial.link)remaining.push(initial.link);continue}
      let task=initial;
      scan.id=task.id;
      const prefix=tasks.length>1?`${i+1} من ${tasks.length} · `:'';
      $('scan-name').textContent=prefix+(task.name||'فحص رابط Google Drive');
      $('scan-count').textContent='جاري قراءة المجلدات…';
      try{
        do{
          const r=await scanRequest(task,scan);
          if(!r){if(task.link)remaining.push(task.link);break}
          if(currentOwner()!==scan.owner)return;
          if(!r.pending){
            results.push(`${r.name||'المصدر'} · تم استيراد ${r.count} ملف`+(r.skipped?` · تعذر الوصول إلى ${r.skipped} مجلد`:''));
            break;
          }
          scan.id=r.sourceId;task={id:r.sourceId,pending:true};
          $('scan-name').textContent=prefix+r.name;
          $('scan-count').textContent=`تم فحص ${r.folders} مجلد · ${r.count} ملف`+(r.skipped?` · تعذّر فتح ${r.skipped} مجلد`:'')+' · التقدّم محفوظ';
          if(!scan.pause){
            await load(true);
            await new Promise(resolve=>setTimeout(resolve,100));
          }
        }while(!scan.pause);
      }catch(e){
        results.push(prefix+e.message);
        if(initial.link)remaining.push(initial.link);
      }
    }
    if(tasks[0].link)$('links').value=remaining.join('\n');
    if(scan.pause)results.push('تم الإيقاف. تقدر تكمّل من آخر دفعة محفوظة.');
    $('scan-count').textContent='تحديث عرض المكتبة…';
    $('pause-import').disabled=true;
    if(tasks[0].link)filter('all');
    await load();
    $('import-status').textContent=results.join('\n');
  }catch(e){toast(e.message)}
  finally{
    activeScan=null;button.disabled=false;button.textContent='＋ استيراد';
    $('links').readOnly=false;$('scan-panel').hidden=true;renderSources();
  }
}
$('import-form').onsubmit=e=>{
  e.preventDefault();
  const links=[...new Set($('links').value.trim().split(/[\s,]+/).filter(Boolean))];
  if(!links.length||links.length>10){$('import-status').textContent='حط من رابط واحد إلى 10 روابط.';return}
  runScans(links.map(link=>({link})));
};
['search','type','sort'].forEach(id=>$(id).addEventListener(id==='search'?'input':'change',()=>{state.limit=48;render()}));
$('grid-view').onclick=()=>{state.view='grid';$('grid-view').classList.add('selected');$('list-view').classList.remove('selected');render()};$('list-view').onclick=()=>{state.view='list';$('list-view').classList.add('selected');$('grid-view').classList.remove('selected');render()};
$('more-files').onclick=()=>{state.limit+=48;render()};
$('refresh').onclick=()=>load().then(()=>toast('تم تحديث عرض المكتبة')).catch(e=>toast(e.message));
function openFile(id){const f=state.files.find(x=>x.id===id);if(!f)return;state.currentFile=f.id;clearLocalUrl();updateLocalButtons();$('dialog-title').textContent=f.name;$('dialog-info').textContent=size(f.size)+' • '+(f.path||'Drive')+' • '+(f.access_mode==='private'?'وصول خاص':'رابط عام');$('file-tag').value=f.tag||'';$('study-status').value=f.study_status||'new';$('dialog-status').textContent='';$('open-drive').href=driveUrl(f);$('download').hidden=!f.direct_url;$('download').href=f.direct_url||'#';if(!f.direct_url)$('dialog-status').textContent='رابط تنزيل مباشر غير متاح. افتح الملف في Drive واتبع الصلاحيات الممنوحة.';const p=$('preview');p.replaceChildren();if(isRecording(f)){const b=el('button','primary','تشغيل التسجيل');b.prepend(icon('play'));b.onclick=()=>{$('file-dialog').close();player.open(f)};p.append(b)}else if(state.localIds.has(f.id)){p.append(el('p','','عندك نسخة على المتصفح. اضغط «فتح النسخة المحلية» أو افتح الأصل في Drive.'))}else if(['pdf','video','image'].includes(kind(f))){const iframe=el('iframe');iframe.title='معاينة ملف Google Drive';iframe.src='https://drive.google.com/file/d/'+encodeURIComponent(f.drive_id)+'/preview'+(f.rkey?'?resourcekey='+encodeURIComponent(f.rkey):'');iframe.sandbox='allow-scripts allow-same-origin allow-presentation';iframe.referrerPolicy='no-referrer';p.append(iframe)}else p.append(el('p','','المعاينة لهذا النوع متاحة من خلال فتح الملف في Drive.'));if(!$('file-dialog').open)$('file-dialog').show()}
$('dialog-close').onclick=()=>{$('file-dialog').close();$('preview').replaceChildren()};$('file-dialog').addEventListener('close',()=>{clearLocalUrl();$('preview').replaceChildren()});
$('study-status').onchange=async()=>{try{await api('/api/files/'+state.currentFile,'PATCH',{study_status:$('study-status').value});await load();toast('تم تحديث حالة المذاكرة')}catch(e){toast(e.message)}};
$('tag-save').onclick=async()=>{try{await api('/api/files/'+state.currentFile,'PATCH',{tag:$('file-tag').value});await load();toast('تم حفظ الوسم')}catch(e){toast(e.message)}};
$('file-note').onclick=()=>openNotes(state.currentFile);
let noteSeconds=null;
function openNotes(fileId){
  state.noteFile=fileId;state.currentNote=null;noteSeconds=null;
  $('note-context').textContent=fileId?recordingTitle(state.files.find(f=>f.id===fileId)||{name:'ملاحظات الملف'}):'ملاحظاتي';
  $('notes-panel').hidden=false;document.body.classList.add('notes-open');$('note-editor').hidden=true;renderNotes();
}
function renderNotes(){
  const holder=$('note-list');holder.replaceChildren();
  const list=state.notes.filter(n=>state.noteFile?n.file_id===state.noteFile:true);
  for(const n of list){
    const row=el('div','note-row');
    if(n.seconds!=null){
      const t=el('button','stamp-link',clock(n.seconds));t.prepend(icon('play'));
      t.title='سماع المقطع من هنا';
      t.onclick=()=>{const f=state.files.find(x=>x.id===n.file_id);if(f){player.open(f,n.seconds);if(innerWidth<760)closeNotes()}};
      row.append(t);
    }
    const b=el('button','note-item'+(state.currentNote===n.id?' active':''),n.title);
    b.append(el('small','',n.body.slice(0,58)||'ملاحظة فارغة'));b.onclick=()=>editNote(n.id);
    row.append(b);holder.append(row);
  }
  if(!list.length)holder.append(el('small','','ابدأ بملاحظة جديدة.'));
  player.markers();
}
function editNote(id,seconds=null){
  state.currentNote=id;const n=state.notes.find(x=>x.id===id);
  noteSeconds=n?.seconds??seconds;
  $('note-stamp').hidden=noteSeconds==null;
  $('note-stamp').textContent='مرتبطة بالتسجيل عند '+clock(noteSeconds);
  $('note-title').value=n?.title||'';$('note-body').value=n?.body||'';
  $('note-delete').hidden=!n;$('note-editor').hidden=false;$('note-title').focus();renderNotes();
}
function closeNotes(){$('notes-panel').hidden=true;document.body.classList.remove('notes-open')} $('notes-toggle').onclick=()=>{$('notes-panel').hidden?openNotes(null):closeNotes()};$('notes-close').onclick=closeNotes;$('note-new').onclick=()=>editNote(null);
$('note-save').onclick=async()=>{const data={title:$('note-title').value,body:$('note-body').value,fileId:state.noteFile,seconds:noteSeconds};try{if(state.currentNote)await api('/api/notes/'+state.currentNote,'PATCH',data);else state.currentNote=(await api('/api/notes','POST',data)).id;await load();editNote(state.currentNote);toast('تم حفظ الملاحظة')}catch(e){toast(e.message)}};
$('note-delete').onclick=async()=>{if(!state.currentNote||!confirm('حذف الملاحظة؟'))return;try{await api('/api/notes/'+state.currentNote,'DELETE',{});state.currentNote=null;$('note-editor').hidden=true;await load()}catch(e){toast(e.message)}};
$('settings-btn').onclick=()=>$('settings').showModal();$('settings-close').onclick=()=>$('settings').close();$('disconnect-google').onclick=async()=>{try{await api('/api/google/disconnect','POST',{});await start();toast('تم قطع الربط')}catch(e){toast(e.message)}};
$('logout').onclick=async()=>{
  try{await player.close();await api('/api/auth/logout','POST',{});player.notifyLogout();location.replace('/')}
  catch(e){toast(e.message)}
};
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
$('menu').onclick=()=>$('sidebar').classList.toggle('open');$('mobile-close').onclick=()=>$('sidebar').classList.remove('open');
$('theme').onclick=()=>{document.body.classList.toggle('dark');localStorage.setItem('do-theme',document.body.classList.contains('dark')?'dark':'light')};if(localStorage.getItem('do-theme')==='dark')document.body.classList.add('dark');
// Browser-only, encrypted local file storage. No bytes are sent to our server.
const LOCAL_MAX=75*1024*1024;
let localDbPromise=null;
function localDb(){
 if(!window.indexedDB||!window.crypto?.subtle) return Promise.reject(Error('الحفظ المحلي المشفر يحتاج متصفحًا حديثًا واتصال HTTPS أو localhost.'));
 if(!localDbPromise)localDbPromise=new Promise((resolve,reject)=>{const r=indexedDB.open('drive-organizer-local-v1',1);r.onupgradeneeded=()=>{r.result.createObjectStore('blobs',{keyPath:'id'})};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(Error('تعذر فتح مساحة المتصفح المحلية.'))});
 return localDbPromise;
}
function currentOwner(){const id=state.me?.user?.id;if(!id)throw Error('سجل الدخول أولًا.');return id} function localKey(fileId,owner=currentOwner()){return owner+':'+fileId}
async function dbRead(id){const db=await localDb();return new Promise((resolve,reject)=>{const r=db.transaction('blobs','readonly').objectStore('blobs').get(id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function dbKeys(){const db=await localDb();return new Promise((resolve,reject)=>{const r=db.transaction('blobs','readonly').objectStore('blobs').getAllKeys();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function dbWrite(record,remove=false){const db=await localDb();return new Promise((resolve,reject)=>{const t=db.transaction('blobs','readwrite'),o=t.objectStore('blobs');remove?o.delete(record):o.put(record);t.oncomplete=resolve;t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error||Error('مساحة المتصفح غير كافية.'))})}
async function syncLocal(){try{const owner=currentOwner(),prefix=owner+':',keys=await dbKeys();if(state.me?.user?.id!==owner)return;state.localIds=new Set(keys.filter(k=>typeof k==='string'&&k.startsWith(prefix)).map(k=>k.slice(prefix.length)));render();updateLocalButtons()}catch{}}
function updateLocalButtons(){const has=state.localIds.has(state.currentFile);$('local-open').hidden=!has;$('local-remove').hidden=!has;$('local-save').textContent=has?'استبدال النسخة المحلية':'▣ حفظ في متصفحي'}
function askLocalPass(){if(state.localPass)return Promise.resolve(state.localPass);return new Promise((resolve,reject)=>{const dialog=$('local-password-dialog'),input=$('local-password');input.value='';const stop=()=>{dialog.close();reject(Error('تم الإلغاء.'))};$('local-password-cancel').onclick=stop;dialog.oncancel=e=>{e.preventDefault();stop()};$('local-password-form').onsubmit=e=>{e.preventDefault();if(input.value.length<8)return;state.localPass=input.value;input.value='';dialog.close();resolve(state.localPass)};dialog.showModal();input.focus()})}
async function localCrypto(pass,salt){const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:250000},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function saveLocalBlob(f,blob,name,owner){
 if(currentOwner()!==owner)throw Error('تغيّر الحساب. أعد المحاولة.');const id=localKey(f.id,owner);
 if(blob.size>LOCAL_MAX)throw Error('حد النسخة المحلية 75 MB للملف. نزّل الملفات الأكبر لجهازك مباشرة.');
 const pass=await askLocalPass(),salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),key=await localCrypto(pass,salt);
 const header=new TextEncoder().encode(JSON.stringify({name:name||f.name,mime:blob.type||f.mime||'application/octet-stream'}));
 const bytes=new Uint8Array(4+header.length+blob.size);new DataView(bytes.buffer).setUint32(0,header.length);bytes.set(header,4);bytes.set(new Uint8Array(await blob.arrayBuffer()),4+header.length);
 const enc=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(id)},key,bytes);
 if(currentOwner()!==owner)throw Error('تغيّر الحساب. أعد المحاولة.');await dbWrite({id,salt,iv,enc});await syncLocal();toast('تم حفظ النسخة داخل المتصفح فقط.');
}
async function fetchBrowserFile(f){
  if(!f.direct_url||f.access_mode!=='public')throw Error('Choose local file');
  const r=await fetch(f.direct_url,{mode:'cors',credentials:'omit',redirect:'follow',signal:AbortSignal.timeout(30000)});
  if(!r.ok||r.type==='opaque'||!r.body)throw Error('Google download not available');
  const type=r.headers.get('content-type')?.split(';')[0]||'';
  if(!type||type==='text/html'||type==='application/xhtml+xml'||Number(r.headers.get('content-length'))>LOCAL_MAX)throw Error('Download confirmation or limit');
  if(f.mime&&type!=='application/octet-stream'&&type!==f.mime&&!f.mime.startsWith('application/vnd.google-apps.'))throw Error('Unexpected file type');
  const reader=r.body.getReader(),chunks=[];let total=0;try{while(true){const next=await reader.read();if(next.done)break;total+=next.value.length;if(total>LOCAL_MAX){await reader.cancel();throw Error('File too big');}chunks.push(next.value)}}finally{reader.releaseLock()}
  return new Blob(chunks,{type});
}
let pickedId=null,pickedOwner=null;
$('local-pick').onclick=()=>{pickedId=state.currentFile;pickedOwner=currentOwner();$('local-input').click()};
$('local-save').onclick=async()=>{const f=state.files.find(x=>x.id===state.currentFile);if(!f)return;if(state.localIds.has(f.id)&&!confirm('استبدال النسخة الموجودة داخل متصفحك؟'))return;
 const owner=currentOwner();const btn=$('local-save');btn.disabled=true;$('dialog-status').textContent='محاولة حفظ نسخة مباشرة داخل المتصفح...';
 try{let blob;try{blob=await fetchBrowserFile(f)}catch{$('dialog-status').textContent='التنزيل المباشر داخل المتصفح غير متاح. نزّل الملف أولًا ثم اضغط اختيار ملف من جهازي. لن يُرفع للسيرفر.';btn.disabled=false;return}await saveLocalBlob(f,blob,f.name,owner);$('dialog-status').textContent='النسخة موجودة داخل متصفحك فقط.'}catch(e){$('dialog-status').textContent=e.message}finally{btn.disabled=false}
};
$('local-input').onchange=async()=>{const f=state.files.find(x=>x.id===pickedId),file=$('local-input').files[0];$('local-input').value='';if(!f||!file)return;try{await saveLocalBlob(f,file,file.name,pickedOwner);$('dialog-status').textContent='تم الحفظ محليًا في المتصفح.'}catch(e){$('dialog-status').textContent=e.message}};
function clearLocalUrl(){if(state.localUrl){URL.revokeObjectURL(state.localUrl);state.localUrl=null}}
async function unlockBrowserFile(f){
  const owner=currentOwner();const id=localKey(f.id,owner);const rec=await dbRead(id);if(!rec)throw Error('النسخة المحلية غير موجودة.');const pass=await askLocalPass(),key=await localCrypto(pass,rec.salt);let plain;try{plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:rec.iv,additionalData:new TextEncoder().encode(id)},key,rec.enc)}catch{state.localPass=null;throw Error('كلمة المرور غير صحيحة. حاول مرة ثانية.')}if(currentOwner()!==owner)throw Error('تغيّر الحساب.');const bytes=new Uint8Array(plain),length=new DataView(plain).getUint32(0),h=JSON.parse(new TextDecoder().decode(bytes.slice(4,4+length)));if(length>bytes.length-4)throw Error('نسخة غير صالحة.');
  return {bytes:bytes.slice(4+length),h};
}
$('local-open').onclick=async()=>{
 const f=state.files.find(x=>x.id===state.currentFile);if(!f)return;
 if(isRecording(f)){$('file-dialog').close();return player.open(f,null,true)}
 try{const {bytes,h}=await unlockBrowserFile(f);
 const allowed=['application/pdf','image/png','image/jpeg','image/gif','image/webp','video/mp4','video/webm','audio/mpeg','audio/wav','audio/ogg'];const type=allowed.includes(h.mime)?h.mime:'application/octet-stream';const blob=new Blob([bytes],{type});clearLocalUrl();state.localUrl=URL.createObjectURL(blob);const p=$('preview');p.replaceChildren();if(type.startsWith('image/')){const img=el('img','local-media');img.src=state.localUrl;img.alt=h.name;p.append(img)}else if(type.startsWith('video/')||type.startsWith('audio/')){const v=el(type.startsWith('video/')?'video':'audio','local-media');v.controls=true;v.src=state.localUrl;p.append(v)}else if(type==='application/pdf'){const i=el('iframe');i.title='نسخة PDF المحلية';i.src=state.localUrl;i.sandbox='allow-same-origin';p.append(i)}else{p.append(el('p','','هذا النوع يفتح خارجيًا بعد حفظه على جهازك.'))}const d=el('a','ghost local-download','↓ تنزيل النسخة المحلية');d.href=state.localUrl;d.download=h.name||f.name;p.append(d);$('dialog-status').textContent='تعرض الآن نسخة من متصفحك، وليس من سيرفر الموقع.'}catch(e){$('dialog-status').textContent=e.message}};
$('local-remove').onclick=async()=>{if(!confirm('حذف النسخة من هذا المتصفح فقط؟'))return;try{if(player.id()===state.currentFile)await player.close();await dbWrite(localKey(state.currentFile),true);clearLocalUrl();await syncLocal();openFile(state.currentFile);toast('تم حذف النسخة المحلية.')}catch(e){toast(e.message)}};
$('clear-local').onclick=async()=>{if(!confirm('مسح جميع النسخ المحفوظة داخل هذا المتصفح لهذا الحساب فقط؟'))return;try{const owner=currentOwner(),keys=await dbKeys();for(const k of keys){if(state.me?.user?.id!==owner)break;if(typeof k==='string'&&k.startsWith(owner+':'))await dbWrite(k,true)}state.localPass=null;await player.close();clearLocalUrl();await syncLocal();toast('تم مسح النسخ المحلية.')}catch(e){toast(e.message)}};
