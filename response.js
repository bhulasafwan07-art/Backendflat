'use strict';

/**
 * Standardised response helpers.
 * Using these keeps the response shape consistent across all endpoints
 * and makes it trivial to add envelope metadata later (e.g. server timing).
 */

/**
 * 200 OK with data
 * @param {import('express').Response} res
 * @param {*} data
 * @param {object} [meta] - optional extra fields merged into response
 */
function ok(res, data, meta = {}) {
  return res.json({ ...data, ...meta });
}

/**
 * 201 Created
 */
function created(res, data) {
  return res.status(201).json(data);
}

/**
 * 200 with a simple message string
 */
function message(res, msg, extra = {}) {
  return res.json({ message: msg, ...extra });
}

/**
 * 204 No Content
 */
function noContent(res) {
  return res.status(204).send();
}

/**
 * Paginated list response
 * @param {import('express').Response} res
 * @param {object} paginatedResult - result from db.paginate()
 */
function paginated(res, paginatedResult) {
  return res.json(paginatedResult);
}

/**
 * Wrap an async route handler so errors propagate to next()
 * without try/catch boilerplate in every route.
 *
 * Usage:
 *   router.get('/foo', wrap(async (req, res) => {
 *     const data = await someAsyncThing();
 *     ok(res, { data });
 *   }));
 */
function wrap(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { ok, created, message, noContent, paginated, wrap };
