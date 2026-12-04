'use strict';
const express = require('express');
const { all, get, run } = require('../db');
const portal = require('../lib/portal');
const { requireAuth, homeFor } = require('../lib/auth');

const router = express.Router();

router.get('/', (req, res) => {
  const session = portal.getCurrentSession();
  const term = portal.getCurrentTerm();
  const dashboard = session ? portal.sessionDashboard(session.id) : null;
  res.render('public/home', {
    pageTitle: 'Home',
    activeNav: 'home',
    announcements: all('SELECT * FROM announcements WHERE published = 1 ORDER BY created_at DESC LIMIT 4'),
    dashboard,
    classes: portal.classesList(),
  });
});

router.get('/about', (req, res) => {
  res.render('public/about', {
    pageTitle: 'About the School',
    activeNav: 'about',
    session: portal.getCurrentSession(),
  });
});

router.get('/academics', (req, res) => {
  res.render('public/academics', {
    pageTitle: 'Academics',
    activeNav: 'academics',
    classes: portal.classesList(),
    subjects: portal.subjectsList(),
    term: portal.getCurrentTerm(),
    session: portal.getCurrentSession(),
  });
});

router.get('/admissions', (req, res) => {
  res.render('public/admissions', {
    pageTitle: 'Admissions',
    activeNav: 'admissions',
    classes: portal.classesList(),
    sent: req.query.sent === '1',
    error: req.query.error || null,
  });
});

router.post('/admissions', (req, res) => {
  const b = req.body || {};
  const required = ['applicant_name', 'class_applied', 'guardian_name', 'guardian_phone'];
  if (required.some((k) => !String(b[k] || '').trim())) {
    return res.redirect('/admissions?error=Please+complete+all+required+fields#apply');
  }
  run(
    `INSERT INTO admissions (applicant_name, gender, date_of_birth, class_applied, guardian_name,
       guardian_phone, guardian_email, previous_school, address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    b.applicant_name, b.gender || null, b.date_of_birth || null, b.class_applied,
    b.guardian_name, b.guardian_phone, b.guardian_email || null, b.previous_school || null, b.address || null
  );
  portal.audit(null, 'admission_application', `${b.applicant_name} → ${b.class_applied}`);
  res.redirect('/admissions?sent=1#apply');
});

router.get('/news', (req, res) => {
  res.render('public/news', {
    pageTitle: 'News & Events',
    activeNav: 'news',
    announcements: all('SELECT * FROM announcements WHERE published = 1 ORDER BY created_at DESC'),
  });
});

router.get('/contact', (req, res) => {
  res.render('public/contact', {
    pageTitle: 'Contact Us',
    activeNav: 'contact',
    sent: req.query.sent === '1',
  });
});

router.post('/contact', (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.message) {
    return res.redirect('/contact?error=1');
  }
  run('INSERT INTO contact_messages (name, email, phone, subject, message) VALUES (?, ?, ?, ?, ?)',
    b.name, b.email, b.phone || null, b.subject || 'General enquiry', b.message);
  res.redirect('/contact?sent=1');
});

router.get('/dashboard', requireAuth, (req, res) => res.redirect(homeFor(req.user)));

router.get('/result/sample', (req, res) => {
  const row = get(`SELECT * FROM results WHERE status = 'published' ORDER BY student_id, term_id LIMIT 1`);
  const sheet = row
    ? portal.buildSheet(row.student_id, row.term_id, { includeUnpublished: true })
    : portal.buildSampleSheet();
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
