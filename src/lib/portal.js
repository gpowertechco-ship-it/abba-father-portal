'use strict';
/**
 * Portal domain logic: academic sessions, terms, result computation,
 * grading, positions, publication and PIN access.
 */
const { all, get, run, tx, setting, GRADE_SCALE, gradeFor } = require('../db');

/* ------------------------------------------------------------------ */
/* lookups                                                            */
/* ------------------------------------------------------------------ */
const SELECT_CURRENT_SESSION = `SELECT * FROM academic_sessions WHERE status = 'current' ORDER BY id LIMIT 1`;

async function getCurrentSession() {
  return (await get(SELECT_CURRENT_SESSION)) || null;
}

async function getCurrentTerm() {
  return (await get(`SELECT t.*, s.name AS session_name FROM terms t
                JOIN academic_sessions s ON s.id = t.session_id
               WHERE t.is_current = 1 ORDER BY t.id LIMIT 1`)) || null;
}

async function getTerm(termId) {
  return (await get('SELECT t.*, s.name AS session_name, s.status AS session_status, s.archived AS session_archived, s.start_date AS session_start, s.end_date AS session_end FROM terms t JOIN academic_sessions s ON s.id = t.session_id WHERE t.id = ?', termId)) || null;
}

async function termsForSession(sessionId) {
  return all(`SELECT t.*, (SELECT COUNT(*) FROM results r WHERE r.term_id = t.id) AS result_count
                FROM terms t WHERE t.session_id = ? ORDER BY t.sequence`, sessionId);
}

async function allSessions() {
  return all(`SELECT s.*,
      (SELECT COUNT(*) FROM terms t WHERE t.session_id = s.id) AS term_count,
      (SELECT COUNT(*) FROM terms t WHERE t.session_id = s.id AND t.is_current = 1) AS has_current
    FROM academic_sessions s ORDER BY s.start_date DESC, s.id DESC`);
}

async function classesList() {
  return all('SELECT * FROM classes ORDER BY level DESC, name');
}

async function subjectsList() {
  return all('SELECT * FROM subjects ORDER BY name');
}

async function classSubjects(classId) {
  return all(`SELECT s.*, cs.id AS link_id FROM class_subjects cs
                JOIN subjects s ON s.id = cs.subject_id
               WHERE cs.class_id = ? ORDER BY s.name`, classId);
}

/* ------------------------------------------------------------------ */
/* status labels                                                      */
/* ------------------------------------------------------------------ */
const SESSION_STATUS_LABEL = {
  upcoming: 'Upcoming',
  current: 'Current / Active',
  closed: 'Closed / Archived',
};

const RESULT_STATUS_LABEL = {
  awaiting_upload: 'Awaiting Result Upload',
  in_progress: 'Result Upload in Progress',
  awaiting_review: 'Awaiting Principal Review',
  approved: 'Approved',
  published: 'Published',
};

function termStatusLabel(term) {
  if (!term) return 'No active term';
  if (term.status === 'upcoming') return 'Upcoming';
  if (term.status === 'closed') return 'Closed';
  return RESULT_STATUS_LABEL[term.result_status] || 'Active';
}

function termStatusTone(term) {
  if (!term) return 'neutral';
  if (term.status === 'closed') return 'neutral';
  if (term.status === 'upcoming') return 'neutral';
  switch (term.result_status) {
    case 'awaiting_upload': return 'warn';
    case 'in_progress': return 'info';
    case 'awaiting_review': return 'info';
    case 'approved': return 'ok';
    case 'published': return 'ok';
    default: return 'info';
  }
}

function sessionStatusLabel(session) {
  if (!session) return 'Not configured';
  return SESSION_STATUS_LABEL[session.status] || session.status;
}

/* ------------------------------------------------------------------ */
/* term lifecycle rules                                               */
/* ------------------------------------------------------------------ */
function isTermLocked(term) {
  if (!term) return true;
  return term.status === 'closed' || !!term.session_archived || term.session_status === 'closed';
}

