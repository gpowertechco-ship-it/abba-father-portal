'use strict';
const express = require('express');
const { all, get, run, tx, hashPassword, setting } = require('../db');
const portal = require('../lib/portal');
const { requireRole, requirePermission } = require('../lib/auth');
const { formatRegNo, nextRegNo, parseRegNo, recordRegNo } = require('../lib/regno');

const router = express.Router();
const manage = requireRole('principal', 'superadmin');
const studentsView = requirePermission('students.view');
const studentsCreate = requirePermission('students.create');
const studentsEdit = requirePermission('students.edit');
const classesCreate = requirePermission('classes.create');
const classesEdit = requirePermission('classes.edit');
const subjectsCreate = requirePermission('subjects.create');

function pinsSuperAdminOnly(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.role !== 'superadmin') {
    return res.status(403).render('error', {
      layout: 'layouts/app', pageTitle: 'Access denied', title: 'Access denied',
      message: 'Only the SuperAdmin can issue result PINs.', status: 403,
    });
  }
  next();
}

/* ================================================================== */
/* Principal dashboard                                                */
/* ================================================================== */
router.get('/principal', manage, (req, res) => {
  const session = portal.getCurrentSession();
  if (!session) {
    return res.render('error', {
      layout: 'layouts/app', pageTitle: 'No active session', title: 'No active academic session',
      message: 'Create an academic session to begin.',
    });
  }
  const dashboard = portal.sessionDashboard(session.id);
  const term = dashboard.currentTerm;
  const counts = term ? portal.termResultCounts(term.id) : null;
  const pending = all(
    `SELECT r.status, COUNT(*) AS n FROM results r JOIN terms t ON t.id = r.term_id
      WHERE t.session_id = ? GROUP BY r.status`, session.id
  );
  const teacherProgress = all(
    `SELECT ta.class_id, ta.subject_id, c.name AS class_name, s.name AS subject_name,
            COUNT(DISTINCT st.id) AS students,
            (SELECT COUNT(*) FROM results r WHERE r.term_id = ? AND r.class_id = ta.class_id AND r.subject_id = ta.subject_id) AS entered
       FROM teacher_assignments ta
       JOIN classes c ON c.id = ta.class_id JOIN subjects s ON s.id = ta.subject_id
       LEFT JOIN students st ON st.class_id = ta.class_id AND st.status = 'active'
      GROUP BY ta.class_id, ta.subject_id ORDER BY c.name, s.name`,
    term ? term.id : 0
  );
  res.render('portal/principal/dashboard', {
    layout: 'layouts/app',
    pageTitle: 'Principal Dashboard',
    topbarTitle: 'Principal Dashboard',
    dashboard,
    term,
    counts,
    pending,
    teacherProgress,
    sessions: portal.allSessions(),
  });
});

/* ================================================================== */
/* Academic Session Management                                        */
/* ================================================================== */
router.get('/manage/sessions', manage, (req, res) => {
  const sessions = portal.allSessions();
  const selectedId = Number(req.query.session) || (portal.getCurrentSession() || {}).id || (sessions[0] || {}).id;
  const selected = selectedId ? get('SELECT * FROM academic_sessions WHERE id = ?', selectedId) : null;
  const dashboard = selected ? portal.sessionDashboard(selected.id) : null;
  res.render('portal/principal/sessions', {
    layout: 'layouts/app',
    pageTitle: 'Academic Sessions',
    topbarTitle: 'Academic Session Management',
    sessions,
    selected,
    dashboard,
    warnings: selected ? portal.closureWarnings(selected.id) : [],

  });
});

