'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const read = path => fs.readFileSync(path, 'utf8');

const files = ['index.html', 'staff.html', 'tracking.html', 'operations.html', 'agent.html', 'advocate.html', 'test.html'];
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
assert.match(landing, /grid-template-columns:repeat\(6,minmax\(0,1fr\)\)!important/,
  'Mobile navigation must allocate six equal-width cells.');
assert.match(landing, /grid-auto-flow:column!important/,
  'Mobile navigation must keep all six destinations in one horizontal row.');

process.stdout.write('Frontend syntax check passed (' + checked + ' inline script(s) across ' + files.length + ' pages, including six-link navigation).\n');
