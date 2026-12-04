'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../db');

let cachedKey;

function getEncryptionKey() {
  if (cachedKey) return cachedKey;
  const configured = process.env.TEMP_PASSWORD_VAULT_KEY;
  if (configured) {
    cachedKey = Buffer.from(configured, 'base64');
    if (cachedKey.length !== 32) {
      cachedKey = null;
      throw new Error('TEMP_PASSWORD_VAULT_KEY must be a base64-encoded 32-byte key.');
    }
    return cachedKey;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('TEMP_PASSWORD_VAULT_KEY must be configured in production.');
  }

  const dataDir = process.env.AFASSS_DATA_DIR || path.join(__dirname, '..', '..', 'data');
  const keyFile = path.join(dataDir, '.temporary-password-vault-key');
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    cachedKey = fs.readFileSync(keyFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const newKey = crypto.randomBytes(32);
    try {
      fs.writeFileSync(keyFile, newKey, { flag: 'wx', mode: 0o600 });
      cachedKey = newKey;
    } catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError;
      cachedKey = fs.readFileSync(keyFile);
    }
  }
  if (cachedKey.length !== 32) {
    cachedKey = null;
    throw new Error('The local temporary-password vault key is invalid.');
  }
  return cachedKey;
}

function encryptTemporaryPassword(password) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  return {
    password_ciphertext: ciphertext.toString('base64'),
    password_nonce: nonce.toString('base64'),
    password_tag: cipher.getAuthTag().toString('base64'),
  };
}

function decryptTemporaryPassword(record) {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    Buffer.from(record.password_nonce, 'base64')
  );
  decipher.setAuthTag(Buffer.from(record.password_tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(record.password_ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

async function storeTemporaryPassword(userId, password, createdBy) {
  const encrypted = encryptTemporaryPassword(password);
  await run(
    `INSERT INTO temporary_credentials
       (user_id, password_ciphertext, password_nonce, password_tag, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET
       password_ciphertext = excluded.password_ciphertext,
       password_nonce = excluded.password_nonce,
       password_tag = excluded.password_tag,
       created_by = excluded.created_by,
       created_at = excluded.created_at`,
    userId, encrypted.password_ciphertext, encrypted.password_nonce, encrypted.password_tag,
    createdBy, new Date().toISOString()
  );
}

async function removeTemporaryPassword(userId) {
  await run('DELETE FROM temporary_credentials WHERE user_id = ?', userId);
}

module.exports = {
  decryptTemporaryPassword,
  removeTemporaryPassword,
  storeTemporaryPassword,
};
