import { readFileSync } from 'node:fs';
import { openDatabase } from '../../src/sqlite.mjs';

const schema = readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8');

// Share only the schema text: each caller owns a fresh, empty in-memory store.
export function database(t) {
  const db = openDatabase();
  t.after(() => db.close());
  db.exec(schema);
  return db;
}
