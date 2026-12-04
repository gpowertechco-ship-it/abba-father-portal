'use strict';
const express = require('express');
const { all, get, run, tx, hashPassword } = require('../db');
const { allocateTeacherId, generateTemporaryPassword } = require('../lib/account-provisioning');
const { storeTemporaryPassword } = require('../lib/credential-vault');
const portal = require('../lib/portal');
const { requireRole } = require('../lib/auth');
const {
  PERMISSIONS, permissionsFor, grantPermission, revokePermission,
} = require('../lib/permissions');

const router = express.Router();
const superOnly = requireRole('superadmin');

router.get('/admin', superOnly, async (req, res) => {
  const session = await portal.getCurrentSession();
  const dashboard = session ? await portal.sessionDashboard(session.id) : null;
  res.render('portal/admin/dashboard', {
    layout: 'layouts/app',
    pageTitle: 'SuperAdmin Dashboard',
    topbarTitle: 'SuperAdmin Dashboard',
    dashboard,
    users: await all('SELECT * FROM users ORDER BY role, name'),
    stats: {
      users: (await get('SELECT COUNT(*) AS n FROM users')).n,
      students: (await get('SELECT COUNT(*) AS n FROM students')).n,
      results: (await get('SELECT COUNT(*) AS n FROM results')).n,
      sessions: (await get('SELECT COUNT(*) AS n FROM academic_sessions')).n,
      enquiries: (await get('SELECT COUNT(*) AS n FROM contact_messages WHERE handled = 0')).n,
      admissions: (await get('SELECT COUNT(*) AS n FROM admissions WHERE status = ?', 'pending')).n,
    },
    audit: await all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 12'),
  });
});

router.get('/admin/pins', superOnly, async (req, res) => {
  const currentTerm = await portal.getCurrentTerm();
  const termId = Number(req.query.term) || (currentTerm || {}).id;
  const term = termId ? await portal.getTerm(termId) : null;
  const termOptions = [];
  for (const session of await portal.allSessions()) {
    for (const row of await portal.termsForSession(session.id)) {
      termOptions.push({ ...row, session_name: session.name });
    }
  }
  const pins = term ? await all(
    `SELECT p.*, st.full_name, st.reg_no, c.name AS class_name
       FROM result_pins p JOIN students st ON st.id = p.student_id JOIN classes c ON c.id = st.class_id
      WHERE p.term_id = ? ORDER BY c.name, st.full_name`, term.id
  ) : [];
  const students = term ? await all(
    `SELECT st.id, st.full_name, st.reg_no, c.name AS class_name
       FROM students st JOIN classes c ON c.id = st.class_id
      WHERE st.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM result_pins p WHERE p.student_id = st.id AND p.term_id = ?)
      ORDER BY c.name, st.full_name`, term.id
  ) : [];
  res.render('portal/admin/pins', {
    layout: 'layouts/app', pageTitle: 'Result PINs', topbarTitle: 'Result Access PINs',
    term, termOptions, pins, students,
  });
});

router.post('/admin/pins/generate', superOnly, async (req, res) => {
  const term = await portal.getTerm(Number(req.body.term_id));
  if (!term) { res.flash('danger', 'Select a valid term.'); return res.redirect('/admin/pins'); }
  const ids = (Array.isArray(req.body.student_ids) ? req.body.student_ids : [req.body.student_ids])
    .map(Number).filter(Number.isInteger);
  if (!ids.length) { res.flash('warn', 'Select at least one student.'); return res.redirect(`/admin/pins?term=${term.id}`); }
  let count = 0;
  const issued = [];
  await tx(async () => {
    for (const id of ids) {
      if (await get('SELECT id FROM result_pins WHERE student_id = ? AND term_id = ?', id, term.id)) continue;
      const student = await get('SELECT full_name, reg_no FROM students WHERE id = ? AND status = ?', id, 'active');
      if (!student) continue;
      await run(`INSERT INTO result_pins (student_id, term_id, pin, status, serial, created_by)
           VALUES (?, ?, ?, 'active', ?, ?)`,
        id, term.id, portal.generatePin(), student.reg_no, req.user.id);
      count += 1;
      issued.push(student.reg_no);
    }
  });
  await portal.audit(req.user, 'pins_generated', `${count} PIN(s) issued for ${term.session_name} ${term.name}: ${issued.join(', ') || 'none'}`);
  res.flash('ok', `${count} result PIN(s) generated.`);
  res.redirect(`/admin/pins?term=${term.id}`);
});

