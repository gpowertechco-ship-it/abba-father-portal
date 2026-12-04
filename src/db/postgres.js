'use strict';

const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const postgres = require('postgres');

const SCHOOL_DEFAULTS = {
  school_name: 'ABBA FATHER ARTS AND SCIENCE SECONDARY SCHOOL',
  school_short_name: 'AFASSS',
  school_code: 'AF',
  school_address: 'Mpama Egbu, Owerri, Imo State.',
  school_phone: '+2348036707649',
  school_email: 'afasss@gmail.com',
  school_motto: 'Knowledge, Character, Service',
  principal_name: 'The Principal',
  principal_title: 'Principal',
  ca1_max: '10',
  ca2_max: '10',
  ca3_max: '10',
  exam_max: '70',
  pass_mark: '40',
};

const sql = postgres(process.env.DATABASE_URL
  || process.env.POSTGRES_URL
  || process.env.POSTGRES_PRISMA_URL
  || process.env.POSTGRES_URL_NON_POOLING, {
  max: 1,
  prepare: false,
  ssl: 'require',
  types: {
    bigint: { to: 20, from: [20], serialize: String, parse: Number },
    numeric: { to: 1700, from: [1700], serialize: String, parse: Number },
  },
});
const transactionContext = new AsyncLocalStorage();
const settingsCache = new Map(Object.entries(SCHOOL_DEFAULTS));
let seeded = false;

function currentSql() {
  return transactionContext.getStore() || sql;
}

function placeholders(query) {
  let index = 0;
  let output = '';
  let quoted = false;
  for (let i = 0; i < query.length; i += 1) {
    const character = query[i];
    if (character === "'" && query[i - 1] !== '\\') quoted = !quoted;
    if (character === '?' && !quoted) {
      index += 1;
      output += `$${index}`;
    } else {
      output += character;
    }
  }
  return output;
}

function normalizeQuery(query, isRun = false) {
  let text = String(query).trim().replace(/;$/, '');
  const ignoreConflict = /^\s*INSERT\s+OR\s+IGNORE\s+/i.test(text);
  text = text.replace(/^\s*INSERT\s+OR\s+IGNORE\s+/i, 'INSERT ');
  text = placeholders(text)
    .replace(/datetime\('now'\)/gi, 'CURRENT_TIMESTAMP::text')
    .replace(/\bLIKE\b/gi, 'ILIKE')
    .replace(/instr\(\s*([a-z_]+)\s*,\s*(\$\d+)\s*\)\s*>\s*0/gi,
      'POSITION($2 IN $1) > 0');
  const insertTarget = text.match(/^\s*INSERT\s+INTO\s+([a-z_][a-z0-9_]*)/i);
  if (insertTarget) {
    text = text.replace(/MAX\(\s*last_serial\s*,\s*excluded\.last_serial\s*\)/gi,
      `GREATEST(${insertTarget[1]}.last_serial, excluded.last_serial)`);
  }
  if (ignoreConflict && !/ON\s+CONFLICT/i.test(text)) text += ' ON CONFLICT DO NOTHING';
  if (isRun && /^\s*INSERT\b/i.test(text) && !/\bRETURNING\b/i.test(text)) text += ' RETURNING *';
  return text;
}

async function all(query, ...params) {
  return currentSql().unsafe(normalizeQuery(query), params);
}

async function get(query, ...params) {
  const rows = await all(query, ...params);
  return rows[0];
}

async function run(query, ...params) {
  const text = normalizeQuery(query, true);
  const result = await currentSql().unsafe(text, params);
  return {
    changes: Number(result.count || result.length || 0),
    lastInsertRowid: result[0] && result[0].id != null ? Number(result[0].id) : undefined,
  };
}

function tx(callback) {
  return sql.begin((transaction) => transactionContext.run(transaction, callback));
}

async function refreshSettings() {
  const rows = await all('SELECT key, value FROM settings');
  for (const row of rows) settingsCache.set(row.key, row.value);
}

function setting(key, fallback = '') {
  return settingsCache.has(key) ? settingsCache.get(key) : fallback;
}

