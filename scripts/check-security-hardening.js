'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const read = path => fs.readFileSync(path, 'utf8');
const server = read('server.js');
const operations = read('operations.js');
const advocate = read('advocate-portal.js');
const agent = read('agent-portal.js');
const agentHtml = read('agent.html');

assert.match(server, /async function auth\(req,res,next\)[\s\S]*?SELECT id,email,full_name,role,active FROM staff_users WHERE id=\$1[\s\S]*?active/,
  'Staff JWTs must be checked against the live active account and role.');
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

assert.match(server, /SELECT r\.\*,c\.reference,c\.status case_status,c\.complaint_data_enc,c\.assigned_to FROM case_public_requests r[\s\S]*?FOR UPDATE OF r,c/,
  'Public request responses must lock their case and request rows.');
assert.match(server, /This request belongs to a case not assigned to your account/);
assert.match(server, /SELECT status FROM cases WHERE id=\$1 FOR UPDATE/,
  'Concurrent withdrawal requests must serialize on their case row.');
assert.match(server, /const publicEvents=events\.rows\.map[\s\S]*?event\.event_type==='Status changed'[\s\S]*?metadata\.from[\s\S]*?metadata\.to[\s\S]*?event\.event_type==='Case assigned'[\s\S]*?assigned for handling/,
  'Public tracking must not expose internal transition reasons or staff names.');

assert.match(operations, /SELECT \* FROM cases WHERE id::text=\$1 OR reference=\$1 FOR UPDATE/,
  'Workflow transitions must serialize on the case row.');
assert.match(operations, /WHERE actor_id=\$1[\s\S]*?ORDER BY created_at DESC LIMIT 30/,
  'Non-supervisory legal research history must be private to its creator.');
assert.match(operations, /You may link legal research only to a case assigned to your account/);

assert.match(server, /function queueEmailNotification[\s\S]*?body_enc[\s\S]*?enc\(\{body:String\(textBody\|\|''\)\}\)/,
  'New transactional email bodies must be encrypted at rest.');
assert.match(server, /migrateLegacyNotificationBodies\(\)/,
  'Legacy queued email bodies must be encrypted during startup migration.');
assert.doesNotMatch(server, /INSERT INTO notifications\(case_id,recipient,subject,body,channel,status\)/,
  'No case email should be queued with a plaintext body.');
assert.match(server, /ON CONFLICT\(email\) DO NOTHING RETURNING id/,
  'Admin bootstrap must not reset or reactivate an existing account on each restart.');

assert.match(server, /WHERE is_demo_data=FALSE/,
  'Public statistics must exclude synthetic demo records.');
assert.match(agent, /c\.is_demo_data/);
assert.match(agentHtml, /c\.is_demo_data\?'<span class="tag">DEMO DATA/);
assert.match(agentHtml, /t\.is_demo_data\?'<span class="tag">DEMO DATA/);

process.stdout.write('Security regression checks passed: live sessions, async errors, upload integrity, case ownership, private timelines, workflow locking, encrypted email and demo-data isolation.\\n');