router.post('/manage/sessions', manage, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const start = String(b.start_date || '').trim();
  const end = String(b.end_date || '').trim();
  const status = ['upcoming', 'current', 'closed'].includes(b.status) ? b.status : 'upcoming';
  const withTerms = b.create_terms !== undefined;

  if (!/^\d{4}\/\d{4}$/.test(name)) {
    res.flash('danger', 'The session name must look like 2026/2027.');
    return res.redirect('/manage/sessions');
  }
  if (!start || !end) {
    res.flash('danger', 'Start and end dates are required.');
    return res.redirect('/manage/sessions');
  }
  if (get('SELECT id FROM academic_sessions WHERE name = ?', name)) {
    res.flash('danger', `The academic session ${name} already exists.`);
    return res.redirect('/manage/sessions');
  }

  try {
    const newId = tx(() => {
      if (status === 'current') run(`UPDATE academic_sessions SET status = 'closed' WHERE status = 'current'`);
      const id = Number(run(
        `INSERT INTO academic_sessions (name, start_date, end_date, status, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
        name, start, end, status, b.notes || null, req.user.id
      ).lastInsertRowid);
      if (withTerms) {
        const y1 = Number(name.slice(0, 4));
        const terms = [
          ['First Term', 1, `${y1}-09-14`, `${y1}-12-18`],
          ['Second Term', 2, `${y1 + 1}-01-11`, `${y1 + 1}-03-26`],
          ['Third Term', 3, `${y1 + 1}-04-19`, `${y1 + 1}-07-16`],
        ];
        for (const [tname, seq, tstart, tend] of terms) {
          run(`INSERT INTO terms (session_id, name, sequence, start_date, end_date) VALUES (?, ?, ?, ?, ?)`,
            id, tname, seq, tstart, tend);
        }
      }
      return id;
    });
    portal.audit(req.user, 'session_created', `${name} (${status})${withTerms ? ' with First/Second/Third Term' : ''}`);
    res.flash('ok', `Academic session ${name} created.`, 'Session created');
    res.redirect(`/manage/sessions?session=${newId}`);
  } catch (err) {
    res.flash('danger', `Could not create the session: ${err.message}`);
    res.redirect('/manage/sessions');
  }
});

router.post('/manage/sessions/:id/update', manage, (req, res) => {
  const id = Number(req.params.id);
  const s = get('SELECT * FROM academic_sessions WHERE id = ?', id);
  if (!s) { res.flash('danger', 'Session not found.'); return res.redirect('/manage/sessions'); }
  const b = req.body;
  const status = ['upcoming', 'current', 'closed'].includes(b.status) ? b.status : s.status;
  tx(() => {
    if (status === 'current' && s.status !== 'current') {
      run(`UPDATE academic_sessions SET status = 'closed' WHERE status = 'current'`);
    }
    run(`UPDATE academic_sessions SET name = ?, start_date = ?, end_date = ?, status = ?, archived = ?, notes = ? WHERE id = ?`,
      String(b.name || s.name).trim(), b.start_date || s.start_date, b.end_date || s.end_date,
      status, b.archived ? 1 : 0, b.notes || null, id);
  });
  portal.audit(req.user, 'session_updated', `${b.name || s.name} → ${status}`);
  res.flash('ok', 'Academic session updated.');
  res.redirect(`/manage/sessions?session=${id}`);
});

router.post('/manage/sessions/:id/open', manage, (req, res) => {
  const id = Number(req.params.id);
  const s = get('SELECT * FROM academic_sessions WHERE id = ?', id);
  if (!s) { res.flash('danger', 'Session not found.'); return res.redirect('/manage/sessions'); }
  // The requested term must belong to this session; otherwise fall back to the
  // session's first non-closed term so that a current term always exists.
  const sessionTerms = portal.termsForSession(id);
  const requested = Number(req.body.term_id);
  const chosen = sessionTerms.find((t) => t.id === requested && t.status !== 'closed')
    || sessionTerms.find((t) => t.status === 'active')
    || sessionTerms.find((t) => t.status === 'upcoming')
    || sessionTerms[0];
  if (!chosen) {
    res.flash('danger', 'Add at least one term to this session before opening it.');
    return res.redirect(`/manage/sessions?session=${id}`);
  }
  const termId = chosen.id;
  tx(() => {
    run(`UPDATE academic_sessions SET status = 'closed' WHERE status = 'current'`);
    run(`UPDATE academic_sessions SET status = 'current', archived = 0 WHERE id = ?`, id);
    run(`UPDATE terms SET is_current = 0`);
    run(`UPDATE terms SET is_current = 1, status = CASE WHEN status = 'upcoming' THEN 'active' ELSE status END WHERE id = ?`, termId);
    run(`UPDATE terms SET status = 'closed', closed_at = COALESCE(closed_at, datetime('now'))
          WHERE session_id = ? AND id <> ? AND status = 'active'`, id, termId);
  });
  const term = get('SELECT * FROM terms WHERE id = ?', termId);
  portal.audit(req.user, 'session_opened', `${s.name} set as current session${term ? ' — ' + term.name + ' set as current term' : ''}`);
  res.flash('ok', `${s.name} is now the current academic session${term ? `, with ${term.name} as the current term` : ''}.`);
  res.redirect(`/manage/sessions?session=${id}`);
});

router.post('/manage/sessions/:id/close', manage, (req, res) => {
  const id = Number(req.params.id);
  const s = get('SELECT * FROM academic_sessions WHERE id = ?', id);
  if (!s) { res.flash('danger', 'Session not found.'); return res.redirect('/manage/sessions'); }
  const warnings = portal.closureWarnings(id);
  if (warnings.length && req.body.confirm !== 'yes') {
    res.flash('warn', `Closing ${s.name} was not confirmed. ${warnings.length} outstanding item(s) must be acknowledged.`, 'Confirmation required');
    return res.redirect(`/manage/sessions?session=${id}`);
  }
  tx(() => {
    run(`UPDATE academic_sessions SET status = 'closed' WHERE id = ?`, id);
    run(`UPDATE terms SET status = 'closed', is_current = 0, closed_at = COALESCE(closed_at, datetime('now')) WHERE session_id = ?`, id);
  });
  portal.audit(req.user, 'session_closed', `${s.name} closed${warnings.length ? ' with acknowledged outstanding items' : ''}. No records were deleted.`);
  res.flash('ok', `${s.name} has been closed. Student records, uploaded scores, approved results and published results are preserved.`);
  res.redirect(`/manage/sessions?session=${id}`);
});

router.post('/manage/sessions/:id/archive', manage, (req, res) => {
  const id = Number(req.params.id);
  const s = get('SELECT * FROM academic_sessions WHERE id = ?', id);
  if (!s) { res.flash('danger', 'Session not found.'); return res.redirect('/manage/sessions'); }
  if (s.status === 'current' && req.body.confirm !== 'yes') {
    res.flash('warn', `${s.name} is the current session. Confirm before archiving it.`, 'Confirmation required');
    return res.redirect(`/manage/sessions?session=${id}`);
  }
  run(`UPDATE academic_sessions SET archived = 1, status = CASE WHEN status = 'current' THEN 'closed' ELSE status END WHERE id = ?`, id);
  portal.audit(req.user, 'session_archived', `${s.name} archived`);
  res.flash('ok', `${s.name} has been archived. Historical results remain accessible.`);
  res.redirect(`/manage/sessions?session=${id}`);
});

router.post('/manage/sessions/:id/terms', manage, (req, res) => {
  const id = Number(req.params.id);
  const s = get('SELECT * FROM academic_sessions WHERE id = ?', id);
  if (!s) { res.flash('danger', 'Session not found.'); return res.redirect('/manage/sessions'); }
  const name = String(req.body.name || '').trim();
  if (!['First Term', 'Second Term', 'Third Term'].includes(name)) {
    res.flash('danger', 'Choose First Term, Second Term or Third Term.');
    return res.redirect(`/manage/sessions?session=${id}`);
  }
  if (get('SELECT id FROM terms WHERE session_id = ? AND name = ?', id, name)) {
    res.flash('danger', `${name} already exists in ${s.name}.`);
    return res.redirect(`/manage/sessions?session=${id}`);
  }
  const seq = { 'First Term': 1, 'Second Term': 2, 'Third Term': 3 }[name];
  run(`INSERT INTO terms (session_id, name, sequence, start_date, end_date) VALUES (?, ?, ?, ?, ?)`,
    id, name, seq, req.body.start_date || null, req.body.end_date || null);
  portal.audit(req.user, 'term_created', `${name} created under ${s.name}`);
  res.flash('ok', `${name} added to ${s.name}.`);
  res.redirect(`/manage/sessions?session=${id}`);
});

router.post('/manage/terms/:id', manage, (req, res) => {
  const termId = Number(req.params.id);
  const term = portal.getTerm(termId);
  if (!term) { res.flash('danger', 'Term not found.'); return res.redirect('/manage/sessions'); }
  const b = req.body;
  const redirect = `/manage/sessions?session=${term.session_id}#term-${termId}`;

  if (b.action === 'make-current') {
    if (term.status === 'closed') {
      res.flash('danger', 'A closed term cannot be made current. Reopen the term first.');
      return res.redirect(redirect);
    }
    tx(() => {
      run(`UPDATE academic_sessions SET status = 'closed' WHERE status = 'current' AND id <> ?`, term.session_id);
      run(`UPDATE academic_sessions SET status = 'current', archived = 0 WHERE id = ?`, term.session_id);
      run(`UPDATE terms SET is_current = 0`);
      run(`UPDATE terms SET is_current = 1, status = CASE WHEN status = 'upcoming' THEN 'active' ELSE status END WHERE id = ?`, termId);
      run(`UPDATE terms SET status = 'closed', closed_at = COALESCE(closed_at, datetime('now')) WHERE session_id = ? AND id <> ? AND status = 'active'`, term.session_id, termId);
    });
    portal.audit(req.user, 'term_current', `${term.session_name} ${term.name} set as current term`);
    res.flash('ok', `${term.session_name} ${term.name} is now the current term.`);
    return res.redirect(redirect);
  }

  if (b.action === 'close') {
    run(`UPDATE terms SET status = 'closed', is_current = 0, closed_at = datetime('now') WHERE id = ?`, termId);
    portal.audit(req.user, 'term_closed', `${term.session_name} ${term.name} closed`);
    res.flash('ok', `${term.name} has been closed. Results remain stored and accessible.`);
    return res.redirect(redirect);
  }

  if (b.action === 'reopen') {
    if (term.session_status === 'closed' && term.session_id !== (portal.getCurrentSession() || {}).id) {
      res.flash('danger', 'Reopen the academic session first.');
      return res.redirect(redirect);
    }
    const nextResult = term.result_status === 'published' ? 'approved' : term.result_status;
    run(`UPDATE terms SET status = 'active', result_status = ? WHERE id = ?`, nextResult, termId);
    portal.audit(req.user, 'term_reopened', `${term.session_name} ${term.name} reopened`);
    res.flash('ok', `${term.name} has been reopened.`);
    return res.redirect(redirect);
  }

  if (b.action === 'toggle-upload') {
    if (term.status === 'closed') {
      res.flash('danger', 'Closed terms cannot accept result uploads.');
      return res.redirect(redirect);
    }
    const open = term.results_open ? 0 : 1;
    const nextResult = !open && term.result_status === 'awaiting_upload' ? 'awaiting_upload' : term.result_status;
    run(`UPDATE terms SET results_open = ?, result_status = ? WHERE id = ?`, open, nextResult, termId);
    portal.audit(req.user, 'term_upload_window', `${term.name} upload window ${open ? 'opened' : 'closed'}`);
    res.flash('ok', `Result upload window for ${term.name} is now ${open ? 'open' : 'closed'}.`);
    return res.redirect(redirect);
  }

  run(`UPDATE terms SET start_date = ?, end_date = ? WHERE id = ?`,
    b.start_date || term.start_date, b.end_date || term.end_date, termId);
  portal.audit(req.user, 'term_updated', `${term.session_name} ${term.name} dates updated`);
  res.flash('ok', `${term.name} updated.`);
  return res.redirect(redirect);
});

/* ================================================================== */
/* Result publication & review                                        */
/* ================================================================== */
router.get('/manage/publication', manage, (req, res) => {
  const sessions = portal.allSessions();
  const sessionId = Number(req.query.session) || (portal.getCurrentSession() || {}).id;
  const session = get('SELECT * FROM academic_sessions WHERE id = ?', sessionId) || null;
  const terms = session ? portal.termsForSession(sessionId) : [];
  const termId = Number(req.query.term) || (portal.getCurrentTerm() || {}).id || (terms[0] || {}).id;
  const term = termId ? portal.getTerm(termId) : null;
  const counts = term ? portal.termResultCounts(termId) : null;
  const students = term ? all(
    `SELECT st.id, st.full_name, st.reg_no, c.name AS class_name,
            COUNT(r.id) AS subjects,
            SUM(CASE WHEN r.status IN ('approved','published') THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN r.status = 'submitted' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN r.status = 'published' THEN 1 ELSE 0 END) AS published,
            ROUND(AVG(CASE WHEN r.status IN ('approved','published') THEN r.total END), 2) AS average,
            ts.principal_remark, ts.published_at, ts.class_position,
            (SELECT status FROM result_pins p WHERE p.student_id = st.id AND p.term_id = ?) AS pin_status
       FROM results r JOIN students st ON st.id = r.student_id JOIN classes c ON c.id = st.class_id
       LEFT JOIN term_summaries ts ON ts.student_id = st.id AND ts.term_id = ?
      WHERE r.term_id = ?
      GROUP BY st.id ORDER BY c.name, st.full_name`, termId, termId, termId
  ) : [];
  res.render('portal/principal/publication', {
    layout: 'layouts/app',
    pageTitle: 'Result Publication',
    topbarTitle: 'Result Publication Control',
    sessions, session, terms, term, counts, students,
  });
});

router.post('/manage/publication/term', manage, (req, res) => {
  const term = portal.getTerm(Number(req.body.term_id));
  if (!term) { res.flash('danger', 'Select a valid term.'); return res.redirect('/manage/publication'); }
  const action = req.body.action;
  const redirect = `/manage/publication?session=${term.session_id}&term=${term.id}`;

  const pending = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'submitted'`, term.id).n;
  const approved = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'approved'`, term.id).n;
  const published = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'published'`, term.id).n;

  if (action === 'approve-ready') {
    // Approve every submitted result that belongs to a student with a saved Principal remark.
    const ready = all(
      `SELECT r.id FROM results r
         JOIN term_summaries ts ON ts.student_id = r.student_id AND ts.term_id = r.term_id
        WHERE r.term_id = ? AND r.status = 'submitted' AND ts.principal_remark IS NOT NULL AND ts.principal_remark <> ''`,
      term.id
    );
    if (!ready.length) {
      res.flash('warn', 'No submitted results are ready: every student needs a saved Principal remark first.', 'Nothing to approve');
      return res.redirect(redirect);
    }
    let approvedNow = 0;
    tx(() => {
      for (const row of ready) {
        const r = run(`UPDATE results SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ? AND status = 'submitted'`,
          req.user.id, row.id);
        approvedNow += Number(r.changes || 0);
      }
      const approvedTotal = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'approved'`, term.id).n;
      const stillPending = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'submitted'`, term.id).n;
      if (approvedTotal > 0 && stillPending === 0) {
        run(`UPDATE terms SET result_status = 'approved' WHERE id = ?`, term.id);
      }
    });
    portal.refreshTermSummaries(term.id);
    portal.audit(req.user, 'results_approved', `${approvedNow} result(s) approved for ${term.session_name} ${term.name}`);
    res.flash('ok', `${approvedNow} result(s) approved. Publish the term to release them to students.`);
    return res.redirect(redirect);
  }

  if (action === 'unpublish') {
    run(`UPDATE results SET status = 'approved' WHERE term_id = ? AND status = 'published'`, term.id);
    run(`UPDATE terms SET result_status = 'approved', published_at = NULL WHERE id = ?`, term.id);
    run(`UPDATE term_summaries SET published_at = NULL WHERE term_id = ?`, term.id);
    portal.audit(req.user, 'results_unpublished', `${term.session_name} ${term.name} unpublished`);
    res.flash('warn', `Publication for ${term.name} has been withdrawn. Students can no longer view these results.`);
    return res.redirect(redirect);
  }

  if (action === 'publish') {
    if (term.status === 'closed') {
      res.flash('danger', 'A closed term cannot be published. Reopen it first.');
      return res.redirect(redirect);
    }
    if (pending > 0) {
      res.flash('danger', `${pending} result entr${pending === 1 ? 'y is' : 'ies are'} still awaiting review. Approve them before publishing.`);
      return res.redirect(redirect);
    }
    if (!approved && !published) {
      res.flash('danger', 'There are no approved results to publish for this term.');
      return res.redirect(redirect);
    }
    const missingRemarks = all(
      `SELECT DISTINCT st.id, st.full_name FROM results r JOIN students st ON st.id = r.student_id
        LEFT JOIN term_summaries ts ON ts.student_id = r.student_id AND ts.term_id = r.term_id
        WHERE r.term_id = ? AND r.status = 'approved'
          AND (ts.principal_remark IS NULL OR ts.principal_remark = '')`, term.id
    );
    if (missingRemarks.length) {
      res.flash('danger', `${missingRemarks.length} student(s) have no saved Principal's remark yet: ${missingRemarks.slice(0, 3).map((s) => s.full_name).join(', ')}${missingRemarks.length > 3 ? '…' : ''}. Add remarks before publishing.`, 'Principal remark required');
      return res.redirect(`/principal/remark?term=${term.id}`);
    }
    portal.refreshTermSummaries(term.id);
    tx(() => {
      run(`UPDATE results SET status = 'published' WHERE term_id = ? AND status = 'approved'`, term.id);
      run(`UPDATE terms SET result_status = 'published', published_at = datetime('now'), published_by = ? WHERE id = ?`, req.user.id, term.id);
      run(`UPDATE term_summaries SET published_at = datetime('now'), published_by = ? WHERE term_id = ?`, req.user.id, term.id);
    });
    portal.audit(req.user, 'results_published', `${term.session_name} ${term.name} published`);
    res.flash('ok', `Results for ${term.session_name} ${term.name} are now published. A student cannot open a published result until the SuperAdmin has issued them a result PIN.`, 'Results published');
    return res.redirect(redirect);
  }

  res.flash('danger', 'Unknown publication action.');
  return res.redirect(redirect);
});

