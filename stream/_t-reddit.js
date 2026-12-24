const { db } = await import('./db.js');
const m = await import('./crawler/reddit.js');
const r = await m.runReddit();
console.log('RESULT', r);
console.log(db.query("select url,event,sport,source from streams where source like 'reddit:%' limit 8").all());