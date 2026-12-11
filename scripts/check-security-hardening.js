'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const read = path => fs.readFileSync(path, 'utf8');
const server = read('server.js');
const security = read('staff-security.js');
const operations = read('operations.js');
const workflow = read('case-workflow.js');
const advocate = read('advocate-portal.js');
const agent = read('agent-portal.js');
const agentHtml = read('agent.html');
const envExample = read('.env.example');
const schema = read('schema.sql');
const staff = read('staff.html');
const operationsPage = read('operations.html');


assert.match(envExample, /^ADMIN_EMAIL=$/m,
  'The example environment must not ship a default administrator email.');
assert.match(envExample, /^ADMIN_PASSWORD=$/m,
  'The example environment must never ship a reusable administrator password.');
assert.doesNotMatch(envExample, /^ADMIN_PASSWORD=.+$/m,
  'A copied example environment must not expose a preselected administrator password.');
assert.match(envExample, /^PUBLIC_APP_URL=$/m,
  'The example environment must not point advocate invitations at a placeholder host.');


assert.ok(schema.includes("mode TEXT NOT NULL CHECK (mode IN ('ask','action_plan','evidence_review','chronology','correspondence','legal_analysis'))"),
  'The AI interaction table must allow every supported assistant mode.');
assert.ok(schema.includes('ALTER TABLE ai_case_interactions DROP CONSTRAINT IF EXISTS ai_case_interactions_mode_check;') &&
  schema.includes("CHECK (mode IN ('ask','action_plan','evidence_review','chronology','correspondence','legal_analysis'));"),
  'Existing databases must be migrated to allow the legal_analysis interaction mode.');

assert.match(security, /SELECT id FROM staff_users WHERE active=TRUE AND role='admin' ORDER BY id FOR UPDATE[\s\S]*?The last active administrator cannot be demoted or deactivated/,
  'Staff administration must preserve at least one active administrator.');


assert.match(server, /async function auth\(req,res,next\)[\s\S]*?SELECT id,email,full_name,role,active,must_change_password,session_version FROM staff_users WHERE id=\$1[\s\S]*?if\(!result\.rowCount\|\|!result\.rows\[0\]\.active\)[\s\S]*?payload\.sv[\s\S]*?user\.session_version/,
  'Staff JWTs must be checked against the live active account, current role and password-change state.');
assert.match(server, /if\(mustChangePassword&&!\(req\.method==='POST'&&req\.originalUrl\.split\('\?'\)\[0\]==='\/api\/auth\/change-password'\)\)return res\.status\(428\)/,
  'Staff with temporary passwords must be blocked from all staff APIs except the password-change endpoint.');