/* ---------------------------- result review ----------------------------- */
router.get('/principal/results', manage, (req, res) => {
  const termId = Number(req.query.term) || (portal.getCurrentTerm() || {}).id;
  const term = termId ? portal.getTerm(termId) : null;
  const status = ['submitted', 'approved', 'published', 'rejected'].includes(req.query.status) ? req.query.status : 'submitted';
  const rows = term ? all(
    `SELECT r.*, st.full_name, st.reg_no, c.name AS class_name, sub.name AS subject_name,
            u.name AS teacher_name
       FROM results r
       JOIN students st ON st.id = r.student_id
       JOIN classes c ON c.id = r.class_id
       JOIN subjects sub ON sub.id = r.subject_id
       LEFT JOIN users u ON u.id = r.entered_by
      WHERE r.term_id = ? AND r.status = ?
      ORDER BY c.name, sub.name, st.full_name`, termId, status
  ) : [];
  const terms = [];
  for (const s of portal.allSessions()) {
    for (const t of portal.termsForSession(s.id)) terms.push({ ...t, session_name: s.name });
  }
  res.render('portal/principal/review', {
    layout: 'layouts/app',
    pageTitle: 'Result Review',
    topbarTitle: 'Result Review & Approval',
    term, rows, status, terms,
    counts: term ? portal.termResultCounts(term.id) : null,
  });
});

