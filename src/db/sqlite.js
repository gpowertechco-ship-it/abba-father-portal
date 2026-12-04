'use strict';
/**
 * AFASSS Result Portal — database layer.
 * Uses Node's built-in SQLite driver (node:sqlite) so the portal has no native
 * build dependencies. The schema and the initial deployment state are created
 * automatically on first boot.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.AFASSS_DATA_DIR || path.join(__dirname, '..', '..', 'data');
const DB_FILE = process.env.AFASSS_DB || path.join(DATA_DIR, 'afasss.db');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

/* ------------------------------------------------------------------ */
/* small query helpers                                                */
/* ------------------------------------------------------------------ */
function all(sql, ...params) {
  return db.prepare(sql).all(...params);
}
function get(sql, ...params) {
  return db.prepare(sql).get(...params);
}
function run(sql, ...params) {
  return db.prepare(sql).run(...params);
}
function tx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.then((value) => {
        db.exec('COMMIT');
        return value;
      }, (err) => {
        try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
        throw err;
      });
    }
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* schema                                                              */
/* ------------------------------------------------------------------ */
function migrate() {
  db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('superadmin','principal','teacher','student')),
    teacher_id TEXT,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    phone TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS temporary_credentials (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    password_ciphertext TEXT NOT NULL,
    password_nonce TEXT NOT NULL,
    password_tag TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS teacher_id_sequences (
    entry_year INTEGER PRIMARY KEY,
    last_serial INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS permission_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL,
    granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    granted_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, permission)
  );

  CREATE TABLE IF NOT EXISTS permission_denials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL,
    revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    revoked_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, permission)
  );

  CREATE TABLE IF NOT EXISTS sessions_tbl (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    level TEXT NOT NULL,
    section TEXT NOT NULL,
    form_master TEXT
  );

  CREATE TABLE IF NOT EXISTS subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT 'General'
  );

  CREATE TABLE IF NOT EXISTS class_subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    UNIQUE (class_id, subject_id)
  );

  CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reg_no TEXT NOT NULL UNIQUE,
    entry_year INTEGER,
    full_name TEXT NOT NULL,
    class_id INTEGER NOT NULL REFERENCES classes(id),
    gender TEXT,
    date_of_birth TEXT,
    guardian_name TEXT,
    guardian_phone TEXT,
    address TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS student_reg_sequences (
    entry_year INTEGER PRIMARY KEY,
    last_serial INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS student_reg_allocations (
    entry_year INTEGER NOT NULL,
    serial INTEGER NOT NULL,
    PRIMARY KEY (entry_year, serial)
  );

  CREATE TABLE IF NOT EXISTS teacher_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    UNIQUE (teacher_id, class_id, subject_id)
  );

  CREATE TABLE IF NOT EXISTS academic_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming','current','closed')),
    archived INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by INTEGER REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    start_date TEXT,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'upcoming'
      CHECK (status IN ('upcoming','active','closed')),
    result_status TEXT NOT NULL DEFAULT 'awaiting_upload'
      CHECK (result_status IN ('awaiting_upload','in_progress','awaiting_review','approved','published')),
    results_open INTEGER NOT NULL DEFAULT 0,
    is_current INTEGER NOT NULL DEFAULT 0,
    published_at TEXT,
    published_by INTEGER REFERENCES users(id),
    closed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (session_id, name)
  );

  CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    class_id INTEGER NOT NULL REFERENCES classes(id),
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    session_id INTEGER NOT NULL REFERENCES academic_sessions(id),
    term_id INTEGER NOT NULL REFERENCES terms(id),
    ca1 REAL NOT NULL DEFAULT 0,
    ca2 REAL NOT NULL DEFAULT 0,
    ca3 REAL NOT NULL DEFAULT 0,
    exam REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    grade TEXT,
    grade_remark TEXT,
    status TEXT NOT NULL DEFAULT 'submitted'
      CHECK (status IN ('submitted','approved','published','rejected')),
    entered_by INTEGER REFERENCES users(id),
    submitted_at TEXT,
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (student_id, subject_id, term_id)
  );

  CREATE TABLE IF NOT EXISTS term_summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
    principal_remark TEXT,
    class_position INTEGER,
    class_average REAL,
    total_marks REAL,
    average REAL,
    subjects_offered INTEGER,
    published_at TEXT,
    published_by INTEGER REFERENCES users(id),
    UNIQUE (student_id, term_id)
  );

  CREATE TABLE IF NOT EXISTS result_pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
    pin TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','revoked')),
    serial TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    used_at TEXT,
    UNIQUE (student_id, term_id)
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'News',
    published INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    subject TEXT,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    handled INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    actor TEXT,
    action TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS admissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    applicant_name TEXT NOT NULL,
    gender TEXT,
    date_of_birth TEXT,
    class_applied TEXT NOT NULL,
    guardian_name TEXT NOT NULL,
    guardian_phone TEXT NOT NULL,
    guardian_email TEXT,
    previous_school TEXT,
    address TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_results_term ON results(term_id);
  CREATE INDEX IF NOT EXISTS idx_results_student ON results(student_id);
  CREATE INDEX IF NOT EXISTS idx_terms_session ON terms(session_id);
  `);

  const studentColumns = all('PRAGMA table_info(students)');
  if (!studentColumns.some((column) => column.name === 'entry_year')) {
    db.exec('ALTER TABLE students ADD COLUMN entry_year INTEGER');
  }
  const userColumns = all('PRAGMA table_info(users)');
  if (!userColumns.some((column) => column.name === 'teacher_id')) {
    db.exec('ALTER TABLE users ADD COLUMN teacher_id TEXT');
  }
  if (!userColumns.some((column) => column.name === 'must_change_password')) {
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_teacher_id ON users(teacher_id)');
  migrateTeacherIds();

  run("INSERT OR IGNORE INTO settings (key, value) VALUES ('school_code', 'AF')");
  const schoolCode = String(setting('school_code') || '').trim().toUpperCase();
  if (!/^[A-Z]+$/.test(schoolCode)) {
    throw new Error('The school_code setting must contain one or more letters.');
  }

  function migrateTeacherIds() {
    tx(() => {
      const teachers = all(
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
        run(
          `INSERT INTO teacher_id_sequences (entry_year, last_serial) VALUES (?, ?)
           ON CONFLICT (entry_year) DO UPDATE
             SET last_serial = MAX(last_serial, excluded.last_serial)`,
          year, serial
        );
      }
      for (const teacher of teachers) {
        if (teacher.teacher_id) continue;
        const parsedYear = Number(String(teacher.created_at || '').slice(0, 4));
        const year = Number.isInteger(parsedYear) && parsedYear >= 1000 && parsedYear <= 9999
          ? parsedYear
          : new Date().getFullYear();
        const allocated = get(
          `INSERT INTO teacher_id_sequences (entry_year, last_serial) VALUES (?, 1)
           ON CONFLICT (entry_year) DO UPDATE
             SET last_serial = teacher_id_sequences.last_serial + 1
           RETURNING last_serial`,
          year
        );
        run('UPDATE users SET teacher_id = ? WHERE id = ?', `TCH/${String(year).slice(-2)}/${String(allocated.last_serial).padStart(3, '0')}`, teacher.id);
      }
    });
  }

  tx(() => {
    const students = all('SELECT id, reg_no, entry_year FROM students ORDER BY id');
    const byYear = new Map();
    const legacyYears = new Set();

    for (const student of students) {
      const legacyMatch = String(student.reg_no).match(/^[^/]+\/(\d{4})\/\d+$/);
      const currentMatch = String(student.reg_no).match(/^[^/]+\/(\d{2})\/\d+$/);
      const entryYear = student.entry_year == null
        ? (legacyMatch ? Number(legacyMatch[1]) : currentMatch ? 2000 + Number(currentMatch[1]) : null)
        : Number(student.entry_year);
      if (!Number.isInteger(entryYear) || entryYear < 1000 || entryYear > 9999) {
        throw new Error(`Cannot determine the entry year for student ${student.id} (${student.reg_no}).`);
      }

      if (student.entry_year == null) {
        run('UPDATE students SET entry_year = ? WHERE id = ?', entryYear, student.id);
      }
      if (!byYear.has(entryYear)) byYear.set(entryYear, []);
      byYear.get(entryYear).push({ ...student, entryYear, legacy: Boolean(legacyMatch) });
      if (legacyMatch) legacyYears.add(entryYear);
    }

    for (const entryYear of legacyYears) {
      const group = byYear.get(entryYear);
      for (const student of group) {
        run('UPDATE students SET reg_no = ? WHERE id = ?', `__regno_migration__/${student.id}`, student.id);
      }
      group.forEach((student, index) => {
        const regNo = `${schoolCode}/${String(entryYear).slice(-2)}/${String(index + 1).padStart(3, '0')}`;
        run('UPDATE students SET reg_no = ? WHERE id = ?', regNo, student.id);
        if (student.legacy) {
          run('UPDATE audit_log SET details = replace(details, ?, ?) WHERE instr(details, ?) > 0',
            student.reg_no, regNo, student.reg_no);
        }
      });
    }

    run(`UPDATE result_pins
            SET serial = (SELECT reg_no FROM students WHERE students.id = result_pins.student_id)
          WHERE serial != (SELECT reg_no FROM students WHERE students.id = result_pins.student_id)`);

    const serialByYear = new Map();
    for (const student of all('SELECT entry_year, reg_no FROM students')) {
      const match = String(student.reg_no).match(/^[^/]+\/\d{2}\/(\d+)$/);
      if (!match) throw new Error(`Cannot determine the registration serial for ${student.reg_no}.`);
      const serial = Number(match[1]);
      serialByYear.set(student.entry_year, Math.max(serialByYear.get(student.entry_year) || 0, serial));
      run('INSERT OR IGNORE INTO student_reg_allocations (entry_year, serial) VALUES (?, ?)',
        student.entry_year, serial);
    }
    for (const [entryYear, lastSerial] of serialByYear) {
      run(`INSERT INTO student_reg_sequences (entry_year, last_serial) VALUES (?, ?)
           ON CONFLICT (entry_year) DO UPDATE SET last_serial = MAX(last_serial, excluded.last_serial)`,
        entryYear, lastSerial);
    }
  });
}

/* ------------------------------------------------------------------ */
/* password helpers                                                    */
/* ------------------------------------------------------------------ */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3) return false;
  const [, salt, hash] = parts;
  const test = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(test, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/* grading                                                             */
/* ------------------------------------------------------------------ */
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
  const t = Number(total) || 0;
  return GRADE_SCALE.find((g) => t >= g.min) || GRADE_SCALE[GRADE_SCALE.length - 1];
}

/* ------------------------------------------------------------------ */
/* seed — initial deployment state                                    */
/* ------------------------------------------------------------------ */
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

function seedSettings() {
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(SCHOOL_DEFAULTS)) insert.run(key, value);
}

function setting(key, fallback = '') {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

function seedIfEmpty() {
  seedSettings();
  const existing = get('SELECT COUNT(*) AS n FROM users');
  if (existing && existing.n > 0) return false;
  seedAll();
  return true;
}

function seedAll() {
  tx(() => {
    /* ---- users ---- */
    const insertUser = db.prepare(
      'INSERT INTO users (name, email, password_hash, role, phone, teacher_id) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const superadminId = Number(insertUser.run(
      'System SuperAdmin', 'superadmin@afasss.ng', hashPassword('Admin@2026'), 'superadmin', null, null
    ).lastInsertRowid);
    const principalId = Number(insertUser.run(
      'The Principal', 'principal@afasss.ng', hashPassword('Principal@2026'), 'principal', null, null
    ).lastInsertRowid);
    const seededTeacherId = `TCH/${String(new Date().getFullYear()).slice(-2)}/001`;
    const teacherId = Number(insertUser.run(
      'Test Teacher', 'teacher@afasss.ng', hashPassword('Teacher@2026'), 'teacher', null, seededTeacherId
    ).lastInsertRowid);
    const studentUserId = Number(insertUser.run(
      'Test Student', 'student@afasss.ng', hashPassword('Student@2026'), 'student', null, null
    ).lastInsertRowid);
    run(
      'INSERT INTO teacher_id_sequences (entry_year, last_serial) VALUES (?, 1) ON CONFLICT (entry_year) DO NOTHING',
      new Date().getFullYear()
    );

    /* ---- classes ---- */
    const insertClass = db.prepare('INSERT INTO classes (name, level, section, form_master) VALUES (?, ?, ?, ?)');
    const classes = {};
    for (const [name, level, section, master] of [
      ['JSS 1A', 'Junior Secondary', 'A', null],
      ['JSS 2A', 'Junior Secondary', 'A', null],
      ['SSS 1A', 'Senior Secondary', 'Science', null],
      ['SSS 2A', 'Senior Secondary', 'Arts', null],
    ]) {
      classes[name] = Number(insertClass.run(name, level, section, master).lastInsertRowid);
    }

    /* ---- subjects ---- */
    const insertSubject = db.prepare('INSERT INTO subjects (name, code, category) VALUES (?, ?, ?)');
    const subjects = {};
    for (const [name, code, cat] of [
      ['English Language', 'ENG', 'General'],
      ['Mathematics', 'MTH', 'General'],
      ['Civic Education', 'CIV', 'General'],
      ['Computer Studies', 'CMP', 'General'],
      ['Christian Religious Studies', 'CRS', 'General'],
      ['Basic Science', 'BSC', 'Junior'],
      ['Social Studies', 'SOS', 'Junior'],
      ['Business Studies', 'BUS', 'Junior'],
      ['Biology', 'BIO', 'Science'],
      ['Physics', 'PHY', 'Science'],
      ['Chemistry', 'CHM', 'Science'],
      ['Further Mathematics', 'FMT', 'Science'],
      ['Literature-in-English', 'LIT', 'Arts'],
      ['Government', 'GOV', 'Arts'],
      ['Fine Arts', 'FAR', 'Arts'],
      ['Agricultural Science', 'AGR', 'General'],
    ]) {
      subjects[code] = Number(insertSubject.run(name, code, cat).lastInsertRowid);
    }

    const classSubjects = {
      'JSS 1A': ['ENG', 'MTH', 'CIV', 'CMP', 'CRS', 'BSC', 'SOS', 'BUS', 'AGR'],
      'JSS 2A': ['ENG', 'MTH', 'CIV', 'CMP', 'CRS', 'BSC', 'SOS', 'BUS', 'AGR'],
      'SSS 1A': ['ENG', 'MTH', 'CIV', 'CMP', 'BIO', 'PHY', 'CHM', 'FMT', 'AGR'],
      'SSS 2A': ['ENG', 'MTH', 'CIV', 'LIT', 'GOV', 'CRS', 'BIO', 'AGR', 'FAR'],
    };
    const insertClassSubject = db.prepare('INSERT INTO class_subjects (class_id, subject_id) VALUES (?, ?)');
    for (const [className, codes] of Object.entries(classSubjects)) {
      for (const code of codes) insertClassSubject.run(classes[className], subjects[code]);
    }

    /* ---- academic sessions ---- */
    const insertSession = db.prepare(
      'INSERT INTO academic_sessions (name, start_date, end_date, status, created_by) VALUES (?, ?, ?, ?, ?)'
    );
    const currentSessionId = Number(insertSession.run('2026/2027', '2026-09-14', '2027-07-16', 'current', principalId).lastInsertRowid);

    /* ---- terms ---- */
    const insertTerm = db.prepare(`
      INSERT INTO terms (session_id, name, sequence, start_date, end_date, status, result_status, results_open, is_current, published_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    // Initial deployment state: 2026/2027 First Term is current and awaiting result upload.
    const currentTermId = Number(insertTerm.run(
      currentSessionId, 'First Term', 1, '2026-09-14', '2026-12-18',
      'active', 'awaiting_upload', 1, 1, null, null
    ).lastInsertRowid);
    const secondTermId = Number(insertTerm.run(
      currentSessionId, 'Second Term', 2, '2027-01-11', '2027-03-26',
      'upcoming', 'awaiting_upload', 0, 0, null, null
    ).lastInsertRowid);
    insertTerm.run(currentSessionId, 'Third Term', 3, '2027-04-19', '2027-07-16',
      'upcoming', 'awaiting_upload', 0, 0, null, null);

    /* ---- students ---- */
    const insertStudent = db.prepare(`
      INSERT INTO students (user_id, reg_no, entry_year, full_name, class_id, gender, date_of_birth, guardian_name, guardian_phone, address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const schoolCode = String(setting('school_code') || '').trim().toUpperCase();
    const regNo = `${schoolCode}/26/001`;
    const studentId = Number(insertStudent.run(
      studentUserId, regNo, 2026, 'Test Student', classes['JSS 1A'],
      null, null, null, null, null
    ).lastInsertRowid);
    run('INSERT INTO student_reg_allocations (entry_year, serial) VALUES (?, ?)', 2026, 1);
    run(`INSERT INTO student_reg_sequences (entry_year, last_serial) VALUES (?, ?)
         ON CONFLICT (entry_year) DO UPDATE SET last_serial = MAX(last_serial, excluded.last_serial)`,
      2026, 1);

    run('INSERT INTO audit_log (user_id, actor, action, details) VALUES (?, ?, ?, ?)',
      null, 'system', 'initial_seed',
      'Portal initialized with one test account per role and no results or result PINs.');
  });
}

/** Wipe all data (used by `npm run seed` to restore the initial deployment state). */
function wipeAll() {
  const tables = ['permission_denials', 'permission_grants', 'result_pins', 'term_summaries', 'results', 'admissions', 'contact_messages',
    'announcements', 'audit_log', 'teacher_assignments', 'class_subjects', 'students',
    'student_reg_sequences', 'student_reg_allocations', 'teacher_id_sequences',
    'terms', 'academic_sessions', 'subjects', 'classes', 'sessions_tbl', 'temporary_credentials', 'users', 'settings'];
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of tables) {
    try { db.exec(`DELETE FROM ${t}`); } catch (_) { /* table may not exist yet */ }
    try { db.exec(`DELETE FROM sqlite_sequence WHERE name = '${t}'`); } catch (_) { /* no autoincrement */ }
  }
  db.exec('PRAGMA foreign_keys = ON;');
}

migrate();
let seeded = false;
if (process.argv.includes('--reseed')) {
  wipeAll();
  seedSettings();
  seedAll();
  seeded = true;
  console.log('Database reseeded to the initial deployment state.');
} else {
  seeded = seedIfEmpty();
}
run('DELETE FROM sessions_tbl WHERE expires_at <= ?', new Date().toISOString());

module.exports = {
  db, DB_FILE, all, get, run, tx,
  hashPassword, verifyPassword,
  GRADE_SCALE, gradeFor,
  setting, SCHOOL_DEFAULTS, seeded,
  ready: Promise.resolve(seeded),
};
