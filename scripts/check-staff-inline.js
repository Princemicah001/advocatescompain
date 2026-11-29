'use strict';
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('staff.html', 'utf8');
const scripts = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)];

if (scripts.length === 0) {
  throw new Error('No inline staff scripts were found in staff.html.');
}

for (let index = 0; index < scripts.length; index += 1) {
  new vm.Script(scripts[index][1], { filename: 'staff.html:inline-script-' + (index + 1) + '.js' });
}

process.stdout.write('Staff UI syntax check passed (' + scripts.length + ' inline script(s)).\\n');
