'use strict';
const express = require('express');
const { all, get, run } = require('../db');
const portal = require('../lib/portal');
const { requireAuth, homeFor } = require('../lib/auth');

const router = express.Router();

router.get('/', async (req, res) => {
  const session = await portal.getCurrentSession();
  const dashboard = session ? await portal.sessionDashboard(session.id) : null;
  res.render('public/home', {
    pageTitle: 'Home',
    activeNav: 'home',
    announcements: await all('SELECT * FROM announcements WHERE published = 1 ORDER BY created_at DESC LIMIT 4'),
    dashboard,
    classes: await portal.classesList(),
  });
});

router.get('/about', async (req, res) => {
  res.render('public/about', {
    pageTitle: 'About the School',
    activeNav: 'about',
    session: await portal.getCurrentSession(),
  });
});

router.get('/academics', async (req, res) => {
  res.render('public/academics', {
    pageTitle: 'Academics',
    activeNav: 'academics',
    classes: await portal.classesList(),
    subjects: await portal.subjectsList(),
    term: await portal.getCurrentTerm(),
    session: await portal.getCurrentSession(),
  });
});

router.get('/admissions', async (req, res) => {
  res.render('public/admissions', {
    pageTitle: 'Admissions',
    activeNav: 'admissions',
    classes: await portal.classesList(),
    sent: req.query.sent === '1',
    error: req.query.error || null,
  });
});

router.post('/admissions', async (req, res) => {
  const b = req.body || {};
  const required = ['applicant_name', 'class_applied', 'guardian_name', 'guardian_phone'];
  if (required.some((k) => !String(b[k] || '').trim())) {
    return res.redirect('/admissions?error=Please+complete+all+required+fields#apply');
  }
  await run(
    `INSERT INTO admissions (applicant_name, gender, date_of_birth, class_applied, guardian_name,
       guardian_phone, guardian_email, previous_school, address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    b.applicant_name, b.gender || null, b.date_of_birth || null, b.class_applied,
    b.guardian_name, b.guardian_phone, b.guardian_email || null, b.previous_school || null, b.address || null
  );
  await portal.audit(null, 'admission_application', `${b.applicant_name} → ${b.class_applied}`);
  res.redirect('/admissions?sent=1#apply');
});

router.get('/news', async (req, res) => {
  res.render('public/news', {
    pageTitle: 'News & Events',
    activeNav: 'news',
    announcements: await all('SELECT * FROM announcements WHERE published = 1 ORDER BY created_at DESC'),
  });
});

router.get('/contact', (req, res) => {
  res.render('public/contact', {
    pageTitle: 'Contact Us',
    activeNav: 'contact',
    sent: req.query.sent === '1',
  });
});

router.post('/contact', async (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.message) {
    return res.redirect('/contact?error=1');
  }
  await run('INSERT INTO contact_messages (name, email, phone, subject, message) VALUES (?, ?, ?, ?, ?)',
    b.name, b.email, b.phone || null, b.subject || 'General enquiry', b.message);
  res.redirect('/contact?sent=1');
});

router.get('/dashboard', requireAuth, (req, res) => res.redirect(homeFor(req.user)));

router.get('/result/sample', async (req, res) => {
  const row = await get(`SELECT * FROM results WHERE status = 'published' ORDER BY student_id, term_id LIMIT 1`);
  const sheet = row
    ? await portal.buildSheet(row.student_id, row.term_id, { includeUnpublished: true })
    : await portal.buildSampleSheet();
  sheet.isSample = true;
  return res.render('result/view', {
    layout: 'layouts/base',
    pageTitle: 'Sample Result Sheet',
    sheet,
    pdfHref: `/result/sample.pdf`,
    backHref: '/',
    altHref: '/login',
    altLabel: 'Student login',
    sample: true,
  });
});

module.exports = router;
