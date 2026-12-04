'use strict';
/**
 * AFASSS — Abba Father Arts and Science Secondary School
 * Official website + result management portal.
 * Run with: npm start   (Node >= 22.5, uses the built-in node:sqlite driver)
 */
const path = require('node:path');
const express = require('express');

const { seeded } = require('./src/db');
const { loadSession } = require('./src/lib/auth');
const helpers = require('./src/lib/helpers');
const portal = require('./src/lib/portal');
const { attachFlash } = require('./src/lib/flash');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

/* ------------------------------ view engine ------------------------------ */
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', true);

/**
 * Wrap every render with the shared locals (school info, session/term, helpers).
 * `layout` may be overridden per-response via res.locals.layout.
 */
const originalRender = app.response.render;
app.response.render = function render(view, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  const locals = Object.assign(
    helpers.buildLocals(this.locals),
    { layout: 'layouts/base' },
    this.locals,
    options || {}
  );
  if (!locals.pageTitle) locals.pageTitle = '';
  locals.currentPath = this.req ? this.req.path : '/';
  locals.flash = locals.flash || (this.req && this.req.flash) || null;
  if (!locals.pendingReviewCount) {
    const ct = portal.getCurrentTerm();
    locals.pendingReviewCount = ct ? portal.termResultCounts(ct.id).awaitingReview : 0;
  }
  const layout = locals.layout;
  return originalRender.call(this, view, locals, (err, html) => {
    if (err) {
      if (callback) return callback(err);
      return this.req.next ? this.req.next(err) : (console.error(err), this.status(500).send('Render error'));
    }
    if (!layout) {
      if (callback) return callback(null, html);
      return this.send(html);
    }
    return originalRender.call(this, layout, Object.assign({}, locals, { body: html }), callback);
  });
};

/* ------------------------------- middleware ------------------------------ */
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(attachFlash);
app.use(loadSession);
app.use('/css', express.static(path.join(__dirname, 'public', 'css'), { maxAge: '1h' }));
app.use('/img', express.static(path.join(__dirname, 'public', 'img'), { maxAge: '1d' }));
app.use('/js', express.static(path.join(__dirname, 'public', 'js'), { maxAge: '1h' }));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

/* --------------------------------- routes -------------------------------- */
app.use('/', require('./src/routes/public'));
app.use('/', require('./src/routes/auth'));
app.use('/', require('./src/routes/student'));
app.use('/', require('./src/routes/teacher'));
app.use('/', require('./src/routes/principal'));
app.use('/', require('./src/routes/admin'));
app.use('/', require('./src/routes/pdf'));

app.get('/healthz', (_req, res) => res.json({ ok: true, uptime: process.uptime() }));

/* --------------------------------- 404 / 500 ----------------------------- */
app.use((req, res) => {
  res.status(404).render('error', {
    layout: req.user ? 'layouts/app' : 'layouts/base',
    pageTitle: 'Page not found',
    title: 'Page not found',
    message: 'The page you are looking for does not exist or has been moved.',
  });
});

app.use((err, req, res, _next) => {
  console.error('[AFASSS]', err);
  res.status(err.status || 500).render('error', {
    layout: 'layouts/base',
    pageTitle: 'Error',
    title: 'Something went wrong',
    message: process.env.NODE_ENV === 'production'
      ? 'An unexpected error occurred. Please try again.'
      : err.message,
  });
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`AFASSS portal listening on http://${HOST}:${PORT}`);
    if (seeded) console.log('Initial deployment state created (2026/2027 First Term).');
  });
}

module.exports = app;
