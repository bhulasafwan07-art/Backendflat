'use strict';

/**
 * In-memory data store for development/testing.
 * In production, swap this module's methods for pg (node-postgres) / knex queries.
 * All methods return Promises to be interface-compatible with a real DB driver.
 *
 * Schema shape mirrors the PostgreSQL migrations in src/db/migrate.js
 */

const { v4: uuidv4 } = require('uuid');

// ── Tables ──────────────────────────────────────────────────────────
const tables = {
  users:           new Map(),
  refresh_tokens:  new Map(),
  sessions:        new Map(),
  questions:       new Map(),
  resumes:         new Map(),
  companies:       new Map(),
  subscriptions:   new Map(),
  teams:           new Map(),
  team_members:    new Map(),
  analytics:       new Map(),
};

// ── Generic helpers ─────────────────────────────────────────────────
function insert(table, data) {
  const row = { id: uuidv4(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...data };
  tables[table].set(row.id, row);
  return Promise.resolve(row);
}

function findById(table, id) {
  return Promise.resolve(tables[table].get(id) ?? null);
}

function findOne(table, predicate) {
  for (const row of tables[table].values()) {
    if (predicate(row)) return Promise.resolve(row);
  }
  return Promise.resolve(null);
}

function findMany(table, predicate = () => true) {
  const results = [];
  for (const row of tables[table].values()) {
    if (predicate(row)) results.push(row);
  }
  return Promise.resolve(results);
}

function update(table, id, data) {
  const row = tables[table].get(id);
  if (!row) return Promise.resolve(null);
  const updated = { ...row, ...data, updatedAt: new Date().toISOString() };
  tables[table].set(id, updated);
  return Promise.resolve(updated);
}

function remove(table, id) {
  const existed = tables[table].has(id);
  tables[table].delete(id);
  return Promise.resolve(existed);
}

function count(table, predicate = () => true) {
  let n = 0;
  for (const row of tables[table].values()) if (predicate(row)) n++;
  return Promise.resolve(n);
}

// ── Pagination helper ───────────────────────────────────────────────
function paginate(rows, page = 1, limit = 20) {
  const total = rows.length;
  const start = (page - 1) * limit;
  const data  = rows.slice(start, start + limit);
  return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
}

module.exports = {
  insert, findById, findOne, findMany, update, remove, count, paginate,
  // Expose raw tables for seeding / testing
  _tables: tables,
};
