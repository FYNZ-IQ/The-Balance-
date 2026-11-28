'use strict';

function requireUser(req, res, next) {
  if (!req.user) return res.redirect('/login');
  next();
}

module.exports = { requireUser };
