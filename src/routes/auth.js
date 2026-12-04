'use strict';
const express = require('express');
const { get, run, tx, verifyPassword, hashPassword } = require('../db');
const { createSession, destroySession, homeFor } = require('../lib/auth');
const { removeTemporaryPassword } = require('../lib/credential-vault');
const portal = require('../lib/portal');

const router = express.Router();

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user));
  res.render('public/login', {
    layout: 'layouts/base',
    pageTitle: 'Portal Login',
    activeNav: '',
    error: req.query.error || null,
    next: req.query.next || '',
  });
});

router.post('/login', async (req, res) => {
  const identifier = String(req.body.identifier || req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const next = req.body.next || '';
  const user = await get(
    `SELECT DISTINCT u.* FROM users u
       LEFT JOIN students st ON st.user_id = u.id
      WHERE lower(u.email) = ? OR lower(st.reg_no) = ? OR lower(u.teacher_id) = ?
      LIMIT 1`,
    identifier, identifier, identifier
  );
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).render('public/login', {
      layout: 'layouts/base',
      pageTitle: 'Portal Login',
      activeNav: '',
      error: 'The email address or password you entered is incorrect.',
      next,
    });
  }
  if (user.status !== 'active') {
    return res.status(403).render('public/login', {
      layout: 'layouts/base',
      pageTitle: 'Portal Login',
      activeNav: '',
      error: 'This account has been suspended. Please contact the school administrator.',
      next,
    });
  }
  await createSession(res, user.id);
  await portal.audit(user, 'login', `Signed in as ${user.role}`);
  if (user.must_change_password) return res.redirect('/change-password?required=1');
  if (next && next.startsWith('/')) return res.redirect(next);
  return res.redirect(homeFor(user));
});

async function logout(req, res) {
  if (req.user) await portal.audit(req.user, 'logout', 'Signed out');
  await destroySession(req, res);
  res.redirect('/login');
}
router.post('/logout', logout);
router.get('/logout', logout);

router.get('/change-password', (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.render('public/change-password', {
    layout: 'layouts/app',
    pageTitle: 'Change Password',
    error: null,
    required: Boolean(req.user.must_change_password),
  });
});

router.post('/change-password', async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const { current_password: current, new_password: next, confirm_password: confirm } = req.body;
  const user = await get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(current, user.password_hash)) {
    return res.status(400).render('public/change-password', {
      layout: 'layouts/app', pageTitle: 'Change Password',
      error: 'Your current password is not correct.',
      required: Boolean(req.user.must_change_password),
    });
  }
  if (!next || String(next).length < 12) {
    return res.status(400).render('public/change-password', {
      layout: 'layouts/app', pageTitle: 'Change Password',
      error: 'The new password must be at least 12 characters long.',
      required: Boolean(req.user.must_change_password),
    });
  }
  if (next !== confirm) {
    return res.status(400).render('public/change-password', {
      layout: 'layouts/app', pageTitle: 'Change Password',
      error: 'The new passwords do not match.',
      required: Boolean(req.user.must_change_password),
    });
  }
  if (String(next) === String(current)) {
    return res.status(400).render('public/change-password', {
      layout: 'layouts/app', pageTitle: 'Change Password',
      error: 'Choose a new password different from your temporary password.',
      required: Boolean(req.user.must_change_password),
    });
  }
  await tx(async () => {
    await run(
      'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
      hashPassword(next), req.user.id
    );
    await removeTemporaryPassword(req.user.id);
  });
  await portal.audit(req.user, 'password_changed', 'Password updated');
  res.flash('ok', 'Your password has been updated successfully.');
  res.redirect(homeFor(req.user));
});

module.exports = router;
