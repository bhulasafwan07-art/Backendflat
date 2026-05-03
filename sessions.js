'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, validate, requirePlan } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();
router.use(authenticate);

// ── Schemas ──────────────────────────────────────────────────────────
const createSessionSchema = z.object({
  type:          z.enum(['behavioral', 'technical', 'system_design', 'case', 'mixed']),
  company:       z.string().max(100).optional(),
  role:          z.string().max(100).optional(),
  timePerQuestion: z.number().int().min(60).max(600).default(120),
  questionCount: z.number().int().min(1).max(20).default(6),
});

const updateSessionSchema = z.object({
  status:        z.enum(['active', 'paused', 'completed', 'abandoned']).optional(),
  overallScore:  z.number().min(0).max(100).optional(),
  answers:       z.array(z.object({
    questionId:    z.string(),
    questionText:  z.string(),
    answerText:    z.string().optional(),
    score:         z.number().min(0).max(100).optional(),
    starS:         z.boolean().optional(),
    starT:         z.boolean().optional(),
    starA:         z.boolean().optional(),
    starR:         z.boolean().optional(),
    aiFeedback:    z.string().optional(),
    durationSecs:  z.number().optional(),
  })).optional(),
  durationSecs:  z.number().int().min(0).optional(),
  notes:         z.string().max(5000).optional(),
});

const listQuerySchema = z.object({
  page:    z.coerce.number().int().min(1).default(1),
  limit:   z.coerce.number().int().min(1).max(50).default(10),
  type:    z.enum(['behavioral', 'technical', 'system_design', 'case', 'mixed']).optional(),
  company: z.string().optional(),
  status:  z.enum(['active', 'completed', 'abandoned']).optional(),
}).passthrough();

// ── GET /sessions — list user sessions ───────────────────────────
router.get('/', validate(listQuerySchema, 'query'), async (req, res, next) => {
  try {
    const { page, limit, type, company, status } = req.query;
    const userId = req.user.userId;

    let rows = await db.findMany('sessions', s => {
      if (s.userId !== userId) return false;
      if (type    && s.type    !== type)    return false;
      if (company && s.company !== company) return false;
      if (status  && s.status  !== status)  return false;
      return true;
    });

    // Sort newest first
    rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const result = db.paginate(rows, page, limit);
    res.json(result);
  } catch (err) { next(err); }
});

// ── POST /sessions — start a new session ─────────────────────────
router.post('/', validate(createSessionSchema), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const user   = await db.findById('users', userId);
    if (!user) throw ApiError.unauthorized();

    // Free plan session limit
    if (user.plan === 'free' && user.sessionsUsed >= user.sessionsLimit) {
      throw ApiError.forbidden(
        `Free plan includes ${user.sessionsLimit} sessions. Upgrade to Pro for unlimited access.`
      );
    }

    const session = await db.insert('sessions', {
      userId,
      ...req.body,
      status:       'active',
      overallScore: null,
      answers:      [],
      durationSecs: 0,
      notes:        '',
      startedAt:    new Date().toISOString(),
      completedAt:  null,
    });

    // Increment counter
    await db.update('users', userId, { sessionsUsed: (user.sessionsUsed || 0) + 1 });

    res.status(201).json({ session });
  } catch (err) { next(err); }
});

// ── GET /sessions/:id ─────────────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const session = await db.findById('sessions', req.params.id);
    if (!session || session.userId !== req.user.userId) throw ApiError.notFound('Session not found.');
    res.json({ session });
  } catch (err) { next(err); }
});

// ── PATCH /sessions/:id — update / complete session ───────────────
router.patch('/:id', validate(updateSessionSchema), async (req, res, next) => {
  try {
    const session = await db.findById('sessions', req.params.id);
    if (!session || session.userId !== req.user.userId) throw ApiError.notFound('Session not found.');
    if (session.status === 'completed') throw ApiError.badRequest('Cannot update a completed session.');

    const updates = { ...req.body };
    if (updates.status === 'completed') {
      updates.completedAt = new Date().toISOString();
      // Auto-calculate overall score from answers if not provided
      if (!updates.overallScore && updates.answers?.length) {
        const scores = updates.answers.filter(a => a.score != null).map(a => a.score);
        if (scores.length) updates.overallScore = Math.round(scores.reduce((a,b) => a+b,0) / scores.length);
      }
    }

    const updated = await db.update('sessions', session.id, updates);
    res.json({ session: updated });
  } catch (err) { next(err); }
});

// ── DELETE /sessions/:id ──────────────────────────────────────────
router.delete('/:id', async (req, res, next) => {
  try {
    const session = await db.findById('sessions', req.params.id);
    if (!session || session.userId !== req.user.userId) throw ApiError.notFound('Session not found.');
    await db.remove('sessions', session.id);
    res.json({ message: 'Session deleted.' });
  } catch (err) { next(err); }
});

// ── GET /sessions/:id/report — shareable report data ─────────────
router.get('/:id/report', async (req, res, next) => {
  try {
    const session = await db.findById('sessions', req.params.id);
    if (!session || session.userId !== req.user.userId) throw ApiError.notFound('Session not found.');
    if (session.status !== 'completed') throw ApiError.badRequest('Report only available for completed sessions.');

    const skillBreakdown = computeSkillBreakdown(session.answers || []);
    res.json({ session, skillBreakdown });
  } catch (err) { next(err); }
});

// ── Helpers ────────────────────────────────────────────────────────
function computeSkillBreakdown(answers) {
  if (!answers.length) return null;
  const withScore = answers.filter(a => a.score != null);
  if (!withScore.length) return null;

  return {
    overall:        avg(withScore.map(a => a.score)),
    starComplete:   withScore.filter(a => a.starS && a.starT && a.starA && a.starR).length,
    quantified:     withScore.filter(a => a.starR).length,
    avgDuration:    avg(answers.filter(a => a.durationSecs).map(a => a.durationSecs)),
    questionCount:  answers.length,
  };
}

function avg(arr) {
  if (!arr.length) return 0;
  return Math.round(arr.reduce((a,b) => a+b,0) / arr.length);
}

module.exports = router;