function uploadBlockedReason(term) {
  if (!term) return 'No term is currently selected.';
  if (term.session_archived) return 'This academic session has been archived and can no longer receive results.';
  if (term.session_status === 'closed') return 'The academic session is closed. Results can no longer be entered.';
  if (term.status === 'closed') return 'This term is closed. Results can no longer be entered.';
  if (term.status === 'upcoming') return 'This term has not started yet. Results cannot be entered.';
  if (term.result_status === 'published' || term.result_status === 'approved') {
    return 'Results for this term have already been reviewed and locked by the Principal.';
  }
  if (!term.results_open) return 'The result upload window for this term is not open.';
  return null;
}

/* ------------------------------------------------------------------ */
/* result computation                                                 */
/* ------------------------------------------------------------------ */
function deriveTotals({ ca1, ca2, ca3, exam }) {
  const total = [ca1, ca2, ca3, exam].reduce((sum, v) => sum + (Number(v) || 0), 0);
  const grade = gradeFor(total);
  return { total, grade: grade.grade, grade_remark: grade.remark };
}

const AUTO_REMARK = (avg) => {
  if (avg >= 75) return 'An excellent and outstanding performance. Keep it up.';
  if (avg >= 65) return 'A very good performance. Sustain the effort.';
  if (avg >= 55) return 'A good performance. There is room for further improvement.';
  if (avg >= 45) return 'A fair performance. More commitment is required.';
  return 'Weak performance. Serious improvement is needed next term.';
};

/**
 * Full result sheet for one student and one term.
 * `includeUnpublished` is used by the Principal/Teacher preview.
 */
async function buildSheet(studentId, termId, { includeUnpublished = false } = {}) {
  const student = await get(`SELECT st.*, c.name AS class_name, c.level AS class_level
                         FROM students st JOIN classes c ON c.id = st.class_id WHERE st.id = ?`, studentId);
  if (!student) return null;
  const term = await getTerm(termId);
  if (!term) return null;

  const statusFilter = includeUnpublished ? `r.status IN ('submitted','approved','published')` : `r.status IN ('approved','published')`;
  const rows = await all(
    `SELECT r.*, sub.name AS subject_name, sub.code AS subject_code
       FROM results r JOIN subjects sub ON sub.id = r.subject_id
      WHERE r.student_id = ? AND r.term_id = ? AND ${statusFilter}
      ORDER BY sub.name`, studentId, termId
  );

  const summary = await get('SELECT * FROM term_summaries WHERE student_id = ? AND term_id = ?', studentId, termId);
  const subjectsOffered = rows.length;
  const totalMarks = rows.reduce((sum, r) => sum + Number(r.total || 0), 0);
  const average = subjectsOffered ? Number((totalMarks / subjectsOffered).toFixed(2)) : 0;

  // class-wide statistics (computed live from stored totals)
  const classStats = await classTermStats(student.class_id, termId, includeUnpublished);
  const position = classStats.ranking.findIndex((r) => r.student_id === studentId) + 1;

  const remark = (summary && summary.principal_remark) || (subjectsOffered ? AUTO_REMARK(average) : '—');
  const publishedAt = (summary && summary.published_at) ||
    (term.result_status === 'published' ? term.published_at : null);

  return {
    student,
    term,
    rows,
    subjectsOffered,
    totalMarks,
    average,
    obtainable: subjectsOffered * obtainableMarks(),
    position: position > 0 ? position : null,
    classSize: classStats.count,
    classAverage: classStats.average,
    remark,
    publishedAt,
    published: term.result_status === 'published' && rows.length > 0,
  };
}

async function buildSampleSheet() {
  const term = await getCurrentTerm();
  if (!term) throw new Error('Cannot render the sample result sheet without an academic term.');
  return {
    student: {
      id: 0,
      full_name: 'Sample Student',
      reg_no: `${String(setting('school_code') || 'AF').trim().toUpperCase()}/26/000`,
      class_name: '—',
      class_level: '',
    },
    term,
    rows: [],
    subjectsOffered: 0,
    totalMarks: null,
    average: null,
    obtainable: null,
    position: null,
    classSize: 0,
    classAverage: 0,
    remark: '—',
    publishedAt: null,
    published: false,
    isSample: true,
  };
}

