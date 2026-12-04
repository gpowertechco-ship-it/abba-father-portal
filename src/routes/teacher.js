'use strict';
const express = require('express');
const { all, get, run, setting } = require('../db');
const portal = require('../lib/portal');
const { requireRole } = require('../lib/auth');

const router = express.Router();
const teacherOnly = requireRole('teacher');

async function assignments(teacherId) {
  return all(
    `SELECT ta.id, ta.class_id, ta.subject_id, c.name AS class_name, s.name AS subject_name, s.code AS subject_code
       FROM teacher_assignments ta
       JOIN classes c ON c.id = ta.class_id
       JOIN subjects s ON s.id = ta.subject_id
      WHERE ta.teacher_id = ?
      ORDER BY c.name, s.name`, teacherId
  );
}

async function teacherStats(teacherId, termId) {
  if (!termId) return { entered: 0, total: 0, assignments: 0 };
  const assignments_ = await assignments(teacherId);
  let total = 0;
  let entered = 0;
  for (const a of assignments_) {
    total += Number((await get('SELECT COUNT(*) AS n FROM students WHERE class_id = ? AND status = ?', a.class_id, 'active')).n);
    entered += Number((await get('SELECT COUNT(*) AS n FROM results WHERE class_id = ? AND subject_id = ? AND term_id = ? AND entered_by = ?',
      a.class_id, a.subject_id, termId, teacherId)).n);
  }
  return { entered, total, assignments: assignments_.length };
}

router.get('/teacher', teacherOnly, async (req, res) => {
  const list = await assignments(req.user.id);
  const term = await portal.getCurrentTerm();
  const sessions = await portal.allSessions();
  const stats = await teacherStats(req.user.id, term ? term.id : null);
  const termOptions = [];
  for (const s of sessions) {
    for (const t of await portal.termsForSession(s.id)) {
      termOptions.push({ ...t, session_name: s.name, session_status: s.status, archived: s.archived });
    }
  }
  res.render('portal/teacher/dashboard', {
    layout: 'layouts/app',
    pageTitle: 'Teacher Dashboard',
    topbarTitle: 'Teacher Dashboard',
    list,
    stats,
    term,
    termOptions,
    blocked: term ? portal.uploadBlockedReason({ ...term, session_status: (await portal.getCurrentSession())?.status, session_archived: 0 }) : 'No active term.',
    recent: term ? await all(
      `SELECT r.*, st.full_name, st.reg_no, sub.name AS subject_name
         FROM results r JOIN students st ON st.id = r.student_id JOIN subjects sub ON sub.id = r.subject_id
        WHERE r.entered_by = ? AND r.term_id = ? ORDER BY r.updated_at DESC LIMIT 8`, req.user.id, term.id
    ) : [],
  });
});

/** Result entry screen: teachers must pick session + term (current preselected). */
router.get('/teacher/results', teacherOnly, async (req, res) => {
  const list = await assignments(req.user.id);
  const sessions = await portal.allSessions();
  const currentTerm = await portal.getCurrentTerm();
  const termId = Number(req.query.term || (currentTerm ? currentTerm.id : 0));
  const term = termId ? await portal.getTerm(termId) : null;
  const classId = Number(req.query.class || (list[0] ? list[0].class_id : 0));
  const subjectId = Number(req.query.subject || 0);
  const myAssignment = list.find((a) => a.class_id === classId && a.subject_id === subjectId)
    || list.find((a) => a.class_id === classId);
  const resolvedSubjectId = myAssignment ? myAssignment.subject_id : 0;

  let students = [];
  let existing = {};
  if (term && classId && resolvedSubjectId) {
    students = await all(`SELECT * FROM students WHERE class_id = ? AND status = 'active' ORDER BY full_name`, classId);
    for (const r of await all('SELECT * FROM results WHERE class_id = ? AND subject_id = ? AND term_id = ?',
      classId, resolvedSubjectId, term.id)) {
      existing[r.student_id] = r;
    }
  }

  const termOptions = [];
  for (const s of sessions) {
    for (const t of await portal.termsForSession(s.id)) {
      termOptions.push({ ...t, session_name: s.name, session_status: s.status, session_archived: s.archived });
    }
  }

  res.render('portal/teacher/results', {
    layout: 'layouts/app',
    pageTitle: 'Enter Results',
    topbarTitle: 'Result Entry',
    list,
    sessions,
    term,
    termOptions,
    classId,
    subjectId: resolvedSubjectId,
    students,
    existing,
    marks: {
      ca1: Number(setting('ca1_max', '10')),
      ca2: Number(setting('ca2_max', '10')),
      ca3: Number(setting('ca3_max', '10')),
      exam: Number(setting('exam_max', '70')),
    },
    blocked: term ? portal.uploadBlockedReason(term) : 'Select an academic session and term.',
  });
});