assert.match(server, /app\.post\('\/api\/auth\/change-password',auth,[\s\S]*?UPDATE staff_users SET password_hash=\$2,must_change_password=FALSE/,
  'First-login password changes must verify the current password and clear the mandatory-change flag.');
assert.match(security, /const initialRandomPassword=crypto\.randomBytes\(48\)\.toString\('base64url'\)[\s\S]*?bcrypt\.hash\(initialRandomPassword,12\)[\s\S]*?INSERT INTO staff_password_setup_tokens\(staff_user_id,token_hash,expires_at\)[\s\S]*?staffPasswordResetEmail\([\s\S]*?queueEmailNotification\(client,null,email,subject,body,html\)/,
  'New staff accounts must use a random initial credential and a single-use reset email with an HTML button.');
assert.doesNotMatch(server, /Temporary password: '\+temporaryPassword/,
  'Staff welcome emails must never contain a temporary password.');
assert.match(server, /async function completeStaffPasswordReset\([\s\S]*?WHERE t\.token_hash=\$1 AND t\.used_at IS NULL AND t\.expires_at>NOW\(\)[\s\S]*?UPDATE staff_users SET password_hash=\$2,must_change_password=FALSE[\s\S]*?used_at=NOW\(\)/,
  'Staff reset links must be account-bound, single-use, expiring and activate the account only after password creation.');
assert.match(server, /SELECT expires_at FROM staff_password_setup_tokens WHERE staff_user_id=\$1 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1[\s\S]*?password reset link has expired/,
  'Expired or consumed reset links must not allow login with the random initial credential.');
assert.match(schema, /CREATE TABLE IF NOT EXISTS staff_password_setup_tokens[\s\S]*?token_hash TEXT NOT NULL UNIQUE[\s\S]*?expires_at TIMESTAMPTZ NOT NULL[\s\S]*?used_at TIMESTAMPTZ/);
assert.match(schema, /preferences JSONB NOT NULL DEFAULT/);
assert.match(server, /app\.get\('\/api\/auth\/profile'/);
assert.match(server, /app\.patch\('\/api\/auth\/profile\/preferences'/);
assert.match(server, /app\.post\('\/api\/staff\/users\/:id\/password-setup\/resend',auth,roles\('admin'\)/);
assert.match(server, /UPDATE staff_password_setup_tokens SET used_at=NOW\(\) WHERE staff_user_id=\$1 AND used_at IS NULL[\s\S]*?staff\.password_reset_issued/,
  'Administrators must be able to issue a fresh reset link while invalidating earlier ones.');
assert.match(server, /UPDATE notifications SET status='cancelled',next_attempt_at=NULL[\s\S]*?Task due soon[\s\S]*?Overdue task/,
  'Queued task reminder emails must be cancelled after a staff member opts out.');
assert.match(operationsPage, /Send password reset[\s\S]*?resendStaffSetup/);
assert.match(operations, /u\.preferences->>'email_notifications'[\s\S]*?u\.preferences->>'task_reminders'/);
assert.match(staff, /data-suite="profile"/);
assert.match(agentHtml, /data-view="profile"/);
assert.match(advocate, /async function advocateAuth[\s\S]*?SELECT id,email,full_name,active FROM advocate_users WHERE id=\$1[\s\S]*?active/,
  'Advocate JWTs must be checked against the live active account.');
assert.match(advocate, /if\(!passwordSet\.rowCount\)[\s\S]*?if\(!accessActivated\.rowCount\)[\s\S]*?if\(!invitationUsed\.rowCount\)/,
  'Advocate activation must not succeed when a one-time update loses a race.');

assert.match(server, /const wrapAsyncHandler=[\s\S]*?Promise\.resolve\(handler\(req,res,next\)\)\.catch\(next\)/,
  'Async Express 4 handlers must forward rejected promises.');
assert.match(server, /function validateUploads\(req,res,next\)[\s\S]*?application\/pdf[\s\S]*?image\/jpeg[\s\S]*?image\/png[\s\S]*?image\/webp/,
  'Uploads must be checked against their actual file signatures.');
assert.match(server, /idExtractLimit=rateLimit/);
assert.match(server, /upload\.array\('evidence',5\),validateUploads/);
assert.match(advocate, /upload\.array\("documents",5\),validateUploads/);

assert.match(server, /SELECT r\.\*,c\.reference,c\.status case_status,c\.complaint_data_enc,c\.assigned_to,c\.handling_office FROM case_public_requests r[\s\S]*?FOR UPDATE OF r,c/,
  'Public request responses must lock their case and request rows.');
assert.match(server, /This request belongs to a case not assigned to your account/);
assert.match(server, /SELECT status FROM cases WHERE id=\$1 FOR UPDATE/,
  'Concurrent withdrawal requests must serialize on their case row.');
assert.match(server, /const publicEvents=events\.rows\.map[\s\S]*?event\.event_type==='Status changed'[\s\S]*?metadata\.from[\s\S]*?metadata\.to[\s\S]*?event\.event_type==='Case assigned'[\s\S]*?assigned for handling/,
  'Public tracking must not expose internal transition reasons or staff names.');

assert.match(workflow, /SELECT \* FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE/,
  'Workflow transitions must serialize on the case row.');
assert.match(operations, /WHERE actor_id=\$1[\s\S]*?ORDER BY created_at DESC LIMIT 30/,
  'Non-supervisory legal research history must be private to its creator.');
assert.match(operations, /You may link legal research only to a case assigned to your account/);
assert.match(operations, /WITH transitions AS[\s\S]*?SELECT case_id,to_status stage,created_at started_at,next_at ended_at FROM transitions/,
  'Stage-duration analytics must measure time within the stage actually occupied.');
assert.ok(
 workflow.includes("app.post('/api/staff/cases/:id/assign'") &&
 workflow.includes("createStageTasks(client,caseRow.id,caseRow.status,req.user.id)") &&
 workflow.includes("UPDATE cases SET assigned_to=$1"),
 'Assignment and initial task creation must commit together through the supervised handover workflow.'
);
assert.ok(workflow.includes("role IN ('officer','investigator')") && workflow.includes("FOR SHARE"),
 'Assignments must target active officers or investigators, never administrators.');
assert.ok(
 workflow.includes("app.post('/api/staff/tasks'") &&
 workflow.includes("SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE") &&
 workflow.includes("INSERT INTO case_tasks"),
 'Task creation must lock the case while validating ownership and inserting the task.'
);
assert.ok(workflow.includes("SELECT t.*,c.assigned_to case_assigned_to,c.status case_status,c.handling_office case_office FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE t.id=$1 FOR UPDATE OF t,c"),
 'Task updates must serialize with concurrent case reassignment.');
assert.ok(workflow.includes("Only the current case handler can add work to this complaint"));
assert.ok(workflow.includes("Tasks cannot be added to a concluded complaint"));
assert.ok(workflow.includes("Concluded complaints only allow existing tasks to be completed or cancelled"));
assert.ok(workflow.includes("UPDATE notifications SET status='cancelled'") && workflow.includes("Task due soon — ") && workflow.includes("Overdue task — "),
 'Queued reminders to the previous case handler must be cancelled after reassignment.');
assert.ok(
 workflow.includes("UPDATE case_tasks SET assigned_to=$1,reminder_sent_at=NULL,overdue_notice_sent_at=NULL,updated_at=NOW() WHERE case_id=$2 AND assigned_to IS DISTINCT FROM $1 AND status NOT IN ('Completed','Cancelled','Submitted for review')") &&
 workflow.includes("UPDATE case_tasks SET assigned_to=NULL,reminder_sent_at=NULL,overdue_notice_sent_at=NULL,updated_at=NOW() WHERE case_id=$1 AND status NOT IN ('Completed','Cancelled','Submitted for review')") &&
 workflow.includes("UPDATE case_tasks SET assigned_to=$1,reminder_sent_at=NULL,overdue_notice_sent_at=NULL,updated_at=NOW() WHERE case_id=$2 AND assigned_to IS NULL AND status NOT IN ('Completed','Cancelled','Submitted for review')"),
 'Active tasks must move to the incoming handler while submitted-for-review work stays in its review trail and unassigned stage tasks become assigned.'
);
assert.match(server, /if\(body\.assigned_to!==undefined\)return res\.status\(409\)/,
 'Generic case edits must not bypass the supervised assignment and handover route.');
assert.match(operations, /async function queueTaskReminder[\s\S]*?FOR UPDATE OF t,c,u[\s\S]*?INSERT INTO notifications\(case_id,recipient,subject,body,body_enc,channel,status\)[\s\S]*?COMMIT/,
  'Reminder state and the encrypted outbox entry must be committed together.');
assert.match(server, /Buffer\.byteLength\(password,'utf8'\)>72/,
  'Staff login must reject passwords exceeding bcrypt’s 72-byte input limit.');
assert.match(server, /Buffer\.byteLength\(currentPassword,'utf8'\)>72\|\|Buffer\.byteLength\(newPassword,'utf8'\)<12\|\|Buffer\.byteLength\(newPassword,'utf8'\)>72/,
  'Staff password changes must enforce bcrypt’s 72-byte limit for both passwords and a 12-byte minimum for the new password.');
assert.match(advocate, /Buffer\.byteLength\(password,'utf8'\)>72/,
  'Passwords must respect bcrypt’s 72-byte input limit.');
assert.match(advocate, /email_queued:emailQueued/,
  'The advocate invitation response must report actual email-queue success.');

assert.match(server, /if\(body\.assigned_to!==undefined\)return res\.status\(409\)/,
  'Direct case edits must reject assignment changes and require the audited handover route.');
assert.match(server, /api\/staff\/directory[\s\S]*?role IN \('officer','investigator','reviewer'\)/,
  'Staff directory choices must match server-side assignment eligibility.');
assert.match(server, /app\.use\('\/api\/auth',noStoreApi\);app\.use\('\/api\/public',noStoreApi\);app\.use\('\/api\/advocate',noStoreApi\)/,
  'Sensitive public, authentication and advocate responses must not be cached.');
assert.match(server, /complaintSubmissionLimit,upload\.array\('evidence',5\)/,
  'Public complaint submission must be rate limited.');

assert.match(server, /max_completion_tokens:options\.maxTokens\|\|1400/);
assert.ok(server.includes('function parseModelJson(value){') && server.includes("throw new Error('AI response did not contain a valid JSON object.')"),
  'Shared AI consumers must have a JSON object parser available before module registration.');
assert.doesNotMatch(server, /max_tokens:/, 'All application Groq calls must use the current completion token parameter.');
assert.match(server, /function queueEmailNotification[\s\S]*?body_enc[\s\S]*?enc\(content\)/,
  'New transactional email bodies, including optional HTML, must be encrypted at rest.');
assert.match(server, /migrateLegacyNotificationBodies\(\)/,
  'Legacy queued email bodies must be encrypted during startup migration.');
assert.doesNotMatch(server, /INSERT INTO notifications\(case_id,recipient,subject,body,channel,status\)/,
  'No case email should be queued with a plaintext body.');
assert.match(server, /ON CONFLICT\(email\) DO NOTHING RETURNING id/,
  'Admin bootstrap must not reset or reactivate an existing account on each restart.');

assert.match(server, /COUNT\(\*\) FILTER\(WHERE is_demo_data=TRUE\)/,
  'Public statistics must count tagged synthetic demonstration records separately.');
assert.match(server, /COUNT\(\*\) FILTER\(WHERE is_demo_data=FALSE\)/,
  'Public statistics must also expose the count of non-demo records.');
assert.match(server, /includes_synthetic_data/,
  'Public statistics must disclose when synthetic records are included in aggregate totals.');
assert.match(agent, /c\.is_demo_data/);
assert.match(agent, /status NOT IN \('Resolved','Closed','Withdrawn'\)/,
  'Agent queues must not count concluded cases as active work.');
assert.match(advocate, /case_advocate_access a JOIN cases c[\s\S]*?a\.status='active' LIMIT 1 FOR UPDATE OF a/,
  'Advocate submissions must lock and recheck case access before saving.');
assert.match(advocate, /case_advocate_access a ON a\.id=sub\.access_id[\s\S]*?a\.status='active' FOR UPDATE OF a/,
  'Advocate document uploads must stop if access is revoked and lock the access row.');
assert.match(advocate, /No partial upload was retained[\s\S]*?file\.buffer\?\.fill\(0\)/,
  'Advocate multi-file uploads must be atomic and clear in-memory file buffers.');
assert.match(agentHtml, /c\.is_demo_data\?'<span class="tag">DEMO DATA/);
assert.match(agentHtml, /t\.is_demo_data\?'<span class="tag">DEMO DATA/);

process.stdout.write('Security regression checks passed: live sessions, async errors, upload integrity, case ownership, private timelines, workflow locking, encrypted email and demo-data isolation.\n');
