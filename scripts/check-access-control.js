'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const server = fs.readFileSync('server.js', 'utf8');
const workflow = fs.readFileSync('case-workflow.js', 'utf8');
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

// Task list, creation and updates must all enforce current case, division and assignment ownership.
assert.ok(
 workflow.includes("values.push(req.user.id);where.push('c.assigned_to=
assert.ok(
 workflow.includes("JOIN cases c ON c.id=t.case_id") &&
 workflow.includes("(where.length?'WHERE '+where.join(' AND '):'')"),
 'Task list SQL must apply its role-scoped case and division filters.'
);
assert.match(workflow, /app\.post\('\/api\/staff\/tasks',auth,[\s\S]*?SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE[\s\S]*?INSERT INTO case_tasks/);
assert.match(workflow, /Only the current case handler can add work to this complaint/);
assert.match(workflow, /This task is outside your assigned case or division/);
assert.match(workflow, /taskTransitions=supervisorUser/);
assert.match(workflow, /Only a supervisor may accept or cancel a task/);

// Advocate APIs use a separate portal identity and active case-access record.
assert.match(advocate, /payload\.portal!==["']advocate["']/);
assert.match(advocate, /a\.advocate_id=\$2 AND a\.status='active'/);
assert.match(advocate, /WHERE a\.advocate_id=\$1 AND a\.status='active'/);

process.stdout.write('Access-control regression checks passed: case routes, documents, agent queues, tasks and advocate isolation.\\n');
+values.length)") &&
 workflow.includes("values.push(req.user.office);where.push('c.handling_office=
assert.match(workflow, /JOIN cases c ON c\.id=t\.case_id[\s\S]*?\+\(where\.length\?'WHERE '\+where\.join\(' AND '\):''\)/);
assert.match(workflow, /app\.post\('\/api\/staff\/tasks',auth,[\s\S]*?SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE[\s\S]*?INSERT INTO case_tasks/);
assert.match(workflow, /Only the current case handler can add work to this complaint/);
assert.match(workflow, /This task is outside your assigned case or division/);
assert.match(workflow, /taskTransitions=supervisorUser/);
assert.match(workflow, /Only a supervisor may accept or cancel a task/);

// Advocate APIs use a separate portal identity and active case-access record.
assert.match(advocate, /payload\.portal!==["']advocate["']/);
assert.match(advocate, /a\.advocate_id=\$2 AND a\.status='active'/);
assert.match(advocate, /WHERE a\.advocate_id=\$1 AND a\.status='active'/);

process.stdout.write('Access-control regression checks passed: case routes, documents, agent queues, tasks and advocate isolation.\\n');
+values.length)") &&
 workflow.includes("where.push('(t.assigned_to=
assert.match(workflow, /JOIN cases c ON c\.id=t\.case_id[\s\S]*?\+\(where\.length\?'WHERE '\+where\.join\(' AND '\):''\)/);
assert.match(workflow, /app\.post\('\/api\/staff\/tasks',auth,[\s\S]*?SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE[\s\S]*?INSERT INTO case_tasks/);
assert.match(workflow, /Only the current case handler can add work to this complaint/);
assert.match(workflow, /This task is outside your assigned case or division/);
assert.match(workflow, /taskTransitions=supervisorUser/);
assert.match(workflow, /Only a supervisor may accept or cancel a task/);

// Advocate APIs use a separate portal identity and active case-access record.
assert.match(advocate, /payload\.portal!==["']advocate["']/);
assert.match(advocate, /a\.advocate_id=\$2 AND a\.status='active'/);
assert.match(advocate, /WHERE a\.advocate_id=\$1 AND a\.status='active'/);

process.stdout.write('Access-control regression checks passed: case routes, documents, agent queues, tasks and advocate isolation.\\n');
+values.length+' OR t.assigned_to IS NULL)')"),
 'Task lists must be scoped by current case handler, ACC division and individual task assignee.'
);
assert.match(workflow, /JOIN cases c ON c\.id=t\.case_id[\s\S]*?\+\(where\.length\?'WHERE '\+where\.join\(' AND '\):''\)/);
assert.match(workflow, /app\.post\('\/api\/staff\/tasks',auth,[\s\S]*?SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE[\s\S]*?INSERT INTO case_tasks/);
assert.match(workflow, /Only the current case handler can add work to this complaint/);
assert.match(workflow, /This task is outside your assigned case or division/);
assert.match(workflow, /taskTransitions=supervisorUser/);
assert.match(workflow, /Only a supervisor may accept or cancel a task/);

// Advocate APIs use a separate portal identity and active case-access record.
assert.match(advocate, /payload\.portal!==["']advocate["']/);
assert.match(advocate, /a\.advocate_id=\$2 AND a\.status='active'/);
assert.match(advocate, /WHERE a\.advocate_id=\$1 AND a\.status='active'/);

process.stdout.write('Access-control regression checks passed: case routes, documents, agent queues, tasks and advocate isolation.\\n');
