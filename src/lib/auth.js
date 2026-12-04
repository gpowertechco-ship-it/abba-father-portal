'use strict';
const crypto = require('node:crypto');
const { all, get, run } = require('../db');
const { permissionsFor, can } = require('./permissions');

const COOKIE = 'afasss_sid';
const SESSION_DAYS = 7;

function parseCookies(header = '') {
  return String(header)
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .reduce((acc, pair) => {
      const idx = pair.indexOf('=');
      if (idx > -1) acc[decodeURIComponent(pair.slice(0, idx))] = decodeURIComponent(pair.slice(idx + 1));
      return acc;
    }, {});
}

async function createSession(res, userId, data = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await run(
    `INSERT INTO sessions_tbl (token, user_id, data, expires_at) VALUES (?, ?, ?, ?)`,
    token, userId, JSON.stringify(data), expires.toISOString()
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_DAYS * 864e5,
    path: '/',
  });
  return token;
}

async function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie).afasss_sid;
  if (token) await run('DELETE FROM sessions_tbl WHERE token = ?', token);
  res.clearCookie(COOKIE, { path: '/' });
}

async function loadSession(req, res, next) {
  try {
    const token = parseCookies(req.headers.cookie).afasss_sid;
    req.session = {};
    req.user = null;
    if (token) {
      const row = await get(
        `SELECT s.*, u.name, u.email, u.role, u.phone, u.teacher_id,
                u.must_change_password, u.status AS user_status
           FROM sessions_tbl s JOIN users u ON u.id = s.user_id
          WHERE s.token = ? AND s.expires_at > ?`,
        token, new Date().toISOString()
      );
      if (row && row.user_status === 'active') {
        req.sessionToken = token;
        try { req.session = JSON.parse(row.data || '{}'); } catch (_) { req.session = {}; }
        req.user = {
          id: row.user_id, name: row.name, email: row.email, role: row.role, phone: row.phone,
          teacher_id: row.teacher_id, must_change_password: Boolean(row.must_change_password),
        };
        req.user.student = (await get('SELECT * FROM students WHERE user_id = ?', row.user_id)) || null;
        req.user.permissions = await permissionsFor(req.user);
      } else {
        await run('DELETE FROM sessions_tbl WHERE token = ?', token);
        res.clearCookie(COOKIE, { path: '/' });
      }
    }
    res.locals.currentUser = req.user;
    res.locals.session = req.session;
    res.locals.canManage = req.user && (req.user.role === 'principal' || req.user.role === 'superadmin');
    res.locals.can = (permission) => can(req.user, permission);
    next();
  } catch (error) {
    next(error);
  }
}

async function saveSessionData(req, patch) {
  if (!req.sessionToken) return;
  req.session = Object.assign({}, req.session, patch);
  await run('UPDATE sessions_tbl SET data = ? WHERE token = ?', JSON.stringify(req.session), req.sessionToken);
}

function requireAuth(req, res, next) {
  if (!req.user) {
    if (req.method === 'GET') return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    return res.status(401).render('error', { title: 'Sign in required', message: 'Please sign in to continue.', status: 401 });
  }
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).render('error', {
        title: 'Access denied',
        message: 'Your account does not have permission to view this page.',
        status: 403,
      });
    }
    next();
  };
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (!can(req.user, permission)) {
      return res.status(403).render('error', {
        title: 'Access denied',
        message: permission === 'students.create'
          ? 'Student registration is restricted. Ask the SuperAdmin to grant you the "Register students" permission under Access Permissions.'
          : 'Your account does not have permission to view this page.',
        status: 403,
      });
    }
    next();
  };
}

function homeFor(user) {
  if (!user) return '/';
  switch (user.role) {
    case 'superadmin': return '/admin';
    case 'principal': return '/principal';
    case 'teacher': return '/teacher';
    default: return '/student';
  }
}

module.exports = {
  COOKIE, parseCookies, createSession, destroySession, loadSession, saveSessionData,
  requireAuth, requireRole, requirePermission, homeFor,
};
