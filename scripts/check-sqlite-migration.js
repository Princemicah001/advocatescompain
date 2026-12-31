'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { createSqlitePool, translateSql, splitSqlStatements, extractAddedColumns } = require('../sqlite-database');

async function main() {
  const schemaPath = path.join(__dirname, '..', 'schema.sql');
  const schema = require('node:fs').readFileSync(schemaPath, 'utf8');
  const statements = splitSqlStatements(schema);
  assert.ok(statements.length > 100, 'The canonical application schema must be split into executable statements.');
  const additions = extractAddedColumns(schema);
  assert.ok(additions.size >= 8, 'Schema additive columns must be collected and folded into fresh SQLite table definitions.');
  assert.ok(additions.get('cases').some(column => column.name === 'is_demo_data'), 'Fresh SQLite cases table must include later demo-data columns.');

  const castAndLock = translateSql('SELECT id FROM cases WHERE id::text=$1 FOR UPDATE');
  assert.doesNotMatch(castAndLock, /::|FOR UPDATE/i);
  assert.match(translateSql('SELECT id FROM cases WHERE id=ANY($1::text[])'), /IN\s*\(SELECT value FROM json_each\(\$1\)\)/i);
  assert.match(translateSql('SELECT id FROM case_documents WHERE id<>ALL($1::uuid[])'), /NOT IN\s*\(SELECT value FROM json_each\(\$1\)\)/i);
  assert.match(translateSql("SELECT NOW()-received_at<INTERVAL '7 days' FROM cases"), /julianday/i);
  assert.match(translateSql("SELECT json_agg(json_build_object('id',id)) FROM cases"), /json_group_array\(json_object/i);
  assert.match(translateSql("SELECT title FROM legal_sources WHERE search_text ILIKE $1"), /LIKE/i);
  assert.ok(translateSql("SELECT ts_rank(to_tsvector('english',COALESCE(search_text,'')),plainto_tsquery('english',$1)) FROM legal_sources").includes('CASE WHEN LOWER(COALESCE'), 'SQLite search ranking must translate COALESCE-based PostgreSQL full-text rank expressions.');
  assert.match(translateSql('WITH candidates AS (SELECT id FROM notifications) UPDATE notifications n SET status=\'sending\' FROM candidates c WHERE n.id=c.id RETURNING n.*'), /UPDATE notifications AS n/i);

  const pool = createSqlitePool(
    { SQLITE_DB_PATH: ':memory:', NODE_ENV: 'test' },
    { production: false, schemaPath }
  );
  try {
    const sqlite = pool.database;
    assert.equal(sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

    const trimmed = await pool.query("SELECT btrim('  ACC  ') AS value");
    assert.equal(trimmed.rows[0].value, 'ACC');

    const legalSeed = await pool.query("SELECT source_text FROM legal_sources WHERE source_url=$1", ['https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication']);
    assert.equal(legalSeed.rowCount, 1, 'The schema legal-source seed must initialise correctly.');
    assert.match(legalSeed.rows[0].source_text, /ADVOCATES ACT, No\. 18 of 1989/);

    const sequence = await pool.query("SELECT lpad(nextval('case_manual_intake_seq')::text,6,'0') AS reference");
    assert.equal(sequence.rows[0].reference, '000001');
    const sequenceNext = await pool.query("SELECT lpad(nextval('case_manual_intake_seq')::text,6,'0') AS reference");
    assert.equal(sequenceNext.rows[0].reference, '000002');

    await pool.query('CREATE TABLE adapter_alias_target(id INTEGER PRIMARY KEY,value TEXT);');
    sqlite.exec('CREATE TABLE adapter_alias_source(id INTEGER); INSERT INTO adapter_alias_source(id) VALUES(1); INSERT INTO adapter_alias_target(id,value) VALUES(1,\'before\');');
    const aliasUpdate = await pool.query("WITH candidates AS (SELECT id FROM adapter_alias_source) UPDATE adapter_alias_target n SET value='after' FROM candidates c WHERE n.id=c.id RETURNING n.*");
    assert.equal(aliasUpdate.rows[0].value, 'after', 'PostgreSQL UPDATE aliases and RETURNING aliases must be translated.');

    const milestoneColumns = sqlite.prepare('PRAGMA table_info(case_milestones)').all().map(column => column.name);
    assert.ok(milestoneColumns.includes('submitted_by') && milestoneColumns.includes('submitted_at') &&
      milestoneColumns.includes('verification_note_enc'),
      'Later case_milestones columns must be present in fresh SQLite schemas, after all column definitions and before table constraints.');

    const tables = sqlite.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get();
    assert.ok(Number(tables.count) >= 44, 'All ACC application tables must be created.');

    const staff = await pool.query(
      "INSERT INTO staff_users(full_name,email,password_hash,role,office,active) VALUES($1,$2,$3,'admin','Administration',TRUE) RETURNING id,active",
      ['SQLite Check Administrator', 'sqlite-check@example.invalid', 'not-a-real-password-hash']
    );
    assert.equal(staff.rowCount, 1);
    assert.match(staff.rows[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(staff.rows[0].active, true);

    await pool.query(
      "UPDATE staff_users SET preferences=COALESCE(preferences,'{}'::jsonb)||$2::jsonb WHERE id=$1 RETURNING preferences",
      [staff.rows[0].id, JSON.stringify({ email_notifications: false })]
    );
    const preferences = await pool.query('SELECT preferences FROM staff_users WHERE id=$1', [staff.rows[0].id]);
    assert.deepEqual(preferences.rows[0].preferences, {
      email_notifications: false,
      task_reminders: true,
      compact_layout: false
    }, 'PostgreSQL JSONB object merge must remain an object merge in SQLite.');

    const created = await pool.query(
      "INSERT INTO cases(reference,complaint_data_enc,ai_analysis) VALUES($1,$2,$3) RETURNING id,reference,status,ai_analysis,received_at",
      ['ACC-SQLITE-CHECK', 'encrypted-test-payload', JSON.stringify({ triage_score: 71 })]
    );
    assert.equal(created.rowCount, 1);
    assert.equal(created.rows[0].reference, 'ACC-SQLITE-CHECK');
    assert.equal(created.rows[0].status, 'Received');
    assert.deepEqual(created.rows[0].ai_analysis, { triage_score: 71 });

    const caseId = created.rows[0].id;
    await pool.query(
      "INSERT INTO case_events(case_id,event_type,description,metadata) VALUES($1,'SQLite test event','Adapter regression check',$2)",
      [caseId, JSON.stringify({ source: 'check', accepted: true })]
    );

    const anyResult = await pool.query(
      'SELECT event_type,metadata FROM case_events WHERE case_id=$1 AND event_type=ANY($2::text[])',
      [caseId, ['SQLite test event', 'not-present']]
    );
    assert.equal(anyResult.rowCount, 1);
    assert.deepEqual(anyResult.rows[0].metadata, { source: 'check', accepted: true });

    const aggregated = await pool.query(
      "SELECT json_agg(json_build_object('event_type',event_type,'description',description) ORDER BY created_at) AS event_history FROM case_events WHERE case_id=$1",
      [caseId]
    );
    assert.equal(aggregated.rows[0].event_history.length, 1);
    assert.equal(aggregated.rows[0].event_history[0].event_type, 'SQLite test event');

    const age = await pool.query(
      "SELECT CASE WHEN NOW()-received_at<INTERVAL '7 days' THEN 1 ELSE 0 END AS recent FROM cases WHERE id=$1",
      [caseId]
    );
    assert.equal(Number(age.rows[0].recent), 1);

    const filtered = await pool.query(
      "SELECT COUNT(*) FILTER(WHERE status='Received')::int AS received FROM cases"
    );
    assert.equal(Number(filtered.rows[0].received), 1);

    const locked = await pool.query(
      'SELECT id FROM cases WHERE id::text=$1 FOR UPDATE',
      [caseId]
    );
    assert.equal(locked.rowCount, 1);

    const update = await pool.query(
      "UPDATE cases SET summary=$2,updated_at=NOW() WHERE id=$1 RETURNING id,summary",
      [caseId, 'SQLite adapter update']
    );
    assert.equal(update.rowCount, 1);
    assert.equal(update.rows[0].summary, 'SQLite adapter update');

    const idleClient = await pool.connect();
    const idleResult = await idleClient.query('SELECT 1 AS alive');
    const concurrentResult = await pool.query('SELECT 2 AS alive');
    assert.equal(idleResult.rows[0].alive, 1);
    assert.equal(concurrentResult.rows[0].alive, 2, 'An idle PostgreSQL-style client must not block independent SQLite queries.');
    idleClient.release();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE cases SET summary='must roll back' WHERE id=$1", [caseId]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const persisted = await pool.query('SELECT summary FROM cases WHERE id=$1', [caseId]);
    assert.equal(persisted.rows[0].summary, 'SQLite adapter update');

    const outcome = await pool.query(
      "INSERT INTO case_outcomes(case_id,outcome_type,outcome_note_enc,recorded_by) VALUES($1,'complainant_withdrawal_approved','encrypted-outcome',$2) RETURNING id",
      [caseId, staff.rows[0].id]
    );
    assert.equal(outcome.rowCount, 1, 'The latest case outcome constraint must be applied to SQLite.');

    await pool.query(
      "INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'sqlite-check','case',$2,'{}')",
      [staff.rows[0].id, caseId]
    );
    assert.throws(() => sqlite.prepare("UPDATE audit_logs SET action='tampered'").run(),
      /immutable|Audit log/i, 'Audit log immutability must be enforced by SQLite triggers.');

    const appendOnlyTables = sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '%_append_only_update'"
    ).all();
    assert.ok(appendOnlyTables.length >= 7, 'Append-only event table protections must be installed.');

    const foreignKeys = sqlite.prepare('PRAGMA foreign_key_check').all();
    assert.equal(foreignKeys.length, 0);
    process.stdout.write('SQLite migration checks passed: schema, UUIDs, JSON, arrays, date SQL, transactions, latest checks and audit protections.\n');
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error('[SQLite migration checks] failed:', error.stack || error.message);
  process.exitCode = 1;
});
