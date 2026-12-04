'use strict';
/** Cookie-backed one-shot flash messages (no server memory needed). */
const { parseCookies } = require('./auth');

function attachFlash(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.afasss_flash) {
    try {
      req.flash = JSON.parse(Buffer.from(String(cookies.afasss_flash), 'base64url').toString('utf8'));
    } catch (_) {
      try { req.flash = JSON.parse(decodeURIComponent(cookies.afasss_flash)); } catch (__) { req.flash = null; }
    }
    res.clearCookie('afasss_flash', { path: '/' });
  }
  res.locals.setFlash = (type, message, title) => {
    const payload = Buffer.from(JSON.stringify({ type, message, title }), 'utf8').toString('base64url');
    res.cookie('afasss_flash', payload, { path: '/', maxAge: 60_000, httpOnly: false, sameSite: 'lax' });
  };
  res.flash = (type, message, title) => res.locals.setFlash(type, message, title);
  next();
}

module.exports = { attachFlash };
