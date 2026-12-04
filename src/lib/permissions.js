'use strict';

const { all, get, run } = require('../db');

const PERMISSIONS = Object.freeze([
  { key: 'students.view', label: 'View student register' },
  { key: 'students.create', label: 'Register students' },
  { key: 'students.edit', label: 'Edit student records' },
  { key: 'classes.create', label: 'Create classes' },
  { key: 'classes.edit', label: 'Edit classes and assignments' },
  { key: 'subjects.create', label: 'Create subjects' },
  { key: 'subjects.edit', label: 'Edit subjects' },
]);
const PERMISSION_KEYS = PERMISSIONS.map((permission) => permission.key);
const VALID_PERMISSIONS = new Set(PERMISSION_KEYS);

async function permissionsFor(user) {
  if (!user) return [];
  if (user.role === 'superadmin') return [...PERMISSION_KEYS];
  if (user.role === 'principal') {
    const denied = new Set((await all('SELECT permission FROM permission_denials WHERE user_id = ?', user.id))
      .map((row) => row.permission));
    return PERMISSION_KEYS.filter((permission) => !denied.has(permission));
  }
  if (user.role === 'teacher') {
    const granted = new Set((await all('SELECT permission FROM permission_grants WHERE user_id = ?', user.id))
      .map((row) => row.permission));
    return PERMISSION_KEYS.filter((permission) => granted.has(permission));
  }
  return [];
}

function can(user, permission) {
  if (!VALID_PERMISSIONS.has(permission) || !user) return false;
  if (user.role === 'superadmin') return true;
  const permissions = Array.isArray(user.permissions) ? user.permissions : [];
  return permissions.includes(permission);
}

async function assertGrantRequest(adminId, userId, permission) {
  const admin = await get('SELECT role FROM users WHERE id = ?', adminId);
  if (!admin || admin.role !== 'superadmin') throw new Error('Only the SuperAdmin can manage permissions.');
  if (!VALID_PERMISSIONS.has(permission)) throw new Error(`Unknown permission: ${permission}`);
  const user = await get('SELECT id, role FROM users WHERE id = ?', userId);
  if (!user || user.role === 'student' || user.role === 'superadmin') {
    throw new Error('Permissions can only be managed for Principals and Teachers.');
  }
  return user;
}

async function grantPermission(adminId, userId, permission) {
  const user = await assertGrantRequest(adminId, userId, permission);
  if (user.role === 'principal') {
    return (await run('DELETE FROM permission_denials WHERE user_id = ? AND permission = ?', userId, permission)).changes > 0;
  }
  return (await run(
    'INSERT OR IGNORE INTO permission_grants (user_id, permission, granted_by) VALUES (?, ?, ?)',
    userId, permission, adminId
  )).changes > 0;
}

async function revokePermission(adminId, userId, permission) {
  const user = await assertGrantRequest(adminId, userId, permission);
  if (user.role === 'principal') {
    return (await run(
      'INSERT OR IGNORE INTO permission_denials (user_id, permission, revoked_by) VALUES (?, ?, ?)',
      userId, permission, adminId
    )).changes > 0;
  }
  return (await run('DELETE FROM permission_grants WHERE user_id = ? AND permission = ?', userId, permission)).changes > 0;
}

module.exports = { PERMISSIONS, PERMISSION_KEYS, permissionsFor, can, grantPermission, revokePermission };
