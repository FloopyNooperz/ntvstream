import { db } from '../db.js';
db.query("DELETE FROM streams WHERE url IN ('https://streamer.st/embed/kc-buf','http://cdn.example.com/live/ts','https://streamer.st/embed/lal-bos') AND source='arctic-shift'").run();
db.query("DELETE FROM events WHERE name LIKE '%Chiefs vs Bills%' OR name LIKE '%Lakers vs Celtics%'").run();
console.log('cleaned');