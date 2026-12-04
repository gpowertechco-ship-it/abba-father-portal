'use strict';
/**
 * AFASSS — Abba Father Arts and Science Secondary School
 * Official website + result management portal.
 * Run with: npm start   (SQLite locally; Supabase Postgres when configured)
 */
const path = require('node:path');
require('express-async-errors');
const express = require('express');

const database = require('./src/db');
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
app.locals.showDemoCredentials = process.env.NODE_ENV !== 'production';

/**
 * Wrap every render with the shared locals (school info, session/term, helpers).
 * `layout` may be overridden per-response via res.locals.layout.
 */
const originalRender = app.response.render;
app.response.render = function render(view, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  const response = this;
  const reportError = (error) => {
    if (callback) return callback(error);
    if (response.req && response.req.next) return response.req.next(error);
    console.error(error);
    return response.status(500).send('Render error');
  };
  (async () => {
    const sharedLocals = await helpers.buildLocals(response.locals);
    const locals = Object.assign(
      sharedLocals,
      { layout: 'layouts/base' },
      response.locals,
      options || {}
    );
    if (!locals.pageTitle) locals.pageTitle = '';
    locals.currentPath = response.req ? response.req.path : '/';
    locals.flash = locals.flash || (response.req && response.req.flash) || null;
    if (!locals.pendingReviewCount) {
      const currentTerm = await portal.getCurrentTerm();
      const counts = currentTerm ? await portal.termResultCounts(currentTerm.id) : null;
      locals.pendingReviewCount = counts ? counts.awaitingReview : 0;
    }
    const layout = locals.layout;
    originalRender.call(response, view, locals, (error, html) => {
      if (error) return reportError(error);
      if (!layout) {
        if (callback) return callback(null, html);
        return response.send(html);
      }
      return originalRender.call(response, layout, Object.assign({}, locals, { body: html }), callback);
    });
  })().catch(reportError);
  return this;
};

/* ------------------------------- middleware ------------------------------ */
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(attachFlash);
app.use((_req, res, next) => database.ready.then(() => next(), (error) => {
  console.error('Database readiness error:', error.message);
  res.status(503).type('text/plain').send('The portal database is unavailable.');
}));
app.use(loadSession);
app.use('/css', express.static(path.join(__dirname, 'public', 'css'), { maxAge: '1h' }));
app.use('/img', express.static(path.join(__dirname, 'public', 'img'), { maxAge: '1d' }));
app.use('/js', express.static(path.join(__dirname, 'public', 'js'), { maxAge: '1h' }));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.use((req, res, next) => {
  if (req.user && req.user.must_change_password
    && !['/change-password', '/logout', '/healthz'].includes(req.path)) {
    return res.redirect('/change-password?required=1');
  }
  next();
});

/* --------------------------------- routes -------------------------------- */
app.use('/', require('./src/routes/public'));
app.use('/', require('./src/routes/auth'));
app.use('/', require('./src/routes/student'));
app.use('/', require('./src/routes/teacher'));
app.use('/', require('./src/routes/principal'));
app.use('/', require('./src/routes/admin'));
app.use('/', require('./src/routes/pdf'));

app.get('/healthz', async (_req, res) => {
  await database.get('SELECT 1 AS database');
  res.json({ ok: true, database: 'connected', uptime: process.uptime() });
});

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
  if (res.headersSent) return;
  const message = process.env.NODE_ENV === 'production'
    ? 'An unexpected error occurred. Please try again.'
    : err.message;
  res.status(err.status || 500).type('text/plain').send(`Something went wrong: ${message}`);
});

if (require.main === module) {
  database.ready.then((seeded) => {
    app.listen(PORT, HOST, () => {
      console.log(`AFASSS portal listening on http://${HOST}:${PORT}`);
      if (seeded) console.log('Initial portal state created.');
    });
  }).catch((error) => {
    console.error('Portal startup failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = app;
