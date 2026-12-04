'use strict';
/** View helpers shared by all templates (EJS locals + filters). */
const { setting, all, get, GRADE_SCALE } = require('../db');
const portal = require('./portal');
const { can } = require('./permissions');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

function fmtDate(value, { withTime = false } = {}) {
  if (!value) return '—';
  const raw = String(value).trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return raw;
  const [, y, mo, d, hh, mm] = m;
  const base = `${Number(d)} ${MONTHS[Number(mo) - 1]} ${y}`;
  if (!withTime || hh === undefined) return base;
  return `${base}, ${hh}:${mm}`;
}

function fmtDateShort(value) {
  if (!value) return '—';
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(value);
}

function ordinal(n) {
  const num = Number(n);
  if (!num || Number.isNaN(num)) return '—';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = num % 100;
  return num + (s[(v - 20) % 10] || s[v] || s[0]);
}

function initials(name = '') {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

function money(n) {
  return `₦${Number(n || 0).toLocaleString('en-NG')}`;
}

function sessionStatusLabel(session) {
  if (!session) return 'Not configured';
  return { upcoming: 'Upcoming', current: 'Current / Active', closed: 'Closed / Archived' }[session.status] || session.status;
}

function resultStatusLabel(term) {
  return portal.termStatusLabel(term);
}

function resultStatusBadgeClass(term) {
  const tone = portal.termStatusTone(term);
  return { ok: 'badge--ok', warn: 'badge--warn', info: 'badge--info', neutral: 'badge--neutral' }[tone] || 'badge--info';
}

function sessionBadgeClass(session) {
  if (!session) return 'badge--neutral';
  if (session.status === 'current') return 'badge--ok';
  if (session.status === 'closed') return 'badge--neutral';
  return 'badge--info';
}

function resultBadgeClass(status) {
  switch (status) {
    case 'published': return 'badge--ok';
    case 'approved': return 'badge--info';
    case 'submitted': return 'badge--warn';
    case 'rejected': return 'badge--danger';
    default: return 'badge--neutral';
  }
}

function gradeClass(grade) {
  return String(grade || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function buildLocals(extra = {}) {
  const currentSession = await portal.getCurrentSession();
  const currentTerm = await portal.getCurrentTerm();
  const locals = Object.assign({
    school: {
      name: setting('school_name'),
      short: setting('school_short_name'),
      address: setting('school_address'),
      phone: setting('school_phone'),
      email: setting('school_email'),
      motto: setting('school_motto'),
      principal: setting('principal_name'),
      principalTitle: setting('principal_title'),
    },
    gradeScale: GRADE_SCALE,
    marks: {
      ca1: Number(setting('ca1_max', '10')),
      ca2: Number(setting('ca2_max', '10')),
      ca3: Number(setting('ca3_max', '10')),
      exam: Number(setting('exam_max', '70')),
      obtainable: portal.obtainableMarks(),
    },
    currentSession,
    currentTerm,
    fmtDate, fmtDateShort, ordinal, initials, money,
    resultStatusLabel, resultStatusBadgeClass, sessionStatusLabel, sessionBadgeClass, resultBadgeClass, gradeClass,
    year: new Date().getFullYear(),
    flash: null,
  }, extra);
  locals.can = (permission) => can(locals.currentUser, permission);
  locals.canCreateStudents = locals.can('students.create');
  locals.canEditStudents = locals.can('students.edit');
  locals.canCreateClasses = locals.can('classes.create');
  locals.canEditClasses = locals.can('classes.edit');
  locals.canCreateSubjects = locals.can('subjects.create');
  return locals;
}

module.exports = { fmtDate, fmtDateShort, ordinal, initials, money, buildLocals };
