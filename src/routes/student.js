'use strict';
const express = require('express');
const { all, get, run } = require('../db');
const portal = require('../lib/portal');
const { requireRole, saveSessionData } = require('../lib/auth');

const router = express.Router();
const studentOnly = requireRole('student');

/** A student's own record (never trust ids from the URL). */
async function ownStudent(req) {
  return req.user.student || (await get('SELECT * FROM students WHERE user_id = ?', req.user.id));
}

/** All terms that hold any result for this student, newest first. */
async function termHistory(studentId) {
  return all(
    `SELECT t.*, s.name AS session_name, s.status AS session_status, s.archived AS session_archived,
            COUNT(r.id) AS subjects,
            SUM(CASE WHEN r.status IN ('approved','published') THEN 1 ELSE 0 END) AS approved_count,
            ROUND(AVG(CASE WHEN r.status IN ('approved','published') THEN r.total END), 2) AS average,
            SUM(CASE WHEN r.status IN ('approved','published') THEN r.total ELSE 0 END) AS total_marks,
            (SELECT p.status FROM result_pins p WHERE p.student_id = ? AND p.term_id = t.id) AS pin_status
       FROM results r
       JOIN terms t ON t.id = r.term_id
       JOIN academic_sessions s ON s.id = t.session_id
      WHERE r.student_id = ?
      GROUP BY t.id
      ORDER BY s.start_date DESC, t.sequence DESC`,
    studentId, studentId
  );
}

/** Release rules: Principal approval + publication + saved remark are mandatory. */
function releaseState(_studentId, term) {
  if (!term) return { released: false, reason: 'The term could not be found.' };
  if (term.result_status !== 'published') {
    return {
      released: false,
      reason: `Results for ${term.name} (${term.session_name}) have not been published by the Principal yet. You will be able to view them once they are released.`,
    };
  }
  const approved = Number(term.approved_count || 0);
  if (!approved) return { released: false, reason: 'No approved results have been recorded for you in this term.' };
  return { released: true };
}

router.get('/student', studentOnly, async (req, res) => {
  const student = await ownStudent(req);
  if (!student) {
    return res.status(404).render('error', {
      layout: 'layouts/app', pageTitle: 'Profile missing', title: 'Student profile not found',
      message: 'Your account is not linked to a student record. Please contact the school office.',
    });
  }
  const klass = await get('SELECT * FROM classes WHERE id = ?', student.class_id);
  const history = await termHistory(student.id);
  const currentTerm = await portal.getCurrentTerm();
  const unlocked = req.session.unlocked || [];
  const session = await portal.getCurrentSession();
  const dashboard = session ? await portal.sessionDashboard(session.id) : null;
  res.render('portal/student/dashboard', {
    layout: 'layouts/app',
    pageTitle: 'Student Dashboard',
    topbarTitle: 'My Dashboard',
    student,
    klass,
    history,
    currentTerm,
    unlocked,
    dashboard,
    releaseState,
  });
});

router.get('/student/results', studentOnly, async (req, res) => {
  const student = await ownStudent(req);
  const history = await termHistory(student.id);
  const unlocked = req.session.unlocked || [];
  res.render('portal/student/results', {
    layout: 'layouts/app',
    pageTitle: 'My Results',
    topbarTitle: 'My Results',
    student,
    history,
    unlocked,
    releaseState,
  });
});

router.get('/student/results/history', studentOnly, async (req, res) => {
  const student = await ownStudent(req);
  const rows = await all(
    `SELECT s.id AS session_id, s.name AS session_name, s.status AS session_status, s.archived,
            t.id AS term_id, t.name AS term_name, t.sequence, t.result_status, t.status AS term_state,
            COUNT(r.id) AS subjects,
            SUM(CASE WHEN r.status IN ('approved','published') THEN 1 ELSE 0 END) AS approved_count,
            SUM(CASE WHEN r.status IN ('approved','published') THEN r.total ELSE 0 END) AS total_marks,
            ROUND(AVG(CASE WHEN r.status IN ('approved','published') THEN r.total END), 2) AS average,
            ts.class_position, ts.principal_remark, ts.published_at
       FROM results r
       JOIN terms t ON t.id = r.term_id
       JOIN academic_sessions s ON s.id = t.session_id
       LEFT JOIN term_summaries ts ON ts.student_id = r.student_id AND ts.term_id = t.id
      WHERE r.student_id = ?
      GROUP BY t.id
      ORDER BY s.start_date DESC, t.sequence ASC`,
    student.id
  );
  const bySession = rows.reduce((acc, r) => {
    (acc[r.session_name] = acc[r.session_name] || []).push(r);
    return acc;
  }, {});
  res.render('portal/student/history', {
    layout: 'layouts/app',
    pageTitle: 'Result History',
    topbarTitle: 'Result History',
    student,
    bySession,
    rows,
    unlocked: req.session.unlocked || [],
    releaseState,
  });
});

