import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root } from './load-ts.mjs';

export function createDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(path.join(root, 'drizzle')).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(path.join(root, 'drizzle', file), 'utf8'));
  }
  function prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let bindings = {};
    return {
      bind(...values) { bindings = Object.fromEntries(values.map((value, index) => [`?${index + 1}`, value])); return this; },
      async first() { return stmt.get(bindings) ?? null; },
      async all() { return { results: stmt.all(bindings) }; },
      execute() {
        return stmt.columns().length
          ? { results: stmt.all(bindings), meta: { changes: 0 } }
          : { results: [], meta: { changes: Number(stmt.run(bindings).changes) } };
      },
      async run() { return this.execute(); },
    };
  }
  return { sqlite, db: { prepare, async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      // D1 serializes the entire transaction, including SELECT results.
      const result = statements.map((statement) => statement.execute());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } } };
}
