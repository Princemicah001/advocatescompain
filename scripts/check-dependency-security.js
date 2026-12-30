'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const read = path => fs.readFileSync(path, 'utf8');
const pkg = JSON.parse(read('package.json'));
const server = read('server.js');

assert.equal(pkg.dependencies.multer, '^2.5.0',
  'Multer must remain on the patched 2.5.x release line.');
assert.equal(pkg.dependencies['body-parser'], '^1.20.9',
  'The Express 4 body-parser dependency must resolve to a patched 1.20.x release.');
assert.equal(pkg.engines.node, '>=22.23.4',
  'Supported Node.js versions must start at the patched Node 22 release.');

const uploadLimits = [...server.matchAll(/const (upload|idUpload)=multer\(\{storage:multer\.memoryStorage\(\),limits:\{([^}]*)\}/g)];
assert.equal(uploadLimits.length, 2,
  'Both evidence and ID upload middleware must declare explicit Multer limits.');
for (const [, name, limits] of uploadLimits) {
  assert.match(limits, /fieldNameSize:100/, name + ' must cap multipart field-name length.');
  assert.match(limits, /fieldNestingDepth:5/, name + ' must cap multipart field-name nesting.');
  assert.match(limits, /fieldArrayIndexLimit:20/, name + ' must cap multipart array indices.');
}
assert.match(server, /fieldSize:256\*1024/,
  'Evidence uploads must not accept multi-megabyte text fields.');
assert.match(server, /LIMIT_FIELD_NESTING/);
assert.match(server, /LIMIT_FIELD_ARRAY_INDEX/);
assert.ok(pkg.scripts.check.includes('node scripts/check-dependency-security.js'),
  'The dependency and upload hardening checks must run in npm run check.');

process.stdout.write('Dependency security checks passed: patched Multer/body-parser, supported Node runtime and bounded multipart parsing.\n');
