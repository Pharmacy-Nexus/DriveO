'use strict';
const PDFStudy = (() => {
  const live = (s) => session === s && !s.controller.signal.aborted;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
  const info = (n) => (n.metadata ? JSON.parse(n.metadata) : null);
  const sameVersion = (s, a) => a && (!a.modified || a.modified === s.f.modified);
  function flag(id, active) {
    $(id).classList.toggle('selected', active);
    $(id).setAttribute('aria-pressed', String(active));
  }
  function option(name, value) {
    try {
      const key = 'do-view:' + currentOwner() + ':' + name;
      if (value !== undefined) localStorage.setItem(key, String(value));
      return localStorage.getItem(key) === 'true';
    } catch {
      return false;
    }
  }
  function destroy(s) {
    if (s?.slots) {
      remember(s);
      s.observer?.disconnect();
      for (const i of s.active) release(s.slots[i]);
      for (const v of s.thumbs.values()) v.job?.cancel();
      cancelAnimationFrame(s.frame);
      clearTimeout(s.resizeTimer);
      clearTimeout(s.storeTimer);
    }
    flag('focus-view', false);
    dialog.classList.remove('is-pdf', 'focused', 'night-paper');
    preview.classList.remove('pdf-scroll', 'single-page', 'sketching');
    for (const id of [
      'pdf-options',
      'tab-pages',
      'pane-pages',
      'sketch-bar',
      'review-filter',
      'export-pdf',
      'export-info',
    ])
      $(id).hidden = true;
    $('thumbnails').replaceChildren();
    $('note-query').value = '';
    $('note-type').value = 'all';
    flag('mark-area', false);
    flag('pen-tools', false);
  }
  function remember(s) {
    if (!s.slots || !s.paper || !s.paper.offsetHeight) return;
    const offset = (preview.scrollTop - s.paper.offsetTop) / s.paper.offsetHeight;
    rememberPage(s.f, s.page, s.total, clamp(offset, 0, 1));
  }
  async function mount(s) {
    s.page = clamp(Math.floor(s.page), 1, s.total);
    const first = await s.doc.getPage(s.page);
    if (!live(s)) return;
    dialog.classList.add('is-pdf');
    for (const id of ['pdf-options', 'tab-pages', 'review-filter', 'export-pdf', 'export-info'])
      $(id).hidden = false;
    s.base = first.getViewport({ scale: 1 });
    s.active = new Set();
    s.thumbs = new Map();
    s.pins = new Map();
    s.undo = [];
    s.slotMap = new WeakMap();
    s.slots = [null];
    s.single = option('single');
    s.fit = s.single;
    s.notesByPage = new Map();
    s.night = option('night');
    night(s);
    preview.classList.add('pdf-scroll');
    const stack = el('div', 'page-stack');
    for (let i = 1; i <= s.total; i++) {
      const paper = el('div', 'sheet');
      paper.dataset.page = i;
      paper.setAttribute('role', 'group');
      paper.setAttribute('aria-label', 'صفحة ' + i);
      const v = { paper, i, base: s.base };
      s.slotMap.set(paper, v);
      s.slots.push(v);
      stack.append(paper);
    }
    preview.replaceChildren(stack);
    if (!s.jump && !mobileReader()) side('pages');
    setupThumbs(s);
    refreshAnnotations();
    layout(s, s.offset || 0);
    guide(s);
  }
  function dimensions(s, v) {
    const { width: w, height: h } = v.base;
    const scale = (s.fit ? Math.min(s.w / w, s.h / h) : s.w / w) * s.zoom;
    v.scale = scale;
    v.paper.style.width = w * scale + 'px';
    v.paper.style.height = h * scale + 'px';
    if (v.i === s.total)
      v.paper.parentElement.style.paddingBottom =
        (s.single ? 13 : Math.max(13, preview.clientHeight - h * scale - 12)) + 'px';
  }
  function layout(s, offset = 0) {
    s.dragging = null;
    preview.classList.toggle('single-page', s.single);
    $('page-strip').querySelector('span').textContent = s.single ? 'صفحة' : 'متصل';
    $('page-strip')
      .querySelector('use')
      .setAttribute('href', s.single ? '#ico-rectangle-vertical' : '#ico-gallery-vertical-end');
    s.viewSize = preview.clientWidth + ':' + preview.clientHeight;
    s.w = Math.max(120, preview.clientWidth - (mobileReader() ? 14 : 44));
    s.h = Math.max(90, preview.clientHeight - 30);
    for (const i of s.active) release(s.slots[i]);
    s.active.clear();
    for (let i = 1; i <= s.total; i++) dimensions(s, s.slots[i]);
    go(s, s.page, offset);
  }
  function resize(s, immediate = false) {
    if (!s?.slots || !live(s)) return;
    clearTimeout(s.resizeTimer);
    const work = () => {
      if (!live(s) || (!immediate && s.viewSize === preview.clientWidth + ':' + preview.clientHeight))
        return;
      const top = (preview.scrollTop - s.paper.offsetTop) / Math.max(1, s.paper.offsetHeight);
      const center = (preview.scrollLeft + preview.clientWidth / 2) / Math.max(1, preview.scrollWidth);
      layout(s, clamp(top, 0, 1));
      preview.scrollLeft = center * preview.scrollWidth - preview.clientWidth / 2;
    };
    if (immediate) work();
    else s.resizeTimer = setTimeout(work, 130);
  }
  function current(s, v, force = false) {
    if (!v || (!force && v.paper === s.paper)) return;
    if (s.paper !== v.paper) s.selection = null;
    s.paper?.classList.remove('current-sheet');
    s.page = v.i;
    s.paper = v.paper;
    s.marks = v.marks;
    s.drawn = s.rev;
    v.paper.classList.add('current-sheet');
    if (document.activeElement !== $('page-index') || force) $('page-index').value = v.i;
    $('prev-page').disabled = v.i === 1;
    $('next-page').disabled = v.i === s.total;
    $('memo-add').textContent = 'حفظ على صفحة ' + v.i;
    $('fit').textContent = Math.round(v.scale * 100) + '%';
    syncThumbs(s, true);
    flag('pin-page', s.pins.has(v.i));
    if (v.ready) showMatches(s);
  }
  function go(s, page, offset = 0) {
    if (!s?.slots || !live(s)) return;
    const v = s.slots[clamp(Math.trunc(Number(page) || 1), 1, s.total)];
    if (!Number.isFinite(offset)) offset = 0;
    current(s, v, true);
    preview.scrollTop = v.paper.offsetTop + (offset > 0 ? offset * v.paper.offsetHeight : -12);
    preview.scrollLeft = Math.max(0, (preview.scrollWidth - preview.clientWidth) / 2);
    updateWindow(s, true);
    if (v.ready) {
      decorate(s, v);
      showMatches(s);
    }
    remember(s);
  }
  function release(v) {
    v.token = null;
    v.job?.cancel();
    v.job = null;
    v.ready = false;
    v.paper.onpointerdown = v.paper.onpointermove = v.paper.onpointerup = v.paper.onpointercancel = null;
    v.paper.replaceChildren();
    v.marks = null;
    if (v.pdf) {
      v.pdf.cleanup();
      v.pdf = null;
    }
  }
  // Keep lightweight page spacers for the scrollbar. Render only the nearby pages.
  function pageAt(s, y) {
    let a = 1,
      b = s.total;
    while (a < b) {
      const mid = (a + b + 1) >> 1;
      if (s.slots[mid].paper.offsetTop <= y) a = mid;
      else b = mid - 1;
    }
    return a;
  }
  function updateWindow(s, explicit = false) {
    if (!live(s) || !s.slots) return;
    const top = preview.scrollTop,
      height = preview.clientHeight;
    if (!explicit && !s.single && !s.dragging) {
      const i = pageAt(s, top + Math.min(86, height * 0.2, s.slots[s.page].paper.offsetHeight * 0.45));
      const v = s.slots[i];
      current(s, v);
    }
    const start = s.single ? s.page : Math.max(1, pageAt(s, top) - 1);
    const end = s.single ? s.page : Math.min(s.total, pageAt(s, top + height) + 1);
    for (const i of s.active) {
      if ((i < start || i > end) && i !== s.page && i !== s.dragging) {
        release(s.slots[i]);
        s.active.delete(i);
      }
    }
    function ensure(i) {
      const v = s.slots[i];
      if (s.active.has(i)) return;
      s.active.add(i);
      renderPage(s, v);
    }
    ensure(s.page);
    for (let i = start; i <= end; i++) ensure(i);
  }
  preview.addEventListener(
    'scroll',
    () => {
      const s = session;
      if (!s?.slots) return;
      cancelAnimationFrame(s.frame);
      s.frame = requestAnimationFrame(() => updateWindow(s));
      clearTimeout(s.storeTimer);
      s.storeTimer = setTimeout(() => {
        if (live(s)) remember(s);
      }, 200);
    },
    { passive: true },
  );
  addEventListener('pagehide', () => {
    if (session?.slots) remember(session);
  });
  async function renderPage(s, v) {
    const token = (v.token = {}),
      valid = () => live(s) && v.token === token;
    try {
      const p = await s.doc.getPage(v.i);
      if (!valid()) return;
      v.pdf = p;
      const base = p.getViewport({ scale: 1 });
      if (base.width !== v.base.width || base.height !== v.base.height) {
        const prior = s.paper.offsetTop,
          ratio = (preview.scrollTop - prior) / s.paper.offsetHeight;
        v.base = base;
        dimensions(s, v);
        if (v.i <= s.page) preview.scrollTop = s.paper.offsetTop + ratio * s.paper.offsetHeight;
        if (v.i === s.page) current(s, v, true);
        requestAnimationFrame(() => updateWindow(s));
      }
      const vp = p.getViewport({ scale: v.scale }),
        { width: w, height: h } = vp;
      const pixelCap = mobileReader() ? 2800000 : 5900000;
      const ratio = Math.min(
        Math.max(devicePixelRatio || 1, 1.35),
        2.25,
        Math.sqrt(pixelCap / (w * h)),
        8192 / w,
        8192 / h,
      );
      const canvas = el('canvas');
      canvas.width = Math.ceil(w * ratio);
      canvas.height = Math.ceil(h * ratio);
      const transform = [ratio, 0, 0, ratio, 0, 0];
      v.job = p.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform });
      await v.job.promise;
      if (!valid()) return;
      v.job = null;
      const text = el('div', 'textLayer');
      v.marks = el('div', 'marks');
      v.pending = el('div', 'marks draft-ink');
      v.paper.style.setProperty('--total-scale-factor', v.scale * (p.userUnit || 1));
      v.paper.replaceChildren(canvas, text, v.marks, v.pending);
      v.ready = true;
      if (v.i === s.page) s.marks = v.marks;
      decorate(s, v);
      drawing(s, v);
      const content = await p.getTextContent();
      if (!valid()) return;
      await new s.lib.TextLayer({ container: text, textContentSource: content, viewport: vp }).render();
      if (valid() && s.page === v.i) showMatches(s);
    } catch (e) {
      if (!valid() || v.ready) return;
      const retry = el('button', 'ghost', 'إعادة تحميل الصفحة ' + v.i);
      retry.onclick = () => {
        release(v);
        renderPage(s, v);
      };
      v.paper.replaceChildren(retry);
    }
  }
  function activateSelection(s, sel) {
    const target = sel.anchorNode.parentElement.closest('.sheet'),
      v = s.slotMap?.get(target);
    if (v && target.contains(sel.focusNode)) current(s, v);
    else s.selection = null;
  }
  function setupThumbs(s) {
    s.inView = new Set();
    s.thumbBusy = 0;
    s.observer = new IntersectionObserver(
      (entries) => {
        if (!live(s)) return;
        for (const e of entries) {
          const i = Number(e.target.dataset.thumb),
            v = s.thumbs.get(i);
          if (e.isIntersecting) {
            s.inView.add(i);
          } else {
            s.inView.delete(i);
            v.job?.cancel();
            v.pic.replaceChildren();
          }
        }
        pump(s);
      },
      { root: $('reader-side'), rootMargin: '200px 0px' },
    );
    for (let i = 1; i <= s.total; i++) {
      const b = el('button', 'thumb'),
        pic = el('div', 'thumb-pic');
      b.dataset.thumb = i;
      b.append(pic, el('span', '', 'ص ' + i), icon('bookmark'));
      b.title = 'صفحة ' + i;
      b.onclick = () => {
        if (mobileReader()) $('workspace').classList.add('collapsed');
        go(s, i);
      };
      s.thumbs.set(i, { b, pic, i });
      $('thumbnails').append(b);
      s.observer.observe(b);
    }
    s.onlyPins = false;
  }
  function pump(s) {
    if (!live(s)) return;
    for (const i of s.inView) {
      if (s.thumbBusy >= 2) break;
      const v = s.thumbs.get(i);
      if (!v.loading && !v.pic.childElementCount && !v.failed) thumb(s, v);
    }
  }
  async function thumb(s, v) {
    s.thumbBusy++;
    v.loading = true;
    try {
      const p = await s.doc.getPage(v.i);
      if (!live(s) || !s.inView.has(v.i)) return;
      const base = p.getViewport({ scale: 1 }),
        vp = p.getViewport({ scale: Math.min(240 / base.width, 290 / base.height) });
      const c = el('canvas');
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      v.job = p.render({ canvasContext: c.getContext('2d'), viewport: vp });
      await v.job.promise;
      if (live(s) && s.inView.has(v.i)) v.pic.replaceChildren(c);
      if (!s.active.has(v.i)) p.cleanup();
    } catch (e) {
      if (e.name !== 'RenderingCancelledException') v.failed = true;
    } finally {
      v.job = null;
      v.loading = false;
      s.thumbBusy--;
      pump(s);
    }
  }
  function syncThumbs(s, move = false) {
    if (!s?.thumbs?.size) return;
    const b = s.thumbs.get(s.page).b;
    s.selectedThumb?.classList.remove('active');
    s.selectedThumb = b;
    b.classList.add('active');
    if (move && b.offsetHeight) {
      const pane = $('reader-side'),
        r = b.getBoundingClientRect(),
        bounds = pane.getBoundingClientRect();
      if (r.top < bounds.top + 72 || r.bottom > bounds.bottom)
        pane.scrollTop += r.top - bounds.top - (bounds.height - r.height) / 2;
    }
  }
  function filterThumbs(s) {
    flag('all-pages', !s.onlyPins);
    flag('pinned-pages', s.onlyPins);
    $('pinned-pages').querySelector('span').textContent = 'للمراجعة · ' + s.pins.size;
    $('thumbnails').classList.toggle('no-pins', s.onlyPins && !s.pins.size);
    for (const [i, v] of s.thumbs) {
      v.b.hidden = s.onlyPins && !s.pins.has(i);
      v.b.classList.toggle('pinned', s.pins.has(i));
    }
    syncThumbs(s);
  }
  $('all-pages').onclick = () => {
    session.onlyPins = false;
    filterThumbs(session);
    syncThumbs(session, true);
  };
  $('pinned-pages').onclick = () => {
    session.onlyPins = true;
    filterThumbs(session);
    $('reader-side').scrollTop = 0;
  };
  $('page-strip').onclick = () => {
    const s = session;
    s.single = !s.single;
    option('single', s.single);
    s.fit = s.single;
    s.zoom = 1;
    layout(s);
  };
  function night(s) {
    dialog.classList.toggle('night-paper', s.night);
    flag('reading-night', s.night);
  }
  $('reading-night').onclick = () => {
    const s = session;
    s.night = !s.night;
    option('night', s.night);
    night(s);
  };
  function leaveFocus() {
    if (!dialog.classList.contains('focused')) return;
    dialog.classList.remove('focused');
    flag('focus-view', false);
    $('workspace').classList.toggle('collapsed', !!session?.wasCollapsed);
  }
  $('focus-view').onclick = () => {
    if (dialog.classList.contains('focused')) return leaveFocus();
    session.wasCollapsed = $('workspace').classList.contains('collapsed');
    $('workspace').classList.add('collapsed');
    dialog.classList.add('focused');
    flag('focus-view', true);
    resetFind();
    mode(session, null);
  };
  function escape() {
    if (!session?.slots) return false;
    if (session.tool) {
      mode(session, null);
      return true;
    }
    if (dialog.classList.contains('focused')) {
      leaveFocus();
      return true;
    }
    return false;
  }
  const inks = { lemon: '#dc8609', mint: '#07885f', rose: '#db335a', blue: '#3266dc' };
  const highlighters = { lemon: '#ffde29', mint: '#54ecc0', rose: '#ff84ae', blue: '#71bcff' };
  function geometry(shape, w, h) {
    const pts = shape.points.map(([x, y]) => [x * w, y * h]);
    if (shape.kind === 'pen') return [pts];
    const [[x, y], [a, b]] = pts;
    if (shape.kind === 'rect')
      return [
        [
          [x, y],
          [a, y],
          [a, b],
          [x, b],
          [x, y],
        ],
      ];
    if (shape.kind === 'ellipse') {
      return [
        Array.from({ length: 65 }, (_, i) => [
          (x + a) / 2 + ((a - x) / 2) * Math.cos((i * Math.PI) / 32),
          (y + b) / 2 + ((b - y) / 2) * Math.sin((i * Math.PI) / 32),
        ]),
      ];
    }
    const angle = Math.atan2(b - y, a - x),
      len = Math.min(Math.hypot(a - x, b - y) * 0.4, (Math.max(18, shape.weight * 5) * w) / 1000);
    return [
      pts,
      [1, 0, -1].map((j) =>
        j ? [a - len * Math.cos(angle + j * 0.5), b - len * Math.sin(angle + j * 0.5)] : [a, b],
      ),
    ];
  }
  function vector(holder, shape, color) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    const h = (1000 * holder.offsetHeight) / Math.max(1, holder.offsetWidth);
    svg.setAttribute('viewBox', '0 0 1000 ' + h);
    svg.setAttribute('preserveAspectRatio', 'none');
    path.setAttribute(
      'd',
      geometry(shape, 1000, h)
        .map((line) => 'M' + line.join(' L'))
        .join(' '),
    );
    path.setAttribute('stroke', inks[color]);
    path.setAttribute('stroke-width', shape.weight);
    svg.append(path);
    holder.append(svg);
    return svg;
  }
  function mode(s, tool) {
    if (!s?.slots) return;
    s.tool = tool;
    s.area = !!tool;
    s.selection = null;
    getSelection().removeAllRanges();
    const sketch = !!tool && tool !== 'area';
    $('sketch-bar').hidden = !sketch;
    flag('pen-tools', sketch);
    flag('mark-area', tool === 'area');
    for (const name of ['pen', 'ellipse', 'arrow', 'rect']) flag('pick-' + name, tool === name);
    preview.classList.toggle('sketching', !!tool);
    if (!tool) guide(s);
    else tip('اسحب على الصفحة. اختار اللون من الشريط فوق. للخروج اضغط الأداة تاني أو Esc.');
  }
  for (const name of ['pen', 'ellipse', 'arrow', 'rect'])
    $('pick-' + name).onclick = () => mode(session, name);
  $('pen-tools').onclick = () => mode(session, $('sketch-bar').hidden ? 'pen' : null);
  $('end-sketch').onclick = () => mode(session, null);
  function drawing(s, v) {
    const paper = v.paper;
    let stroke, ghost;
    function point(e) {
      const r = paper.getBoundingClientRect();
      return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)].map(
        (n) => +n.toFixed(5),
      );
    }
    function update(e) {
      const next = point(e);
      if (stroke.kind === 'pen') {
        if (stroke.points.length >= 900) stroke.points = stroke.points.filter((_, i) => i % 2 === 0);
        stroke.points.push(next);
      } else stroke.points[1] = next;
    }
    function rect() {
      const [p, q] = stroke.points;
      return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])];
    }
    paper.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      current(s, v);
      s.selection = null;
      if (!s.tool) return;
      s.dragging = v.i;
      paper.setPointerCapture(e.pointerId);
      e.preventDefault();
      stroke = { kind: s.tool, points: [point(e)], weight: Number($('weight').value) };
    };
    paper.onpointermove = (e) => {
      if (!stroke || !e.isPrimary) return;
      update(e);
      ghost?.remove();
      ghost =
        stroke.kind === 'area'
          ? showBox(v.pending, rect(), $('ink').value)
          : vector(v.pending, stroke, $('ink').value);
    };
    paper.onpointercancel = () => {
      s.dragging = null;
      stroke = null;
      ghost?.remove();
    };
    paper.onpointerup = (e) => {
      if (!stroke || !e.isPrimary) return;
      update(e);
      ghost?.remove();
      s.dragging = null;
      const shape = stroke,
        b = rect();
      stroke = null;
      if (shape.kind === 'area') {
        if (b[2] > 0.001 && b[3] > 0.001) annotate(s, [b], '', {}, v.i);
      } else if (shape.kind === 'pen' || Math.hypot(b[2], b[3]) > 0.004) {
        const draft = vector(v.pending, shape, $('ink').value);
        annotate(s, [], '', { shape }, v.i).finally(() => draft.remove());
      }
    };
  }
  function filtered(notes) {
    const term = $('note-query').value.trim().toLowerCase(),
      type = $('note-type').value;
    return notes
      .filter((n) => {
        const a = info(n);
        if (a?.bookmark) return false;
        const t = a?.shape ? 'drawing' : a?.boxes.length ? 'highlight' : 'memo';
        return (
          (type === 'all' || type === t || (type === 'paired' && n.audio_id)) &&
          (!term || (n.title + ' ' + n.body + ' ' + (a?.page || '')).toLowerCase().includes(term))
        );
      })
      .sort((x, y) => (info(x)?.page || 0) - (info(y)?.page || 0));
  }
  $('note-query').oninput = refreshAnnotations;
  $('note-type').onchange = refreshAnnotations;
  function paint(s, notes) {
    s.notesByPage.clear();
    s.pins.clear();
    for (const n of notes) {
      const a = info(n);
      if (!sameVersion(s, a) || a.page > s.total) continue;
      if (a.bookmark) {
        s.pins.set(a.page, n.id);
        continue;
      }
      if (!s.notesByPage.has(a.page)) s.notesByPage.set(a.page, []);
      s.notesByPage.get(a.page).push({ ...a, id: n.id });
    }
    for (const i of s.active) if (s.slots[i].ready) decorate(s, s.slots[i]);
    flag('pin-page', s.pins.has(s.page));
    filterThumbs(s);
    s.undo = s.undo.filter((id) => notes.some((n) => n.id === id));
    $('undo-ink').disabled = !s.undo.length;
  }
  function decorate(s, v) {
    v.marks.replaceChildren();
    for (const a of s.notesByPage.get(v.i) || []) {
      let target;
      for (const box of a.boxes) {
        const node = showBox(v.marks, box, a.color);
        target ??= node;
      }
      if (a.shape) target = vector(v.marks, a.shape, a.color).firstChild;
      if (s.jump === a.id && s.page === v.i) {
        s.jump = null;
        if (target) {
          target.classList.add('pointed');
          const r = target.getBoundingClientRect(),
            p = preview.getBoundingClientRect();
          if (r.top < p.top || r.bottom > p.bottom) preview.scrollTop += r.top - p.top - p.height * 0.35;
          if (r.left < p.left || r.right > p.right) preview.scrollLeft += r.left - p.left - p.width * 0.25;
        }
      }
    }
  }
  async function remove(s, id) {
    try {
      await api('/api/notes/' + id, 'DELETE', {});
      state.notes = state.notes.filter((x) => x.id !== id);
      renderNotes();
      refreshAnnotations();
    } catch (e) {
      toast(e.message);
    }
  }
  $('undo-ink').onclick = async () => {
    const s = session,
      id = s.undo.at(-1);
    if (!id) return;
    $('undo-ink').disabled = true;
    await remove(s, id);
    if (live(s)) $('undo-ink').disabled = !s.undo.length;
  };
  $('pin-page').onclick = async () => {
    const s = session,
      id = s.pins.get(s.page);
    $('pin-page').disabled = true;
    try {
      if (id) {
        await remove(s, id);
        if (live(s) && !s.pins.has(s.page)) tip('اتشالت علامة المراجعة.');
      } else if ((await annotate(s, [], '', { bookmark: true })) && live(s))
        tip('اتحفظت الصفحة. هتلاقيها في الصفحات ← للمراجعة.');
    } finally {
      $('pin-page').disabled = false;
    }
  };
  // Map displayed coordinates through PDF.js to original PDF points, including crop and rotation.
  $('export-pdf').onclick = async () => {
    const s = session,
      btn = $('export-pdf');
    if (s.strokeQueue) {
      statusText('جاري حفظ آخر رسم…');
      await s.strokeQueue;
      if (!live(s)) return;
    }
    const batch = [...s.notesByPage]
      .map(([i, marks]) => [i, marks.filter((a) => a.shape || a.boxes.length)])
      .filter(([, m]) => m.length);
    if (!batch.length)
      return statusText('ظلّل سطر أو ارسم على الصفحة الأول. لتنزيل الأصل استخدم «تنزيل لجهازي».');
    btn.disabled = true;
    statusText('جاري تجهيز النسخة على جهازك…');
    try {
      const { PDFDocument, rgb, BlendMode, LineCapStyle } = await import('/reader/export.js');
      const doc = await PDFDocument.load(await s.blob.arrayBuffer(), { updateMetadata: false });
      const color = (hex) =>
        rgb(
          ...hex
            .slice(1)
            .match(/../g)
            .map((x) => parseInt(x, 16) / 255),
        );
      for (const [i, marks] of batch) {
        if (!live(s)) return;
        const page = doc.getPage(i - 1),
          vp = (await s.doc.getPage(i)).getViewport({ scale: 1 });
        const xy = ([x, y]) => {
          const [a, b] = vp.convertToPdfPoint(x, y);
          return { x: a, y: b };
        };
        const w = vp.width,
          h = vp.height;
        for (const a of marks) {
          for (const [x, y, bw, bh] of a.boxes) {
            const p = xy([w * x, h * y]),
              q = xy([w * (x + bw), h * (y + bh)]);
            page.drawRectangle({
              x: Math.min(p.x, q.x),
              y: Math.min(p.y, q.y),
              width: Math.abs(q.x - p.x),
              height: Math.abs(q.y - p.y),
              color: color(highlighters[a.color]),
              opacity: 0.58,
              blendMode: BlendMode.Multiply,
            });
          }
          if (a.shape) {
            const c = color(inks[a.color]),
              thickness = (w * a.shape.weight) / 1000 / (vp.userUnit || 1);
            for (const line of geometry(a.shape, w, h)) {
              const pts = line.map(xy);
              for (let j = 1; j < pts.length; j++)
                page.drawLine({
                  start: pts[j - 1],
                  end: pts[j],
                  color: c,
                  thickness,
                  lineCap: LineCapStyle.Round,
                });
            }
          }
        }
        await new Promise((r) => setTimeout(r, 0));
      }
      const data = await doc.save();
      if (!live(s)) return;
      const link = document.createElement('a'),
        url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
      link.href = url;
      link.download = s.f.name.replace(/\.pdf$/i, '') + ' - DriveO.pdf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      statusText('تم تجهيز نسخة بالتظليل والرسم. الملف الأصلي لم يتغيّر.');
    } catch (e) {
      if (live(s))
        statusText('تعذّر تصدير النسخة. الملف قد يكون محميًا أو غير متوافق. تظل علاماتك محفوظة في حسابك.');
    } finally {
      btn.disabled = false;
    }
  };
  return {
    mount,
    go,
    resize,
    mode,
    paint,
    filtered,
    syncThumbs,
    destroy,
    activateSelection,
    escape,
    leaveFocus,
  };
})();
