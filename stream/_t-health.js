const { db } = await import('./db.js');
const { runHealth } = await import('./health.js');
// seed a small due batch: pick 40 iptv streams, force due
db.query("UPDATE streams SET next_check=0 WHERE source='iptv-org' LIMIT 40").run();
const r = await runHealth(40);
console.log('RESULT', r);
console.log(db.query("select status,count(*) n from streams where source='iptv-org' group by status").all());
console.log(db.query("select url,status,latency_ms,last_error from streams where source='iptv-org' and status='live' limit 5").all());