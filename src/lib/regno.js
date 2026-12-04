'use strict';

const { all, get, run, setting } = require('../db');

function schoolCode() {
  const code = String(setting('school_code') || '').trim().toUpperCase();
  if (!/^[A-Z]+$/.test(code)) throw new Error('The school_code setting must contain one or more letters.');
  return code;
}

function formatRegNo(entryYear, serial) {
  const year = String(entryYear).slice(-2);
  const number = Number(serial);
  if (!/^\d{2}$/.test(year)) throw new RangeError('Entry year must end in two digits.');
  if (!Number.isSafeInteger(number) || number < 1) throw new RangeError('Registration serial must be a positive integer.');
  return `${schoolCode()}/${year}/${String(number).padStart(3, '0')}`;
}

function parseRegNo(regNo) {
  const parts = String(regNo || '').trim().split('/');
  if (parts.length !== 3 || parts[0].toUpperCase() !== schoolCode()
      || !/^\d{2}$/.test(parts[1]) || !/^\d+$/.test(parts[2])) return null;
  const entryYear = 2000 + Number(parts[1]);
  const serial = Number(parts[2]);
  if (!Number.isSafeInteger(serial) || serial < 1) return null;
  return { entryYear, serial };
}

async function nextRegNo(entryYear) {
  const year = Number(entryYear);
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new RangeError('Entry year must be a four-digit year.');
  }
  const rows = await all('SELECT reg_no FROM students WHERE entry_year = ?', year);
  const maxSerial = rows.reduce((max, row) => {
    const parsed = parseRegNo(row.reg_no);
    if (!parsed || parsed.entryYear !== year) {
      throw new Error(`Cannot determine the registration serial for ${row.reg_no}.`);
    }
    return Math.max(max, parsed.serial);
  }, 0);
  const sequence = await get('SELECT last_serial FROM student_reg_sequences WHERE entry_year = ?', year);
  return formatRegNo(year, Math.max(maxSerial, sequence ? Number(sequence.last_serial) : 0) + 1);
}

async function recordRegNo(entryYear, serial) {
  const year = Number(entryYear);
  const number = Number(serial);
  if (!Number.isInteger(year) || year < 1000 || year > 9999
      || !Number.isSafeInteger(number) || number < 1) {
    throw new RangeError('A valid entry year and registration serial are required.');
  }
  await run('INSERT INTO student_reg_allocations (entry_year, serial) VALUES (?, ?)', year, number);
  await run(`INSERT INTO student_reg_sequences (entry_year, last_serial) VALUES (?, ?)
       ON CONFLICT (entry_year) DO UPDATE SET last_serial = MAX(last_serial, excluded.last_serial)`,
    year, number);
}

module.exports = { formatRegNo, nextRegNo, parseRegNo, recordRegNo };