router.post('/principal/results/action', manage, (req, res) => {
  const term = portal.getTerm(Number(req.body.term_id));
  if (!term) { res.flash('danger', 'Select a valid term.'); return res.redirect('/principal/results'); }
  const action = req.body.action;
  const redirect = `/principal/results?term=${term.id}&status=${req.body.return_status || 'submitted'}`;

  if (action === 'approve-all') {
    const result = run(`UPDATE results SET status = 'approved', approved_by = ?, approved_at = datetime('now')
                         WHERE term_id = ? AND status = 'submitted'`, req.user.id, term.id);
    const approvedTotal = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'approved'`, term.id).n;
    const stillPending = get(`SELECT COUNT(*) AS n FROM results WHERE term_id = ? AND status = 'submitted'`, term.id).n;
    if (approvedTotal > 0 && stillPending === 0) {
      run(`UPDATE terms SET result_status = 'approved' WHERE id = ?`, term.id);
    }
    portal.refreshTermSummaries(term.id);
    portal.audit(req.user, 'results_approved', `${result.changes} result(s) approved — ${term.session_name} ${term.name}`);
    res.flash('ok', `${result.changes} result(s) approved.`);
    return res.redirect(redirect);
  }

  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : (req.body.ids ? [Number(req.body.ids)] : []);
  if (!ids.length) { res.flash('warn', 'Select at least one result.'); return res.redirect(redirect); }

  if (action === 'approve') {
    let n = 0;
    tx(() => {
      for (const id of ids) {
        const r = run(`UPDATE results SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ? AND status = 'submitted'`, req.user.id, id);
        n += Number(r.changes || 0);
      }
    });
    portal.refreshTermSummaries(term.id);
    portal.audit(req.user, 'results_approved', `${n} result(s) individually approved`);
    res.flash('ok', `${n} result(s) approved.`);
    return res.redirect(redirect);
  }

  if (action === 'reject') {
    let n = 0;
    tx(() => {
      for (const id of ids) {
        const r = run(`UPDATE results SET status = 'rejected' WHERE id = ? AND status IN ('submitted','approved')`, id);
        n += Number(r.changes || 0);
      }
    });
    portal.audit(req.user, 'results_rejected', `${n} result(s) returned to teachers`);
    res.flash('warn', `${n} result(s) returned to the subject teacher for correction.`);
    return res.redirect(redirect);
  }

  res.flash('danger', 'Unknown action.');
  return res.redirect(redirect);
});

/* --------------------- Principal's remarks + positions ------------------- */
router.get('/principal/remark', manage, (req, res) => {
  const termId = Number(req.query.term) || (portal.getCurrentTerm() || {}).id;
  const term = termId ? portal.getTerm(termId) : null;
  const classId = Number(req.query.class) || 0;
  const classes = portal.classesList();
  let students = [];
  if (term) {
    students = all(
      `SELECT st.id, st.full_name, st.reg_no, c.name AS class_name,
              COUNT(r.id) AS subjects,
              ROUND(AVG(r.total), 2) AS average,
              SUM(r.total) AS total_marks,
              SUM(CASE WHEN r.status = 'submitted' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN r.status IN ('approved','published') THEN 1 ELSE 0 END) AS approved,
              ts.principal_remark, ts.class_position, ts.published_at
         FROM results r JOIN students st ON st.id = r.student_id JOIN classes c ON c.id = st.class_id
         LEFT JOIN term_summaries ts ON ts.student_id = st.id AND ts.term_id = r.term_id
        WHERE r.term_id = ? ${classId ? 'AND st.class_id = ?' : ''}
        GROUP BY st.id ORDER BY c.name, average DESC`,
      ...(classId ? [termId, classId] : [termId])
    );
  }
  const terms = [];
  for (const s of portal.allSessions()) for (const t of portal.termsForSession(s.id)) terms.push({ ...t, session_name: s.name });
  res.render('portal/principal/remark', {
    layout: 'layouts/app',
    pageTitle: "Principal's Remarks",
    topbarTitle: "Principal's Remarks & Positions",
    term, students, classes, classId, terms,
  });
});

router.post('/principal/remark', manage, (req, res) => {
  const term = portal.getTerm(Number(req.body.term_id));
  if (!term) { res.flash('danger', 'Select a valid term.'); return res.redirect('/principal/remark'); }
  const redirect = `/principal/remark?term=${term.id}${req.body.class_id ? `&class=${req.body.class_id}` : ''}`;
  if (term.result_status === 'published') {
    // Published terms allow remark corrections, but the sheet design stays locked.
    res.flash('warn', 'This term is already published. Remarks can only be corrected from the publication page.');
    return res.redirect(`/manage/publication?session=${term.session_id}&term=${term.id}`);
  }
  portal.refreshTermSummaries(term.id);
  let saved = 0;
  const remarkFields = Object.keys(req.body).filter((k) => k.startsWith('remark_'));
  for (const field of remarkFields) {
    const text = String(req.body[field] || '').trim();
    const sId = Number(field.slice('remark_'.length));
    const existing = get('SELECT * FROM term_summaries WHERE student_id = ? AND term_id = ?', sId, term.id);
    if (existing) {
      run('UPDATE term_summaries SET principal_remark = ? WHERE id = ?', text || existing.principal_remark, existing.id);
    } else {
      const avg = get('SELECT ROUND(AVG(total),2) AS a, COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM results WHERE student_id = ? AND term_id = ?', sId, term.id);
      run(`INSERT INTO term_summaries (student_id, term_id, principal_remark, average, subjects_offered, total_marks)
           VALUES (?, ?, ?, ?, ?, ?)`, sId, term.id, text || null, avg.a || 0, avg.n || 0, avg.t || 0);
    }
    if (text) saved += 1;
  }
  portal.refreshTermSummaries(term.id);
  portal.audit(req.user, 'principal_remarks_saved', `${saved} remark(s) saved for ${term.session_name} ${term.name}`);
  res.flash('ok', `${saved} Principal's remark(s) saved.`);
  res.redirect(redirect);
});

/* ------------------------- result sheet preview ------------------------- */
router.get('/principal/students/:id/preview', manage, (req, res, next) => {
  const student = get('SELECT * FROM students WHERE id = ?', Number(req.params.id));
  if (!student) return next();
  const termId = Number(req.query.term) || (portal.getCurrentTerm() || {}).id;
  const term = portal.getTerm(termId);
  if (!term) return next();
  const sheet = portal.buildSheet(student.id, term.id, { includeUnpublished: true });
  res.render('result/view', {
    layout: 'layouts/app',
    pageTitle: 'Result preview',
    topbarTitle: 'Official result preview',
    sheet,
    pdfHref: `/principal/students/${student.id}/preview.pdf?term=${term.id}`,
    backHref: `/manage/publication?session=${term.session_id}&term=${term.id}`,
    altHref: `/principal/remark?term=${term.id}`,
    altLabel: "Principal's remarks",
    allowPreviewToggle: true,
  });
});

router.get('/principal/students/:id/preview.pdf', manage, (req, res) => {
  const student = get('SELECT * FROM students WHERE id = ?', Number(req.params.id));
  const term = portal.getTerm(Number(req.query.term) || (portal.getCurrentTerm() || {}).id);
  if (!student || !term) return res.status(404).send('Not found');
  const { sendPdf, safeName } = require('../lib/pdf-sheet');
  const sheet = portal.buildSheet(student.id, term.id, { includeUnpublished: true });
  sendPdf(res, sheet, `${safeName(student.reg_no)}_${safeName(term.name)}_preview.pdf`);
});

/* ------------------------------- PIN issuing ---------------------------- */
router.get('/manage/pins', pinsSuperAdminOnly, (_req, res) => res.redirect('/admin/pins'));
router.post('/manage/pins/generate', pinsSuperAdminOnly, (_req, res) => res.redirect('/admin/pins'));
router.post('/manage/pins/action', pinsSuperAdminOnly, (_req, res) => res.redirect('/admin/pins'));

/* ================================================================== */
/* Students, classes, subjects                                        */
/* ================================================================== */
router.get('/manage/students', studentsView, (req, res) => {
  const classId = Number(req.query.class) || 0;
  const q = String(req.query.q || '').trim();
  const currentSession = portal.getCurrentSession();
  const defaultEntryYear = currentSession
    ? Number(String(currentSession.start_date).slice(0, 4))
    : new Date().getFullYear();
  let sql = `SELECT st.*, c.name AS class_name, u.email FROM students st JOIN classes c ON c.id = st.class_id
             LEFT JOIN users u ON u.id = st.user_id WHERE 1 = 1`;
  const params = [];
  if (classId) { sql += ' AND st.class_id = ?'; params.push(classId); }
  if (q) { sql += ' AND (st.full_name LIKE ? OR st.reg_no LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY c.name, st.full_name';
  res.render('portal/principal/students', {
    layout: 'layouts/app', pageTitle: 'Students', topbarTitle: 'Student Records',
    students: all(sql, ...params), classes: portal.classesList(), classId, q, defaultEntryYear, createOnly: false,
  });
});

router.get('/manage/students/new', studentsCreate, (req, res) => {
  const currentSession = portal.getCurrentSession();
  const defaultEntryYear = currentSession
    ? Number(String(currentSession.start_date).slice(0, 4))
    : new Date().getFullYear();
  res.render('portal/principal/students', {
    layout: 'layouts/app', pageTitle: 'Register Student', topbarTitle: 'Register Student',
    students: [], classes: portal.classesList(), classId: 0, q: '', defaultEntryYear, createOnly: true,
  });
});

router.post('/manage/students', studentsCreate, (req, res) => {
  const b = req.body;
  const name = String(b.full_name || '').trim();
  const classId = Number(b.class_id);
  const returnTo = req.user.permissions.includes('students.view') ? '/manage/students' : '/manage/students/new';
  if (!name || !classId || !get('SELECT id FROM classes WHERE id = ?', classId)) {
    res.flash('danger', 'Student name and a valid class are required.');
    return res.redirect(returnTo);
  }
  const entryYearInput = String(b.entry_year || '').trim();
  const entryYear = Number(entryYearInput);
  if (!/^\d{4}$/.test(entryYearInput) || !Number.isInteger(entryYear) || entryYear < 1000) {
    res.flash('danger', 'Enter a valid four-digit year of entry.');
    return res.redirect(returnTo);
  }

  const enteredRegNo = String(b.reg_no || '').trim();
  let regNo;
  if (enteredRegNo) {
    const parsed = parseRegNo(enteredRegNo);
    if (!parsed) {
      const code = String(setting('school_code') || '').toUpperCase();
      res.flash('danger', `Registration number must use the format ${code}/YY/NNN (for example, ${code}/26/001).`);
      return res.redirect(returnTo);
    }
    if (parsed.entryYear !== entryYear) {
      res.flash('danger', 'The registration number year must match the Year of entry field.');
      return res.redirect(returnTo);
    }
    regNo = formatRegNo(entryYear, parsed.serial);
  } else {
    regNo = nextRegNo(entryYear);
  }
  if (get('SELECT id FROM students WHERE reg_no = ?', regNo)) {
    res.flash('danger', `The registration number ${regNo} is already in use.`);
    return res.redirect(returnTo);
  }
  const parsedRegNo = parseRegNo(regNo);
  if (get('SELECT entry_year FROM student_reg_allocations WHERE entry_year = ? AND serial = ?',
    entryYear, parsedRegNo.serial)) {
    res.flash('danger', `The registration number ${regNo} has already been issued and cannot be reused.`);
    return res.redirect(returnTo);
  }
  let userId = null;
  if (b.create_account === 'yes' && b.email) {
    const email = String(b.email).trim().toLowerCase();
    if (get('SELECT id FROM users WHERE lower(email) = ?', email)) {
      res.flash('danger', `${email} already has a portal account.`);
      return res.redirect(returnTo);
    }
  }
  tx(() => {
    if (b.create_account === 'yes' && b.email) {
      const email = String(b.email).trim().toLowerCase();
      userId = Number(run('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
        name, email, hashPassword(b.password || 'Student@2026'), 'student').lastInsertRowid);
    }
    run(`INSERT INTO students (user_id, reg_no, entry_year, full_name, class_id, gender, date_of_birth, guardian_name, guardian_phone, address)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, regNo, entryYear, name, classId, b.gender || null, b.date_of_birth || null,
      b.guardian_name || null, b.guardian_phone || null, b.address || null);
    recordRegNo(entryYear, parsedRegNo.serial);
  });
  portal.audit(req.user, 'student_created', `${name} (${regNo})`);
  res.flash('ok', `${name} registered with registration number ${regNo}${userId ? ' and a portal account' : ''}.`);
  res.redirect(returnTo);
});

router.post('/manage/students/:id/update', studentsEdit, (req, res) => {
  const id = Number(req.params.id);
  const st = get('SELECT * FROM students WHERE id = ?', id);
  if (!st) { res.flash('danger', 'Student not found.'); return res.redirect('/manage/students'); }
  const b = req.body;
  run(`UPDATE students SET full_name = ?, class_id = ?, gender = ?, date_of_birth = ?, guardian_name = ?,
        guardian_phone = ?, address = ?, status = ? WHERE id = ?`,
    b.full_name || st.full_name, Number(b.class_id) || st.class_id, b.gender || st.gender,
    b.date_of_birth || st.date_of_birth, b.guardian_name || st.guardian_name,
    b.guardian_phone || st.guardian_phone, b.address || st.address, b.status || st.status, id);
  portal.audit(req.user, 'student_updated', `${b.full_name || st.full_name} (#${id})`);
  res.flash('ok', 'Student record updated.');
  res.redirect('/manage/students');
});

router.get('/manage/classes', studentsView, (req, res) => {
  res.render('portal/principal/classes', {
    layout: 'layouts/app', pageTitle: 'Classes & Subjects', topbarTitle: 'Classes & Subjects',
    classes: portal.classesList().map((c) => ({
      ...c,
      students: get('SELECT COUNT(*) AS n FROM students WHERE class_id = ?', c.id).n,
      subjects: portal.classSubjects(c.id),
    })),
    subjects: portal.subjectsList(),
    teachers: all(`SELECT id, name FROM users WHERE role = 'teacher' ORDER BY name`),
  });
});

router.post('/manage/classes', classesCreate, (req, res) => {
  const name = String(req.body.name || '').trim();
  const level = String(req.body.level || '').trim();
  const section = String(req.body.section || '').trim();
  const formMaster = String(req.body.form_master || '').trim() || null;
  if (!name || !section || !['Junior Secondary', 'Senior Secondary'].includes(level)) {
    res.flash('danger', 'Enter a class name, a valid level and a section.');
    return res.redirect('/manage/classes');
  }
  try {
    run('INSERT INTO classes (name, level, section, form_master) VALUES (?, ?, ?, ?)',
      name, level, section, formMaster);
  } catch (err) {
    if (!String(err.message).includes('UNIQUE constraint failed: classes.name')) throw err;
    res.flash('danger', `A class called ${name} already exists.`);
    return res.redirect('/manage/classes');
  }
  portal.audit(req.user, 'class_created', `Class created: ${name} by ${req.user.name}`);
  res.flash('ok', `Class ${name} created.`);
  res.redirect('/manage/classes');
});

router.post('/manage/classes/:id/update', classesEdit, (req, res) => {
  const id = Number(req.params.id);
  const current = get('SELECT * FROM classes WHERE id = ?', id);
  if (!current) { res.flash('danger', 'Class not found.'); return res.redirect('/manage/classes'); }
  const name = String(req.body.name || '').trim();
  const level = String(req.body.level || '').trim();
  const section = String(req.body.section || '').trim();
  const formMaster = String(req.body.form_master || '').trim() || null;
  if (!name || !section || !['Junior Secondary', 'Senior Secondary'].includes(level)) {
    res.flash('danger', 'Enter a class name, a valid level and a section.');
    return res.redirect('/manage/classes');
  }
  try {
    run('UPDATE classes SET name = ?, level = ?, section = ?, form_master = ? WHERE id = ?',
      name, level, section, formMaster, id);
  } catch (err) {
    if (!String(err.message).includes('UNIQUE constraint failed: classes.name')) throw err;
    res.flash('danger', `A class called ${name} already exists.`);
    return res.redirect('/manage/classes');
  }
  portal.audit(req.user, 'class_updated', `Class updated: ${name} by ${req.user.name}`);
  res.flash('ok', `Class ${name} updated.`);
  res.redirect('/manage/classes');
});

router.post('/manage/subjects', subjectsCreate, (req, res) => {
  const name = String(req.body.name || '').trim();
  const codeInput = String(req.body.code || '').trim().toUpperCase();
  const code = codeInput || name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  const category = String(req.body.category || 'General').trim() || 'General';
  const classId = Number(req.body.class_id) || 0;
  if (!name || !code || !/^[A-Z0-9]{2,8}$/.test(code)) {
    res.flash('danger', 'Enter a subject name and a short code using 2–8 letters or numbers.');
    return res.redirect('/manage/classes');
  }
  if (get('SELECT id FROM subjects WHERE name = ? OR code = ?', name, code)) {
    res.flash('danger', `A subject called ${name} or code ${code} already exists.`);
    return res.redirect('/manage/classes');
  }
  if (classId && !get('SELECT id FROM classes WHERE id = ?', classId)) {
    res.flash('danger', 'Select a valid class.');
    return res.redirect('/manage/classes');
  }
  try {
    tx(() => {
      const subjectId = Number(run(
        'INSERT INTO subjects (name, code, category) VALUES (?, ?, ?)', name, code, category
      ).lastInsertRowid);
      if (classId) run('INSERT INTO class_subjects (class_id, subject_id) VALUES (?, ?)', classId, subjectId);
    });
  } catch (err) {
    if (!String(err.message).includes('UNIQUE constraint failed: subjects.')) throw err;
    res.flash('danger', `A subject called ${name} or code ${code} already exists.`);
    return res.redirect('/manage/classes');
  }
  portal.audit(req.user, 'subject_created', `Subject created: ${name} by ${req.user.name}`);
  res.flash('ok', `Subject ${name} created.`);
  res.redirect('/manage/classes');
});

router.post('/manage/classes/:id/subjects', classesEdit, (req, res) => {
  const classId = Number(req.params.id);
  const subjectId = Number(req.body.subject_id);
  if (!subjectId) { res.flash('danger', 'Select a subject.'); return res.redirect('/manage/classes'); }
  run('INSERT OR IGNORE INTO class_subjects (class_id, subject_id) VALUES (?, ?)', classId, subjectId);
  res.flash('ok', 'Subject added to the class.');
  res.redirect('/manage/classes');
});

router.post('/manage/classes/:id/subjects/:subjectId/remove', classesEdit, (req, res) => {
  run('DELETE FROM class_subjects WHERE class_id = ? AND subject_id = ?', Number(req.params.id), Number(req.params.subjectId));
  res.flash('warn', 'Subject removed from the class.');
  res.redirect('/manage/classes');
});

router.post('/manage/assignments', classesEdit, (req, res) => {
  const teacherId = Number(req.body.teacher_id);
  const classId = Number(req.body.class_id);
  const subjectId = Number(req.body.subject_id);
  if (!teacherId || !classId || !subjectId) { res.flash('danger', 'Select a teacher, class and subject.'); return res.redirect('/manage/classes'); }
  run('INSERT OR IGNORE INTO teacher_assignments (teacher_id, class_id, subject_id) VALUES (?, ?, ?)', teacherId, classId, subjectId);
  res.flash('ok', 'Teacher assigned successfully.');
  res.redirect('/manage/classes');
});

module.exports = router;
