'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const server = fs.readFileSync('server.js', 'utf8');
const operations = fs.readFileSync('operations.js', 'utf8');
const agent = fs.readFileSync('agent-portal.js', 'utf8');
const advocate = fs.readFileSync('advocate-portal.js', 'utf8');

function before(source, first, second, message) {
  const a = source.indexOf(first);
  const b = source.indexOf(second);
  assert(a >= 0 && b >= 0 && a < b, message);
}

// Case-level guard must be registered before any staff case endpoint.
assert.match(server, /async function assignedCaseGuard[\s\S]*?assigned_to[\s\S]*?req\.user\.id/);
before(server, "app.use('/api/staff/cases/:id',auth,assignedCaseGuard)", "app.get('/api/staff/cases/:id'", 'Case guard must run before case routes.');
assert.match(server, /app\.use\('\/api\/staff\/documents\/:id',auth,async\(req,res,next\)=>\{[\s\S]*?case_documents d JOIN cases c ON c\.id=d\.case_id[\s\S]*?assigned_to[\s\S]*?req\.user\.id/);
before(server, "app.use('/api/staff/documents/:id'", "app.get('/api/staff/documents/:id/text'", 'Document guard must run before document routes.');

// Agent case lists and AI organisation must be scoped in SQL, not only in the UI.
// Agent case lists build the assignment WHERE clause with a parameter index.
assert.match(server, /if\(!\['admin','reviewer'\]\.includes\(req\.user\.role\)\)\{vals\.push\(req\.user\.id\);w\.push\('assigned_to=\$'\+vals\.length\);\}/);
assert.match(server, /const where=w\.length\?'WHERE '\+w\.join\(' AND '\):''/);
assert.match(server, /SELECT COUNT\(\*\)::int count FROM cases '\+where/);
assert.match(agent, /roles\("officer","investigator"\)/);
assert.match(agent, /WHERE c\.assigned_to=\$1/);

// Task list, creation and updates must all enforce assignment ownership.
assert.match(operations, /if\(!\['admin','reviewer'\]\.includes\(req\.user\.role\)\)\{vals\.push\(req\.user\.id\);where\.push\('c\.assigned_to=\$'\+vals\.length\);where\.push\('\(t\.assigned_to=\$'\+vals\.length\+' OR t\.assigned_to IS NULL\)'\);\}/);
assert.match(operations, /JOIN cases c ON c\.id=t\.case_id[\s\S]*?\+\(where\.length\?'WHERE '\+where\.join\(' AND '\):''\)/);
assert.match(operations, /You may create tasks only for cases assigned to you/);
assert.match(operations, /You may update only tasks for cases assigned to you/);

// Advocate APIs use a separate portal identity and active case-access record.
assert.match(advocate, /payload\.portal!==["']advocate["']/);
assert.match(advocate, /a\.advocate_id=\$2 AND a\.status='active'/);
assert.match(advocate, /WHERE a\.advocate_id=\$1 AND a\.status='active'/);

process.stdout.write('Access-control regression checks passed: case routes, documents, agent queues, tasks and advocate isolation.\\n');
