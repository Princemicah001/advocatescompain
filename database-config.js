'use strict';

const fs = require('node:fs');
const { URL } = require('node:url');

const SSL_CONNECTION_PARAMS = ['sslmode', 'sslcert', 'sslkey', 'sslrootcert'];

function readCaCertificate(env, readFile = fs.readFileSync) {
  const inline = String(env.PGSSL_CA_CERT || '').trim();
  if (inline) return inline.replace(/\\n/g, '\n');

  const certificatePath = String(env.PGSSL_CA_CERT_PATH || '').trim();
  if (!certificatePath) return undefined;

  try {
    return readFile(certificatePath, 'utf8').trim();
  } catch (error) {
    throw new Error('Unable to read PostgreSQL CA certificate at PGSSL_CA_CERT_PATH: ' + error.message);
  }
}

function buildDatabasePoolConfig(env = process.env, options = {}) {
  const readFile = options.readFile || fs.readFileSync;
  const rawConnectionString = String(env.DATABASE_URL || '').trim();
  let connectionString;
  let sslMode = '';

  if (rawConnectionString) {
    let parsed;
    try {
      parsed = new URL(rawConnectionString);
    } catch {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URI.');
    }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
    }

    sslMode = String(parsed.searchParams.get('sslmode') || '').trim().toLowerCase();

    // node-postgres replaces its explicit ssl object when SSL options appear in
    // the connection URI. Keep the URL's SSL mode, then remove SSL parameters
    // and apply the equivalent TLS configuration below.
    for (const name of SSL_CONNECTION_PARAMS) parsed.searchParams.delete(name);
    connectionString = parsed.toString();
  }

  const ca = readCaCertificate(env, readFile);
  const rejectSetting = String(env.PGSSL_REJECT_UNAUTHORIZED || '').trim().toLowerCase();
  const hasExplicitRejectSetting = rejectSetting !== '';
  const rejectUnauthorized = hasExplicitRejectSetting
    ? rejectSetting !== 'false'
    : Boolean(ca) || sslMode === 'verify-ca' || sslMode === 'verify-full';

  // Render's internal PostgreSQL URL is private-network traffic and does not
  // require TLS by default. Render supports optional TLS with self-signed
  // certificates; sslmode=require encrypts the connection without attempting
  // CA/hostname validation, matching PostgreSQL's require-mode semantics.
  // CA-backed providers such as Aiven can still use verified TLS.
  const tlsRequested = sslMode === 'require'
    || sslMode === 'verify-ca'
    || sslMode === 'verify-full'
    || Boolean(ca)
    || String(env.PGSSL_FORCE_SSL || '').trim().toLowerCase() === 'true';
  const ssl = sslMode === 'disable' || !tlsRequested
    ? undefined
    : {
        rejectUnauthorized,
        ...(ca ? { ca } : {})
      };

  return { connectionString, ssl, max: 10 };
}

module.exports = { buildDatabasePoolConfig };
