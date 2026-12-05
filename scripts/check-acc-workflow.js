'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const read=path=>fs.readFileSync(path,'utf8');
const server=read('server.js');
const security=read('staff-security.js');
const workflow=read('case-workflow.js');
const operations=read('operations.js');
const agent=read('agent-portal.js');
const schema=read('schema.sql');
const staff=read('staff.html');

assert.match(server,/registerStaffSecurity/,'Server must register staff security before protected routes.');
assert.match(server,/payload\.sv[\s\S]*?user\.session_version/,'Every staff API must reject JWTs issued before a password or access change.');
assert.match(server,/registerCaseWorkflow/,'Server must register the formal case workflow module.');
assert.match(server,/AI_EXTERNAL_PROCESSING_APPROVED/,'Production external AI processing must be explicitly enabled.');
assert.match(server,/const sessionVersion=Number\(user\.session_version\|\|1\)[\s\S]*?portal:'staff',sv:sessionVersion/,'Staff login tokens must carry the live session version loaded for that account.');
assert.match(server,/must_change_password=FALSE,session_version=COALESCE\(session_version,1\)\+1[\s\S]*?password_reset_completed/,'Password reset must activate the account and revoke old staff tokens.');
assert.match(server,/must_change_password=FALSE,session_version=session_version\+1/,'Authenticated password changes must revoke old staff tokens.');

assert.match(security,/payload\.sv/,'Staff authorisation must check the session version.');
assert.match(security,/current\.session_version/,'Staff authorisation must compare the live session version.');
assert.match(security,/handling_office/,'Case access must be constrained by the current ACC division.');
assert.match(security,/role IN \('officer','investigator'\)/,'Assignment must exclude administrator/reviewer accounts as case handlers.');
assert.match(security,/active complaints before changing role, division or active status/,'Role/office/deactivation changes must be blocked while active cases are assigned.');
assert.match(security,/last active administrator cannot be demoted or deactivated/,'The last active administrator must be protected.');
assert.match(security,/reporting line would create a cycle/,'Supervisor reporting lines must not form cycles.');

assert.match(workflow,/const ALLOWED/,'Workflow stages must be explicitly enumerated.');
assert.match(workflow,/function permitted/,'Allowed next steps must depend on role, case assignment and division.');
assert.match(workflow,/Division handoff/,'Division changes must be recorded as a handoff.');
assert.match(workflow,/adr_suitability_approved/,'IHADR referral must have human supervisory approval.');
assert.match(workflow,/case_outcomes/,'Human outcomes must be recorded separately from stage changes.');
assert.match(workflow,/agreement_status/,'IHADR settlement and compliance must be tracked.');
assert.match(workflow,/human_confirmation/,'Settlement compliance/default must require human verification.');
assert.match(workflow,/ACC division/,'Workflow permissions must respect ACC division boundaries.');
assert.match(workflow,/app\.get\('\/api\/staff\/cases\/:id\/workflow'/,'The staff UI must be able to retrieve its allowed workflow and history.');
assert.match(workflow,/app\.post\('\/api\/staff\/cases\/:id\/workflow\/transition'/,'There must be one authoritative stage transition endpoint.');

assert.match(schema,/session_version INTEGER NOT NULL DEFAULT 1/,'The database must store staff session versions.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_adr_assessments/,'The database must store IHADR suitability, consent and compliance.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_outcomes/,'The database must store human-recorded outcomes.');
assert.match(schema,/DO \$\$\s*BEGIN/,'PostgreSQL migration block must use a valid dollar quote.');

assert.match(staff,/api\('\/staff\/cases\/'\+id\+'\/workflow'\)/,'Case detail must load the server-authoritative workflow read model.');
assert.match(staff,/function renderWorkflowPanel/,'Case detail must show formal stage progression and history.');
assert.match(staff,/function renderAdrPanel/,'Case detail must show IHADR session and compliance controls.');
assert.match(staff,/adrComplainantConsent/,'The IHADR form must record complainant consent.');
assert.match(staff,/adrRespondentConsent/,'The IHADR form must record advocate consent.');

assert.match(operations,/aiProcessingAllowed/,'Management and legal AI routes must respect the external processing gate.');
assert.match(operations,/active_handlers/,'Management AI data must aggregate workload without sending individual staff names.');
assert.doesNotMatch(operations,/SELECT u\.full_name,u\.role,u\.max_active_cases/,'Management AI must not transmit individual staff names.');
assert.match(agent,/aiProcessingAllowed/,'Agent AI routes must respect the external processing gate.');
assert.match(agent,/human_approved/,'AI-assisted IHADR correspondence must require human approval.');

process.stdout.write('ACC workflow and security regression checks passed.\n');
