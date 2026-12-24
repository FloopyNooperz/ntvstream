// Offline test: stub fetch with fake Arctic Shift responses, verify parsing + DB writes.
const nowS = Math.floor(Date.now() / 1000);
const fakePosts = [
  { id: 'aaa111', title: '[Game Day] Kansas City Chiefs vs Buffalo Bills LIVE', selftext: 'Watch: https://streamer.st/embed/kc-buf', created_utc: nowS - 600, num_comments: 42 },
  { id: 'bbb222', title: 'NBA: Lakers vs Celtics 12/23 (HD)', selftext: '', created_utc: nowS - 3600, num_comments: 10 },
  { id: 'ccc333', title: 'Old game Raptors vs Warriors', selftext: 'https://dead.example/x.m3u8', created_utc: nowS - 9 * 3600, num_comments: 1 },
];
const fakeComments = {
  aaa111: { data: [{ body: 'backup: https://klipy.com/e/xyz123\nalso http://cdn.example.com/live/ts' }] },
  bbb222: { data: [{ body: 'https://streamer.st/embed/lal-bos' }] },
};
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('arctic-shift.photon-reddit.com/api/posts/search')) {
    const sub = u.match(/subreddit=([^&]+)/)[1];
    const posts = sub === 'NFLStreams' ? fakePosts : fakePosts.slice(0, 2).map((p) => ({ ...p, id: p.id + sub }));
    return new Response(JSON.stringify({ data: posts }), { status: 200 });
  }
  if (u.includes('arctic-shift.photon-reddit.com/api/comments/search')) {
    const link = u.match(/link_id=([^&]+)/)[1];
    return new Response(JSON.stringify(fakeComments[link] || { data: [] }), { status: 200 });
  }
  throw new Error('unexpected fetch: ' + u);
};

const { db } = await import('../db.js');
db.query('DELETE FROM streams WHERE source=?', 'arctic-shift').run();
db.query('DELETE FROM events WHERE name LIKE ? OR name LIKE ?', '%Chiefs vs Bills%', '%Lakers vs Celtics%').run();
const { runPullpush } = await import('./pullpush.js');

const res = await runPullpush();
console.log('result:', JSON.stringify(res));

const rows = db.query(`SELECT id, url, event, sport, source, event_start FROM streams WHERE source='arctic-shift' AND deleted=0 ORDER BY id`).all();
console.log(rows.length + ' stream rows:');
for (const r of rows) console.log(' ', r.id, r.event, '|', r.sport, '|', r.url);

const evts = db.query(`SELECT name, sport, start FROM events WHERE name LIKE '%Chiefs%' OR name LIKE '%Lakers%' OR name LIKE '%Raptors%'`).all();
console.log('events:', JSON.stringify(evts));
process.exit(0);