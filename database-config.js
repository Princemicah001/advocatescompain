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
  const production = options.production ?? env.NODE_ENV === 'production';
  const readFile = options.readFile || fs.readFileSync;
  const rawConnectionString = String(env.DATABASE_URL || '').trim();
  let connectionString;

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

    // node-postgres replaces its explicit ssl object when SSL options appear in
    // the connection URI. Remove them so the configured CA is always applied.
    for (const name of SSL_CONNECTION_PARAMS) parsed.searchParams.delete(name);
    connectionString = parsed.toString();
  }

  const ca = readCaCertificate(env, readFile);
  const ssl = production || ca
    ? {
        rejectUnauthorized: String(env.PGSSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false',
        ...(ca ? { ca } : {})
      }
    : undefined;

  return { connectionString, ssl, max: 10 };
}

module.exports = { buildDatabasePoolConfig };
