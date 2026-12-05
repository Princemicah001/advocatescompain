'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const server = fs.readFileSync('server.js', 'utf8');
const workflow = fs.readFileSync('case-workflow.js', 'utf8');
const operations = fs.readFileSync('operations.js', 'utf8');
const agent = fs.readFileSync('agent-portal.js', 'utf8');
const advocate = fs.readFileSync('advocate-portal.js', 'utf8');

function before(source, first, second, message) {
  const a = source.indexOf(first);
  const b = source.indexOf(second);
  assert(a >= 0 && b >= 0 && a < b, message);
}

// Case-level and document-level guards must run before their protected routes.
assert.match(server, /async function assignedCaseGuard[\s\S]*?assigned_to[\s\S]*?req\.user\.id/);
before(server, "app.use('/api/staff/cases/:id',auth,assignedCaseGuard)", "app.get('/api/staff/cases/:id'", 'Case guard must run before case routes.');
assert.match(server, /app\.use\('\/api\/staff\/documents\/:id',auth,async\(req,res,next\)=>\{[\s\S]*?case_documents d JOIN cases c ON c\.id=d\.case_id[\s\S]*?assigned_to[\s\S]*?req\.user\.id/);
before(server, "app.use('/api/staff/documents/:id'", "app.get('/api/staff/documents/:id/text'", 'Document guard must run before document routes.');

// Agent case lists and AI organisation must be scoped in SQL.
assert.match(server, /if\(!\['admin','reviewer'\]\.includes\(req\.user\.role\)\)\{vals\.push\(req\.user\.id\);w\.push\('assigned_to=\$'\+vals\.length\);\}/);
assert.match(server, /const where=w\.length\?'WHERE '\+w\.join\(' AND '\):''/);
assert.match(server, /SELECT COUNT\(\*\)::int count FROM cases '\+where/);
assert.match(agent, /roles\("officer","investigator"\)/);
assert.match(agent, /WHERE c\.assigned_to=\$1/);

// The workflow module owns the task APIs. Case, division and task assignment
// filters are all parameterised and checked on the server, not just in the UI.
assert.ok(
  workflow.includes("values.push(req.user.id);where.push('c.assigned_to=$'+values.length)") &&
  workflow.includes("values.push(req.user.office);where.push('c.handling_office=$'+values.length)") &&
  workflow.includes("where.push('(t.assigned_to=$'+values.length+' OR t.assigned_to IS NULL)')"),
  'Task lists must be scoped by current case handler, ACC division and individual task assignee.'
);
assert.ok(workflow.includes("JOIN cases c ON c.id=t.case_id") && workflow.includes("(where.length?'WHERE '+where.join(' AND '):'')"),
  'Task list SQL must join the complaint record and apply the dynamic role-scoped filters.');
assert.match(workflow, /app\.post\('\/api\/staff\/tasks',auth,[\s\S]*?SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE[\s\S]*?INSERT INTO case_tasks/);
assert.match(workflow, /SELECT t\.\*,c\.assigned_to case_assigned_to,c\.status case_status,c\.handling_office case_office FROM case_tasks t JOIN cases c ON c\.id=t\.case_id WHERE t\.id=\$1 FOR UPDATE OF t,c/);
assert.match(workflow, /Only the current case handler can add work to this complaint/);
assert.match(workflow, /This task is outside your assigned case or division/);
assert.match(workflow, /taskTransitions=supervisorUser/);
assert.match(workflow, /Only a supervisor may accept or cancel a task/);
assert.doesNotMatch(operations, /app\.(?:get|post|patch)\('\/api\/staff\/tasks/,
  'Task APIs must not be registered a second time by the operations module.');
assert.match(server, /Case assignment must use the supervisor-approved assignment workflow/,
  'Generic case editing must not bypass the supervised assignment and handover path.');

// Advocate APIs use a separate portal identity and active case-access record.
assert.match(advocate, /payload\.portal!==["']advocate["']/);
assert.match(advocate, /a\.advocate_id=\$2 AND a\.status='active'/);
assert.match(advocate, /WHERE a\.advocate_id=\$1 AND a\.status='active'/);

process.stdout.write('Access-control regression checks passed: case routes, documents, agent queues, tasks and advocate isolation.\\n');
