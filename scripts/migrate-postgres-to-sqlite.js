'use strict';

require('dotenv').config();

const path = require('node:path');
const { Pool } = require('pg');
const { buildDatabasePoolConfig } = require('../database-config');
const { createSqlitePool } = require('../sqlite-database');

const quoteIdentifier = value => '"' + String(value).replace(/"/g, '""') + '"';

function normalizePgValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString().replace('T', ' ').replace('Z', '');
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value;
  if (typeof value === 'bigint') {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) return JSON.stringify(value);
  return value;
}

async function migrate() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL must point to the source PostgreSQL database for this one-time import.');
  }

  const production = process.env.NODE_ENV === 'production';
  const targetPath = String(process.env.SQLITE_DB_PATH || '').trim() ||
    (production ? '/var/data/acc.sqlite' : path.join(process.cwd(), 'data', 'acc.sqlite'));

  const source = new Pool(buildDatabasePoolConfig(process.env, { production }));
  const target = createSqlitePool(
    { ...process.env, SQLITE_DB_PATH: targetPath },
    { production, schemaPath: path.join(__dirname, '..', 'schema.sql') }
  );

  let transactionOpen = false;
  try {
    await source.query('SELECT 1');
    const sqlite = target.database;
    const targetTables = new Set(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
        .map(row => row.name)
    );
    const sourceTables = (await source.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
    )).rows.map(row => row.tablename);

    if (!sourceTables.length) throw new Error('The source PostgreSQL database has no public tables.');

    const nonEmptyTarget = [];
    let schemaSeedPresent = false;
    for (const table of targetTables) {
      const count = Number(sqlite.prepare('SELECT COUNT(*) AS count FROM ' + quoteIdentifier(table)).get().count);
      if (count <= 0) continue;
      if (table === 'legal_sources' && count === 1) {
        const seed = sqlite.prepare('SELECT source_url,citation,verification_status FROM legal_sources').get();
        schemaSeedPresent = !!seed &&
          seed.source_url === 'https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication' &&
          seed.citation === 'Advocates Act, No. 18 of 1989, sections 53–54 (Part X)' &&
          seed.verification_status === 'Pending';
        if (schemaSeedPresent) continue;
      }
      nonEmptyTarget.push({ table, count });
    }
    if (nonEmptyTarget.length) {
      throw new Error('The SQLite destination is not empty. No rows were changed. Existing data: ' +
        nonEmptyTarget.map(item => item.table + '=' + item.count).join(', '));
    }

    const columnCache = new Map();
    for (const table of targetTables) {
      columnCache.set(table, sqlite.prepare('PRAGMA table_info(' + quoteIdentifier(table) + ')').all().map(row => row.name));
    }

    sqlite.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
    transactionOpen = true;
    let copiedRows = 0;
    const summary = [];

    for (const table of sourceTables) {
      if (!targetTables.has(table)) {
        const count = Number((await source.query('SELECT COUNT(*)::bigint AS count FROM public.' + quoteIdentifier(table))).rows[0].count);
        if (count > 0) throw new Error('Source table "' + table + '" contains ' + count + ' rows but is absent from the SQLite schema.');
        continue;
      }

      const result = await source.query('SELECT * FROM public.' + quoteIdentifier(table));
      const sourceColumns = result.fields.map(field => field.name);
      const targetColumns = columnCache.get(table);
      if (table === 'legal_sources' && schemaSeedPresent && result.rows.some(row =>
        row.source_url === 'https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication' &&
        row.citation === 'Advocates Act, No. 18 of 1989, sections 53–54 (Part X)')) {
        sqlite.prepare('DELETE FROM legal_sources WHERE source_url=? AND citation=? AND verification_status=?')
          .run('https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication',
            'Advocates Act, No. 18 of 1989, sections 53–54 (Part X)', 'Pending');
      }
      const missingColumns = sourceColumns.filter(column => !targetColumns.includes(column));
      if (missingColumns.length) {
        throw new Error('SQLite schema is behind PostgreSQL for "' + table + '". Missing columns: ' + missingColumns.join(', '));
      }
      if (!result.rows.length) {
        summary.push({ table, rows: 0 });
        continue;
      }

      const insertSql = 'INSERT INTO ' + quoteIdentifier(table) + ' (' +
        sourceColumns.map(quoteIdentifier).join(',') + ') VALUES (' +
        sourceColumns.map(() => '?').join(',') + ')';
      const insert = sqlite.prepare(insertSql);
      for (const row of result.rows) {
        insert.run(...sourceColumns.map(column => normalizePgValue(row[column])));
      }

      const targetCount = Number(sqlite.prepare('SELECT COUNT(*) AS count FROM ' + quoteIdentifier(table)).get().count);
      const retainedSchemaSeed = table === 'legal_sources' && schemaSeedPresent &&
        !result.rows.some(row => row.source_url === 'https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication' &&
          row.citation === 'Advocates Act, No. 18 of 1989, sections 53–54 (Part X)');
      const expectedTargetCount = result.rows.length + (retainedSchemaSeed ? 1 : 0);
      if (targetCount !== expectedTargetCount) {
        throw new Error('Row-count mismatch for "' + table + '": PostgreSQL returned ' +
          result.rows.length + (retainedSchemaSeed ? ' plus the preserved local schema seed' : '') +
          ', SQLite contains ' + targetCount + '.');
      }
      copiedRows += result.rows.length;
      summary.push({ table, rows: result.rows.length });
      console.log('[sqlite migration]', table, result.rows.length);
    }

    // Preserve the next generated Registry/evidence references after importing existing records.
    for (const sequenceName of ['case_manual_intake_seq', 'case_evidence_ref_seq']) {
      const state = await source.query('SELECT last_value, is_called FROM public.' + quoteIdentifier(sequenceName));
      const row = state.rows[0];
      const currentValue = Number(row.is_called ? row.last_value : Number(row.last_value) - 1);
      sqlite.prepare('INSERT INTO acc_pg_sequences(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value')
        .run(sequenceName, currentValue);
    }

    const foreignKeyErrors = sqlite.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyErrors.length) {
      throw new Error('Foreign-key validation failed before import commit: ' + JSON.stringify(foreignKeyErrors.slice(0, 10)));
    }
    const integrity = sqlite.prepare('PRAGMA integrity_check').get();
    if (integrity.integrity_check !== 'ok') {
      throw new Error('SQLite integrity check failed: ' + integrity.integrity_check);
    }

    sqlite.exec('COMMIT;');
    transactionOpen = false;
    sqlite.exec('PRAGMA foreign_keys=ON;');
    try { sqlite.exec('PRAGMA wal_checkpoint(FULL);'); } catch { /* SQLite may already have checkpointed. */ }
    console.log('[sqlite migration] completed');
    console.log(JSON.stringify({
      destination: targetPath,
      sourceTables: sourceTables.length,
      copiedTables: summary.length,
      copiedRows,
      integrity: integrity.integrity_check,
      foreignKeyViolations: foreignKeyErrors.length,
      tables: summary
    }, null, 2));
  } catch (error) {
    if (transactionOpen) {
      try { target.database.exec('ROLLBACK;'); } catch { /* Preserve the original migration error. */ }
    }
    throw error;
  } finally {
    await Promise.allSettled([source.end(), target.end()]);
  }
}

migrate().catch(error => {
  console.error('[sqlite migration] aborted:', error.message);
  process.exitCode = 1;
});
