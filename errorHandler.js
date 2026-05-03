'use strict';

const config = require('./config');

// ── Custom API error class ─────────────────────────────────────────
class ApiError extends Error {
  constructor(statusCode, message, details = null) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.details = details;
  }

  static badRequest(msg, details)   { return new ApiError(400, msg, details); }
  static unauthorized(msg)          { return new ApiError(401, msg || 'Authentication required'); }
  static forbidden(msg)             { return new ApiError(403, msg || 'Forbidden'); }
  static notFound(msg)              { return new ApiError(404, msg || 'Resource not found'); }
  static conflict(msg, details)     { return new ApiError(409, msg, details); }
  static unprocessable(msg, details){ return new ApiError(422, msg, details); }
  static tooMany(msg)               { return new ApiError(429, msg || 'Rate limit exceeded'); }
  static internal(msg)              { return new ApiError(500, msg || 'Internal server error'); }
}

// ── 404 handler ────────────────────────────────────────────────────
function notFound(req, res, next) {
  next(ApiError.notFound(`Cannot ${req.method} ${req.originalUrl}`));
}

// ── Central error handler ──────────────────────────────────────────
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  // Zod validation errors
  if (err.name === 'ZodError') {
    return res.status(422).json({
      error: 'Validation failed',
      details: err.errors.map(e => ({ field: e.path.join('.'), message: e.message })),
      requestId: req.id,
    });
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ error: 'Invalid token', requestId: req.id });
  }
  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({ error: 'Token expired', requestId: req.id });
  }

  // Known API errors
  if (err instanceof ApiError) {
    const body = {
      error: err.message,
      requestId: req.id,
    };
    if (err.details) body.details = err.details;
    return res.status(err.statusCode).json(body);
  }

  // Unknown errors — log and return 500
  console.error(`[ERROR] ${req.id}`, {
    message: err.message,
    stack: config.isDev ? err.stack : undefined,
    url: req.originalUrl,
    method: req.method,
  });

  return res.status(500).json({
    error: config.isProd ? 'Internal server error' : err.message,
    requestId: req.id,
    ...(config.isDev && { stack: err.stack }),
  });
}

module.exports = { ApiError, notFound, errorHandler };