router.post('/admin/pins/action', superOnly, async (req, res) => {
  const pinId = Number(req.body.pin_id);
  const pin = await get(
    `SELECT p.*, st.full_name, st.reg_no, t.name AS term_name, s.name AS session_name
       FROM result_pins p JOIN students st ON st.id = p.student_id
       JOIN terms t ON t.id = p.term_id JOIN academic_sessions s ON s.id = t.session_id
      WHERE p.id = ?`, pinId
  );
  if (!pin) { res.flash('danger', 'PIN not found.'); return res.redirect('/admin/pins'); }
  if (req.body.action === 'revoke') {
    await run("UPDATE result_pins SET status = 'revoked' WHERE id = ?", pinId);
    res.flash('warn', 'The result PIN has been revoked.');
  } else if (req.body.action === 'reset') {
    await run("UPDATE result_pins SET status = 'active', used_at = NULL WHERE id = ?", pinId);
    res.flash('ok', 'The result PIN has been reset and is active again.');
  } else if (req.body.action === 'reissue') {
    await run("UPDATE result_pins SET pin = ?, status = 'active', used_at = NULL WHERE id = ?",
      portal.generatePin(), pinId);
    res.flash('ok', 'A new result PIN has been generated.');
  } else {
    res.flash('danger', 'Unknown PIN action.');
    return res.redirect(`/admin/pins?term=${pin.term_id}`);
  }
  await portal.audit(req.user, `pin_${req.body.action}`,
    `${pin.session_name} ${pin.term_name} — ${pin.reg_no} (${pin.full_name})`);
  res.redirect(`/admin/pins?term=${pin.term_id}`);
});

router.get('/admin/permissions', superOnly, async (req, res) => {
  const selectedId = Number(req.query.user) || 0;
  let users = await all("SELECT id, name, email, role FROM users WHERE role != 'student' ORDER BY role, name");
  if (selectedId) users = users.filter((user) => user.id === selectedId);
  const grants = new Map(await Promise.all(users.map(async (user) => [user.id, new Set(await permissionsFor(user))])));
  res.render('portal/admin/permissions', {
    layout: 'layouts/app', pageTitle: 'Permissions', topbarTitle: 'Access Permissions',
    users, permissions: PERMISSIONS, grants, selectedId,
  });
});

router.post('/admin/permissions', superOnly, async (req, res) => {
  const selectedId = Number(req.body.selected_user) || 0;
  const users = selectedId
    ? await all("SELECT id, name, role FROM users WHERE id = ? AND role != 'student'", selectedId)
    : await all("SELECT id, name, role FROM users WHERE role != 'student'");
  let changes = 0;
  for (const user of users) {
    if (user.role === 'superadmin') continue;
    const current = new Set(await permissionsFor(user));
    for (const permission of PERMISSIONS) {
      const wanted = req.body[`permission_${user.id}_${permission.key}`] === 'yes';
      const has = current.has(permission.key);
      if (wanted === has) continue;
      const changed = wanted
        ? await grantPermission(req.user.id, user.id, permission.key)
        : await revokePermission(req.user.id, user.id, permission.key);
      if (changed) {
        changes += 1;
        const action = wanted ? 'Granted' : 'Revoked';
        await portal.audit(req.user, wanted ? 'permission_granted' : 'permission_revoked',
          `${action} ${permission.key} ${wanted ? 'to' : 'from'} ${user.name}`);
      }
    }
  }
  res.flash('ok', `${changes} permission change(s) saved.`);
  res.redirect(selectedId ? `/admin/permissions?user=${selectedId}` : '/admin/permissions');
});

