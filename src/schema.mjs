// Bootstrap a new DriveO D1 database exactly once, using a transactional batch.
const schema=`
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,root_id TEXT NOT NULL,rkey TEXT NOT NULL DEFAULT '',name TEXT NOT NULL,created INTEGER NOT NULL,UNIQUE(user_id,root_id));
  CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,drive_id TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER,modified TEXT,rkey TEXT NOT NULL DEFAULT '',can_download INTEGER NOT NULL DEFAULT 0,access_mode TEXT NOT NULL,direct_url TEXT NOT NULL DEFAULT '',view_url TEXT NOT NULL DEFAULT '',study_status TEXT NOT NULL DEFAULT 'new',starred INTEGER NOT NULL DEFAULT 0,tag TEXT NOT NULL DEFAULT '',UNIQUE(user_id,source_id,drive_id));
  CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,file_id TEXT REFERENCES files(id) ON DELETE CASCADE,title TEXT NOT NULL,body TEXT NOT NULL,updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS google_tokens(session_digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS oauth_states(state TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,session_digest TEXT NOT NULL,verifier TEXT NOT NULL,expires INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS file_pages ON files(user_id);
  CREATE INDEX IF NOT EXISTS file_owner ON files(user_id,source_id);
  CREATE INDEX IF NOT EXISTS notes_owner ON notes(user_id,updated);
  CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
  CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth_states(expires);
  CREATE TABLE IF NOT EXISTS drive_runs(
    source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
    ticket TEXT NOT NULL, mode TEXT NOT NULL, finished INTEGER DEFAULT 0,
    folders INTEGER DEFAULT 0, scanned INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS drive_dirs(
    seq INTEGER PRIMARY KEY,source_id TEXT NOT NULL REFERENCES drive_runs(source_id) ON DELETE CASCADE,
    folder TEXT NOT NULL, path TEXT NOT NULL, resource TEXT NOT NULL, page TEXT DEFAULT '',
    done INTEGER DEFAULT 0, UNIQUE(source_id,folder)
  );
  CREATE INDEX IF NOT EXISTS pending_dirs ON drive_dirs(source_id,done,seq);
  CREATE TABLE IF NOT EXISTS listening(
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    position REAL NOT NULL, duration REAL NOT NULL, finished INTEGER NOT NULL,
    modified TEXT, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS note_times(
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, seconds REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS note_anchors(
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    metadata TEXT NOT NULL, audio_id TEXT REFERENCES files(id) ON DELETE SET NULL, audio_time REAL
  );
  CREATE INDEX IF NOT EXISTS attached_audio ON note_anchors(audio_id);
  CREATE TABLE IF NOT EXISTS driveo_v4(version INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS driveo_v3(version INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS driveo_v2(version INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS driveo_v1(version INTEGER PRIMARY KEY);
`;
const ready = new WeakSet();
export async function init(db) {
  if (ready.has(db)) return;
  const found=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='driveo_v4'").first();
  if (!found) await db.batch(schema.split(';').map(s=>s.trim()).filter(Boolean).map(sql=>db.prepare(sql)));
  ready.add(db);
}