function obtainableMarks() {
  return Number(setting('ca1_max', '10')) + Number(setting('ca2_max', '10')) +
    Number(setting('ca3_max', '10')) + Number(setting('exam_max', '70'));
}

async function classTermStats(classId, termId, includeUnpublished = false) {
  const statusFilter = includeUnpublished
    ? `r.status IN ('submitted','approved','published')`
    : `r.status IN ('approved','published')`;
  const rows = await all(
    `SELECT r.student_id, AVG(r.total) AS avg_total, SUM(r.total) AS sum_total, COUNT(*) AS subject_count
       FROM results r JOIN students st ON st.id = r.student_id
      WHERE st.class_id = ? AND r.term_id = ? AND ${statusFilter}
      GROUP BY r.student_id`, classId, termId
  );
  const ranking = rows
    .map((r) => ({ student_id: r.student_id, avg: Number(r.avg_total || 0) }))
    .sort((a, b) => b.avg - a.avg);
  const average = rows.length
    ? Number((rows.reduce((s, r) => s + Number(r.avg_total || 0), 0) / rows.length).toFixed(2))
    : 0;
  return { ranking, average, count: rows.length };
}

/** Recompute and persist positions/statistics for every student in a term. */
async function refreshTermSummaries(termId) {
  await tx(async () => {
    const students = await all('SELECT DISTINCT st.id, st.class_id FROM results r JOIN students st ON st.id = r.student_id WHERE r.term_id = ?', termId);
    for (const s of students) {
      const stats = await classTermStats(s.class_id, termId, true);
      const pos = stats.ranking.findIndex((r) => r.student_id === s.id) + 1;
      const agg = await get(
        `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total, COALESCE(AVG(total),0) AS avg
           FROM results WHERE student_id = ? AND term_id = ? AND status IN ('submitted','approved','published')`,
        s.id, termId
      );
      await run(
        `INSERT INTO term_summaries (student_id, term_id, class_position, class_average, total_marks, average, subjects_offered)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (student_id, term_id) DO UPDATE SET
           class_position = excluded.class_position,
           class_average = excluded.class_average,
           total_marks = excluded.total_marks,
           average = excluded.average,
           subjects_offered = excluded.subjects_offered`,
        s.id, termId, pos || null, stats.average, agg.total, Number(Number(agg.avg).toFixed(2)), agg.n
      );
    }
  });
}

/* ------------------------------------------------------------------ */
/* counts / dashboard                                                 */
/* ------------------------------------------------------------------ */
async function termResultCounts(termId) {
  const row = await get(
    `SELECT
       COUNT(*) AS uploaded,
       SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END) AS awaiting_review,
       SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
       SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published
     FROM results WHERE term_id = ?`, termId
  ) || {};
  return {
    uploaded: Number(row.uploaded || 0),
    awaitingReview: Number(row.awaiting_review || 0),
    approved: Number(row.approved || 0),
    published: Number(row.published || 0),
  };
}

async function sessionDashboard(sessionId) {
  const session = await get('SELECT * FROM academic_sessions WHERE id = ?', sessionId);
  if (!session) return null;
  const terms = await termsForSession(sessionId);
  const currentTerm = terms.find((t) => t.is_current) || terms.find((t) => t.status === 'active') || null;
  const studentCount = (await get('SELECT COUNT(*) AS n FROM students WHERE status = ?', 'active')).n;
  const subjectCount = (await get('SELECT COUNT(DISTINCT subject_id) AS n FROM results r JOIN terms t ON t.id = r.term_id WHERE t.session_id = ?', sessionId)).n
    || (await get('SELECT COUNT(*) AS n FROM subjects')).n;
  const counts = await get(
    `SELECT COUNT(*) AS uploaded,
            SUM(CASE WHEN r.status = 'submitted' THEN 1 ELSE 0 END) AS awaiting_review,
            SUM(CASE WHEN r.status = 'approved' THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN r.status = 'published' THEN 1 ELSE 0 END) AS published
       FROM results r JOIN terms t ON t.id = r.term_id WHERE t.session_id = ?`, sessionId
  ) || {};
  return {
    session,
    currentTerm,
    terms,
    studentCount: Number(studentCount || 0),
    subjectCount: Number(subjectCount || 0),
    uploaded: Number(counts.uploaded || 0),
    awaitingReview: Number(counts.awaiting_review || 0),
    approved: Number(counts.approved || 0),
    published: Number(counts.published || 0),
    teachers: (await get(`SELECT COUNT(DISTINCT teacher_id) AS n FROM teacher_assignments`)).n,
  };
}

