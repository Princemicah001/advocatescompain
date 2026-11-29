'use strict';
const fs = require('node:fs');
const vm = require('node:vm');

const files = ['staff.html', 'tracking.html', 'index.html', 'operations.html'];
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

process.stdout.write('Frontend syntax check passed (' + checked + ' inline script(s) across ' + files.length + ' pages).\n');
