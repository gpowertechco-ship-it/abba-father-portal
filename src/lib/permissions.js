'use strict';

const { all, get, run } = require('../db');

const PERMISSIONS = Object.freeze([
  { key: 'students.view', label: 'View student register' },
  { key: 'students.create', label: 'Register students' },
  { key: 'students.edit', label: 'Edit student records' },
  { key: 'classes.create', label: 'Create classes' },
  { key: 'classes.edit', label: 'Edit classes and assignments' },
  { key: 'subjects.create', label: 'Create subjects' },
]);
const PERMISSION_KEYS = PERMISSIONS.map((permission) => permission.key);
const VALID_PERMISSIONS = new Set(PERMISSION_KEYS);

function permissionsFor(user) {
  if (!user) return [];
  if (user.role === 'superadmin') return [...PERMISSION_KEYS];
  if (user.role === 'principal') {
    const denied = new Set(all('SELECT permission FROM permission_denials WHERE user_id = ?', user.id)
      .map((row) => row.permission));
    return PERMISSION_KEYS.filter((permission) => !denied.has(permission));
  }
  if (user.role === 'teacher') {
    const granted = new Set(all('SELECT permission FROM permission_grants WHERE user_id = ?', user.id)
      .map((row) => row.permission));
    return PERMISSION_KEYS.filter((permission) => granted.has(permission));
  }
  return [];
}

function can(user, permission) {
  if (!VALID_PERMISSIONS.has(permission) || !user) return false;
  if (user.role === 'superadmin') return true;
  const permissions = Array.isArray(user.permissions) ? user.permissions : permissionsFor(user);
  return permissions.includes(permission);
}

function assertGrantRequest(adminId, userId, permission) {
  const admin = get('SELECT role FROM users WHERE id = ?', adminId);
  if (!admin || admin.role !== 'superadmin') throw new Error('Only the SuperAdmin can manage permissions.');
  if (!VALID_PERMISSIONS.has(permission)) throw new Error(`Unknown permission: ${permission}`);
  const user = get('SELECT id, role FROM users WHERE id = ?', userId);
  if (!user || user.role === 'student' || user.role === 'superadmin') {
    throw new Error('Permissions can only be managed for Principals and Teachers.');
  }
  return user;
}

function grantPermission(adminId, userId, permission) {
  const user = assertGrantRequest(adminId, userId, permission);
  if (user.role === 'principal') {
    return run('DELETE FROM permission_denials WHERE user_id = ? AND permission = ?', userId, permission).changes > 0;
  }
  return run(
    'INSERT OR IGNORE INTO permission_grants (user_id, permission, granted_by) VALUES (?, ?, ?)',
    userId, permission, adminId
  ).changes > 0;
}

function revokePermission(adminId, userId, permission) {
  const user = assertGrantRequest(adminId, userId, permission);
  if (user.role === 'principal') {
    return run(
      'INSERT OR IGNORE INTO permission_denials (user_id, permission, revoked_by) VALUES (?, ?, ?)',
      userId, permission, adminId
    ).changes > 0;
  }
  return run('DELETE FROM permission_grants WHERE user_id = ? AND permission = ?', userId, permission).changes > 0;
}

module.exports = { PERMISSIONS, PERMISSION_KEYS, permissionsFor, can, grantPermission, revokePermission };
