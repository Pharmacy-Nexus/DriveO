'use strict';
function icon(name){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
  svg.classList.add('ic');svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#ico-'+name);svg.append(use);return svg;
}
function isRecording(f){
  return /^audio\//i.test(f.mime)||/\.(mp3|m4a|aac|opus|mp4a|weba|ogg|oga|wav|flac|m4b|amr)$/i.test(f.name);
}
function recordingTitle(f){return f.name.replace(/\.(mp3|m4a|aac|opus|mp4a|weba|ogg|oga|wav|flac|m4b|amr)$/i,'')||f.name}
function clock(t){
  const v=Math.max(0,Math.floor(Number(t)||0)),pad=n=>String(n).padStart(2,'0');
  return (v>=3600?Math.floor(v/3600)+':'+pad(Math.floor(v/60)%60):Math.floor(v/60))+':'+pad(v%60);
}
const player=(()=>{
  let now=null, pendingPick=null, sleepUntil=0, timer;
  const deck=$('deck'),slider=$('seek'),speed=$('speed');
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('driveo.session'):null;
  if(channel)channel.onmessage=e=>{if(e.data===state.me?.user?.id){stop(false);location.replace('/')}};
  const storage={
    read(key){try{return JSON.parse(localStorage.getItem(key))}catch{return null}},
    write(key,v){try{localStorage.setItem(key,JSON.stringify(v));return true}catch{return false}}
  };
  function key(f){return 'driveo:listen:'+currentOwner()+':'+f.id}
  const speedKey=()=> 'driveo:speed:'+currentOwner();
  const percent=f=>f.finished?100:Math.min(99,Math.floor(100*(f.position||0)/(f.duration||1)));
  const ready=()=>now?.audio&&now.loaded&&isFinite(now.audio.duration)&&now.audio.duration>0;
  function library(){
    for(const f of state.files){
      if(!isRecording(f))continue;
      if(!state.me.audioSync){
        const v=storage.read(key(f));
        if(v&&v.modified===f.modified)Object.assign(f,v);
      }
    }
    if(now&&!now.f.device){
      const f=state.files.find(f=>f.id===now.f.id);
      if(!f||f.modified!==now.f.modified){stop();return}
      if((now.f.listened||0)>(f.listened||0)){
        for(const k of ['position','duration','finished','listened'])f[k]=now.f[k];
      }
      now.f=f;
    }
  }
  function updateCard(btn,f){
    const active=now?.f.id===f.id&&ready()&&!now.audio.paused;
    btn.replaceChildren(icon(active?'pause':'play'),document.createTextNode(active?'إيقاف مؤقت':f.finished?'تشغيل تاني':f.position>=1?'كمّل من '+clock(f.position):'تشغيل'));
    if(f.duration)btn.append(el('small','',f.finished?'مكتمل':percent(f)+'%'));
    btn.style.setProperty('--pct',percent(f)+'%');
  }
  const cards=new Map();
  function decorate(card,f){
    card.classList.add('recording');
    const body=el('div','record-action'),btn=el('button','play-card');
    updateCard(btn,f);btn.onclick=()=>open(f);
    const detail=el('button','audio-details');detail.title='تفاصيل وتنزيل';detail.setAttribute('aria-label','تفاصيل وتنزيل');detail.append(icon('ellipsis'));
    detail.onclick=()=>openFile(f.id);
    const title=card.querySelector('.file-name');
    title.textContent=recordingTitle(f);
    if(title.textContent!==f.name)card.querySelector('.file-type').lastChild.textContent=f.name.split('.').pop().toUpperCase();
    title.onclick=()=>open(f);title.dir='auto';title.title=f.name;
    body.append(btn,detail);card.append(body);cards.set(f.id,btn);
  }
  function overview(){
    for(const [id,b] of cards)if(!b.isConnected)cards.delete(id);
    const last=state.files.filter(f=>isRecording(f)&&!f.finished&&f.position>=1&&f.duration).sort((a,b)=>b.listened-a.listened)[0];
    const box=$('resume');
    box.hidden=!last||!!now||!['all','audio'].includes(state.filter)||!!$('search').value||!['all','audio'].includes($('type').value);
    if(!box.hidden){
      $('resume-name').textContent=recordingTitle(last);
      $('resume-time').textContent=clock(last.position)+' / '+clock(last.duration)+'   ·   '+percent(last)+'%';
      $('resume-play').onclick=()=>open(last);
    }
    const noFiles=!state.files.length;
    $('empty').querySelector('h3').textContent=noFiles?'ابدأ بإضافة أول رابط':state.filter==='audio'?'مفيش تسجيلات مطابقة':'مفيش ملفات مطابقة';
    $('empty').querySelector('p').textContent=noFiles?'استورد ملفاتك من Drive أو شغّل تسجيل من جهازك.':'جرّب تغيير البحث أو الفلتر.';
    $('type').querySelector('option[value="all"]').textContent=state.filter==='audio'?'صوت فقط':'كل الأنواع';
    $('type').disabled=state.filter==='audio';
  }
  function refreshCards(){
    for(const f of state.files){const btn=cards.get(f.id);if(btn)updateCard(btn,f)}
    overview();
  }
  function message(s){$('audio-state').textContent=s}
  function paint(){
    const a=now?.audio,isReady=ready(),playing=isReady&&!a.paused;
    $('toggle-play').replaceChildren(icon(playing?'pause':'play'));
    $('toggle-play').setAttribute('aria-label',playing?'إيقاف مؤقت':'تشغيل');
    deck.classList.toggle('playing',!!playing);
    for(const id of ['back15','ahead15','seek','loop','audio-reset','time-note'])$(id).disabled=!isReady;
    if(!now)return;
    $('time-note').hidden=now.f.device||!state.me.audioSync;
    $('audio-info').hidden=!!now.f.device;
    $('previous').disabled=!neighbor(-1);$('next').disabled=!neighbor(1);
    refreshCards();
  }
  function timeline(){
    const a=now?.audio,d=ready()?a.duration:now?.f.duration||0;
    const p=ready()?a.currentTime:now?.at||0;
    slider.max=d||1;slider.value=p;slider.style.setProperty('--pct',(d?p*100/d:0)+'%');
    $('elapsed').textContent=clock(p);$('length').textContent=clock(d);
    slider.setAttribute('aria-valuetext',clock(p)+' من '+clock(d));
  }
  function markers(){
    const holder=$('markers');holder.replaceChildren();
    if(!ready()||now.f.device)return;
    for(const n of state.notes){
      const linked=n.audio_id===now.f.id;
      const time=linked?n.audio_time:n.file_id===now.f.id?n.seconds:null;
      if(time==null||time>now.audio.duration)continue;
      const b=el('button','marker');b.style.left=(100*time/now.audio.duration)+'%';b.title=clock(time)+' · '+n.title;b.setAttribute('aria-label',b.title);
      b.onclick=()=>{seek(time);if(linked&&n.metadata)openFile(n.file_id,JSON.parse(n.metadata).page,n.id);toast(b.title)};holder.append(b);
    }
  }
  function persist(force=false){
    if(!ready()||!now.touched)return;
    const s=now,a=s.audio,f=s.f,d=a.duration,position=Math.min(d,Math.max(0,a.currentTime)),finished=a.ended;
    if(!Number.isFinite(position))return;
    const sig=position.toFixed(2)+':'+finished;
    if(sig===s.last)return s.writing;
    const timestamp=Date.now();
    if(!force&&timestamp-s.lastSave<30000)return;
    s.lastSave=timestamp;s.last=sig;
    const v={position,duration:d,finished,modified:f.modified,listened:timestamp};
    Object.assign(f,v);
    const btn=cards.get(f.id);if(btn)updateCard(btn,f);
    if(f.device||!state.me.audioSync){
      if(!storage.write(key(f),v))message('تعذّر حفظ الموضع محليًا');
      else if(a.paused)message('الموضع محفوظ في هذا المتصفح');
      return;
    }
    const send=async()=>{
      try{
        const r=await fetch('/api/files/'+f.id+'/progress',{method:'POST',keepalive:true,
          headers:{'Content-Type':'application/json','X-DriveO-User':s.owner},body:JSON.stringify(v)});
        if(!r.ok)throw Error();
        if(s===now&&s.last===sig&&a.paused)message(finished?'اكتمل الاستماع':'حُفظ موضعك عند '+clock(position));
      }catch{
        if(s.last===sig){s.last=null;if(s===now)message('تعذّر حفظ الموضع في الحساب. تحقق من الاتصال.')}
      }
    };
    // Keep later seeks from being overwritten by an earlier save.
    s.writing=s.writing?s.writing.then(send):send();
    return s.writing;
  }
  function release(s){
    if(!s?.audio)return;
    clearTimeout(s.timeout);clearTimeout(s.seekTimer);const a=s.audio;s.audio=null;s.loaded=false;
    a.pause();a.removeAttribute('src');a.load();
    if(s.blob){URL.revokeObjectURL(s.blob);s.blob=null}
  }
  function stop(save=true){
    const saved=save?persist(true):null,old=now;now=null;
    release(old);deck.hidden=true;document.body.classList.remove('with-deck');
    $('extra-controls').hidden=true;$('more-audio').setAttribute('aria-expanded','false');
    clearInterval(timer);sleepUntil=0;$('sleep').value='0';$('timer-left').textContent='';
    $('markers').replaceChildren();refreshCards();return saved;
  }
  function neighbor(delta){
    if(!now||now.f.device)return null;
    const i=now.queue.indexOf(now.f.id);
    return i<0?null:now.lookup.get(now.queue[i+delta]);
  }
  function seek(time){
    if(!ready())return;
    now.touched=true;
    now.audio.currentTime=Math.min(now.audio.duration,Math.max(0,time));timeline();
  }
  function play(){
    if(!now?.audio)return;
    const a=now.audio;
    a.play().catch(e=>{
      if(now?.audio!==a||e.name==='AbortError')return;
      if(e.name==='NotAllowedError')message('اضغط تشغيل لبدء الاستماع');
      else if(a.error)help('التسجيل مش متاح بالطريقة دي.');
    });
  }
  function toggle(){
    if(!now)return;
    if(!now.audio){$('audio-help').hidden=false;return}
    if(now.audio.paused){if(now.audio.ended)seek(0);play()}else now.audio.pause();
  }
  function help(reason){
    if(!now)return;
    const f=now.f;
    if(ready()){now.at=now.audio.currentTime;persist(true)}
    release(now);
    message('اختار طريقة التشغيل');
    const canRelay=!f.device&&f.access_mode==='public'&&f.can_download&&state.me.audioSync&&state.me.publicReady&&!now.relayTried;
    $('stream-public').hidden=!canRelay;
    $('drive-audio').hidden=!!f.device;$('drive-audio').href=f.device?'#':driveUrl(f);
    $('audio-explain').textContent=reason+(canRelay?' البث الاختياري بيمر عبر الموقع من غير تخزين الصوت.':'')+
      (f.device?' جرّب ملفًا بصيغة يدعمها المتصفح.':' تقدر تختار نسخة التسجيل من جهازك من غير رفعها.');
    $('audio-help').hidden=false;paint();
  }
  function loadMedia(source,label){
    const s=now;release(s);
    const a=s.audio=new Audio();
    const live=fn=>()=>{if(now===s&&s.audio===a)fn()};
    s.source=label;
    if(source instanceof Blob){s.blob=URL.createObjectURL(source);source=s.blob}
    $('audio-help').hidden=true;message('جاري تحميل التسجيل…');
    a.preload='auto';a.volume=Number($('volume').value);
    a.defaultPlaybackRate=Number(speed.value);a.playbackRate=Number(speed.value);
    const metadata=live(()=>{
      if(s.loaded||!Number.isFinite(a.duration)||a.duration<=0)return;
      clearTimeout(s.timeout);s.loaded=true;if(session)$('pair-line').hidden=!!s.f.device;
      if(s.at>0&&s.at<a.duration)a.currentTime=s.at;
      a.playbackRate=Number(speed.value);timeline();paint();markers();
      message(a.paused?'اضغط تشغيل للمتابعة':label);
    });
    a.onloadedmetadata=metadata;a.ondurationchange=metadata;
    a.onplaying=live(()=>{metadata();s.touched=true;message(label);paint()});
    a.onwaiting=live(()=>message('جاري التحميل…'));
    a.onpause=live(()=>{if(ready()){message('متوقف عند '+clock(a.currentTime));persist(true)}paint()});
    a.ontimeupdate=live(()=>{
      if(!ready())return;
      if(s.end!=null&&a.currentTime>=s.end&&!a.paused)seek(s.start);
      timeline();if(!a.paused)persist();
    });
    a.onseeked=live(()=>{if(a.paused&&s.touched){clearTimeout(s.seekTimer);s.seekTimer=setTimeout(live(()=>persist(true)),350)}});
    a.onended=live(()=>{if(s.end!=null){seek(s.start);play();return}persist(true);message('اكتمل الاستماع');paint()});
    a.onerror=live(()=>help(label==='Google Drive'?'جوجل ما سمحتش بالتشغيل المباشر أو الصيغة غير مدعومة.':'تعذّر تشغيل التسجيل.'));
    s.timeout=setTimeout(live(()=>{if(!s.loaded)help('تحميل التسجيل استغرق وقت طويل.')}),20000);
    a.src=source;play();paint();
  }
  function resetLoop(){
    if(now)now.start=now.end=null;
    $('loop').querySelector('span').textContent='تحديد بداية المقطع';$('loop').classList.remove('on');
  }
  async function open(f,at=null,forceLocal=false,blob=null,keepQueue=false){
    if(!forceLocal&&!blob&&now?.f.id===f.id&&!now.audio&&at!=null){
      now.at=at;timeline();return;
    }
    if(!forceLocal&&!blob&&now?.f.id===f.id&&now.audio){
      if(at!=null){resetLoop();if(ready())seek(at);else now.at=at;play()}else toggle();
      return;
    }
    const previous=now;
    persist(true);release(previous);
    const all=f.device?[]:keepQueue&&previous?previous.queue:visible().filter(isRecording).map(x=>x.id);
    if(!f.device&&!all.includes(f.id))all.unshift(f.id);
    const s=now={owner:currentOwner(),f,at:at??(f.finished?0:f.position||0),loaded:false,touched:false,
      lastSave:Date.now(),queue:all,lookup:new Map(state.files.map(x=>[x.id,x]))};
    $('track').textContent=recordingTitle(f);$('track').title=f.name;
    speed.value=String(storage.read(speedKey())||1);if(speed.selectedIndex<0)speed.value='1';
    deck.hidden=false;document.body.classList.add('with-deck');
    $('audio-help').hidden=true;
    resetLoop();paint();markers();timeline();
    if(blob){loadMedia(blob,'من جهازك · بدون رفع');return}
    if(forceLocal||state.localIds.has(f.id)){
      message('فتح النسخة المحفوظة…');
      try{
        const {bytes,h}=await unlockBrowserFile(f);
        if(now===s)loadMedia(new Blob([bytes],{type:h.mime?.startsWith('audio/')?h.mime:f.mime}),'نسخة المتصفح');
      }catch(e){if(now===s)help(e.message)}
      return;
    }
    if(f.direct_url){loadMedia(f.direct_url,'Google Drive');return}
    help('رابط التشغيل المباشر غير متاح.');
  }
  function pick(f=null){
    pendingPick={owner:currentOwner(),f,at:f&&now?.f.id===f.id?(ready()?now.audio.currentTime:now.at):null};
    $('pick-audio').click();
  }
  $('pick-audio').onchange=async e=>{
    const file=e.target.files?.[0],task=pendingPick;e.target.value='';pendingPick=null;
    if(!file||!task||task.owner!==currentOwner())return;
    if(!isRecording({name:file.name,mime:file.type})){toast('اختار ملف صوتي.');return}
    if(task.f&&!task.f.device){open(task.f,task.at,false,file);return}
    const data=new TextEncoder().encode(JSON.stringify([task.owner,file.name,file.size,file.lastModified]));
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
    if(currentOwner()!==task.owner)return;
    const f={id:'device-'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join(''),device:true,name:file.name,mime:file.type};
    const saved=storage.read(key(f));if(saved)Object.assign(f,{finished:saved.finished,position:saved.position,duration:saved.duration});
    open(f,null,false,file);
  };
  $('stream-public').onclick=()=>{if(now&&!now.f.device){now.relayTried=true;loadMedia('/api/files/'+now.f.id+'/audio','بث عبر الموقع · بدون تخزين')}};
  $('device-open').onclick=()=>pick();
  $('attach-recording').onclick=$('audio-select').onclick=()=>pick(now?.f);
  $('audio-info').onclick=()=>{if(now&&!now.f.device)openFile(now.f.id)};
  $('toggle-play').onclick=toggle;
  $('ahead15').onclick=()=>{if(ready())seek(now.audio.currentTime+15)};
  $('back15').onclick=()=>{if(ready())seek(now.audio.currentTime-15)};
  $('audio-reset').onclick=()=>{resetLoop();seek(0)};
  $('close-deck').onclick=()=>stop();
  $('previous').onclick=()=>{const f=neighbor(-1);if(f)open(f,null,false,null,true)};
  $('next').onclick=()=>{const f=neighbor(1);if(f)open(f,null,false,null,true)};
  slider.oninput=()=>{const t=Number(slider.value);if(now?.end!=null&&(t<now.start||t>now.end))resetLoop();seek(t)};
  $('volume').oninput=()=>{if(now?.audio)now.audio.volume=Number($('volume').value)};
  speed.onchange=()=>{if(now?.audio)now.audio.playbackRate=Number(speed.value);storage.write(speedKey(),Number(speed.value))};
  $('time-note').onclick=()=>{if(!ready()||now.f.device)return;
    if(!$('notes-panel').hidden&&!$('note-editor').hidden){
      const saved=state.notes.find(n=>n.id===state.currentNote);
      if(($('note-title').value!==(saved?.title||'')||$('note-body').value!==(saved?.body||''))&&!confirm('فتح ملاحظة جديدة وتجاهل التعديلات غير المحفوظة؟'))return;
    }
    $('extra-controls').hidden=true;$('more-audio').setAttribute('aria-expanded','false');
    const time=now.audio.currentTime;openNotes(now.f.id);editNote(null,Math.floor(time));$('note-body').focus();
  };
  $('more-audio').onclick=()=>{const extra=$('extra-controls');extra.hidden=!extra.hidden;$('more-audio').setAttribute('aria-expanded',String(!extra.hidden))};
  $('loop').onclick=()=>{
    if(!ready())return;
    const t=now.audio.currentTime,txt=$('loop').querySelector('span');
    if(now.start==null){now.start=t;txt.textContent='حدّد النهاية بعد '+clock(t)}
    else if(now.end==null){
      if(t-now.start<0.5){toast('اختار نهاية بعد البداية بنصف ثانية على الأقل.');return}
      now.end=t;txt.textContent='إلغاء التكرار '+clock(now.start)+' – '+clock(t);$('loop').classList.add('on');
      seek(now.start);play();
    }else resetLoop();
  };
  $('sleep').onchange=()=>{
    clearInterval(timer);$('timer-left').textContent='';
    const minutes=Number($('sleep').value);if(!minutes)return;
    sleepUntil=Date.now()+minutes*60000;
    timer=setInterval(()=>{
      const remain=sleepUntil-Date.now();
      $('timer-left').textContent=clock(remain/1000);
      if(remain<=0){now?.audio?.pause();$('sleep').value='0';$('timer-left').textContent='';clearInterval(timer);toast('انتهى مؤقت الاستماع.')}
    },1000);
  };
  document.addEventListener('keydown',e=>{
    if($('file-dialog').open||!ready()||e.altKey||e.ctrlKey||e.metaKey||e.target.closest('input,textarea,button,select,a,[contenteditable],dialog'))return;
    if(e.code==='Space'){e.preventDefault();toggle()}
    if(['ArrowRight','ArrowLeft'].includes(e.key)){e.preventDefault();seek(now.audio.currentTime+(e.key==='ArrowRight'?15:-15))}
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)persist(true)});
  addEventListener('pagehide',()=>persist(true));
  return {stamp:()=>ready()&&!now.f.device?{audioId:now.f.id,audioTime:now.audio.currentTime}:{},open,decorate,markers,overview,library,id:()=>now?.f.id,close:stop,notifyLogout:()=>channel?.postMessage(currentOwner())};
})();
start().catch(e=>{$('auth-error').textContent=e.message;showAuth()});
