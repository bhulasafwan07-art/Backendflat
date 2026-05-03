'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, optionalAuth, validate, requireRole } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();

// ── Schemas ───────────────────────────────────────────────────────
const listSchema = z.object({
  page:       z.coerce.number().int().min(1).default(1),
  limit:      z.coerce.number().int().min(1).max(100).default(20),
  type:       z.enum(['behavioral','technical','system_design','case','situational','culture']).optional(),
  company:    z.string().optional(),
  difficulty: z.enum(['easy','medium','hard']).optional(),
  search:     z.string().max(200).optional(),
  bookmarked: z.coerce.boolean().optional(),
}).passthrough();

const createSchema = z.object({
  text:       z.string().min(10).max(500),
  type:       z.enum(['behavioral','technical','system_design','case','situational','culture']),
  difficulty: z.enum(['easy','medium','hard']).default('medium'),
  companies:  z.array(z.string().max(100)).default([]),
  tags:       z.array(z.string().max(50)).default([]),
  modelAnswer: z.string().max(5000).optional(),
  hint:        z.string().max(500).optional(),
  isPublic:    z.boolean().default(true),
});

const bookmarkSchema = z.object({ questionId: z.string() });

// ── GET /questions ────────────────────────────────────────────────
router.get('/', optionalAuth, validate(listSchema, 'query'), async (req, res, next) => {
  try {
    const { page, limit, type, company, difficulty, search, bookmarked } = req.query;

    let questions = await db.findMany('questions', q => {
      if (!q.isPublic && q.createdBy !== req.user?.userId) return false;
      if (type       && q.type       !== type)       return false;
      if (difficulty && q.difficulty !== difficulty) return false;
      if (company    && !q.companies.includes(company)) return false;
      if (search) {
        const s = search.toLowerCase();
        if (!q.text.toLowerCase().includes(s) && !(q.tags||[]).some(t=>t.toLowerCase().includes(s))) return false;
      }
      return true;
    });

    // Bookmarked filter (requires auth)
    if (bookmarked && req.user) {
      const user = await db.findById('users', req.user.userId);
      const bookmarks = user?.bookmarks || [];
      questions = questions.filter(q => bookmarks.includes(q.id));
    }

    // Sort by difficulty, then newest
    const order = { easy:0, medium:1, hard:2 };
    questions.sort((a,b) => (order[a.difficulty]||0) - (order[b.difficulty]||0) || new Date(b.createdAt) - new Date(a.createdAt));

    res.json(db.paginate(questions, page, limit));
  } catch (err) { next(err); }
});

// ── GET /questions/random ─────────────────────────────────────────
router.get('/random', optionalAuth, async (req, res, next) => {
  try {
    const { type, company, difficulty, count = 1 } = req.query;
    let pool = await db.findMany('questions', q => {
      if (!q.isPublic) return false;
      if (type && q.type !== type) return false;
      if (company && !q.companies?.includes(company)) return false;
      if (difficulty && q.difficulty !== difficulty) return false;
      return true;
    });

    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    res.json({ questions: pool.slice(0, Math.min(parseInt(count), 20)) });
  } catch (err) { next(err); }
});

// ── GET /questions/:id ────────────────────────────────────────────
router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    const q = await db.findById('questions', req.params.id);
    if (!q || (!q.isPublic && q.createdBy !== req.user?.userId)) {
      throw ApiError.notFound('Question not found.');
    }
    res.json({ question: q });
  } catch (err) { next(err); }
});

// ── POST /questions — create (admin or any user for private) ──────
router.post('/', authenticate, validate(createSchema), async (req, res, next) => {
  try {
    const question = await db.insert('questions', {
      ...req.body,
      createdBy:   req.user.userId,
      timesAsked:  0,
      avgScore:    null,
    });
    res.status(201).json({ question });
  } catch (err) { next(err); }
});

// ── PATCH /questions/:id ──────────────────────────────────────────
router.patch('/:id', authenticate, async (req, res, next) => {
  try {
    const q = await db.findById('questions', req.params.id);
    if (!q) throw ApiError.notFound('Question not found.');
    if (q.createdBy !== req.user.userId && req.user.role !== 'admin') {
      throw ApiError.forbidden('You can only edit your own questions.');
    }
    const updated = await db.update('questions', q.id, req.body);
    res.json({ question: updated });
  } catch (err) { next(err); }
});

// ── DELETE /questions/:id ─────────────────────────────────────────
router.delete('/:id', authenticate, async (req, res, next) => {
  try {
    const q = await db.findById('questions', req.params.id);
    if (!q) throw ApiError.notFound('Question not found.');
    if (q.createdBy !== req.user.userId && req.user.role !== 'admin') {
      throw ApiError.forbidden();
    }
    await db.remove('questions', q.id);
    res.json({ message: 'Question deleted.' });
  } catch (err) { next(err); }
});

// ── POST /questions/:id/bookmark ──────────────────────────────────
router.post('/:id/bookmark', authenticate, async (req, res, next) => {
  try {
    const q = await db.findById('questions', req.params.id);
    if (!q) throw ApiError.notFound('Question not found.');

    const user = await db.findById('users', req.user.userId);
    const bookmarks = user.bookmarks || [];
    const alreadyBookmarked = bookmarks.includes(q.id);

    const updated = alreadyBookmarked
      ? bookmarks.filter(id => id !== q.id)
      : [...bookmarks, q.id];

    await db.update('users', user.id, { bookmarks: updated });
    res.json({ bookmarked: !alreadyBookmarked, totalBookmarks: updated.length });
  } catch (err) { next(err); }
});

// ── GET /questions/meta/companies — distinct company list ─────────
router.get('/meta/companies', async (req, res, next) => {
  try {
    const questions = await db.findMany('questions', q => q.isPublic);
    const companies = new Set(questions.flatMap(q => q.companies || []));
    res.json({ companies: [...companies].sort() });
  } catch (err) { next(err); }
});

module.exports = router;