async function migrateSchema() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('superadmin','principal','teacher','student')),
      teacher_id TEXT, must_change_password INTEGER NOT NULL DEFAULT 0,
      phone TEXT, status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text))`,
    `CREATE TABLE IF NOT EXISTS temporary_credentials (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      password_ciphertext TEXT NOT NULL, password_nonce TEXT NOT NULL, password_tag TEXT NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text))`,
    `CREATE TABLE IF NOT EXISTS teacher_id_sequences (
      entry_year INTEGER PRIMARY KEY, last_serial INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS permission_grants (
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL, granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      granted_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text), UNIQUE (user_id, permission))`,
    `CREATE TABLE IF NOT EXISTS permission_denials (
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL, revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      revoked_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text), UNIQUE (user_id, permission))`,
    `CREATE TABLE IF NOT EXISTS sessions_tbl (
      id SERIAL PRIMARY KEY, token TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
      expires_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS classes (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, level TEXT NOT NULL,
      section TEXT NOT NULL, form_master TEXT)`,
    `CREATE TABLE IF NOT EXISTS subjects (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, code TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL DEFAULT 'General')`,
    `CREATE TABLE IF NOT EXISTS class_subjects (
      id SERIAL PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      UNIQUE (class_id, subject_id))`,
    `CREATE TABLE IF NOT EXISTS students (
      id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reg_no TEXT NOT NULL UNIQUE, entry_year INTEGER, full_name TEXT NOT NULL,
      class_id INTEGER NOT NULL REFERENCES classes(id), gender TEXT, date_of_birth TEXT,
      guardian_name TEXT, guardian_phone TEXT, address TEXT,
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text))`,
    `CREATE TABLE IF NOT EXISTS student_reg_sequences (
      entry_year INTEGER PRIMARY KEY, last_serial INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS student_reg_allocations (
      entry_year INTEGER NOT NULL, serial INTEGER NOT NULL, PRIMARY KEY (entry_year, serial))`,
    `CREATE TABLE IF NOT EXISTS teacher_assignments (
      id SERIAL PRIMARY KEY, teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      UNIQUE (teacher_id, class_id, subject_id))`,
    `CREATE TABLE IF NOT EXISTS academic_sessions (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, start_date TEXT NOT NULL,
      end_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'upcoming'
        CHECK (status IN ('upcoming','current','closed')),
      archived INTEGER NOT NULL DEFAULT 0, notes TEXT,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text), created_by INTEGER REFERENCES users(id))`,
    `CREATE TABLE IF NOT EXISTS terms (
      id SERIAL PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      name TEXT NOT NULL, sequence INTEGER NOT NULL, start_date TEXT, end_date TEXT,
      status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming','active','closed')),
      result_status TEXT NOT NULL DEFAULT 'awaiting_upload'
        CHECK (result_status IN ('awaiting_upload','in_progress','awaiting_review','approved','published')),
      results_open INTEGER NOT NULL DEFAULT 0, is_current INTEGER NOT NULL DEFAULT 0,
      published_at TEXT, published_by INTEGER REFERENCES users(id), closed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text), UNIQUE (session_id, name))`,
    `CREATE TABLE IF NOT EXISTS results (
      id SERIAL PRIMARY KEY, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      class_id INTEGER NOT NULL REFERENCES classes(id), subject_id INTEGER NOT NULL REFERENCES subjects(id),
      session_id INTEGER NOT NULL REFERENCES academic_sessions(id), term_id INTEGER NOT NULL REFERENCES terms(id),
      ca1 NUMERIC NOT NULL DEFAULT 0, ca2 NUMERIC NOT NULL DEFAULT 0,
      ca3 NUMERIC NOT NULL DEFAULT 0, exam NUMERIC NOT NULL DEFAULT 0,
      total NUMERIC NOT NULL DEFAULT 0, grade TEXT, grade_remark TEXT,
      status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','published','rejected')),
      entered_by INTEGER REFERENCES users(id), submitted_at TEXT, approved_by INTEGER REFERENCES users(id),
      approved_at TEXT, updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
      UNIQUE (student_id, subject_id, term_id))`,
    `CREATE TABLE IF NOT EXISTS term_summaries (
      id SERIAL PRIMARY KEY, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE, principal_remark TEXT,
      class_position INTEGER, class_average NUMERIC, total_marks NUMERIC,
      average NUMERIC, subjects_offered INTEGER, published_at TEXT,
      published_by INTEGER REFERENCES users(id), UNIQUE (student_id, term_id))`,
    `CREATE TABLE IF NOT EXISTS result_pins (
      id SERIAL PRIMARY KEY, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE, pin TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','revoked')),
      serial TEXT NOT NULL, created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text), used_at TEXT,
      UNIQUE (student_id, term_id))`,
    `CREATE TABLE IF NOT EXISTS announcements (
      id SERIAL PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'News', published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text))`,
    `CREATE TABLE IF NOT EXISTS contact_messages (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT,
      subject TEXT, message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
      handled INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY, user_id INTEGER, actor TEXT, action TEXT NOT NULL, details TEXT,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text))`,
    `CREATE TABLE IF NOT EXISTS admissions (
      id SERIAL PRIMARY KEY, applicant_name TEXT NOT NULL, gender TEXT, date_of_birth TEXT,
      class_applied TEXT NOT NULL, guardian_name TEXT NOT NULL, guardian_phone TEXT NOT NULL,
      guardian_email TEXT, previous_school TEXT, address TEXT, status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text))`,
    `CREATE INDEX IF NOT EXISTS idx_results_term ON results(term_id)`,
    `CREATE INDEX IF NOT EXISTS idx_results_student ON results(student_id)`,
    `CREATE INDEX IF NOT EXISTS idx_terms_session ON terms(session_id)`,
  ];

  await tx(async () => {
    await currentSql().unsafe('SELECT pg_advisory_xact_lock(20261204, 1)');
    for (const statement of statements) await currentSql().unsafe(statement);
    await currentSql().unsafe('ALTER TABLE students ADD COLUMN IF NOT EXISTS entry_year INTEGER');
    await currentSql().unsafe('ALTER TABLE users ADD COLUMN IF NOT EXISTS teacher_id TEXT');
    await currentSql().unsafe('ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password INTEGER NOT NULL DEFAULT 0');
    await currentSql().unsafe('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_teacher_id ON users(teacher_id)');
  });
}

async function migrateTeacherIds() {
  await tx(async () => {
    const teachers = await all(
      "SELECT id, teacher_id, created_at FROM users WHERE role = 'teacher' ORDER BY id"
    );
    const maxByYear = new Map();
    for (const teacher of teachers) {
      const match = String(teacher.teacher_id || '').match(/^TCH\/(\d{2})\/(\d+)$/);
      if (match) {
        const year = 2000 + Number(match[1]);
        const serial = Number(match[2]);
        maxByYear.set(year, Math.max(maxByYear.get(year) || 0, serial));
      }
    }
    for (const [year, serial] of maxByYear) {
      await run(
        `INSERT INTO teacher_id_sequences (entry_year, last_serial) VALUES (?, ?)
         ON CONFLICT (entry_year) DO UPDATE
           SET last_serial = GREATEST(teacher_id_sequences.last_serial, excluded.last_serial)`,
        year, serial
      );
    }
    for (const teacher of teachers) {
      if (teacher.teacher_id) continue;
      const parsedYear = Number(String(teacher.created_at || '').slice(0, 4));
      const year = Number.isInteger(parsedYear) && parsedYear >= 1000 && parsedYear <= 9999
        ? parsedYear
        : new Date().getFullYear();
      const allocated = await get(
        `INSERT INTO teacher_id_sequences (entry_year, last_serial) VALUES (?, 1)
         ON CONFLICT (entry_year) DO UPDATE
           SET last_serial = teacher_id_sequences.last_serial + 1
         RETURNING last_serial`,
        year
      );
      await run(
        'UPDATE users SET teacher_id = ? WHERE id = ?',
        `TCH/${String(year).slice(-2)}/${String(allocated.last_serial).padStart(3, '0')}`,
        teacher.id
      );
    }
  });
}

async function migrateRegistrationNumbers() {
  await run("INSERT INTO settings (key, value) VALUES ('school_code', 'AF') ON CONFLICT (key) DO NOTHING");
  await refreshSettings();
  const schoolCode = String(setting('school_code') || '').trim().toUpperCase();
  if (!/^[A-Z]+$/.test(schoolCode)) {
    throw new Error('The school_code setting must contain one or more letters.');
  }

  await tx(async () => {
    const students = await all('SELECT id, reg_no, entry_year FROM students ORDER BY id');
    const byYear = new Map();
    const legacyYears = new Set();
    for (const student of students) {
      const oldYear = String(student.reg_no).match(/^[^/]+\/(\d{4})\/\d+$/);
      const currentYear = String(student.reg_no).match(/^[^/]+\/(\d{2})\/\d+$/);
      const entryYear = student.entry_year == null
        ? (oldYear ? Number(oldYear[1]) : currentYear ? 2000 + Number(currentYear[1]) : null)
        : Number(student.entry_year);
      if (!Number.isInteger(entryYear) || entryYear < 1000 || entryYear > 9999) {
        throw new Error(`Cannot determine the entry year for student ${student.id} (${student.reg_no}).`);
      }
      if (student.entry_year == null) {
        await run('UPDATE students SET entry_year = ? WHERE id = ?', entryYear, student.id);
      }
      if (!byYear.has(entryYear)) byYear.set(entryYear, []);
      byYear.get(entryYear).push({ ...student, entryYear, legacy: Boolean(oldYear) });
      if (oldYear) legacyYears.add(entryYear);
    }

    for (const entryYear of legacyYears) {
      const group = byYear.get(entryYear);
      for (const student of group) {
        await run('UPDATE students SET reg_no = ? WHERE id = ?', `__regno_migration__/${student.id}`, student.id);
      }
      for (let index = 0; index < group.length; index += 1) {
        const student = group[index];
        const regNo = `${schoolCode}/${String(entryYear).slice(-2)}/${String(index + 1).padStart(3, '0')}`;
        await run('UPDATE students SET reg_no = ? WHERE id = ?', regNo, student.id);
        if (student.legacy) {
          await run('UPDATE audit_log SET details = replace(details, ?, ?) WHERE POSITION(? IN details) > 0',
            student.reg_no, regNo, student.reg_no);
        }
      }
    }

    await run(`UPDATE result_pins
                  SET serial = (SELECT reg_no FROM students WHERE students.id = result_pins.student_id)
                WHERE serial != (SELECT reg_no FROM students WHERE students.id = result_pins.student_id)`);
    const serialByYear = new Map();
    for (const student of await all('SELECT entry_year, reg_no FROM students')) {
      const match = String(student.reg_no).match(/^[^/]+\/\d{2}\/(\d+)$/);
      if (!match) throw new Error(`Cannot determine the registration serial for ${student.reg_no}.`);
      const serial = Number(match[1]);
      serialByYear.set(student.entry_year, Math.max(serialByYear.get(student.entry_year) || 0, serial));
      await run('INSERT INTO student_reg_allocations (entry_year, serial) VALUES (?, ?) ON CONFLICT DO NOTHING',
        student.entry_year, serial);
    }
    for (const [entryYear, lastSerial] of serialByYear) {
      await run(`INSERT INTO student_reg_sequences (entry_year, last_serial) VALUES (?, ?)
        ON CONFLICT (entry_year) DO UPDATE SET last_serial = GREATEST(student_reg_sequences.last_serial, excluded.last_serial)`,
      entryYear, lastSerial);
    }
  });
}

async function seedSettings() {
  for (const [key, value] of Object.entries(SCHOOL_DEFAULTS)) {
    await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING', key, value);
  }
  await refreshSettings();
}

const passwordHash = (password) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
};

async function seedIfEmpty() {
  await seedSettings();
  return seedInitialState();
}

async function seedInitialState() {
  return tx(async () => {
    await currentSql().unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', ['afasss-initial-bootstrap']);
    const existing = await get('SELECT COUNT(*) AS n FROM users');
    if (Number(existing.n) > 0) return false;
    const email = String(process.env.INITIAL_SUPERADMIN_EMAIL || '').trim().toLowerCase();
    const password = String(process.env.INITIAL_SUPERADMIN_PASSWORD || '');
    if (!email || password.length < 12) {
      throw new Error('Empty Supabase database: set INITIAL_SUPERADMIN_EMAIL and a 12+ character INITIAL_SUPERADMIN_PASSWORD before starting the portal.');
    }

    const adminId = (await run(
      'INSERT INTO users (name, email, password_hash, role, phone) VALUES (?, ?, ?, ?, ?)',
      'System SuperAdmin', email, passwordHash(password), 'superadmin', null
    )).lastInsertRowid;
    const classes = {};
    for (const [name, level, section] of [
      ['JSS 1A', 'Junior Secondary', 'A'],
      ['JSS 2A', 'Junior Secondary', 'A'],
      ['SSS 1A', 'Senior Secondary', 'Science'],
      ['SSS 2A', 'Senior Secondary', 'Arts'],
    ]) {
      classes[name] = (await run(
        'INSERT INTO classes (name, level, section) VALUES (?, ?, ?)', name, level, section
      )).lastInsertRowid;
    }

    const subjects = {};
    for (const [name, code, category] of [
      ['English Language', 'ENG', 'General'], ['Mathematics', 'MTH', 'General'],
      ['Civic Education', 'CIV', 'General'], ['Computer Studies', 'CMP', 'General'],
      ['Christian Religious Studies', 'CRS', 'General'], ['Basic Science', 'BSC', 'Junior'],
      ['Social Studies', 'SOS', 'Junior'], ['Business Studies', 'BUS', 'Junior'],
      ['Biology', 'BIO', 'Science'], ['Physics', 'PHY', 'Science'], ['Chemistry', 'CHM', 'Science'],
      ['Further Mathematics', 'FMT', 'Science'], ['Literature-in-English', 'LIT', 'Arts'],
      ['Government', 'GOV', 'Arts'], ['Fine Arts', 'FAR', 'Arts'],
      ['Agricultural Science', 'AGR', 'General'],
    ]) {
      subjects[code] = (await run(
        'INSERT INTO subjects (name, code, category) VALUES (?, ?, ?)', name, code, category
      )).lastInsertRowid;
    }
    const classSubjects = {
      'JSS 1A': ['ENG', 'MTH', 'CIV', 'CMP', 'CRS', 'BSC', 'SOS', 'BUS', 'AGR'],
      'JSS 2A': ['ENG', 'MTH', 'CIV', 'CMP', 'CRS', 'BSC', 'SOS', 'BUS', 'AGR'],
      'SSS 1A': ['ENG', 'MTH', 'CIV', 'CMP', 'BIO', 'PHY', 'CHM', 'FMT', 'AGR'],
      'SSS 2A': ['ENG', 'MTH', 'CIV', 'LIT', 'GOV', 'CRS', 'BIO', 'AGR', 'FAR'],
    };
    for (const [className, subjectCodes] of Object.entries(classSubjects)) {
      for (const code of subjectCodes) {
        await run('INSERT INTO class_subjects (class_id, subject_id) VALUES (?, ?)',
          classes[className], subjects[code]);
      }
    }

    const sessionId = (await run(
      `INSERT INTO academic_sessions (name, start_date, end_date, status, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      '2026/2027', '2026-09-14', '2027-07-16', 'current', adminId
    )).lastInsertRowid;
    for (const [name, sequence, start, end, status, open, current] of [
      ['First Term', 1, '2026-09-14', '2026-12-18', 'active', 1, 1],
      ['Second Term', 2, '2027-01-11', '2027-03-26', 'upcoming', 0, 0],
      ['Third Term', 3, '2027-04-19', '2027-07-16', 'upcoming', 0, 0],
    ]) {
      await run(`INSERT INTO terms
        (session_id, name, sequence, start_date, end_date, status, result_status, results_open, is_current)
        VALUES (?, ?, ?, ?, ?, ?, 'awaiting_upload', ?, ?)`,
      sessionId, name, sequence, start, end, status, open, current);
    }
    await run('INSERT INTO audit_log (user_id, actor, action, details) VALUES (?, ?, ?, ?)',
      adminId, 'system', 'initial_seed', 'Supabase initialized with a secure SuperAdmin account and no demo student data.');
    return true;
  });
}

