'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const read = path => fs.readFileSync(path, 'utf8');

const files = ['index.html', 'staff.html', 'tracking.html', 'operations.html', 'agent.html', 'advocate.html', 'test.html', 'password-setup.html'];
let checked = 0;

for (const file of files) {
  const html = fs.readFileSync(file, 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];

  if (scripts.length === 0) {
    throw new Error('No inline scripts were found in ' + file + '.');
  }

  for (let index = 0; index < scripts.length; index += 1) {
    new vm.Script(scripts[index][1], { filename: file + ':inline-script-' + (index + 1) + '.js' });
    checked += 1;
  }
}


const landing = read('index.html');
const navigation = landing.match(/<nav class="acc-service-nav[^"]*"[^>]*>([\s\S]*?)<\/nav>/);
assert.ok(navigation, 'The public portal must include its primary service navigation.');
const navLinks = [...navigation[1].matchAll(/<a\s+href="#([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
const expectedTargets = ['home', 'filing-guidelines', 'complaint-scope', 'how-to-complain', 'complaint-tracking', 'acc-contact'];
assert.deepEqual(navLinks.map(item => item[1]), expectedTargets,
  'All six primary navigation destinations must be present in their expected order.');
const pageIds = new Set([...landing.matchAll(/\bid="([^"]+)"/g)].map(item => item[1]));
for (const target of expectedTargets) {
  assert.ok(pageIds.has(target), 'Navigation target #' + target + ' must exist on the page.');
}
assert.match(landing, /grid-template-columns:repeat\(5,minmax\(0,1fr\)\)!important/,
  'Mobile navigation must distribute the five visible destinations equally.');
assert.match(landing, /a\[href="#complaint-scope"\][\s\S]*?display:none!important/,
  'The What ACC handles link must be hidden on mobile while retaining its desktop destination.');

// Public statistics must be aggregated, include tagged demo records, and use the same response shape as the page.
const server = read('server.js');
const staffSecurity = read('staff-security.js');
const schema = read('schema.sql');
new vm.Script(server, { filename: 'server.js' });
const passwordSetup = read('password-setup.html');
assert.match(server, /function staffPasswordSetupBaseUrl\(req\)/,
  'Password setup links must be built with the active request host when it matches the app host.');
assert.match(staffSecurity, /staffPasswordSetupBaseUrl\(req\)/,
  'New staff invitations must use the active-host URL helper.');
assert.match(server, /baseUrl=staffPasswordSetupBaseUrl\(req\)/,
  'Administrator-issued reset links must use the active-host URL helper.');
assert.match(server, /origin\.host\.toLowerCase\(\)===requestHost/,
  'Password setup links must prefer the exact host used by the administrator, not a stale PUBLIC_APP_URL.');
assert.match(server, /status='cancelled',[\s\S]*?subject IN \('Welcome to the Advocates Complaints Commission/,
  'Reissuing a setup link must cancel older queued setup emails so stale links are not delivered later.');
assert.match(server, /WHERE t\.token_hash=\$1 AND t\.used_at IS NULL AND t\.expires_at>NOW\(\)/,
  'Password setup must accept only unused, unexpired token hashes.');
assert.match(passwordSetup, /new URLSearchParams\(location\.search\)\.get\('token'\)/,
  'The password setup page must read the email token from its query string.');
assert.match(passwordSetup, /fetch\('\/api\/auth\/password-reset'/,
  'The password reset page must submit its account token to the matching server endpoint.');
const statsRoutes = [...server.matchAll(/app\.get\('\/api\/public\/statistics'/g)];
assert.equal(statsRoutes.length, 1, 'There must be exactly one public statistics endpoint.');
const statsRouteStart = statsRoutes[0].index;
const statsRouteEnd = server.indexOf("app.get('/staff'", statsRouteStart);
const statsRoute = server.slice(statsRouteStart, statsRouteEnd);
assert.match(statsRoute, /COUNT\(\*\) FILTER\(WHERE is_demo_data=TRUE\)/,
  'Public aggregate statistics must count synthetic demonstration cases.');
assert.match(statsRoute, /byCounty:/, 'Public statistics must expose county-level aggregate counts.');
assert.match(landing, /fetch\('\/api\/public\/statistics'/, 'The public dashboard must load live aggregate statistics.');
assert.match(landing, /publicCountyMap/, 'The public statistics area must contain the Kenya county map.');
assert.match(landing, /ACCCountyMap\.render\('publicCountyMap'/,
  'The public map must use the shared local county renderer.');
assert.match(landing, /ACCCountyMap\.render\('publicCountyMap',countyRows/,
  'Public complaint totals must be rendered on the county map after statistics load.');
assert.match(landing, /kenya-county-map\.js/,
  'The public map must load its first-party local renderer.');
assert.doesNotMatch(landing, /unpkg\.com\/leaflet|cdn\.jsdelivr\.net\/npm\/(topojson-client|d3-geo)/,
  'The public county map must not depend on third-party map CDNs.');
assert.match(landing, /aliases:\{nairobicity:'nairobi'\}/,
  'Nairobi City complaint totals must map to Nairobi county geometry.');
const operationsHtml = read('operations.html');
assert.match(operationsHtml, /ACCCountyMap\.render\('countyMap'/,
  'The operations map must use the same local county renderer.');
assert.match(operationsHtml, /id="countyReportDetails" open/,
  'The county map must be visible by default, not hidden in a closed details panel.');
assert.doesNotMatch(operationsHtml, /unpkg\.com\/leaflet|cdn\.jsdelivr\.net\/npm\/(topojson-client|d3-geo)/,
  'The operations map must not require third-party map CDNs.');
const mapRenderer = read('public/kenya-county-map.js');
new vm.Script(mapRenderer, { filename: 'public/kenya-county-map.js' });
assert.match(mapRenderer, /function decodeArcs\(topology\)/,
  'The local map renderer must decode the stored TopoJSON boundaries.');
assert.match(mapRenderer, /counties\.final[\s\S]*?geometries\.length!==47/,
  'The local map renderer must validate the full 47-county boundary asset.');
assert.match(mapRenderer, /class="acc-county-shape"/,
  'The local map renderer must draw actual county boundary paths.');
assert.match(mapRenderer, /class="acc-county-badge"/,
  'The local map renderer must show numeric complaint labels on counties.');
assert.match(mapRenderer, /querySelectorAll\('\[data-county-index\]'\)/,
  'The local map renderer must allow selecting each county for its breakdown.');

const topology = JSON.parse(read('public/kenya-counties.topojson'));
assert.equal(topology.type, 'Topology', 'The Kenya boundary asset must be valid TopoJSON.');
assert.equal(topology.objects['counties.final'].geometries.length, 47,
  'The Kenya boundary asset must contain all 47 counties.');

const tracking = read('tracking.html');
assert.match(tracking, /otp\/request/, 'The tracking UI must request an email OTP.');
assert.match(tracking, /otp\/verify/, 'The tracking UI must verify the email OTP.');
assert.match(tracking, /Authorization:'Bearer '\+trackingToken/,
  'Private tracking requests must include the verified tracking token.');
assert.match(server, /NOW\(\)\+INTERVAL '24 hours'/,
  'Tracking OTPs must expire after 24 hours.');
assert.match(server, /function trackingDeviceHash\(req\)/);
assert.match(server, /device_hash=\$2 AND verified_at IS NULL AND invalidated_at IS NULL/);
assert.match(server, /trackingOtpHash\(c\.id,c\.reference,deviceHash,code\)/);
assert.match(server, /device_hash:deviceHash[\s\S]*?expiresIn:TRACKING_OTP_TTL_HOURS\+'h'/);
assert.match(server, /different browser or device/);
assert.match(schema, /case_tracking_otps_one_active_device_idx/);
assert.match(tracking, /X-ACC-Tracking-Device/);
assert.match(tracking, /acc_tracking_device_id/);
assert.match(server, /crypto\.timingSafeEqual/,
  'OTP comparisons must use a timing-safe comparison.');
assert.match(server, /crypto\.randomInt\(100000,1000000\)/,
  'Tracking OTPs must be cryptographically generated six-digit codes.');

const staff = read('staff.html');
const operations = read('operations.html');
const operationsJs = read('operations.js');
assert.match(operations, /ACCCountyMap\.render\('countyMap'/,
  'The operations dashboard must render the shared local county map.');
assert.match(operations, /id="countyReportDetails" open/,
  'The operations county map must not be hidden by default.');
assert.doesNotMatch(operations, /unpkg\.com\/leaflet|cdn\.jsdelivr\.net\/npm\/(topojson-client|d3-geo)/,
  'The operations map must not rely on third-party map libraries.');

assert.match(operationsJs, /complainant_notification/,
  'Workflow transitions must return complainant email delivery status.');
assert.match(operationsJs, /Case stage update — /,
  'Every formal workflow transition must queue a complainant status email.');
assert.match(operationsJs, /INSERT INTO notifications\(case_id,recipient,subject,body,body_enc,channel,status\)/,
  'The complainant email must be placed in the durable outbox in the same transaction as the stage change.');
assert.match(operationsJs, /!current\.is_demo_data/,
  'Synthetic demonstration cases must never send email to fictional recipients.');
const workflowStart = operationsJs.indexOf("app.post('/api/staff/cases/:id/workflow/transition'");
assert.ok(operationsJs.indexOf('INSERT INTO notifications(case_id,recipient', workflowStart) < operationsJs.indexOf("await client.query('COMMIT')", workflowStart),
  'The complainant notification must be queued before the workflow transaction commits.');
assert.match(landing, /id="publicDemoCases"/,
  'The public dashboard must disclose how many synthetic demo cases are included.');

assert.match(staff, /id="workflowReason"/,
  'Staff case-stage changes must collect the reason in the page UI.');
assert.doesNotMatch(staff, /\bprompt\s*\(/,
  'The staff case-stage workflow must not use a browser prompt.');

for (const file of files) {
  const html = read(file);
  assert.doesNotMatch(html, /\balert\s*\(/, file + ' must not use browser alert dialogs.');
  assert.doesNotMatch(html, /\bprompt\s*\(/, file + ' must not use browser prompt dialogs.');
  assert.doesNotMatch(html, /\bconfirm\s*\(/, file + ' must use the styled confirmation UI.');
}

process.stdout.write('Frontend syntax check passed (' + checked + ' inline script(s) across ' + files.length + ' pages, including six-link navigation).\n');
