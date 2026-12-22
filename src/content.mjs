import { httpError } from './drive.mjs';

// File IDs are resolved through the signed-in user's own library. No URL input.
const permitted = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'audio/mpeg',
  'audio/wav',
  'audio/mp4',
  'audio/ogg',
  'audio/aac',
  'audio/flac',
  'audio/webm',
  'audio/x-m4a',
  'audio/x-wav',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'text/plain',
]);
export async function content(req, db, uid, id, key, net) {
  if (req.headers.get('X-DriveO-User') !== uid || req.headers.get('X-DriveO-Read') !== '1')
    throw httpError(403, 'افتح الملف من مكتبتك.');
  const row = await db
    .prepare(
      `SELECT drive_id,rkey,size,mime FROM files
    WHERE user_id=? AND id=? AND access_mode='public' AND can_download=1`,
    )
    .bind(uid, id)
    .first();
  if (
    !row ||
    !key ||
    !/^[-\w]{10,200}$/.test(row.drive_id) ||
    row.mime.startsWith('application/vnd.google-apps.')
  )
    throw httpError(404, 'الملف غير متاح للتحميل من هنا.');
  const max = 100 * 1024 * 1024;
  if (row.size > max) throw httpError(413, 'الملف أكبر من 100 ميجابايت. استخدم التنزيل على جهازك.');
  const headers = { 'X-Goog-Api-Key': key.trim(), 'Accept-Encoding': 'identity' };
  if (row.rkey && /^[-\w]{1,240}$/.test(row.rkey))
    headers['X-Goog-Drive-Resource-Keys'] = row.drive_id + '/' + row.rkey;
  let r;
  try {
    r = await net(
      'https://www.googleapis.com/drive/v3/files/' + row.drive_id + '?alt=media&supportsAllDrives=true',
      { headers, redirect: 'error', cache: 'no-store', signal: req.signal },
    );
  } catch {
    throw httpError(502, 'تعذّر الاتصال بجوجل.');
  }
  const type = (r.headers.get('content-type') || '').split(';')[0].toLowerCase();
  const length = Number(r.headers.get('content-length'));
  if (!r.body || r.status !== 200 || length > max || /html|svg|javascript/.test(type)) {
    await r.body?.cancel().catch(() => {});
    if (r.status === 429) throw httpError(429, 'جوجل طلبت الانتظار. حاول بعد دقيقة.');
    throw httpError(403, 'تعذّر تنزيل النسخة من جوجل. جرّب الملف من جهازك.');
  }
  const out = new Headers({
    'Content-Type': permitted.has(type) ? type : 'application/octet-stream',
    'Cache-Control': 'private, no-store, no-transform',
    'Content-Disposition': 'attachment; filename="driveo.bin"',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
  });
  if (length > 0) out.set('Content-Length', String(length));
  return new Response(r.body, { headers: out });
}
export function validateAnchor(a) {
  if (
    !a ||
    !Number.isInteger(a.page) ||
    a.page < 1 ||
    a.page > 1000000 ||
    !Array.isArray(a.boxes) ||
    a.boxes.length > 120 ||
    !['lemon', 'mint', 'rose', 'blue'].includes(a.color) ||
    a.boxes.some(
      (b) =>
        !Array.isArray(b) ||
        b.length !== 4 ||
        b.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
        b[2] <= 0 ||
        b[3] <= 0 ||
        b[0] + b[2] > 1.001 ||
        b[1] + b[3] > 1.001,
    )
  )
    throw httpError(400, 'بيانات التظليل غير صالحة.');
  const anchor = { page: a.page, boxes: a.boxes, color: a.color };
  if (a.bookmark === true) {
    if (a.boxes.length || a.shape) throw httpError(400, 'علامة الصفحة غير صالحة.');
    anchor.bookmark = true;
  }
  if (a.shape != null) {
    const { kind, points, weight } = a.shape;
    if (
      !['pen', 'arrow', 'ellipse', 'rect'].includes(kind) ||
      ![2, 4, 7].includes(weight) ||
      a.boxes.length ||
      !Array.isArray(points) ||
      points.length < 2 ||
      points.length > (kind === 'pen' ? 900 : 2) ||
      points.some(
        (pair) =>
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          pair.some((v) => !Number.isFinite(v) || v < 0 || v > 1),
      )
    )
      throw httpError(400, 'بيانات الرسم غير صالحة.');
    anchor.shape = { kind, points, weight };
  }
  return anchor;
}