async function migrate() {
  await migrateSchema();
  await migrateRegistrationNumbers();
  await migrateTeacherIds();
  seeded = await seedIfEmpty();
  await run('DELETE FROM sessions_tbl WHERE expires_at <= ?', new Date().toISOString());
  return seeded;
}

const MIGRATION_RETRY_DELAYS_MS = [250, 750, 1500];
const READY_RETRY_COOLDOWN_MS = 5000;
const TRANSIENT_CONNECTION_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ECONNABORTED',
]);
let readyError = null;
let retrying = null;
let retryAfter = 0;

function isRetryableInitializationError(error) {
  const code = String(error && error.code || '');
  const message = String(error && error.message || '');
  return TRANSIENT_CONNECTION_CODES.has(code)
    || code.startsWith('08')
    || /Client network socket disconnected before secure TLS connection was established|socket hang up|connection terminated unexpectedly/i.test(message)
    || (code === '23505' && /pg_type_typname_nsp_index/i.test(message));
}

async function initializeWithRetry() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await migrate();
    } catch (error) {
      const delay = MIGRATION_RETRY_DELAYS_MS[attempt];
      if (!isRetryableInitializationError(error) || delay === undefined) throw error;
      console.warn(`Database initialization attempt ${attempt + 1} failed (${error.message}); retrying in ${delay}ms.`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

let ready = initializeWithRetry().catch((error) => {
  readyError = error;
  console.error('Database initialization failed:', error.message);
  throw error;
});

function ensureReady() {
  if (!readyError) return ready;
  if (retrying) return retrying;
  if (Date.now() < retryAfter) return Promise.reject(readyError);
  retryAfter = Date.now() + READY_RETRY_COOLDOWN_MS;
  retrying = initializeWithRetry().then((result) => {
    ready = Promise.resolve(result);
    readyError = null;
    retryAfter = 0;
    retrying = null;
    return result;
  }, (error) => {
    readyError = error;
    retryAfter = Date.now() + READY_RETRY_COOLDOWN_MS;
    retrying = null;
    console.error('Database initialization retry failed:', error.message);
    throw error;
  });
  return retrying;
}

const GRADE_SCALE = [
  { min: 70, grade: 'A1', remark: 'Excellent' },
  { min: 60, grade: 'B2', remark: 'Very Good' },
  { min: 50, grade: 'B3', remark: 'Good' },
  { min: 45, grade: 'C4', remark: 'Upper Credit' },
  { min: 40, grade: 'C5', remark: 'Credit' },
  { min: 35, grade: 'C6', remark: 'Lower Credit' },
  { min: 30, grade: 'D7', remark: 'Pass' },
  { min: 25, grade: 'E8', remark: 'Lower Pass' },
  { min: 0, grade: 'F9', remark: 'Fail' },
];

function gradeFor(total) {
  const value = Number(total) || 0;
  return GRADE_SCALE.find((grade) => value >= grade.min) || GRADE_SCALE[GRADE_SCALE.length - 1];
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3) return false;
  const [, salt, hash] = parts;
  const test = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const expected = Buffer.from(hash, 'hex');
  const actual = Buffer.from(test, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

module.exports = {
  db: sql, DB_FILE: null, all, get, run, tx,
  hashPassword: passwordHash, verifyPassword,
  GRADE_SCALE, gradeFor, setting, SCHOOL_DEFAULTS,
  get ready() { return ensureReady(); },
  get seeded() { return seeded; },
};
