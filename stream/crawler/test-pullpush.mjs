// Smoke test: runPullpush against live backends, then verify DB writes.
import { db } from '../db.js';
import { runPullpush } from './pullpush.js';

console.log('=== runPullpush() ===');
const res = await runPullpush();
console.log('result:', JSON.stringify(res));

console.log('\n=== crawler streams in DB ===');
const rows = db.query(`SELECT id, url, type, event, sport, source, event_start, created_at FROM streams
  WHERE source IN ('arctic-shift','pullpush','reddit-oauth') AND deleted=0 ORDER BY id DESC LIMIT 30`).all();
console.log(rows.length + ' rows');
for (const r of rows) console.log(r.id, r.source, r.event, '|', r.url.slice(0, 80));

console.log('\n=== scraper log ===');
const logs = db.query(`SELECT source, found, new, detail, ts FROM scraper_log ORDER BY id DESC LIMIT 3`).all();
for (const l of logs) console.log(JSON.stringify(l));

console.log('\n=== comment cache entries ===');
const cache = db.query(`SELECT key, length(detail) as len, ts FROM http_cache WHERE key LIKE 'reddit:cl:%' ORDER BY ts DESC LIMIT 5`).all();
for (const c of cache) console.log(c.key, c.len + 'B');
process.exit(0);