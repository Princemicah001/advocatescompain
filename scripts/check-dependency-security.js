'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const read = path => fs.readFileSync(path, 'utf8');
const pkg = JSON.parse(read('package.json'));
const server = read('server.js');
const { buildDatabasePoolConfig } = require('../database-config');

assert.match(server, /createSqlitePool/,
  'The live Express service must initialise the embedded SQLite database.');
assert.doesNotMatch(server, /require\(['"]pg['"]\)|buildDatabasePoolConfig/,
  'The live Express service must not open a PostgreSQL connection.');
assert.match(pkg.scripts.check, /check-sqlite-migration\.js/,
  'SQLite schema and adapter integration checks must run in npm run check.');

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


const caPem = '-----BEGIN CERTIFICATE-----\ntrusted-ca\n-----END CERTIFICATE-----';
const caConfig = buildDatabasePoolConfig({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:pass@db.example:25060/defaultdb?sslmode=require&application_name=acc&sslrootcert=%2Ftmp%2Fignored.pem',
  PGSSL_CA_CERT_PATH: '/etc/secrets/aiven-ca.pem'
}, { production: true, readFile: path => {
  assert.equal(path, '/etc/secrets/aiven-ca.pem');
  return caPem;
} });
assert.equal(caConfig.ssl.rejectUnauthorized, true,
  'Production PostgreSQL TLS must verify the server certificate by default.');
assert.equal(caConfig.ssl.ca, caPem,
  'The configured CA file must be passed to node-postgres.');
const parsedConnection = new URL(caConfig.connectionString);
for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) {
  assert.equal(parsedConnection.searchParams.has(key), false,
    key + ' must not override the explicit PostgreSQL TLS configuration.');
}
assert.equal(parsedConnection.searchParams.get('application_name'), 'acc',
  'Non-TLS database connection parameters must be preserved.');

const inlineConfig = buildDatabasePoolConfig({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:pass@db.example:5432/app?sslmode=require',
  PGSSL_CA_CERT: caPem.replace(/\n/g, '\\n')
}, { production: true });
assert.equal(inlineConfig.ssl.ca, caPem,
  'Multiline CA environment variables must normalize escaped newline sequences.');
assert.equal(inlineConfig.ssl.rejectUnauthorized, true);

assert.throws(() => buildDatabasePoolConfig({
  NODE_ENV: 'production', DATABASE_URL: 'postgres://db.example/app',
  PGSSL_CA_CERT_PATH: '/missing/aiven-ca.pem'
}, { production: true, readFile: () => { throw new Error('ENOENT'); } }),
/Unable to read PostgreSQL CA certificate at PGSSL_CA_CERT_PATH: ENOENT/);

process.stdout.write('Dependency security checks passed: patched Multer/body-parser, supported Node runtime and bounded multipart parsing.\n');
