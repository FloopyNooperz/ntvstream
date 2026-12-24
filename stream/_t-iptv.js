const { db } = await import('./db.js');
db.query('delete from http_cache').run();
const m = await import('./crawler/iptv.js');
const r = await m.runIptv();
console.log('RESULT', r);
console.log('streams', db.query('select count(*) n from streams').get().n, 'events', db.query('select count(*) n from events').get().n);
console.log(db.query("select url,type,sport,resolution,event from streams where source='iptv-org' limit 5").all());