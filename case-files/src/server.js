'use strict';

const path = require('node:path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const nunjucks = require('nunjucks');
const { makeCipher, randomToken, safeEqual } = require('./crypto');
const { audit } = require('./audit');
const policy = require('./policy');

function createApp({ config, pool }) {
  const app = express();
  const cipher = makeCipher(config.dataKeys, config.currentKeyId);
  const deps = { config, pool, cipher, audit: (e) => audit(pool, e) };

  if (config.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const env = nunjucks.configure(path.join(__dirname, 'views'), { autoescape: true, express: app, noCache: false });
  env.addGlobal('CATEGORY_LABELS', policy.CATEGORY_LABELS);
  env.addFilter('dt', (d) => {
    if (!d) return '';
    return new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Addis_Ababa', dateStyle: 'medium', timeStyle: 'short' });
  });
  app.set('view engine', 'njk');

  // Strict headers everywhere. Only the GHL launch page may be shown inside GHL's frame.
  const frameAncestors = ["'none'"];
  app.use((req, res, next) => {
    const isLaunch = req.path === '/ghl/launch';
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          formAction: ["'self'"],
          frameAncestors: isLaunch && config.ghl.frameAncestors.length ? config.ghl.frameAncestors : frameAncestors,
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
        },
      },
      frameguard: isLaunch ? false : { action: 'deny' },
      referrerPolicy: { policy: 'no-referrer' },
      hsts: { maxAge: 31536000, includeSubDomains: true },
      crossOriginEmbedderPolicy: false,
    })(req, res, next);
  });
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

  // Machine-to-machine routes from GHL: JSON body, no session, secret header.
  app.use('/api/ghl', express.json({ limit: '32kb' }), require('./routes/ghl-api')(deps));
  app.get('/healthz', (req, res) => res.type('text').send('ok'));

  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(
    session({
      store: new PgSession({ pool, tableName: 'sessions' }),
      name: 'tb.sid',
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: 'lax',
        maxAge: config.idleMinutes * 60 * 1000,
      },
    })
  );

  // CSRF: one token per session, required on every form post.
  app.use((req, res, next) => {
    if (!req.session.csrf) req.session.csrf = randomToken(24);
    res.locals.csrf = req.session.csrf;
    req.checkCsrf = () => safeEqual(req.body?._csrf || '', req.session.csrf);
    if (req.method === 'POST' && req.is('application/x-www-form-urlencoded') && !req.checkCsrf()) {
      return res.status(403).render('error.njk', { title: 'Form expired', message: 'This form has expired. Go back, reload the page and try again.' });
    }
    next();
  });

  // Load the signed-in user, enforcing the absolute session limit and account status.
  app.use(async (req, res, next) => {
    try {
      const s = req.session;
      if (s.userId) {
        const tooOld = Date.now() - (s.loginAt || 0) > config.absoluteHours * 3600 * 1000;
        const { rows } = await pool.query('SELECT id, email, name, role, active FROM users WHERE id = $1', [s.userId]);
        const user = rows[0];
        if (!user || !user.active || tooOld) {
          await new Promise((r) => s.regenerate(r));
        } else {
          req.user = user;
          res.locals.user = user;
          res.locals.can = {
            manageUsers: policy.canManageUsers(user),
            viewAudit: policy.canViewAudit(user),
          };
        }
      }
      next();
    } catch (e) {
      next(e);
    }
  });

  app.use(require('./routes/auth')(deps));
  app.use(require('./routes/cases')(deps));
  app.use(require('./routes/admin')(deps));

  app.get('/', (req, res) => res.redirect(req.user ? '/cases' : '/login'));

  app.use((req, res) => res.status(404).render('error.njk', { title: 'Not found', message: 'This page does not exist, or you do not have access to it.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).render('error.njk', { title: 'File too large', message: `Files can be up to ${config.maxUploadMb} MB.` });
    }
    res.status(500).render('error.njk', { title: 'Something went wrong', message: 'The error has been logged. Try again, and tell the system administrator if it keeps happening.' });
  });

  return app;
}

module.exports = { createApp };
