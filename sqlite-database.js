'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const UUID_DEFAULT = "(lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',abs(random()) % 4 + 1,1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6))))";

class AsyncMutex {
  constructor() { this.tail = Promise.resolve(); }
  async acquire() {
    let unlock;
    const gate = new Promise(resolve => { unlock = resolve; });
    const previous = this.tail;
    this.tail = previous.then(() => gate);
    await previous;
    let released = false;
    return () => { if (!released) { released = true; unlock(); } };
  }
}

function splitSqlStatements(source) {
  const statements = [];
  let start = 0, quote = null, dollarQuote = null, lineComment = false, blockComment = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i += 1; }
      continue;
    }
    if (dollarQuote) {
      if (source.startsWith(dollarQuote, i)) { i += dollarQuote.length - 1; dollarQuote = null; }
      continue;
    }
    if (quote) {
      if (ch === quote) {
        if (next === quote) { i += 1; continue; }
        quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-') { lineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '$') {
      const match = source.slice(i).match(/^\$[A-Za-z_0-9]*\$/);
      if (match) { dollarQuote = match[0]; i += dollarQuote.length - 1; continue; }
    }
    if (ch === ';') {
      const statement = source.slice(start, i).trim();
      if (statement) statements.push(statement);
      start = i + 1;
    }
  }
  const tail = source.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function findMatchingParen(source, openIndex) {
  let depth = 0, quote = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (quote) {
      if (ch === quote) {
        if (next === quote) { i += 1; continue; }
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    if (ch === ')') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function splitTopLevel(source) {
  const parts = [];
  let start = 0, depth = 0, quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (quote) {
      if (ch === quote) {
        if (next === quote) { i += 1; continue; }
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) { parts.push(source.slice(start, i).trim()); start = i + 1; }
  }
  const tail = source.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractSchemaMetadata(schema) {
  const booleanColumns = new Set(), jsonColumns = new Set(), tableColumns = new Map();
  const createTable = /CREATE TABLE IF NOT EXISTS\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s*\(/gi;
  let match;
  while ((match = createTable.exec(schema))) {
    const open = schema.indexOf('(', match.index), close = findMatchingParen(schema, open);
    if (close < 0) continue;
    const table = match[1].toLowerCase(), columns = new Set();
    for (const definition of splitTopLevel(schema.slice(open + 1, close))) {
      const column = definition.match(/^\s*["\x60]?([A-Za-z_][\w]*)["\x60]?\s+([A-Za-z_][\w]*)/);
      if (!column || /^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)$/i.test(column[1])) continue;
      const name = column[1].toLowerCase(), type = column[2].toUpperCase();
      columns.add(name);
      if (type === 'BOOLEAN') booleanColumns.add(name);
      if (type === 'JSON' || type === 'JSONB') jsonColumns.add(name);
    }
    tableColumns.set(table, columns);
    createTable.lastIndex = close + 1;
  }
  for (const alter of schema.matchAll(/ALTER TABLE\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+ADD COLUMN IF NOT EXISTS\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+([A-Za-z_][\w]*)(?:\s|$)/gi)) {
    const table = alter[1].toLowerCase(), name = alter[2].toLowerCase();
    const type = alter[3].toUpperCase();
    if (type === 'BOOLEAN') booleanColumns.add(name);
    if (type === 'JSON' || type === 'JSONB') jsonColumns.add(name);
    if (tableColumns.has(table)) tableColumns.get(table).add(name);
  }
  return { booleanColumns, jsonColumns, tableColumns };
}

function extractAddedChecks(schema) {
  const checks = new Map();
  const pattern = /ALTER TABLE\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+ADD CONSTRAINT\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+CHECK\s*\(/gi;
  let match;
  while ((match = pattern.exec(schema))) {
    const open = schema.indexOf('(', pattern.lastIndex - 1), close = findMatchingParen(schema, open);
    if (close < 0) continue;
    const table = match[1].toLowerCase();
    const item = { name: match[2], expression: schema.slice(open + 1, close).trim() };
    if (!checks.has(table)) checks.set(table, []);
    checks.get(table).push(item);
    pattern.lastIndex = close + 1;
  }
  return checks;
}

function applyMigratedChecks(statement, table, checks) {
  const updates = checks.get(table);
  if (!updates?.length) return statement;
  const open = statement.indexOf('('), close = findMatchingParen(statement, open);
  if (open < 0 || close < 0) return statement;
  const definitions = splitTopLevel(statement.slice(open + 1, close));
  for (const item of updates) {
    const column = item.expression.match(/^\s*["\x60]?([A-Za-z_][\w]*)["\x60]?\s+/)?.[1]?.toLowerCase();
    let replaced = false;
    if (column) {
      const index = definitions.findIndex(definition => new RegExp('^\\s*["\x60]?' + column + '["\x60]?\\s+', 'i').test(definition));
      if (index >= 0) {
        const definition = definitions[index], checkStart = definition.search(/\bCHECK\s*\(/i);
        if (checkStart >= 0) {
          const openCheck = definition.indexOf('(', checkStart), closeCheck = findMatchingParen(definition, openCheck);
          if (closeCheck >= 0) {
            definitions[index] = definition.slice(0, checkStart) + 'CHECK (' + item.expression + ')' + definition.slice(closeCheck + 1);
            replaced = true;
          }
        }
      }
    }
    if (!replaced && !definitions.some(definition => definition.includes(item.name))) {
      definitions.push('CONSTRAINT "' + item.name + '" CHECK (' + item.expression + ')');
    }
  }
  return statement.slice(0, open + 1) + '\n  ' + definitions.join(',\n  ') + '\n' + statement.slice(close);
}

function transformSchemaSql(statement) {
  let sql = statement.trim().replace(/;\s*$/, '');
  sql = sql.replace(/\$([A-Za-z_][A-Za-z_0-9]*)\$([\s\S]*?)\$\1\$/g, (match, tag, body) => "'" + body.replace(/'/g, "''") + "'");
  sql = sql.replace(/\bBIGSERIAL\s+PRIMARY\s+KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT');
  sql = sql.replace(/\bSERIAL\s+PRIMARY\s+KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT');
  sql = sql.replace(/\bBIGSERIAL\b/gi, 'INTEGER').replace(/\bSERIAL\b/gi, 'INTEGER');
  sql = sql.replace(/\bTIMESTAMPTZ\b/gi, 'TEXT');
  sql = sql.replace(/\bTIMESTAMP\s+WITH\s+TIME\s+ZONE\b/gi, 'TEXT');
  sql = sql.replace(/\bTIMESTAMP\s+WITHOUT\s+TIME\s+ZONE\b/gi, 'TEXT');
  sql = sql.replace(/\bTIMESTAMP\b/gi, 'TEXT').replace(/\bUUID\b/gi, 'TEXT');
  sql = sql.replace(/\bJSONB?\b/gi, 'TEXT').replace(/\bBYTEA\b/gi, 'BLOB').replace(/\bINET\b/gi, 'TEXT');
  sql = sql.replace(/\bDOUBLE\s+PRECISION\b/gi, 'REAL');
  sql = sql.replace(/\bDEFAULT\s+gen_random_uuid\s*\(\s*\)/gi, 'DEFAULT ' + UUID_DEFAULT);
  sql = sql.replace(/\bDEFAULT\s+NOW\s*\(\s*\)/gi, 'DEFAULT CURRENT_TIMESTAMP');
  sql = sql.replace(/::\s*(?:jsonb?|uuid|text|integer|int|bigint|numeric|boolean|timestamptz|timestamp)\b/gi, '');
  sql = sql.replace(/\bUSING\s+GIN\s*\(\s*to_tsvector\s*\(\s*'english'\s*,\s*([A-Za-z_][\w.]*)\s*\)\s*\)/gi, '($1)');
  sql = sql.replace(/\bUSING\s+GIN\s*\(/gi, '(');
  return sql;
}

function extractAddedColumns(schema) {
  const columns = new Map();
  const pattern = /ALTER TABLE\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+ADD COLUMN IF NOT EXISTS\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+([\s\S]*?)(?=;|$)/gim;
  for (const match of schema.matchAll(pattern)) {
    const table = match[1].toLowerCase();
    if (!columns.has(table)) columns.set(table, []);
    columns.get(table).push({ name: match[2], definition: match[3].trim() });
  }
  return columns;
}

function applyAddedColumnsToCreate(statement, table, additions) {
  const columns = additions.get(table) || [];
  if (!columns.length) return statement;
  const open = statement.indexOf('('), close = findMatchingParen(statement, open);
  if (open < 0 || close < 0) return statement;
  const definitions = splitTopLevel(statement.slice(open + 1, close));
  const existing = new Set(definitions.map(item => item.match(/^\s*["\x60]?([A-Za-z_][\w]*)["\x60]?\s+/)?.[1]?.toLowerCase()).filter(Boolean));
  // SQLite requires all column definitions to precede table-level constraints.
  // PostgreSQL permits later ADD COLUMN statements after UNIQUE/FOREIGN KEY
  // declarations, so insert migrated columns before the first table constraint.
  let insertionIndex = definitions.findIndex(item =>
    /^\s*(?:CONSTRAINT\b|PRIMARY\s+KEY\b|UNIQUE\s*\(|FOREIGN\s+KEY\b|CHECK\s*\()/i.test(item)
  );
  if (insertionIndex < 0) insertionIndex = definitions.length;
  for (const column of columns) {
    if (existing.has(column.name.toLowerCase())) continue;
    definitions.splice(insertionIndex, 0, '"' + column.name + '" ' + column.definition);
    insertionIndex += 1;
    existing.add(column.name.toLowerCase());
  }
  return statement.slice(0, open + 1) + '\n  ' + definitions.join(',\n  ') + '\n' + statement.slice(close);
}

function applySqliteSchema(db, schemaPath) {
  const schema = fs.readFileSync(schemaPath, 'utf8');
  const metadata = extractSchemaMetadata(schema), checks = extractAddedChecks(schema), additions = extractAddedColumns(schema);
  for (let statement of splitSqlStatements(schema)) {
    statement = statement.replace(/^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/\s*))+/,'').trim();
    const sql = statement.trim();
    if (!sql) continue;
    if (/^(DO\b|CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b|DROP\s+TRIGGER\b|CREATE\s+TRIGGER\b|CREATE\s+EXTENSION\b|CREATE\s+SEQUENCE\b|DROP\s+SEQUENCE\b)/i.test(sql)) continue;
    if (/^ALTER TABLE\b[\s\S]*\bDROP CONSTRAINT\b/i.test(sql)) continue;
    if (/^ALTER TABLE\b[\s\S]*\bADD CONSTRAINT\b/i.test(sql)) continue;
    const addColumn = sql.match(/^ALTER TABLE\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+ADD COLUMN IF NOT EXISTS\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s+([\s\S]+)$/i);
    if (addColumn) {
      const [, table, column, definition] = addColumn;
      const existing = db.prepare('PRAGMA table_info("' + table + '")').all();
      if (existing.some(item => item.name.toLowerCase() === column.toLowerCase())) continue;
      statement = 'ALTER TABLE "' + table + '" ADD COLUMN "' + column + '" ' + definition;
    } else {
      const createTable = sql.match(/^CREATE TABLE IF NOT EXISTS\s+["\x60]?([A-Za-z_][\w]*)["\x60]?\s*\(/i);
      if (createTable) {
        const table = createTable[1].toLowerCase();
        const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
        if (!exists) statement = applyAddedColumnsToCreate(statement, table, additions);
        statement = applyMigratedChecks(statement, table, checks);
      }
    }
    const translated = transformSchemaSql(statement);
    try { db.exec(translated); }
    catch (error) {
      error.message = 'SQLite schema migration failed: ' + error.message + '\nStatement: ' + translated.slice(0, 500);
      throw error;
    }
  }
  installIntegrityTriggers(db, schema, metadata.tableColumns);
  return metadata;
}

function installIntegrityTriggers(db, schema, tableColumns) {
  const appendOnlyTables = new Set();
  const triggerPattern = /CREATE TRIGGER\s+([A-Za-z_][\w]*)[\s\S]{0,180}?\bON\s+([A-Za-z_][\w]*)[\s\S]{0,180}?EXECUTE FUNCTION\s+acc_reject_append_only_mutation\s*\(/gi;
  let match;
  while ((match = triggerPattern.exec(schema))) appendOnlyTables.add(match[2].toLowerCase());
  for (const table of appendOnlyTables) {
    const safe = table.replace(/[^A-Za-z0-9_]/g, '');
    db.exec('CREATE TRIGGER IF NOT EXISTS "' + safe + '_append_only_update" BEFORE UPDATE ON "' + safe + '" BEGIN SELECT RAISE(ABORT, \'This audit history is append-only.\'); END;');
    db.exec('CREATE TRIGGER IF NOT EXISTS "' + safe + '_append_only_delete" BEFORE DELETE ON "' + safe + '" BEGIN SELECT RAISE(ABORT, \'This audit history is append-only.\'); END;');
  }
  const auditColumns = [...(tableColumns.get('audit_logs') || [])].filter(name => name !== 'actor_id');
  const changed = auditColumns.map(name => 'NEW."' + name + '" IS NOT OLD."' + name + '"').join(' OR ');
  const updateCondition = [changed, '(OLD.actor_id IS NULL AND NEW.actor_id IS NOT NULL)',
    '(OLD.actor_id IS NOT NULL AND NEW.actor_id IS NOT NULL AND NEW.actor_id <> OLD.actor_id)'].filter(Boolean).join(' OR ');
  db.exec('CREATE TRIGGER IF NOT EXISTS audit_logs_protect_update BEFORE UPDATE ON audit_logs WHEN ' + updateCondition +
    " BEGIN SELECT RAISE(ABORT, 'Audit log records are immutable except for actor anonymisation on account deletion.'); END;");
  db.exec("CREATE TRIGGER IF NOT EXISTS audit_logs_protect_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'Audit log records cannot be deleted.'); END;");
}

function parseDate(value) {
  if (value === null || value === undefined) return null;
  let source = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(source)) source = source.replace(' ', 'T') + 'Z';
  const date = new Date(source);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(date, pattern) {
  if (!date) return null;
  const pad = n => String(n).padStart(2, '0');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const fullMonths = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const tokens = { YYYY:String(date.getUTCFullYear()), YY:String(date.getUTCFullYear()).slice(-2),
    MM:pad(date.getUTCMonth()+1), DD:pad(date.getUTCDate()), Mon:months[date.getUTCMonth()],
    Month:fullMonths[date.getUTCMonth()], HH24:pad(date.getUTCHours()), MI:pad(date.getUTCMinutes()), SS:pad(date.getUTCSeconds()) };
  return String(pattern || 'YYYY-MM-DD').replace(/YYYY|Month|Mon|YY|MM|DD|HH24|MI|SS/g, token => tokens[token]);
}

function registerSqlFunctions(db) {
  db.function('gen_random_uuid', () => crypto.randomUUID());
  db.function('now', () => new Date().toISOString().replace('T', ' ').replace('Z', ''));
  db.function('pg_try_advisory_lock', () => 1);
  db.function('nextval', name => Number(db.prepare('INSERT INTO acc_pg_sequences(name,value) VALUES(?,1) ON CONFLICT(name) DO UPDATE SET value=value+1 RETURNING value').get(String(name)).value));
  db.function('lpad', (value, width, fill) => String(value ?? '').padStart(Math.max(0, Number(width) || 0), String(fill || ' ').slice(0, 1)));
  db.function('btrim', { varargs: true }, (...args) => {
    if (args[0] === null || args[0] === undefined) return null;
    const value = String(args[0]);
    const chars = String(args.length > 1 && args[1] !== null ? args[1] : ' ');
    if (!chars) return value;
    const set = new Set(Array.from(chars));
    let start = 0, end = value.length;
    while (start < end && set.has(value[start])) start += 1;
    while (end > start && set.has(value[end - 1])) end -= 1;
    return value.slice(start, end);
  });
  db.function('hashtext', value => {
    let hash = 0;
    for (const char of String(value ?? '')) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
    return hash;
  });
  db.function('pg_advisory_unlock', () => 1);
  db.function('jsonb_concat', (left, right) => {
    const parse = value => {
      if (value === null || value === undefined) return null;
      return typeof value === 'string' ? JSON.parse(value) : value;
    };
    const a = parse(left), b = parse(right);
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      return JSON.stringify({ ...a, ...b });
    }
    const leftItems = Array.isArray(a) ? a : [a];
    const rightItems = Array.isArray(b) ? b : [b];
    return JSON.stringify([...leftItems, ...rightItems]);
  });
  db.function('to_timestamp', seconds => {
    const date = new Date(Number(seconds) * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().replace('T', ' ').replace('Z', '');
  });
  db.function('date_trunc', (unit, value) => {
    const date = parseDate(value);
    if (!date) return null;
    const part = String(unit || '').toLowerCase();
    if (part === 'year') date.setUTCMonth(0, 1);
    else if (part === 'quarter') date.setUTCMonth(Math.floor(date.getUTCMonth() / 3) * 3, 1);
    else if (part === 'month') date.setUTCDate(1);
    else if (part === 'week') date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    else if (part === 'hour') date.setUTCMinutes(0, 0, 0);
    else if (part === 'minute') date.setUTCSeconds(0, 0);
    else if (part === 'second') date.setUTCMilliseconds(0);
    if (!['hour','minute','second'].includes(part)) date.setUTCHours(0, 0, 0, 0);
    return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '');
  });
  db.function('to_char', (value, pattern) => formatDate(parseDate(value), pattern));
  db.function('greatest', { varargs: true }, (...values) => values.filter(v => v !== null && v !== undefined).sort((a,b) => a > b ? 1 : a < b ? -1 : 0).at(-1) ?? null);
  db.function('least', { varargs: true }, (...values) => values.filter(v => v !== null && v !== undefined).sort((a,b) => a > b ? -1 : a < b ? 1 : 0).at(-1) ?? null);
}

function translateSql(input) {
  let sql = String(input || '').trim();
  sql = sql.replace(/SELECT\s+DISTINCT\s+ON\s*\(\s*case_id\s*\)\s*overall_score\s*,\s*case_id\s*,\s*created_at\s+FROM\s+case_scores\s+ORDER BY\s+case_id\s*,\s*created_at\s+DESC/gi,
    'SELECT overall_score,case_id,created_at FROM (SELECT overall_score,case_id,created_at,ROW_NUMBER() OVER(PARTITION BY case_id ORDER BY created_at DESC) AS __sqlite_rank FROM case_scores) WHERE __sqlite_rank=1');
  const searchable = "(?:[A-Za-z_][\\w.]*|COALESCE\\(\\s*[A-Za-z_][\\w.]*\\s*,\\s*''\\s*\\))";
  sql = sql.replace(new RegExp("to_tsvector\\(\\s*'english'\\s*,\\s*(" + searchable + ")\\s*\\)\\s*@@\\s*plainto_tsquery\\(\\s*'english'\\s*,\\s*(\\$[0-9]+)\\s*\\)", 'gi'),
    "LOWER(COALESCE($1,'')) LIKE '%' || LOWER($2) || '%'");
  sql = sql.replace(
    /ts_rank\s*\(\s*to_tsvector\s*\(\s*'english'\s*,\s*((?:[A-Za-z_][\w.]*|COALESCE\([^()]*\)))\s*\)\s*,\s*plainto_tsquery\s*\(\s*'english'\s*,\s*(\$\d+)\s*\)\s*\)/gi,
    "CASE WHEN LOWER(COALESCE($1,'')) LIKE '%' || LOWER($2) || '%' THEN 1 ELSE 0 END"
  );
  sql = sql.replace(/([<>]=?|=)\s*ANY\s*\(\s*(\$\d+)(?:\s*::\s*[A-Za-z_][\w]*(?:\[\])?)?\s*\)/gi,
    (match, operator, parameter) => operator === '=' ? ' IN (SELECT value FROM json_each(' + parameter + '))' : ' NOT IN (SELECT value FROM json_each(' + parameter + '))');
  sql = sql.replace(/<>\s*ALL\s*\(\s*(\$\d+)(?:\s*::\s*[A-Za-z_][\w]*(?:\[\])?)?\s*\)/gi,
    (match, parameter) => ' NOT IN (SELECT value FROM json_each(' + parameter + '))');
  sql = sql.replace(/NOW\s*\(\s*\)\s*\+\s*\(\s*(\$\d+)\s*\*\s*INTERVAL\s*'1\s+minute'\s*\)/gi,
    "datetime('now', '+' || CAST($1 AS TEXT) || ' minutes')");
  sql = sql.replace(/NOW\s*\(\s*\)\s*-\s*([A-Za-z_][\w.]*)\s*<\s*INTERVAL\s*'(\d+)\s+(days?|months?|years?|hours?|minutes?)'/gi,
    (match, column, amount, unit) => '(julianday(\'now\') - julianday(' + column + ')) < ' +
      (Number(amount) * (unit.toLowerCase().startsWith('month') ? 30 : unit.toLowerCase().startsWith('year') ? 365 : unit.toLowerCase().startsWith('hour') ? 1/24 : unit.toLowerCase().startsWith('minute') ? 1/1440 : 1)));
  sql = sql.replace(/NOW\s*\(\s*\)\s*([+-])\s*INTERVAL\s*'(\d+)\s+(days?|months?|years?|hours?|minutes?)'/gi,
    (match, sign, amount, unit) => "datetime('now', '" + sign + amount + ' ' + unit + "')");
  sql = sql.replace(/EXTRACT\s*\(\s*EPOCH\s+FROM\s*\(\s*([A-Za-z_][\w.]*)\s*-\s*([A-Za-z_][\w.]*)\s*\)\s*\)/gi,
    '((julianday($1) - julianday($2)) * 86400.0)');
  sql = sql.replace(
    /COALESCE\(\s*([A-Za-z_][\w.]*)\s*,\s*'\{\}'\s*(?:::jsonb?)?\s*\)\s*\|\|\s*(\$\d+)(?:\s*::\s*jsonb?)?/gi,
    "jsonb_concat(COALESCE($1,'{}'),$2)"
  );
  sql = sql.replace(/\bjson_agg\s*\(/gi, 'json_group_array(').replace(/\bjson_build_object\s*\(/gi, 'json_object(');
  sql = sql.replace(/\bUPDATE\s+([A-Za-z_][\w]*)\s+([A-Za-z_][\w]*)\s+SET\b/gi, 'UPDATE $1 AS $2 SET');
  sql = sql.replace(/\bILIKE\b/gi, 'LIKE');
  sql = sql.replace(/\s+FOR\s+UPDATE(?:\s+OF\s+[A-Za-z_][\w]*(?:\s*,\s*[A-Za-z_][\w]*)*)?(?:\s+SKIP\s+LOCKED)?/gi, '');
  sql = sql.replace(/\bRETURNING\s+[A-Za-z_][\w]*\.\*/gi, 'RETURNING *');
  sql = sql.replace(/::\s*(?:uuid|text|integer|int|bigint|numeric|boolean|jsonb?|timestamptz|timestamp)(?:\s*\[\])?/gi, '');
  return sql;
}

function normalizeBinding(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString().replace('T', ' ').replace('Z', '');
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value;
  if (typeof value === 'bigint') return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) return JSON.stringify(value);
  return value;
}

function buildNamedBindings(sql, values) {
  const bindings = {};
  for (const match of sql.matchAll(/\$(\d+)/g)) {
    const index = Number(match[1]), name = '$' + index;
    if (!Object.prototype.hasOwnProperty.call(bindings, name)) bindings[name] = normalizeBinding(values[index - 1]);
  }
  return bindings;
}

function createSqlitePool(env = process.env, options = {}) {
  const production = options.production ?? env.NODE_ENV === 'production';
  const configuredPath = String(env.SQLITE_DB_PATH || '').trim();
  const filename = configuredPath || (production ? '/var/data/acc.sqlite' : path.join(process.cwd(), 'data', 'acc.sqlite'));
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  const database = new DatabaseSync(filename);
  database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  database.exec('CREATE TABLE IF NOT EXISTS acc_pg_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL)');
  registerSqlFunctions(database);
  const schemaPath = options.schemaPath || path.join(process.cwd(), 'schema.sql');
  const metadata = applySqliteSchema(database, schemaPath);
  const mutex = new AsyncMutex();
  let closed = false;

  function normalizeRows(rows) {
    return rows.map(source => {
      const row = { ...source };
      for (const [key, value] of Object.entries(row)) {
        const lower = key.toLowerCase();
        if (metadata.booleanColumns.has(lower) && value !== null) row[key] = !!value;
        else if (typeof value === 'string' && /^[\[{]/.test(value.trim())) {
          try { row[key] = JSON.parse(value); } catch { /* Preserve malformed legacy JSON for caller-level handling. */ }
        }
      }
      return row;
    });
  }

  function execute(sqlInput, values = []) {
    if (closed) throw new Error('SQLite database connection is closed.');
    const original = String(sqlInput || '').trim();
    if (!original) return { rows: [], rowCount: 0 };
    if (/^BEGIN(?:\s+TRANSACTION)?\s*;?$/i.test(original)) { database.exec('BEGIN IMMEDIATE'); return { rows: [], rowCount: 0 }; }
    if (/^COMMIT\s*;?$/i.test(original)) { database.exec('COMMIT'); return { rows: [], rowCount: 0 }; }
    if (/^ROLLBACK\s*;?$/i.test(original)) { database.exec('ROLLBACK'); return { rows: [], rowCount: 0 }; }
    const sql = translateSql(original), bindings = buildNamedBindings(sql, values), statement = database.prepare(sql);
    if (statement.columns().length) {
      const rows = normalizeRows(statement.all(bindings));
      return { rows, rowCount: rows.length };
    }
    const result = statement.run(bindings);
    return { rows: [], rowCount: Number(result.changes || 0), lastInsertRowid: result.lastInsertRowid };
  }

  async function query(sql, values = []) {
    const unlock = await mutex.acquire();
    try { return execute(sql, values); } finally { unlock(); }
  }

  async function connect() {
    let released = false, inTransaction = false, transactionUnlock = null;
    return {
      query: async (sql, values = []) => {
        if (released) throw new Error('SQLite database client has been released.');
        const statement = String(sql || '');
        if (/^\s*BEGIN(?:\s+TRANSACTION)?\s*;?$/i.test(statement)) {
          if (inTransaction) throw new Error('A SQLite transaction is already active on this client.');
          transactionUnlock = await mutex.acquire();
          try {
            const result = execute(sql, values);
            inTransaction = true;
            return result;
          } catch (error) {
            transactionUnlock();
            transactionUnlock = null;
            throw error;
          }
        }
        if (/^\s*(?:COMMIT|ROLLBACK)\s*;?$/i.test(statement)) {
          if (!inTransaction) throw new Error('No active SQLite transaction exists on this client.');
          const result = execute(sql, values);
          inTransaction = false;
          transactionUnlock();
          transactionUnlock = null;
          return result;
        }
        if (inTransaction) return execute(sql, values);
        const unlock = await mutex.acquire();
        try { return execute(sql, values); }
        finally { unlock(); }
      },
      release: () => {
        if (released) return;
        released = true;
        if (inTransaction) {
          try { database.exec('ROLLBACK'); } catch { /* No active transaction remains. */ }
          inTransaction = false;
        }
        if (transactionUnlock) {
          transactionUnlock();
          transactionUnlock = null;
        }
      }
    };
  }

  return {
    query,
    connect,
    end: async () => {
      const unlock = await mutex.acquire();
      try { if (!closed) { closed = true; database.close(); } } finally { unlock(); }
    },
    database,
    filename
  };
}

module.exports = { createSqlitePool, applySqliteSchema, extractSchemaMetadata, extractAddedColumns, splitSqlStatements, translateSql };
