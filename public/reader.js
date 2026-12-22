'use strict';
let session = null;
const dialog = $('file-dialog'),
  preview = $('preview');
const mobileReader = () => innerWidth < 850;
const limitSize = 'الحد 100 ميجابايت للنسخة الواحدة. استخدم تنزيل لجهازي.';
function tip(text) {
  $('reader-tip').textContent = text;
}
function statusText(text) {
  $('dialog-status').textContent = text;
}
function sameFolder(f) {
  return state.files
    .filter((x) => !hiddenFile(x) && x.source_id === f.source_id && x.path === f.path)
    .sort(byName);
}
function side(tab) {
  PDFStudy.leaveFocus();
  $('workspace').classList.remove('collapsed');
  for (const id of ['notes', 'folder', 'save', 'pages']) {
    $('tab-' + id).classList.toggle('selected', id === tab);
    $('pane-' + id).hidden = id !== tab;
  }
  if (tab === 'pages') PDFStudy.syncThumbs(session, true);
  if (tab !== 'pages') $('reader-side').scrollTop = 0;
  $('pair-line').hidden = !player.stamp().audioId;
}
for (const id of ['notes', 'folder', 'save', 'pages']) $('tab-' + id).onclick = () => side(id);
$('file-note').onclick = () => {
  side('notes');
  $('memo-text').focus();
};
$('toggle-side').onclick = () => {
  const hide = $('workspace').classList.toggle('collapsed');
  if (!hide && !$('pane-pages').hidden) PDFStudy.syncThumbs(session, true);
};
$('dialog-close').onclick = () => dialog.close();
function dispose() {
  const s = session;
  PDFStudy.destroy(s);
  session = null;
  CSS.highlights?.delete('do-match');
  if (!s) return;
  s.controller.abort();
  s.render?.cancel();
  s.task?.destroy().catch(() => {});
  clearLocalUrl();
  preview.replaceChildren();
  $('get-copy').hidden = true;
  $('get-copy').removeAttribute('href');
}
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  dispose();
  state.currentFile = null;
  document.body.classList.remove('reading');
  $('sidebar').inert = document.querySelector('main').inert = false;
  render();
});
function showPeers() {
  if (!session) return;
  const q = $('peer-search').value.trim().toLowerCase(),
    box = $('peers'),
    s = session;
  box.replaceChildren();
  const files = s.peers
    .filter((f) => f.name.toLowerCase().includes(q))
    .sort((a, b) => Number(isRecording(b)) - Number(isRecording(a)));
  for (const f of files) {
    const b = el('button', 'peer' + (s.f.id === f.id ? ' current' : ''));
    const name = el('span', '', f.name);
    name.dir = 'auto';
    b.title = f.name;
    b.append(icon(fileIcons[kind(f)]), name);
    if (isRecording(f)) b.append(icon('circle-play'));
    b.onclick = () => {
      if (isRecording(f)) {
        player.open(f);
        if (mobileReader()) $('workspace').classList.add('collapsed');
      } else if (f.id !== s.f.id) openFile(f.id);
    };
    box.append(b);
  }
  if (!files.length) box.append(el('p', '', 'مفيش ملفات مطابقة.'));
}
$('peer-search').oninput = showPeers;
function changeFile(n) {
  const next = session?.siblings[session.index + n];
  if (next) openFile(next.id);
}
$('next-file').onclick = () => changeFile(1);
$('prev-file').onclick = () => changeFile(-1);
function fallback(s, message) {
  if (session !== s) return;
  preview.replaceChildren();
  $('reader-bar').hidden = true;
  if (['pdf', 'image', 'video', 'doc'].includes(kind(s.f))) {
    const frame = el('iframe');
    frame.src =
      'https://drive.google.com/file/d/' +
      encodeURIComponent(s.f.drive_id) +
      '/preview' +
      (s.f.rkey ? '?resourcekey=' + encodeURIComponent(s.f.rkey) : '');
    frame.title = 'معاينة من Drive';
    frame.referrerPolicy = 'no-referrer';
    frame.sandbox = 'allow-scripts allow-same-origin allow-presentation';
    frame.allowFullscreen = true;
    preview.append(frame);
  } else preview.append(el('p', '', 'افتح الملف في Drive أو نزّله على جهازك.'));
  tip(message || 'معاينة Drive · من «الحفظ» تقدر تختار نسخة من جهازك للقراءة والتظليل.');
}
async function fetchBrowserFile(f, signal) {
  if (f.size > LOCAL_MAX) throw Error(limitSize);
  if (f.access_mode !== 'public' || !f.can_download)
    throw Error('التنزيل المباشر غير متاح. اختار نسخة من جهازك.');
  const r = await fetch('/api/files/' + f.id + '/content', {
    signal,
    cache: 'no-store',
    headers: { 'X-DriveO-Read': '1', 'X-DriveO-User': currentOwner() },
  });
  if (!r.ok) throw Error((await r.json().catch(() => null))?.error || 'تعذّر تحميل الملف من جوجل.');
  const type = (r.headers.get('content-type') || '').split(';')[0];
  if (!r.body || !type || /html|svg|javascript/i.test(type)) throw Error('تعذّر قراءة هذا النوع.');
  const reader = r.body.getReader(),
    chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > LOCAL_MAX) {
        await reader.cancel();
        throw Error(limitSize);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!total || Number(r.headers.get('content-length') || total) !== total)
    throw Error('التنزيل لم يكتمل. حاول تاني.');
  return new Blob(chunks, {
    type:
      type === 'application/octet-stream' && /^(audio|video)\/[a-z0-9-]+$/i.test(f.mime) ? f.mime : type,
  });
}
function fileBytes(s) {
  if (s.blob) return Promise.resolve(s.blob);
  if (!s.pending)
    s.pending = fetchBrowserFile(s.f, s.controller.signal)
      .then((b) => (s.blob = b))
      .finally(() => (s.pending = null));
  return s.pending;
}
async function openFile(id, page, jump, provided = null, origin = 'Drive') {
  const f = state.files.find((x) => x.id === id);
  if (!f) return;
  dispose();
  closeNotes();
  state.currentFile = id;
  resetFind();
  const peers = sameFolder(f),
    siblings = peers.filter((x) => !isRecording(x));
  const s = (session = {
    f,
    offset: page ? 0 : pageInfo(f)?.offset || 0,
    peers,
    siblings,
    index: siblings.indexOf(f),
    page: page || pageInfo(f)?.page || 1,
    jump,
    zoom: 1,
    fit: kind(f) === 'image',
    turn: 0,
    rev: 0,
    controller: new AbortController(),
    blob: provided,
    origin,
  });
  $('dialog-title').textContent = f.name;
  $('dialog-info').textContent = [f.path || srcOf(f)?.name, size(f.size)].join(' · ');
  $('open-drive').href = driveUrl(f);
  $('download').href = f.direct_url || '#';
  $('download').hidden = !f.direct_url;
  $('file-tag').value = f.tag || '';
  $('study-status').value = f.study_status || 'new';
  $('peer-search').value = '';
  $('memo-text').value = '';
  $('memo-add').textContent = 'حفظ ملاحظة للملف';
  $('prev-file').disabled = s.index <= 0;
  $('next-file').disabled = s.index === siblings.length - 1 || !siblings.length;
  $('reader-bar').hidden = true;
  $('mark-area').classList.remove('selected');
  $('sidebar').inert = document.querySelector('main').inert = true;
  document.body.classList.add('reading');
  if (!dialog.open) dialog.show();
  tip('');
  statusText('');
  showPeers();
  updateLocalButtons();
  refreshAnnotations();
  side(jump ? 'notes' : isRecording(f) || (state.localIds.has(id) && !provided) ? 'save' : 'folder');
  $('workspace').classList.toggle('collapsed', mobileReader());
  if (isRecording(f)) {
    const play = el('button', 'primary', 'تشغيل التسجيل');
    play.prepend(icon('play'));
    play.onclick = () => {
      dialog.close();
      player.open(f, null, false, provided);
    };
    preview.append(play);
    return;
  }
  if (!provided && state.localIds.has(id)) {
    if (state.localPass) {
      await openLocal(s);
      if (session !== s) return;
    }
    const launch = el('div', 'local-prompt'),
      unlock = el('button', 'primary', 'فتح نسختي المشفّرة'),
      remote = el('button', 'ghost', 'عرض من Drive');
    unlock.onclick = () => openLocal(s);
    remote.onclick = () => readDrive(s);
    launch.append(unlock, remote);
    preview.append(launch);
    tip('النسخة محفوظة في هذا المتصفح.');
    return;
  }
  if (provided) {
    try {
      await loadBlob(s, provided);
    } catch {
      if (session === s) {
        preview.replaceChildren(el('p', '', 'تعذّر عرض النسخة.'));
        tip('تأكّد إن الملف سليم ومتوافق مع النوع الأصلي.');
        $('reader-bar').hidden = true;
      }
    }
  } else await readDrive(s);
}
async function readDrive(s) {
  if (!['pdf', 'image'].includes(kind(s.f))) return fallback(s, 'معاينة Drive');
  preview.replaceChildren(el('p', '', 'جاري تجهيز الملف…'));
  try {
    const blob = await fileBytes(s);
    if (session === s) await loadBlob(s, blob);
  } catch (e) {
    fallback(
      s,
      (e.message === limitSize ? limitSize : 'معاينة Drive · القارئ المباشر غير متاح.') +
        ' اختار نسخة من جهازك من تبويب الحفظ للتظليل.',
    );
  }
}
const packs = new Map();
class PackedResources {
  async fetch({ kind, filename }) {
    if (kind === 'wasmUrl' && /^(openjpeg|jbig2|qcms_bg)\.wasm$/.test(filename))
      return new Uint8Array(await (await fetch('/reader/' + filename)).arrayBuffer());
    const url = kind === 'cMapUrl' ? '/reader/cmaps.json' : '/reader/fonts.json';
    if (!packs.has(url))
      packs.set(
        url,
        fetch(url).then((r) => r.json()),
      );
    return Uint8Array.from(atob((await packs.get(url))[filename]), (c) => c.charCodeAt(0));
  }
}
async function loadBlob(s, blob) {
  if (session !== s) return;
  const type = kind(s.f);
  clearLocalUrl();
  state.localUrl = URL.createObjectURL(
    blob.slice(
      0,
      blob.size,
      /^(?:application\/pdf|image\/(?:jpeg|png|bmp|webp|gif|avif)|video\/(?:mp4|webm|ogg))$/i.test(
        blob.type,
      )
        ? blob.type
        : 'application/octet-stream',
    ),
  );
  $('get-copy').href = state.localUrl;
  $('get-copy').download = s.f.name;
  $('get-copy').hidden = false;
  if (type === 'pdf') {
    const lib = await import('/reader/pdf.js');
    lib.GlobalWorkerOptions.workerSrc = '/reader/pdf.worker.js';
    const data = new Uint8Array(await blob.arrayBuffer());
    if (session !== s) return;
    s.lib = lib;
    s.task = lib.getDocument({
      data,
      isEvalSupported: false,
      useWorkerFetch: false,
      BinaryDataFactory: PackedResources,
      maxImageSize: 48000000,
      enableXfa: false,
    });
    s.doc = await s.task.promise;
    s.total = s.doc.numPages;
  } else if (type === 'image') {
    if (
      !/^image\/(jpeg|png|gif|webp|avif|bmp)$/i.test(blob.type) &&
      blob.type !== 'application/octet-stream' &&
      blob.type
    )
      throw Error('نوع صورة غير مدعوم');
    s.img = new Image();
    s.img.alt = s.f.name;
    s.img.src = state.localUrl;
    await s.img.decode();
    s.total = 1;
  } else {
    preview.replaceChildren();
    if (type === 'video') {
      const video = el('video');
      video.src = state.localUrl;
      video.controls = true;
      preview.append(video);
    } else preview.append(el('p', '', 'نزّل النسخة لفتحها على جهازك.'));
    tip(s.origin);
    return;
  }
  if (session !== s) return;
  $('reader-bar').hidden = false;
  $('page-strip').hidden = !s.doc;
  $('pen-tools').hidden = !s.doc;
  $('pager').hidden = !s.doc;
  $('mark-text').hidden = !s.doc;
  $('turn').hidden = !!s.doc;
  $('find').hidden = !s.doc;
  $('page-index').max = s.total;
  $('page-total').textContent = '/ ' + s.total;
  if (s.doc) return PDFStudy.mount(s);
  await draw(s, s.page);
}
function sizePage(s, w, h) {
  const fitW = Math.max(180, preview.clientWidth - 36) / w,
    fitH = Math.max(120, preview.clientHeight - 30) / h;
  const scale = (s.fit ? Math.min(fitW, fitH) : fitW) * s.zoom;
  $('fit').textContent = Math.round(scale * 100) + '%';
  return scale;
}
async function draw(s, page = s.page) {
  if (!s?.total || session !== s) return;
  const rev = ++s.rev;
  s.render?.cancel();
  s.selection = null;
  s.page = Math.min(Math.max(1, Math.floor(Number(page) || 1)), s.total);
  $('page-index').value = s.page;
  $('prev-page').disabled = s.page === 1;
  $('next-page').disabled = s.page === s.total;
  $('memo-add').textContent = s.doc ? 'حفظ على صفحة ' + s.page : 'حفظ على الصورة';
  const paper = el('div', 'sheet'),
    marks = el('div', 'marks');
  let w, h;
  {
    const img = s.img,
      iw = img.naturalWidth,
      ih = img.naturalHeight,
      odd = s.turn % 2;
    const scale = sizePage(s, odd ? ih : iw, odd ? iw : ih);
    w = (odd ? ih : iw) * scale;
    h = (odd ? iw : ih) * scale;
    img.style.width = iw * scale + 'px';
    img.style.height = ih * scale + 'px';
    img.style.transform = 'translate(-50%,-50%) rotate(' + s.turn * 90 + 'deg)';
    paper.append(img);
  }
  if (session !== s || rev !== s.rev) return;
  paper.style.width = w + 'px';
  paper.style.height = h + 'px';
  paper.append(marks);
  paper.classList.toggle('drawing', !!s.area);
  s.drawn = rev;
  s.paper = paper;
  s.marks = marks;
  setDrawing(s, paper);
  preview.replaceChildren(paper);
  preview.scrollTop = 0;
  preview.scrollLeft = 0;
  rememberPage(s.f, s.page, s.total);
  refreshAnnotations();
  guide(s);
}
function guide(s) {
  tip(
    s.area
      ? 'اسحب فوق الجزء اللي عايز تظلّله.'
      : s.origin +
          '  ·  ' +
          (s.doc
            ? 'حدّد النص واضغط «تظليل»، أو اسحب باستخدام «تحديد منطقة» على الصفحات المصوّرة.'
            : 'استخدم «تحديد منطقة» للتعليم على الصورة.'),
  );
}
function redraw(page) {
  const s = session;
  if (!s?.total) return;
  if (s.doc) return page == null ? PDFStudy.resize(s, true) : PDFStudy.go(s, page);
  draw(s, page).catch(() => {
    if (session === s) tip('تعذّر عرض الصفحة. جرّب صفحة تانية أو افتح الأصل في Drive.');
  });
}
$('page-index').onchange = (e) => redraw(e.target.value);
$('page-index').onkeydown = (e) => {
  if (e.key === 'Enter') e.target.blur();
};
$('prev-page').onclick = () => redraw(session.page - 1);
$('next-page').onclick = () => redraw(session.page + 1);
$('zoom-less').onclick = () => {
  session.zoom = Math.max(0.3, session.zoom / 1.25);
  redraw();
};
$('zoom-more').onclick = () => {
  session.zoom = Math.min(5, session.zoom * 1.25);
  redraw();
};
$('fit').onclick = () => {
  session.fit = false;
  session.zoom = 1;
  redraw();
};
$('fit-page').onclick = () => {
  session.fit = true;
  session.zoom = 1;
  redraw();
};
$('turn').onclick = () => {
  session.turn = (session.turn + 1) % 4;
  redraw();
};
let resizeTimer;
new ResizeObserver(() => {
  const s = session;
  if (!s?.paper) return;
  if (s.doc) return PDFStudy.resize(s);
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (session === s) {
      const y = preview.scrollTop / Math.max(1, preview.scrollHeight);
      draw(s)
        .then(() => {
          if (session === s) preview.scrollTop = preview.scrollHeight * y;
        })
        .catch(() => {});
    }
  }, 130);
}).observe(preview);
document.addEventListener('keydown', (e) => {
  if (!dialog.open || !$('notes-panel').hidden || $('local-password-dialog').open || e.defaultPrevented)
    return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (PDFStudy.escape()) return;
    if (!$('find-form').hidden) {
      resetFind();
      return;
    }
    if (mobileReader() && !$('workspace').classList.contains('collapsed'))
      $('workspace').classList.add('collapsed');
    else dialog.close();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && session?.doc) {
    e.preventDefault();
    $('find').click();
    return;
  }
  if (e.target.closest('input,textarea,select,video') || e.ctrlKey || e.metaKey || e.altKey) return;
  const n = { ArrowLeft: 1, ArrowRight: -1, PageDown: 1, PageUp: -1 }[e.key];
  if (!n) return;
  e.preventDefault();
  if (session?.doc) redraw(session.page + n);
  else changeFile(n);
});
function boxAt(rect, area) {
  const x = Math.max(0, (rect.left - area.left) / area.width),
    y = Math.max(0, (rect.top - area.top) / area.height);
  return [
    x,
    y,
    Math.min(1, (rect.right - area.left) / area.width) - x,
    Math.min(1, (rect.bottom - area.top) / area.height) - y,
  ].map((v) => Math.round(v * 100000) / 100000);
}
function rotateBox(box, turn) {
  let [x, y, w, h] = box;
  for (let i = 0; i < turn; i++) [x, y, w, h] = [Math.max(0, 1 - y - h), x, h, w];
  return [x, y, w, h];
}
function showBox(holder, box, color) {
  const node = el('i', 'ink-' + color);
  ['left', 'top', 'width', 'height'].forEach((prop, i) => (node.style[prop] = box[i] * 100 + '%'));
  holder.append(node);
  return node;
}
function selectText() {
  const s = session,
    sel = getSelection();
  if (s?.doc && !sel.isCollapsed && sel.anchorNode?.parentElement?.closest('.sheet'))
    PDFStudy.activateSelection(s, sel);
  if (s?.paper && sel.isCollapsed && document.activeElement === preview) s.selection = null;
  if (
    !s?.doc ||
    !s.paper ||
    s.area ||
    sel.isCollapsed ||
    !sel.rangeCount ||
    !s.paper.contains(sel.anchorNode) ||
    !s.paper.contains(sel.focusNode)
  )
    return;
  const bounds = s.paper.getBoundingClientRect();
  const boxes = Array.from(sel.getRangeAt(0).getClientRects(), (r) => boxAt(r, bounds)).filter(
    (b) => b[2] > 0 && b[3] > 0,
  );
  s.selection = { text: sel.toString().trim(), boxes, page: s.page };
}
document.addEventListener('selectionchange', selectText);
$('mark-text').onpointerdown = (e) => {
  selectText();
  e.preventDefault();
};
$('mark-text').onclick = async () => {
  const s = session,
    sel = s?.selection;
  if (!sel?.boxes.length || !sel.text) return tip('حدّد الكلام الأول. لو الصفحة صورة استخدم «تحديد منطقة».');
  if (sel.boxes.length > 120) return tip('اختار جزء أقصر من النص.');
  if (await annotate(s, sel.boxes, sel.text.slice(0, 8000), {}, sel.page)) {
    s.selection = null;
    getSelection().removeAllRanges();
  }
};
$('mark-area').onclick = () => {
  const s = session;
  if (s.doc) return PDFStudy.mode(s, s.tool === 'area' ? null : 'area');
  s.area = !s.area;
  s.selection = null;
  getSelection().removeAllRanges();
  s.paper?.classList.toggle('drawing', s.area);
  $('mark-area').classList.toggle('selected', s.area);
  guide(s);
};
function setDrawing(s, paper) {
  let point, ghost;
  function getBox(e) {
    const a = paper.getBoundingClientRect();
    return boxAt(
      {
        left: Math.min(point.x, e.clientX),
        top: Math.min(point.y, e.clientY),
        right: Math.max(point.x, e.clientX),
        bottom: Math.max(point.y, e.clientY),
      },
      a,
    );
  }
  paper.onpointerdown = (e) => {
    if (!s.area || !e.isPrimary || e.button !== 0) return;
    point = { x: e.clientX, y: e.clientY };
    paper.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  paper.onpointermove = (e) => {
    if (point && e.isPrimary) {
      ghost?.remove();
      ghost = showBox(s.marks, getBox(e), $('ink').value);
    }
  };
  paper.onpointercancel = () => {
    point = null;
    ghost?.remove();
  };
  paper.onpointerup = (e) => {
    if (!point || !e.isPrimary) return;
    const b = getBox(e);
    point = null;
    ghost?.remove();
    if (b[2] > 0.002 && b[3] > 0.002) annotate(s, [rotateBox(b, (4 - s.turn) % 4)], '');
  };
}
async function annotate(s, boxes, body, extra = {}, target = s.page) {
  if ((s.saving && !extra.shape) || (s.rev !== s.drawn && s.total)) return tip('انتظر تحميل الصفحة.');
  const page = s.paper ? target : 1,
    anchor = s.paper ? { page, boxes, color: $('ink').value, ...extra } : undefined;
  const pair = !extra.bookmark && anchor && $('pair').checked ? player.stamp() : {};
  const title =
    (extra.bookmark ? 'علامة مراجعة' : extra.shape ? 'رسم' : boxes.length ? 'تظليل' : 'ملاحظة') +
    (s.doc ? ' · ص ' + page : '') +
    ' · ' +
    s.f.name;
  let releaseStroke;
  try {
    if (extra.shape) {
      const previous = s.strokeQueue;
      s.strokeQueue = new Promise((resolve) => (releaseStroke = resolve));
      await previous;
    } else s.saving = true;
    const { id } = await api('/api/notes', 'POST', { title, body, fileId: s.f.id, anchor, ...pair });
    if (session === s) {
      state.notes.unshift({
        id,
        title,
        body,
        file_id: s.f.id,
        metadata: anchor ? JSON.stringify({ ...anchor, modified: s.f.modified }) : null,
        audio_id: pair.audioId,
        audio_time: pair.audioTime,
      });
      if (s.doc && (boxes.length || extra.shape)) s.undo.push(id);
      refreshAnnotations();
      renderNotes();
      tip(
        (extra.bookmark
          ? 'اتحفظت الصفحة للمراجعة.'
          : extra.shape
            ? 'اتحفظ الرسم.'
            : boxes.length
              ? 'اتحفظ التظليل.'
              : 'اتحفظت الملاحظة.') +
          (pair.audioId ? ' مرتبط بالتسجيل عند ' + clock(pair.audioTime) : '') +
          ' افتح ملاحظاتك للمراجعة.',
      );
    } else await load();
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  } finally {
    if (releaseStroke) releaseStroke();
    else s.saving = false;
  }
}
$('memo').onsubmit = async (e) => {
  e.preventDefault();
  const s = session,
    body = $('memo-text').value.trim();
  if (body && (await annotate(s, [], body)) && session === s) $('memo-text').value = '';
};
function refreshAnnotations() {
  const s = session;
  if (!s) return;
  const box = $('annotations');
  box.replaceChildren();
  s.marks?.replaceChildren();
  const raw = state.notes.filter((n) => n.file_id === s.f.id);
  if (s.doc && s.slots) PDFStudy.paint(s, raw);
  const notes = s.doc ? PDFStudy.filtered(raw) : raw;
  $('tab-notes').textContent = 'ملاحظاتي' + (notes.length ? ' (' + notes.length + ')' : '');
  for (const n of notes) {
    const a = n.metadata ? JSON.parse(n.metadata) : null;
    const stale = a?.modified && a.modified !== s.f.modified;
    if (!s.doc && s.marks && a?.page === s.page && !stale) {
      for (const b of a.boxes) {
        const node = showBox(s.marks, rotateBox(b, s.turn), a.color);
        if (s.jump === n.id) {
          node.classList.add('pointed');
          requestAnimationFrame(() => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
          s.jump = null;
        }
      }
    }
    const row = el('div', 'annotation'),
      jump = el(
        'button',
        'jump',
        stale
          ? 'نسخة أقدم'
          : a
            ? (a.shape ? 'رسم' : a.boxes.length ? 'تظليل' : 'ملاحظة') +
              (kind(s.f) === 'pdf' ? ' · ص ' + a.page : '')
            : n.title,
      );
    if (a?.boxes?.length) row.classList.add('edge-' + a.color);
    jump.onclick = () => {
      if (a && s.paper && !stale) {
        s.jump = n.id;
        if (mobileReader()) $('workspace').classList.add('collapsed');
        redraw(a.page);
      } else if (n.seconds != null) player.open(s.f, n.seconds);
      else if (a) toast('افتح النسخة المطابقة في القارئ لعرض التظليل.');
    };
    row.append(jump);
    if (n.body) {
      const t = el('p', '', n.body);
      t.dir = 'auto';
      row.append(t);
    }
    const actions = el('div', 'annotation-actions');
    if (n.audio_id) {
      const audio = state.files.find((f) => f.id === n.audio_id);
      if (audio) {
        const play = el('button', 'stamp-link', clock(n.audio_time));
        play.title = audio.name;
        play.prepend(icon('play'));
        play.onclick = () => {
          if (a && s.paper && !stale) {
            s.jump = n.id;
            redraw(a.page);
          }
          player.open(audio, n.audio_time);
          if (mobileReader()) $('workspace').classList.add('collapsed');
        };
        actions.append(play);
      }
    }
    const edit = el('button', '', 'تعديل'),
      del = el('button', 'danger', 'حذف');
    edit.onclick = () => {
      openNotes(s.f.id);
      editNote(n.id);
    };
    del.onclick = async () => {
      if (!confirm('حذف الملاحظة والتظليل المرتبط بها؟')) return;
      try {
        await api('/api/notes/' + n.id, 'DELETE', {});
        state.notes = state.notes.filter((x) => x.id !== n.id);
        refreshAnnotations();
        renderNotes();
      } catch (e) {
        toast(e.message);
      }
    };
    actions.append(edit, del);
    row.append(actions);
    box.append(row);
  }
  if (!notes.length)
    box.append(el('p', '', raw.length ? 'مفيش ملاحظات مطابقة.' : 'هنا هتلاقي ملاحظاتك وتظليلك على الملف.'));
}
async function openLocal(s) {
  if (isRecording(s.f)) {
    dialog.close();
    return player.open(s.f, null, true);
  }
  try {
    const { bytes, h } = await unlockBrowserFile(s.f);
    if (session !== s) return;
    await openFile(
      s.f.id,
      s.offset ? undefined : s.page,
      s.jump,
      new Blob([bytes], { type: h.mime }),
      'نسخة المتصفح',
    );
  } catch (e) {
    statusText(e.message);
    tip(e.message);
    toast(e.message);
  }
}
$('local-open').onclick = () => openLocal(session);
$('local-save').onclick = async () => {
  const s = session,
    f = s.f,
    owner = currentOwner();
  if (state.localIds.has(f.id) && !confirm('استبدال النسخة الموجودة داخل متصفحك؟')) return;
  $('local-save').disabled = true;
  statusText('جاري تجهيز النسخة…');
  try {
    const blob = await fileBytes(s);
    if (session !== s) return;
    if (!blob.size || blob.size > LOCAL_MAX) throw Error(limitSize);
    statusText('جاري تشفير النسخة والتحقق منها…');
    await saveLocalBlob(f, blob, blob.name || f.name, owner);
    if (session === s) statusText('تم الحفظ والتحقق · ' + size(blob.size) + ' · نسخة على المتصفح ده بس.');
  } catch (e) {
    if (session === s)
      statusText(
        e.name === 'QuotaExceededError'
          ? 'مساحة المتصفح غير كافية. فرّغ مساحة وحاول تاني.'
          : e.message + ' تقدر تختار نسخة من جهازك.',
      );
  } finally {
    $('local-save').disabled = false;
  }
};
$('local-pick').onclick = () => {
  const s = session,
    input = $('local-input');
  input.value = '';
  input.onchange = async () => {
    const file = input.files[0];
    input.value = '';
    if (!file || session !== s) return;
    if (file.size > LOCAL_MAX || !file.size) return statusText(limitSize);
    if (kind({ name: file.name, mime: file.type }) !== kind(s.f))
      return statusText('اختار نفس نوع الملف الأصلي.');
    if (file.name !== s.f.name && !confirm('الاسم مختلف، تأكد إن النسخة لنفس المحاضرة. متابعة؟')) return;
    await openFile(s.f.id, s.page, s.jump, file, 'من جهازك');
    if (session?.blob === file) {
      side('save');
      statusText('الملف مفتوح من جهازك مؤقتًا. اضغط «حفظ في متصفحي» للاحتفاظ به.');
    }
  };
  input.click();
};
$('local-remove').onclick = async () => {
  const f = session.f;
  if (!confirm('حذف النسخة من هذا المتصفح فقط؟')) return;
  try {
    if (player.id() === f.id) await player.close();
    await dbWrite(localKey(f.id), true);
    await syncLocal();
    if (session?.f === f) openFile(f.id);
    toast('تم حذف النسخة المحلية.');
  } catch (e) {
    toast(e.message);
  }
};
function deckSize() {
  document.body.style.setProperty(
    '--deck-height',
    $('deck').hidden ? '0px' : $('deck').offsetHeight + 18 + 'px',
  );
  if (session) $('pair-line').hidden = !player.stamp().audioId;
}
new ResizeObserver(deckSize).observe($('deck'));
$('save-pane').onclick = () => side('save');
$('side-close').onclick = () => $('workspace').classList.add('collapsed');
$('ink').onchange = () => {
  $('ink').style.background = { lemon: '#fff0ab', rose: '#ffd0e3', mint: '#baf4df', blue: '#b7ddff' }[
    $('ink').value
  ];
};
const widthChange = matchMedia('(max-width:849px)');
widthChange.addEventListener('change', () => {
  if (session) $('workspace').classList.toggle('collapsed', widthChange.matches);
});
function resetFind() {
  $('find-form').hidden = true;
  $('query').value = '';
  $('find-state').textContent = '';
  $('find-next').textContent = 'بحث';
  if (session) {
    session.findToken = null;
    session.matches = null;
  }
  CSS.highlights?.delete('do-match');
}
$('close-find').onclick = resetFind;
$('find').onclick = () => {
  $('find-form').hidden = false;
  $('query').focus();
  $('query').select();
};
const fold = (t) => t.toLowerCase().replace(/[\s\u064b-\u065f\u0640]/g, '');
function showMatches(s) {
  CSS.highlights?.delete('do-match');
  if (!s?.matches?.term || !s.paper || !CSS.highlights) return;
  const nodes = Array.from(s.paper.querySelectorAll('.textLayer span'))
    .map((x) => x.firstChild)
    .filter((x) => x?.nodeType === 3);
  const term = s.matches.term,
    positions = [];
  let text = '';
  for (const node of nodes) {
    for (let i = 0; i < node.length; i++) {
      const c = fold(node.data[i]);
      if (c) {
        text += c;
        positions.push({ node, i });
      }
    }
  }
  const ranges = [];
  for (let k = text.indexOf(term); k >= 0 && ranges.length < 400; k = text.indexOf(term, k + term.length)) {
    const a = positions[k],
      b = positions[k + term.length - 1];
    if (!a || !b) break;
    const range = new Range();
    range.setStart(a.node, a.i);
    range.setEnd(b.node, b.i + 1);
    ranges.push(range);
  }
  if (ranges.length && s.findJump === s.page) {
    s.findJump = null;
    ranges[0].startContainer.parentElement.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  if (ranges.length) CSS.highlights.set('do-match', new Highlight(...ranges));
}
$('find-form').onsubmit = async (e) => {
  e.preventDefault();
  const s = session,
    term = fold($('query').value);
  if (!term || !s?.doc) return;
  function go(m) {
    if (!m.pages.length) {
      $('find-state').textContent = 'مفيش نتائج نصية';
      return;
    }
    m.index = (m.index + 1) % m.pages.length;
    $('find-state').textContent = m.index + 1 + ' / ' + m.pages.length + ' صفحة';
    $('find-next').textContent = 'التالي';
    s.findJump = m.pages[m.index];
    redraw(m.pages[m.index]);
  }
  if (s.matches?.term === term) return go(s.matches);
  const token = (s.findToken = {});
  s.matches = null;
  CSS.highlights?.delete('do-match');
  const pages = [];
  try {
    for (let i = 1; i <= s.total; i++) {
      if (session !== s || token !== s.findToken) return;
      $('find-state').textContent = 'فحص ' + i + ' / ' + s.total;
      const page = await s.doc.getPage(i),
        data = await page.getTextContent();
      if (fold(data.items.map((x) => x.str || '').join('')).includes(term)) pages.push(i);
      if (!s.active?.has(i)) page.cleanup();
    }
    if (session === s && token === s.findToken) go((s.matches = { term, pages, index: -1 }));
  } catch {
    if (session === s && token === s.findToken) $('find-state').textContent = 'تعذر البحث';
  }
};
// A single horizontal swipe navigates an unzoomed photo. Leave pinch and pan to the browser.
let swipe;
preview.addEventListener(
  'touchstart',
  (e) => {
    swipe =
      session?.img &&
      !session.area &&
      e.touches.length === 1 &&
      preview.scrollWidth <= preview.clientWidth + 2
        ? e.touches[0]
        : null;
  },
  { passive: true },
);
preview.addEventListener(
  'touchend',
  (e) => {
    if (!swipe || !session?.img || session.area || e.touches.length) return;
    const dx = e.changedTouches[0].clientX - swipe.clientX,
      dy = e.changedTouches[0].clientY - swipe.clientY;
    swipe = null;
    if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 2) changeFile(dx > 0 ? 1 : -1);
  },
  { passive: true },
);
preview.addEventListener(
  'touchcancel',
  () => {
    swipe = null;
  },
  { passive: true },
);
