'use strict';
/** PDF export routes for the official result sheet. */
const express = require('express');
const { get } = require('../db');
const portal = require('../lib/portal');
const { sendPdf, safeName } = require('../lib/pdf-sheet');

const router = express.Router();

/* ------------------------------ student PDF ----------------------------- */
/* ------------------------------ student PDF ----------------------------- */
router.get('/student/results/:termId/download.pdf', async (req, res) => {
  if (!req.user || req.user.role !== 'student') return res.redirect('/login');
  const student = req.user.student || await get('SELECT * FROM students WHERE user_id = ?', req.user.id);
  const term = await portal.getTerm(Number(req.params.termId));
  if (!student || !term) return res.status(404).send('Not found');
  if (term.result_status !== 'published') return res.status(403).send('Results for this term are not published.');
  const unlocked = (req.session.unlocked || []).map(Number).includes(term.id);
  if (!unlocked) return res.redirect(`/student/results/${term.id}`);
  const sheet = await portal.buildSheet(student.id, term.id);
  if (!sheet.published) return res.status(403).send('Results for this term are not published.');
  await portal.audit(req.user, 'result_pdf', `${term.session_name} ${term.name} PDF downloaded`);
  sendPdf(res, sheet, `${safeName(student.reg_no)}_${safeName(sheet.term.session_name)}_${safeName(term.name)}_result.pdf`);
});

/* ------------------- staff preview PDF (principal/teacher) -------------- */
router.get('/teacher/students/:id/result.pdf', async (req, res) => {
  if (!req.user || req.user.role !== 'teacher') return res.redirect('/login');
  const student = await get('SELECT * FROM students WHERE id = ?', Number(req.params.id));
  const currentTerm = await portal.getCurrentTerm();
  const term = await portal.getTerm(Number(req.query.term) || (currentTerm || {}).id);
  if (!student || !term) return res.status(404).send('Not found');
  const assigned = await get('SELECT 1 AS ok FROM teacher_assignments WHERE teacher_id = ? AND class_id = ?', req.user.id, student.class_id);
  if (!assigned) return res.status(403).send('Not allowed');
  const sheet = await portal.buildSheet(student.id, term.id, { includeUnpublished: true });
  sendPdf(res, sheet, `${safeName(student.reg_no)}_${safeName(term.name)}_preview.pdf`);
});

router.get('/result/sample.pdf', async (req, res) => {
  const row = await get(`SELECT * FROM results WHERE status = 'published' ORDER BY student_id, term_id LIMIT 1`);
  const sheet = row
    ? await portal.buildSheet(row.student_id, row.term_id, { includeUnpublished: true })
    : await portal.buildSampleSheet();
  sheet.isSample = true;
  sendPdf(res, sheet, `${safeName(sheet.student.reg_no)}_sample_result_sheet.pdf`);
});

module.exports = router;
