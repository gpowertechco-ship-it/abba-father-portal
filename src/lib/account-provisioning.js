'use strict';

const crypto = require('node:crypto');
const { get } = require('../db');

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function formatTeacherId(year, serial) {
  return `TCH/${String(year).slice(-2)}/${String(serial).padStart(3, '0')}`;
}

async function allocateTeacherId(year) {
  const entryYear = Number(year);
  if (!Number.isInteger(entryYear) || entryYear < 1000 || entryYear > 9999) {
    throw new Error('A valid four-digit teacher registration year is required.');
  }
  const row = await get(
    `INSERT INTO teacher_id_sequences (entry_year, last_serial) VALUES (?, 1)
     ON CONFLICT (entry_year) DO UPDATE
       SET last_serial = teacher_id_sequences.last_serial + 1
     RETURNING last_serial`,
    entryYear
  );
  if (!row) throw new Error('Unable to allocate a teacher ID.');
  return formatTeacherId(entryYear, Number(row.last_serial));
}

function generateTemporaryPassword() {
  const bytes = crypto.randomBytes(12);
  const characters = [...bytes].map((byte) => PASSWORD_ALPHABET[byte & 31]).join('');
  return characters.match(/.{1,4}/g).join('-');
}

module.exports = { allocateTeacherId, formatTeacherId, generateTemporaryPassword };