/** Outstanding work that must be confirmed before a session/term is closed. */
async function closureWarnings(sessionId) {
  const rows = await all(
    `SELECT t.id, t.name, t.result_status, t.status,
            COUNT(r.id) AS total,
            SUM(CASE WHEN r.status = 'submitted' THEN 1 ELSE 0 END) AS pending_review,
            SUM(CASE WHEN r.status = 'approved' THEN 1 ELSE 0 END) AS approved_unpublished
       FROM terms t LEFT JOIN results r ON r.term_id = t.id
      WHERE t.session_id = ?
      GROUP BY t.id ORDER BY t.sequence`, sessionId
  );
  const warnings = [];
  for (const t of rows) {
    const pending = Number(t.pending_review || 0);
    const approved = Number(t.approved_unpublished || 0);
    if (pending > 0) warnings.push({ term: t.name, kind: 'pending_review', count: pending, message: `${pending} result entr${pending === 1 ? 'y is' : 'ies are'} still awaiting Principal review in ${t.name}.` });
    if (approved > 0) warnings.push({ term: t.name, kind: 'approved_unpublished', count: approved, message: `${approved} approved result entr${approved === 1 ? 'y has' : 'ies have'} not been published in ${t.name}.` });
    if (t.status === 'active' && t.result_status === 'in_progress') warnings.push({ term: t.name, kind: 'upload_open', count: 0, message: `Result upload is still in progress in ${t.name}.` });
    if (t.status === 'active' && t.result_status === 'awaiting_upload') warnings.push({ term: t.name, kind: 'awaiting_upload', count: 0, message: `Teachers have not uploaded any results for ${t.name}.` });
  }
  return warnings;
}

/* ------------------------------------------------------------------ */
/* PIN access                                                         */
/* ------------------------------------------------------------------ */
async function pinFor(studentId, termId) {
  return (await get('SELECT * FROM result_pins WHERE student_id = ? AND term_id = ?', studentId, termId)) || null;
}

async function checkPin(studentId, termId, pin) {
  const record = await pinFor(studentId, termId);
  if (!record) return { ok: false, reason: 'No access PIN has been issued to you for this term. Please contact the school office.' };
  if (record.status === 'revoked') return { ok: false, reason: 'This result PIN has been revoked. Please contact the school office.' };
  if (String(record.pin).trim() !== String(pin || '').trim()) return { ok: false, reason: 'The result PIN you entered is not correct.' };
  if (record.status === 'active') {
    await run(`UPDATE result_pins SET status = 'used', used_at = datetime('now') WHERE id = ?`, record.id);
  }
  return { ok: true, record };
}

function generatePin() {
  const a = String(1000 + Math.floor(Math.random() * 9000));
  const b = String(1000 + Math.floor(Math.random() * 9000));
  return `${a}-${b}`;
}

function audit(user, action, details) {
  return run('INSERT INTO audit_log (user_id, actor, action, details) VALUES (?, ?, ?, ?)',
    user ? user.id : null, user ? `${user.name} (${user.role})` : 'system', action, details || null);
}

module.exports = {
  getCurrentSession, getCurrentTerm, getTerm, termsForSession, allSessions,
  classesList, subjectsList, classSubjects,
  SESSION_STATUS_LABEL, RESULT_STATUS_LABEL, termStatusLabel, termStatusTone, sessionStatusLabel,
  isTermLocked, uploadBlockedReason,
  deriveTotals, buildSheet, buildSampleSheet, obtainableMarks, classTermStats, refreshTermSummaries,
  termResultCounts, sessionDashboard, closureWarnings,
  pinFor, checkPin, generatePin, gradeFor, GRADE_SCALE, autoRemark: AUTO_REMARK,
  audit,
};