router.get('/student/pins', studentOnly, async (req, res) => {
  const student = await ownStudent(req);
  const pins = await all(
    `SELECT p.*, t.name AS term_name, t.sequence, t.result_status, s.name AS session_name
       FROM result_pins p JOIN terms t ON t.id = p.term_id JOIN academic_sessions s ON s.id = t.session_id
      WHERE p.student_id = ? ORDER BY s.start_date DESC, t.sequence DESC`, student.id
  );
  res.render('portal/student/pins', {
    layout: 'layouts/app', pageTitle: 'Result PINs', topbarTitle: 'Result Access PINs', student, pins,
  });
});

/* ------------------------------ the PIN gate ----------------------------- */
router.get('/student/results/:termId', studentOnly, async (req, res, next) => {
  const student = await ownStudent(req);
  const term = await portal.getTerm(Number(req.params.termId));
  if (!term) return next();
  const approved = await get(
    `SELECT COUNT(*) AS n FROM results WHERE student_id = ? AND term_id = ? AND status IN ('approved','published')`,
    student.id, term.id
  );
  const state = releaseState(student.id, { ...term, approved_count: approved.n });
  const unlocked = (req.session.unlocked || []).map(Number).includes(term.id);
  if (!state.released) {
    return res.status(403).render('portal/student/unavailable', {
      layout: 'layouts/app', pageTitle: 'Result not available', topbarTitle: 'Result not available',
      student, term, state,
    });
  }
  if (!unlocked) {
    return res.render('portal/student/pin-gate', {
      layout: 'layouts/app', pageTitle: 'Result PIN required', topbarTitle: 'Result Access',
      student, term, error: req.query.error ? 'The result PIN you entered is not correct.' : null,
    });
  }
  const sheet = await portal.buildSheet(student.id, term.id);
  return res.render('result/view', {
    layout: 'layouts/app',
    pageTitle: `${term.name} Result`,
    topbarTitle: `${term.session_name} · ${term.name}`,
    sheet,
    pdfHref: `/student/results/${term.id}/download.pdf`,
    backHref: '/student/results',
    altHref: '/student/results/history',
    altLabel: 'Result history',
  });
});

router.post('/student/results/:termId/unlock', studentOnly, async (req, res) => {
  const student = await ownStudent(req);
  const term = await portal.getTerm(Number(req.params.termId));
  if (!term) return res.redirect('/student/results');
  const result = await portal.checkPin(student.id, term.id, req.body.pin);
  if (!result.ok) {
    await portal.audit(req.user, 'pin_failed', `Failed PIN attempt for ${term.session_name} ${term.name}`);
    return res.redirect(`/student/results/${term.id}?error=1`);
  }
  const unlocked = new Set((req.session.unlocked || []).map(Number));
  unlocked.add(term.id);
  await saveSessionData(req, { unlocked: [...unlocked] });
  await portal.audit(req.user, 'pin_verified', `Result PIN accepted for ${term.session_name} ${term.name}`);
  res.redirect(`/student/results/${term.id}`);
});

router.get('/student/profile', studentOnly, async (req, res) => {
  const student = await ownStudent(req);
  const klass = await get('SELECT * FROM classes WHERE id = ?', student.class_id);
  const subjectCount = (await get('SELECT COUNT(*) AS n FROM class_subjects WHERE class_id = ?', student.class_id)).n;
  res.render('portal/student/profile', {
    layout: 'layouts/app', pageTitle: 'My Profile', topbarTitle: 'My Profile', student, klass, subjectCount,
  });
});

module.exports = router;
module.exports.releaseState = releaseState;
module.exports.termHistory = termHistory;
