// SQLite layer for the stream discovery + health-check service (bun:sqlite).
import { Database } from 'bun:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url), '..'));
export const DB_PATH = process.env.STREAMS_DB || path.join(ROOT, 'streams.db');

export const db = new Database(DB_PATH, { create: true });
db.exec('PRAGMA journal_mode=WAL;');
db.exec('PRAGMA synchronous=NORMAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS streams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL UNIQUE,
  type TEXT,
  event TEXT,
  sport TEXT,
  resolution TEXT,
  source TEXT,
  tier TEXT,
  status TEXT DEFAULT 'unknown',
  latency_ms INTEGER,
  event_start INTEGER DEFAULT 0,
  event_end INTEGER DEFAULT 0,
  last_seen_alive INTEGER DEFAULT 0,
  last_checked INTEGER DEFAULT 0,
  checks INTEGER DEFAULT 0,
  fails INTEGER DEFAULT 0,
  backoff_level INTEGER DEFAULT 0,
  next_check INTEGER DEFAULT 0,
  last_error TEXT,
  deleted INTEGER DEFAULT 0,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_streams_event ON streams(event);
CREATE INDEX IF NOT EXISTS idx_streams_status ON streams(status);
CREATE INDEX IF NOT EXISTS idx_streams_next ON streams(next_check);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  sport TEXT,
  start INTEGER DEFAULT 0,
  end INTEGER DEFAULT 0,
  live INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS meter (
  subsystem TEXT,
  day TEXT,
  bytes_in INTEGER DEFAULT 0,
  bytes_out INTEGER DEFAULT 0,
  PRIMARY KEY (subsystem, day)
);

CREATE TABLE IF NOT EXISTS clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id INTEGER,
  ts INTEGER
);

CREATE TABLE IF NOT EXISTS scraper_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,
  ts INTEGER,
  found INTEGER DEFAULT 0,
  new INTEGER DEFAULT 0,
  purged INTEGER DEFAULT 0,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS http_cache (
  key TEXT PRIMARY KEY,
  etag TEXT,
  last_modified TEXT,
  detail TEXT,
  ts INTEGER
);

