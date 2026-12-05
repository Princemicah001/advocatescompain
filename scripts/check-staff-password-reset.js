'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');

const server = fs.readFileSync('server.js', 'utf8');
const staffSecurity = fs.readFileSync('staff-security.js', 'utf8');
const operations = fs.readFileSync('operations.html', 'utf8');
const resetPage = fs.readFileSync('password-setup.html', 'utf8');

function before(source, first, second, message) {
  const a = source.indexOf(first);
  const b = source.indexOf(second);
  assert(a >= 0 && b >= 0 && a < b, message);
}

// Email transport must send both a plain-text fallback and HTML when supplied.
assert.match(server, /async function queueEmailNotification\([\s\S]*?htmlBody=null[\s\S]*?content\.html=String\(htmlBody\)/);
assert.match(server, /const htmlBody=String\(emailContent\.html\|\|''\)\.trim\(\)/);
assert.match(server, /if\(htmlBody\)payload\.html=htmlBody/);

// Account creation starts with a random, non-disclosed credential and an
// account-bound, hashed, expiring one-time reset token.
assert.match(staffSecurity, /const initialRandomPassword=crypto\.randomBytes\(48\)\.toString\('base64url'\)/);
assert.match(staffSecurity, /bcrypt\.hash\(initialRandomPassword,12\)/);
assert.match(staffSecurity, /must_change_password\) VALUES\(\$1,\$2,\$3,\$4,\$5,\$6,TRUE\)/);
assert.match(staffSecurity, /tokenHash=crypto\.createHash\('sha256'\)\.update\(token\)\.digest\('hex'\)/);
assert.match(staffSecurity, /staff_password_setup_tokens\(staff_user_id,token_hash,expires_at\)[\s\S]*?INTERVAL '24 hours'/);
assert.match(staffSecurity, /staffPasswordResetEmail\(\{name,email,role,office,supervisorName,resetUrl,signInUrl,mode:'welcome'\}\)/);
assert.match(server, /escapeHtml\(resetUrl\)[\s\S]{0,500}>Set password<\/a>/);

// Reset endpoint must bind the token to one staff user, check expiry/use state,
// rotate that account's password, clear first-login lock, and revoke sessions.
assert.match(server, /async function completeStaffPasswordReset\([\s\S]*?WHERE t\.token_hash=\$1 AND t\.used_at IS NULL AND t\.expires_at>NOW\(\)[\s\S]*?staff_user_id/);
assert.match(server, /UPDATE staff_users SET password_hash=\$2,must_change_password=FALSE,session_version=COALESCE\(session_version,1\)\+1 WHERE id=\$1 AND active=TRUE/);
assert.match(server, /UPDATE staff_password_setup_tokens SET used_at=NOW\(\) WHERE staff_user_id=\$1 AND used_at IS NULL/);
assert.match(server, /app\.post\('\/api\/auth\/password-reset'/);
assert.match(server, /app\.post\('\/api\/auth\/password-setup'/); // compatibility for links already issued

// Incomplete accounts cannot receive a session. The normal login token is
// issued only after the must-change-password guard.
const loginStart = server.indexOf("app.post('/api/auth/login'");
const loginEnd = server.indexOf("async function completeStaffPasswordReset", loginStart);
assert(loginStart >= 0 && loginEnd > loginStart, 'Login route should precede reset handler.');
const loginHandler = server.slice(loginStart, loginEnd);
before(loginHandler, 'if(user.must_change_password)', 'const token=jwt.sign', 'Login must block an account pending password reset.');
assert.match(loginHandler, /password_reset_required:true/);
assert.match(server,/async function auth\(req,res,next\)[\s\S]*?payload\.sv[\s\S]*?user\.session_version/,'The shared staff authentication middleware must reject revoked sessions on every protected API.');

// Admin-triggered reset invalidates previous sessions and outstanding links.
assert.match(server, /app\.post\('\/api\/staff\/users\/:id\/password-reset\/send',auth,roles\('admin'\)/);
assert.match(server, /SET password_hash=\$2,must_change_password=TRUE,session_version=COALESCE\(session_version,1\)\+1 WHERE id=\$1/);

// Permanent deletion is admin-only, audited, and protects accounts with
// active work, direct reports, self-deletion and the last active admin.
assert.match(staffSecurity, /app\.delete\('\/api\/staff\/users\/:id',secureAuth,roles\('admin'\)/);
assert.match(staffSecurity, /You cannot delete the administrator account currently in use/);
assert.match(staffSecurity, /The last active administrator cannot be deleted/);
assert.match(staffSecurity, /Reassign this staff member’s active complaints before deleting the account/);
assert.match(staffSecurity, /Reassign this staff member’s direct reports before deleting the account/);
assert.match(staffSecurity, /'staff\.delete'/);

// Administrator interface exposes reset and permanent-delete actions.
assert.match(operations, /\/password-reset\/send/);
assert.match(operations, /Delete permanently/);
assert.match(operations, /method:'DELETE'/);
assert.match(operations, /This immediately invalidates the existing password/);
assert.match(resetPage, /fetch\('\/api\/auth\/password-reset'/);

process.stdout.write('Staff password-reset and account-lifecycle regression checks passed.\\n');