router.post('/teacher/results', teacherOnly, async (req, res) => {
  const term = await portal.getTerm(Number(req.body.term_id));
  if (!term) { res.flash('danger', 'Select a valid academic session and term.'); return res.redirect('/teacher/results'); }
  const blocked = portal.uploadBlockedReason(term);
  if (blocked) { res.flash('danger', blocked); return res.redirect(`/teacher/results?term=${term.id}`); }

  const classId = Number(req.body.class_id);
  const subjectId = Number(req.body.subject_id);
  const allowed = await get('SELECT 1 AS ok FROM teacher_assignments WHERE teacher_id = ? AND class_id = ? AND subject_id = ?',
    req.user.id, classId, subjectId);
  if (!allowed) {
    res.flash('danger', 'You are not assigned to teach this subject in this class.');
    return res.redirect(`/teacher/results?term=${term.id}`);
  }

  const maxCa1 = Number(setting('ca1_max', '10'));
  const maxCa2 = Number(setting('ca2_max', '10'));
  const maxCa3 = Number(setting('ca3_max', '10'));
  const maxExam = Number(setting('exam_max', '70'));
  const errors = [];
  let saved = 0;

  // Field names are flat (ca1_<studentId>) on purpose: nested numeric keys are
  // converted to arrays by the query-string parser and would mis-assign rows.
  const roster = await all(`SELECT * FROM students WHERE class_id = ? AND status = 'active'`, classId);
  for (const student of roster) {
    const studentId = student.id;
    const raw = {
      ca1: req.body[`ca1_${studentId}`],
      ca2: req.body[`ca2_${studentId}`],
      ca3: req.body[`ca3_${studentId}`],
      exam: req.body[`exam_${studentId}`],
    };
    const untouched = Object.values(raw).every((v) => v === undefined || String(v).trim() === '');
    const already = await get('SELECT id FROM results WHERE student_id = ? AND subject_id = ? AND term_id = ?', studentId, subjectId, term.id);
    if (untouched) continue; // never overwrite stored scores with blanks
    const ca1 = String(raw.ca1 || '').trim() === '' ? 0 : Number(raw.ca1);
    const ca2 = String(raw.ca2 || '').trim() === '' ? 0 : Number(raw.ca2);
    const ca3 = String(raw.ca3 || '').trim() === '' ? 0 : Number(raw.ca3);
    const exam = String(raw.exam || '').trim() === '' ? 0 : Number(raw.exam);
    const values = [
      ['1st CA', ca1, maxCa1], ['2nd CA', ca2, maxCa2], ['3rd CA', ca3, maxCa3], ['Exam', exam, maxExam],
    ];
    let invalid = false;
    for (const [label, value, max] of values) {
      if (Number.isNaN(value) || value < 0 || value > max) {
        errors.push(`${student.full_name}: ${label} must be between 0 and ${max}.`);
        invalid = true;
      }
    }
    if (invalid) continue;
    if (ca1 + ca2 + ca3 + exam === 0 && !already) continue; // skip empty rows
    const { total, grade, grade_remark } = portal.deriveTotals({ ca1, ca2, ca3, exam });
    await run(
      `INSERT INTO results (student_id, class_id, subject_id, session_id, term_id, ca1, ca2, ca3, exam, total, grade, grade_remark,
         status, entered_by, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, datetime('now'), datetime('now'))
       ON CONFLICT (student_id, subject_id, term_id) DO UPDATE SET
         ca1 = excluded.ca1, ca2 = excluded.ca2, ca3 = excluded.ca3, exam = excluded.exam,
         total = excluded.total, grade = excluded.grade, grade_remark = excluded.grade_remark,
         status = CASE WHEN results.status = 'published' THEN results.status ELSE 'submitted' END,
         entered_by = excluded.entered_by, submitted_at = datetime('now'), updated_at = datetime('now')`,
      studentId, classId, subjectId, term.session_id, term.id, ca1, ca2, ca3, exam, total, grade, grade_remark, req.user.id
    );
    saved += 1;
  }

  if (term.result_status === 'awaiting_upload') {
    await run(`UPDATE terms SET result_status = 'in_progress' WHERE id = ? AND result_status = 'awaiting_upload'`, term.id);
  }
  await portal.refreshTermSummaries(term.id);
  await portal.audit(req.user, 'results_saved',
    `${saved} result(s) saved for ${term.session_name} ${term.name}, class #${classId}, subject #${subjectId}`);

  if (errors.length) {
    res.flash('warn', `Saved ${saved} result(s), but some entries were rejected. ${errors.slice(0, 3).join(' ')}`);
  } else {
    res.flash('ok', `Saved ${saved} result(s) for ${term.name}. The Principal will review them before publication.`);
  }
  return res.redirect(`/teacher/results?term=${term.id}&class=${classId}&subject=${subjectId}`);
});

