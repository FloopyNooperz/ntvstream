// Bandwidth meter: per-subsystem daily bytes_in/bytes_out (table in db.js), plus a today() summary.
import { db } from './db.js';

const today = () => new Date().toISOString().slice(0, 10);

export function summary() {
  const day = today();
  const rows = db.query('SELECT subsystem, bytes_in, bytes_out FROM meter WHERE day=?').all(day);
  const out = { day, total_in: 0, total_out: 0, by: {} };
  for (const r of rows) {
    out.by[r.subsystem] = { in: r.bytes_in, out: r.bytes_out };
    out.total_in += r.bytes_in;
    out.total_out += r.bytes_out;
  }
  return out;
}

// Yesterday's rollup kept for 7 days then dropped.
export function rollup() {
  db.query("DELETE FROM meter WHERE day < date('now','-7 day')").run();
}

export function fmt(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
  return (bytes / 1073741824).toFixed(2) + ' GB';
}