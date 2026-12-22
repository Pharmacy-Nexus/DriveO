'use strict';
let folderPath='', flat=false, importExpanded=false;
const libraryTitles={all:'مكتبتي',audio:'التسجيلات الصوتية',star:'المفضلة',downloadable:'القابلة للتنزيل',local:'نسخ المتصفح',studying:'قيد المذاكرة',done:'تمت المذاكرة'};
const fileIcons={audio:'headphones',pdf:'file-text',video:'file-video-camera',image:'file-image',doc:'files',other:'file',notes:'notebook-pen'};
const labels={audio:'تسجيلات',pdf:'PDF',video:'فيديو',image:'صور',doc:'مستندات',other:'أخرى',notes:'ملاحظات'};
const hiddenFile=f=>!$('system-files').checked&&/^(?:\.?picasa\.ini|thumbs\.db|desktop\.ini|\.ds_store|\._.+)$/i.test(f.name);
const byName=(a,b)=>a.name.localeCompare(b.name,'ar',{numeric:true,sensitivity:'base'});
const srcOf=f=>state.sources.find(s=>s.id===f.source_id);
const sourceSelected=()=>state.filter.startsWith('source:')?state.filter.slice(7):null;
function rememberPage(f,page,total,offset=0){
  try{
    localStorage.setItem('do-page:'+localKey(f.id),JSON.stringify({page,total,offset,modified:f.modified}));
    localStorage.setItem('do-last:'+currentOwner(),f.id);
  }catch{}
}
function pageInfo(f){
  try{const p=JSON.parse(localStorage.getItem('do-page:'+localKey(f.id)));if(p?.modified===f.modified&&p?.page>0)return p}catch{}
  return null;
}
function filter(v,path=''){
  $('sidebar').classList.remove('open');
  if(v==='notes'){openNotes(null);return}
  state.filter=v;folderPath=path;state.limit=48;flat=false;
  $('search').value='';$('type').value='all';render();
}
document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>filter(b.dataset.filter));
document.querySelectorAll('[data-stat]').forEach(b=>b.onclick=()=>{
  const type=b.dataset.stat;
  filter(['downloadable','audio'].includes(type)?type:'all');
  if(['pdf','video','image'].includes(type)){$('type').value=type;render()}
});
$('flat').onclick=()=>{flat=!flat;$('type').value='all';$('search').value='';state.limit=48;render()};
$('system-files').onchange=()=>render();
$('add-link').onclick=()=>{
  importExpanded=$('import-box').hidden;showImport();
  $('import-box').scrollIntoView({block:'nearest'});if(!$('import-box').hidden)$('links').focus();
};
function showImport(){
  $('import-box').hidden=!!state.files.length&&!importExpanded&&!activeScan&&!state.sources.some(s=>s.pending);
  $('add-link').setAttribute('aria-expanded',String(!$('import-box').hidden));
}
function visible(){
  const term=$('search').value.trim().toLowerCase(),type=$('type').value,sort=$('sort').value;
  const hits=new Set(term?state.notes.filter(n=>(n.title+' '+n.body).toLowerCase().includes(term)).map(n=>n.file_id):[]);
  return state.files.filter(f=>{
    if(hiddenFile(f)||type!=='all'&&kind(f)!==type)return false;
    if(sourceSelected()&&f.source_id!==sourceSelected()||folderPath&&f.path!==folderPath&&!f.path.startsWith(folderPath+'/'))return false;
    if(state.filter==='audio'&&!isRecording(f)||state.filter==='star'&&!f.starred||state.filter==='downloadable'&&!f.direct_url||
      state.filter==='local'&&!state.localIds.has(f.id)||['studying','done'].includes(state.filter)&&state.filter!==f.study_status)return false;
    return !term||hits.has(f.id)||[f.name,f.path,f.tag,srcOf(f)?.name].some(t=>t?.toLowerCase().includes(term));
  }).sort((a,b)=>(sort==='listen'?(b.listened||0)-(a.listened||0):sort==='date'?String(b.modified||'').localeCompare(String(a.modified||'')):sort==='size'?(b.size||0)-(a.size||0):0)||byName(a,b));
}
function fileBadge(type,text){
  const badge=el('span','file-type '+type);badge.title=labels[type];
  badge.append(icon(fileIcons[type]),document.createTextNode(text));return badge;
}
function showFolders(list,source,noteCounts){
  const groups=new Map(),single=[];
  for(const f of list){
    const root=srcOf(f),sub=f.path.slice(folderPath?folderPath.length+1:0).split('/')[0];
    const groupBySource=!source&&root&&(root.folders||root.pending||f.path);
    if(!groupBySource&&!sub){single.push(f);continue}
    const name=groupBySource?root.name:sub;
    const key=f.source_id+':'+name;
    if(!groups.has(key))groups.set(key,{name,sid:f.source_id,path:groupBySource?'':[folderPath,sub].filter(Boolean).join('/'),counts:{},total:0,done:0,bytes:0,date:'',listen:0});
    const g=groups.get(key),t=kind(f);
    g.total++;g.done+=Number(f.study_status==='done');g.counts[t]=(g.counts[t]||0)+1;
    g.counts.notes=(g.counts.notes||0)+(noteCounts.get(f.id)||0);
    g.bytes+=Number(f.size||0);g.listen=Math.max(g.listen,f.listened||0);if(f.modified>g.date)g.date=f.modified;
  }
  const sort=$('sort').value;
  return [...[...groups.values()].sort((a,b)=>(sort==='size'?b.bytes-a.bytes:sort==='date'?b.date.localeCompare(a.date):sort==='listen'?b.listen-a.listen:0)||byName(a,b)),...single];
}
function folderCard(g,i){
  const card=el('button','folder-card tone-'+i%5),top=el('div','folder-top'),folder=el('span','folder-shape');
  folder.append(el('i'),el('i'),el('i'));top.append(folder,el('small','',g.total+' ملف'),icon('chevron-left'));
  const title=el('strong','',g.name);title.dir='auto';title.title=g.name;
  const row=el('div','mix');
  for(const t of ['pdf','audio','video','image','doc','other','notes'])if(g.counts[t])row.append(fileBadge(t,g.counts[t]+' '+labels[t]));
  if(g.done)top.querySelector('small').append(' · ✓ '+g.done);
  card.append(top,title,row);card.onclick=()=>filter('source:'+g.sid,g.path);return card;
}
function fileCard(f,count){
  const c=el('article','file-card'),top=el('div','file-display'),star=el('button','star'+(f.starred?' on':''));
  star.title='المفضلة';star.setAttribute('aria-label',star.title);star.append(icon('star'));
  star.onclick=async()=>{try{await api('/api/files/'+f.id,'PATCH',{starred:!f.starred});f.starred=+!f.starred;render()}catch(e){toast(e.message)}};
  top.append(fileBadge(kind(f),types[kind(f)]),star);
  const name=el('button','file-name',f.name);name.dir='auto';name.title=f.name;name.onclick=()=>openFile(f.id);
  const path=el('button','file-path',f.path||srcOf(f)?.name||'Drive');path.title='فتح المجلد · '+path.textContent;path.prepend(icon('folder-closed'));
  path.onclick=()=>filter('source:'+f.source_id,f.path);
  const foot=el('div','file-foot'),p=pageInfo(f);
  const info=[state.localIds.has(f.id)?'محفوظ':'',f.study_status==='done'?'✓ تمت':f.study_status==='studying'?'قيد المذاكرة':'',p?.total>1?'ص '+p.page+'/'+p.total:'',count?count+' ملاحظات':'',f.tag].filter(Boolean);
  foot.append(el('span','tag',info.join(' · ')||labels[kind(f)]),el('bdi','',size(f.size)));c.append(top,name,path,foot);
  if(isRecording(f))player.decorate(c,f);
  else{
    const btn=el('button','read-file','فتح الملف');btn.prepend(icon('book-open'));btn.onclick=name.onclick;
    const row=el('div','record-action');row.append(btn);
    if(f.direct_url){const d=el('a','audio-details');d.title='تنزيل لجهازي';d.setAttribute('aria-label',d.title);d.append(icon('download'));d.href=f.direct_url;d.target='_blank';d.rel='noopener noreferrer';row.append(d)}
    c.append(row);
  }
  return c;
}
function render(){
  const all=state.files.filter(f=>!hiddenFile(f)),count=fn=>all.filter(fn).length;
  const source=state.sources.find(s=>s.id===sourceSelected())||(state.filter==='all'&&state.sources.length===1?state.sources[0]:null);
  $('nav-all').textContent=$('stat-total').textContent=all.length;
  for(const k of ['audio','video','pdf','image'])$('stat-'+k).textContent=count(f=>kind(f)===k);
  $('audio-count').textContent=$('stat-audio').textContent;$('stat-downloadable').textContent=count(f=>f.direct_url);
  $('local-count').textContent=count(f=>state.localIds.has(f.id));$('done-count').textContent=count(f=>f.study_status==='done');$('source-count').textContent=state.sources.length;
  const sn=$('source-nav');sn.replaceChildren();
  for(const s of state.sources){
    const b=el('button','nav');b.dataset.filter='source:'+s.id;b.append(icon('folder-closed'),document.createTextNode(s.name));b.onclick=()=>filter(b.dataset.filter);sn.append(b);
  }
  document.querySelectorAll('.nav[data-filter]').forEach(n=>n.classList.toggle('active',n.dataset.filter===state.filter));
  document.querySelectorAll('[data-stat]').forEach(n=>n.classList.toggle('active',n.dataset.stat===($('type').value==='all'?state.filter:$('type').value)));
  showImport();
  $('page-title').textContent=libraryTitles[state.filter]||'مجلداتي';
  const list=visible(),browsing=!!source||state.filter==='all';
  const grouped=browsing&&!flat&&!$('search').value.trim()&&$('type').value==='all';
  const noteCounts=new Map();for(const n of state.notes)noteCounts.set(n.file_id,(noteCounts.get(n.file_id)||0)+1);
  const items=grouped?showFolders(list,source,noteCounts):list;
  const nFolders=items.filter(x=>x.counts).length;
  $('library-title').textContent=grouped?(nFolders?'المجلدات'+(items.length>nFolders?' والملفات':''):'الملفات'):$('search').value?'نتائج البحث':'الملفات';
  $('result-count').textContent=(nFolders?nFolders+' مجلد · ':'')+list.length+' ملف';
  $('flat').hidden=!browsing;$('flat').textContent=grouped?'عرض الكل':'عرض المجلدات';$('flat').prepend(icon(grouped?'files':'folder-tree'));
  const nav=$('crumbs');nav.replaceChildren();nav.hidden=!browsing||!source;
  function crumb(name,fn){const b=el('button','',name);b.onclick=fn;if(nav.childElementCount)nav.append(icon('chevron-left'));nav.append(b)}
  crumb('المكتبة',()=>filter('all'));
  if(source){
    crumb(source.name,()=>filter('source:'+source.id));
    if(folderPath){const parts=folderPath.split('/');parts.forEach((name,i)=>crumb(name,()=>filter('source:'+source.id,parts.slice(0,i+1).join('/'))))}
  }
  const holder=$('files');holder.replaceChildren();holder.classList.toggle('list-mode',state.view==='list');$('empty').hidden=!!items.length;$('more-files').hidden=items.length<=state.limit;
  items.slice(0,state.limit).forEach((x,i)=>holder.append(x.counts?folderCard(x,i):fileCard(x,noteCounts.get(x.id))));
  $('welcome').hidden=state.filter!=='all'||!!$('search').value||$('type').value!=='all';
  let last;try{const id=localStorage.getItem('do-last:'+currentOwner());last=all.find(f=>f.id===id)}catch{}
  const p=last&&pageInfo(last);
  $('continue').hidden=!p;$('hero-over').textContent=p?'آخر ملف فتحته':'مساحة المذاكرة';
  $('hero-title').textContent=p?last.name:'كل محاضرة في مكانها';
  $('hero-text').textContent=p?[p.total>1?'صفحة '+p.page+' من '+p.total:'صورة',last.path||srcOf(last)?.name].join('   ·   '):'افتح مجلد المحاضرة عشان تلاقي الشرح والملفات وملاحظاتك مع بعض.';
  $('continue').onclick=()=>openFile(last.id);
  player.overview();renderNotes();renderSources();
  if($('file-dialog').open)refreshAnnotations();
}