/** Submit the class/subject set to the Principal for review. */
router.post('/teacher/results/submit-review', teacherOnly, async (req, res) => {
  const term = await portal.getTerm(Number(req.body.term_id));
  if (!term) { res.flash('danger', 'Select a valid term.'); return res.redirect('/teacher/results'); }
  const blocked = portal.uploadBlockedReason(term);
  if (blocked) { res.flash('danger', blocked); return res.redirect(`/teacher/results?term=${term.id}`); }
  const count = (await get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND entered_by = ? AND status = 'submitted'`, term.id, req.user.id)).n;
  if (!count) { res.flash('warn', 'You have no saved results in this term to submit.'); return res.redirect(`/teacher/results?term=${term.id}`); }
  await run(`UPDATE terms SET result_status = 'awaiting_review' WHERE id = ? AND result_status IN ('awaiting_upload','in_progress')`, term.id);
  await portal.audit(req.user, 'results_submitted_review', `${count} result(s) submitted for review — ${term.session_name} ${term.name}`);
  res.flash('ok', `${count} result(s) submitted to the Principal for review.`);
  res.redirect(`/teacher/results?term=${term.id}`);
});

router.get('/teacher/classes', teacherOnly, async (req, res) => {
  const list = await assignments(req.user.id);
  const term = await portal.getCurrentTerm();
  const rows = await Promise.all(list.map(async (a) => {
    const students = (await get('SELECT COUNT(*) AS n FROM students WHERE class_id = ? AND status = ?', a.class_id, 'active')).n;
    const entered = term ? (await get('SELECT COUNT(*) AS n FROM results WHERE class_id = ? AND subject_id = ? AND term_id = ?',
      a.class_id, a.subject_id, term.id)).n : 0;
    const avg = term ? (await get('SELECT ROUND(AVG(total),2) AS a FROM results WHERE class_id = ? AND subject_id = ? AND term_id = ?',
      a.class_id, a.subject_id, term.id)).a : null;
    return { ...a, students, entered, avg };
  }));
  res.render('portal/teacher/classes', {
    layout: 'layouts/app', pageTitle: 'My Classes', topbarTitle: 'My Classes & Subjects', rows, term,
  });
});

/** Read-only preview of a student's sheet for the teacher's own classes. */
router.get('/teacher/students/:id/result', teacherOnly, async (req, res, next) => {
  const student = await get('SELECT * FROM students WHERE id = ?', Number(req.params.id));
  if (!student) return next();
  const assigned = await get('SELECT 1 AS ok FROM teacher_assignments WHERE teacher_id = ? AND class_id = ?', req.user.id, student.class_id);
  if (!assigned) {
    return res.status(403).render('error', {
      layout: 'layouts/app', pageTitle: 'Access denied', title: 'Access denied',
      message: 'You can only preview results for classes you teach.',
    });
  }
  const currentTerm = await portal.getCurrentTerm();
  const termId = Number(req.query.term || (currentTerm || {}).id || 0);
  const term = await portal.getTerm(termId);
  if (!term) return next();
  const sheet = await portal.buildSheet(student.id, term.id, { includeUnpublished: true });
  return res.render('result/view', {
    layout: 'layouts/app',
    pageTitle: 'Result preview',
    topbarTitle: 'Result preview (teacher)',
    sheet,
    pdfHref: `/teacher/students/${student.id}/result.pdf?term=${term.id}`,
    backHref: `/teacher/results?term=${term.id}&class=${student.class_id}`,
    allowPreviewToggle: true,
  });
});

module.exports = router;