router.get('/admin/users', superOnly, async (req, res) => {
  res.render('portal/admin/users', {
    layout: 'layouts/app', pageTitle: 'User Accounts', topbarTitle: 'User Accounts',
    users: await all('SELECT * FROM users ORDER BY role, name'),
  });
});

router.post('/admin/users', superOnly, async (req, res) => {
  const b = req.body;
  const email = String(b.email || '').trim().toLowerCase();
  const name = String(b.name || '').trim();
  const role = String(b.role || 'teacher');
  if (!name || !email || !['teacher', 'principal', 'superadmin'].includes(role)) {
    res.flash('danger', 'Name, email and a valid staff role are required.');
    return res.redirect('/admin/users');
  }
  if (await get('SELECT id FROM users WHERE lower(email) = ?', email)) { res.flash('danger', 'That email address is already registered.'); return res.redirect('/admin/users'); }
  const password = generateTemporaryPassword();
  let teacherId = null;
  let userId;
  await tx(async () => {
    if (role === 'teacher') teacherId = await allocateTeacherId(new Date().getFullYear());
    userId = Number((await run(
      `INSERT INTO users (name, email, password_hash, role, phone, teacher_id, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
      name, email, hashPassword(password), role, b.phone || null, teacherId
    )).lastInsertRowid);
    await storeTemporaryPassword(userId, password, req.user.id);
  });
  await portal.audit(req.user, 'user_created', `${name} <${email}> as ${role}${teacherId ? ` (${teacherId})` : ''}`);
  res.set('Cache-Control', 'no-store');
  res.render('portal/account-created', {
    layout: 'layouts/app',
    pageTitle: 'Account Created',
    topbarTitle: 'Account Created',
    createdAccount: {
      name, role, email, teacherId,
      loginId: teacherId || email,
      password,
    },
    returnUrl: '/admin/users',
  });
});

router.post('/admin/users/:id/action', superOnly, async (req, res) => {
  const id = Number(req.params.id);
  const u = await get('SELECT * FROM users WHERE id = ?', id);
  if (!u) { res.flash('danger', 'User not found.'); return res.redirect('/admin/users'); }
  if (req.body.action === 'suspend') {
    await run(`UPDATE users SET status = 'suspended' WHERE id = ?`, id);
    res.flash('warn', `${u.name}'s account has been suspended.`);
  } else if (req.body.action === 'activate') {
    await run(`UPDATE users SET status = 'active' WHERE id = ?`, id);
    res.flash('ok', `${u.name}'s account is active again.`);
  } else if (req.body.action === 'reset-password') {
    const password = String(req.body.password || '');
    if (password.length < 12) {
      res.flash('danger', 'Enter a new password of at least 12 characters.');
      return res.redirect('/admin/users');
    }
    await tx(async () => {
      await run(
        'UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?',
        hashPassword(password), id
      );
      await storeTemporaryPassword(id, password, req.user.id);
    });
    res.flash('ok', `Password reset for ${u.name}.`);
  }
  await portal.audit(req.user, `user_${req.body.action}`, `${u.name} (#${id})`);
  res.redirect('/admin/users');
});

router.get('/admin/audit', superOnly, async (req, res) => {
  res.render('portal/admin/audit', {
    layout: 'layouts/app', pageTitle: 'Activity Log', topbarTitle: 'Activity Log',
    rows: await all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300'),
  });
});

router.get('/admin/enquiries', superOnly, async (req, res) => {
  res.render('portal/admin/enquiries', {
    layout: 'layouts/app', pageTitle: 'Enquiries', topbarTitle: 'Enquiries & Applications',
    messages: await all('SELECT * FROM contact_messages ORDER BY id DESC'),
    admissions: await all('SELECT * FROM admissions ORDER BY id DESC'),
  });
});

router.post('/admin/enquiries/:id/handled', superOnly, async (req, res) => {
  await run('UPDATE contact_messages SET handled = 1 WHERE id = ?', Number(req.params.id));
  res.flash('ok', 'Enquiry marked as handled.');
  res.redirect('/admin/enquiries');
});

module.exports = router;
