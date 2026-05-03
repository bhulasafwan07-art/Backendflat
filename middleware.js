'use strict';

const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const config = require('./config');
const { ApiError } = require('./errorHandler');

// ── Attach a unique ID to every request ───────────────────────────
function requestId(req, res, next) {
  req.id = req.headers['x-request-id'] || uuidv4();
  res.setHeader('X-Request-ID', req.id);
  next();
}

// ── Verify JWT and attach user to req.user ─────────────────────────
function authenticate(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(ApiError.unauthorized('Missing or malformed Authorization header'));
  }

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, config.auth.jwtSecret);
    req.user = payload; // { userId, email, plan, role }
    next();
  } catch (err) {
    next(err); // handled by errorHandler (JWT errors)
  }
}

// ── Optional auth — attaches user if token present, else continues ─
function optionalAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return next();
  const token = header.slice(7);
  try {
    req.user = jwt.verify(token, config.auth.jwtSecret);
  } catch {
    // ignore invalid token — treat as unauthenticated
  }
  next();
}

// ── Require a specific role ────────────────────────────────────────
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(ApiError.forbidden(`Requires role: ${roles.join(' or ')}`));
    }
    next();
  };
}

// ── Require a minimum plan ─────────────────────────────────────────
const PLAN_ORDER = { free: 0, pro: 1, teams: 2, enterprise: 3 };

function requirePlan(minPlan) {
  return (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    const userLevel  = PLAN_ORDER[req.user.plan] ?? 0;
    const minLevel   = PLAN_ORDER[minPlan] ?? 0;
    if (userLevel < minLevel) {
      return next(ApiError.forbidden(`This feature requires the ${minPlan} plan or higher.`));
    }
    next();
  };
}

// ── Zod schema validator ───────────────────────────────────────────
function validate(schema, target = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[target]);
    if (!result.success) {
      return next(result.error); // ZodError — caught in errorHandler
    }
    req[target] = result.data; // Replace with parsed + coerced data
    next();
  };
}

module.exports = { requestId, authenticate, optionalAuth, requireRole, requirePlan, validate };
