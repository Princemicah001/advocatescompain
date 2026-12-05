'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const server = fs.readFileSync('server.js', 'utf8');
const env = fs.readFileSync('.env.example', 'utf8');
const readme = fs.readFileSync('README.md', 'utf8');

assert.match(server, /https:\/\/api\.resend\.com\/emails/);
assert.match(server, /Authorization:'Bearer '\+process\.env\.RESEND_API_KEY/);
assert.match(server, /process\.env\.RESEND_FROM_EMAIL/);
assert.match(server, /process\.env\.RESEND_FROM_NAME/);
assert.match(server, /Idempotency-Key/);
assert.ok(server.includes("fromEmail.slice(fromEmail.lastIndexOf('@')+1).toLowerCase()!=='advocatescomplain.lexshub.xyz'"));
assert.match(server, /status='sent',[\s\S]*?sent_at=NOW\(\)/);
assert.match(server, /status='failed',[\s\S]*?next_attempt_at=/);
assert.match(server, /process\.env\.RESEND_API_KEY\|\|!process\.env\.RESEND_FROM_EMAIL/);
assert.doesNotMatch(server, /BREVO|brevo/);
assert.match(server, /function queueEmailNotification[\s\S]*?body_enc[\s\S]*?enc\(content\)/);
assert.match(server, /if\(htmlBody\)payload\.html=htmlBody/, 'Password reset emails must deliver their encrypted HTML button content.');
assert.match(server, /migrateLegacyNotificationBodies\(\)/);
assert.doesNotMatch(server, /INSERT INTO notifications\(case_id,recipient,subject,body,channel,status\)/, 'Email notification bodies must not be inserted as plaintext.');

assert.match(env, /^RESEND_API_KEY=/m);
assert.match(env, /^RESEND_FROM_EMAIL=notifications@advocatescomplain\.lexshub\.xyz$/m);
assert.match(env, /^RESEND_FROM_NAME=/m);
assert.doesNotMatch(env, /BREVO|brevo/);

assert.match(readme, /Resend HTTPS API/);
assert.match(readme, /notifications@advocatescomplain\.lexshub\.xyz/);
assert.doesNotMatch(readme, /BREVO|Brevo/);

process.stdout.write('Email-provider regression checks passed: Resend API, sender configuration, queued delivery and documentation.\n');