CREATE TABLE IF NOT EXISTS stream_headers (
  stream_id INTEGER PRIMARY KEY,
  referrer TEXT,
  ua TEXT
);
`);

// Migrations for pre-existing DBs (ignore if column already present).
for (const sql of [
  'ALTER TABLE streams ADD COLUMN last_error TEXT',
  'ALTER TABLE events ADD COLUMN live INTEGER DEFAULT 0',
  'ALTER TABLE http_cache ADD COLUMN detail TEXT',
]) {
  try { db.exec(sql); } catch {}
}

const now = () => Math.floor(Date.now() / 1000);
const today = () => new Date().toISOString().slice(0, 10);

// Insert or update a stream by normalized URL. Returns { id, isNew }.
export function upsertStream({ url, type, event, sport, resolution, source, event_start = 0, event_end = 0, referrer, ua }) {
  const existing = db.query('SELECT id FROM streams WHERE url = ? AND deleted = 0').get(url);
  if (existing) {
    db.query(`UPDATE streams SET type=COALESCE(?,type), event=COALESCE(?,event), sport=COALESCE(?,sport),
      resolution=COALESCE(?,resolution), source=COALESCE(?,source),
      event_start=CASE WHEN ? THEN event_start ELSE COALESCE(NULLIF(?,0),event_start) END,
      event_end=CASE WHEN ? THEN event_end ELSE COALESCE(NULLIF(?,0),event_end) END
      WHERE id=?`).run(type, event, sport, resolution, source, event_start ? 1 : 0, event_start, event_end ? 1 : 0, event_end, existing.id);
    if (referrer || ua) setHeaders(existing.id, referrer, ua);
    return { id: existing.id, isNew: false };
  }
  const r = db.query(`INSERT INTO streams (url,type,event,sport,resolution,source,tier,status,event_start,event_end,last_checked,checks,fails,backoff_level,next_check,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,0,0,0,0,?,?)`).run(url, type || null, event || null, sport || null, resolution || null, source || null, null, 'unknown', event_start || 0, event_end || 0, now(), now());
  const id = Number(r.lastInsertRowid);
  if (referrer || ua) setHeaders(id, referrer, ua);
  return { id, isNew: true };
}

export function setHeaders(streamId, referrer, ua) {
  db.query(`INSERT INTO stream_headers (stream_id,referrer,ua) VALUES (?,?,?)
    ON CONFLICT(stream_id) DO UPDATE SET referrer=COALESCE(?,referrer), ua=COALESCE(?,ua)`)
    .run(streamId, referrer || null, ua || null, referrer, ua);
}

export function getHeaders(streamId) {
  return db.query('SELECT referrer,ua FROM stream_headers WHERE stream_id=?').get(streamId) || {};
}

export function getStream(id) {
  return db.query('SELECT * FROM streams WHERE id=? AND deleted=0').get(id);
}

export function getStreamByUrl(url) {
  return db.query('SELECT * FROM streams WHERE url=? AND deleted=0').get(url);
}

// Mark a probe result. tier/latency supplied by caller.
export function markAlive(s, { tier, latency_ms }) {
  db.query(`UPDATE streams SET status='alive', tier=COALESCE(?,tier), latency_ms=?, last_seen_alive=?, last_checked=?,
    checks=checks+1, fails=0, backoff_level=0, next_check=? WHERE id=?`)
    .run(tier || null, latency_ms ?? null, now(), now(), now() + 120, s.id);
}

export function markDead(s) {
  // backoff ladder: 0->10m, 1->30m, 2->2h, 3->6h
  const ladder = [600, 1800, 7200, 21600];
  const lvl = Math.min(s.backoff_level + 1, 3);
  const delay = ladder[lvl - 1];
  db.query(`UPDATE streams SET status='dead', fails=fails+1, last_checked=?, backoff_level=?, next_check=? WHERE id=?`)
    .run(now(), lvl, now() + delay, s.id);
  if (lvl >= 3 && s.fails + 1 >= 6) {
    // after 6 total fails at max backoff, purge
    db.query('UPDATE streams SET deleted=1 WHERE id=?').run(s.id);
    return { purged: true };
  }
  return { purged: false };
}

export function recordMeter(subsystem, bytesIn = 0, bytesOut = 0) {
  const day = today();
  db.query(`INSERT INTO meter (subsystem,day,bytes_in,bytes_out) VALUES (?,?,?,?)
    ON CONFLICT(subsystem,day) DO UPDATE SET bytes_in=bytes_in+excluded.bytes_in, bytes_out=bytes_out+excluded.bytes_out`)
    .run(subsystem, day, bytesIn, bytesOut);
}

export function logScraper(source, found, nw, purged, detail = '') {
  db.query('INSERT INTO scraper_log (source,ts,found,new,purged,detail) VALUES (?,?,?,?,?,?)')
    .run(source, now(), found, nw, purged, detail);
}

export function recordClick(streamId) {
  db.query('INSERT INTO clicks (stream_id,ts) VALUES (?,?)').run(streamId, now());
}

export function recentlyClickedIds(minutes = 10) {
  const cutoff = now() - minutes * 60;
  return db.query('SELECT DISTINCT stream_id FROM clicks WHERE ts >= ?').all(cutoff).map((r) => r.stream_id);
}

export function upsertEvent({ name, sport, start = 0, end = 0 }) {
  if (!name) return;
  db.query(`INSERT INTO events (name,sport,start,end) VALUES (?,?,?,?)
    ON CONFLICT(name) DO UPDATE SET sport=COALESCE(?,sport), start=CASE WHEN ? THEN start ELSE COALESCE(NULLIF(?,0),start) END, end=CASE WHEN ? THEN end ELSE COALESCE(NULLIF(?,0),end) END`)
    .run(name, sport, start, end, sport, start ? 1 : 0, start, end ? 1 : 0, end);
}

export { now, today };