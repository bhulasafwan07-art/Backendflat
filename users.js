'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, validate } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();
router.use(authenticate);

// ── Schemas ───────────────────────────────────────────────────────
const updateProfileSchema = z.object({
  name:            z.string().min(1).max(100).optional(),
  avatarUrl:       z.string().url().optional().nullable(),
  targetRole:      z.string().max(100).optional().nullable(),
  targetCompany:   z.string().max(100).optional().nullable(),
  experienceLevel: z.enum(['entry','mid','senior','staff','manager']).optional().nullable(),
  industry:        z.string().max(100).optional().nullable(),
  linkedinUrl:     z.string().url().optional().nullable(),
  timezone:        z.string().max(60).optional(),
}).strict();

const updatePrefsSchema = z.object({
  emailNotifications: z.object({
    sessionReport:   z.boolean().optional(),
    weeklyDigest:    z.boolean().optional(),
    streakReminder:  z.boolean().optional(),
    productUpdates:  z.boolean().optional(),
  }).optional(),
  aiVoice:           z.enum(['default','concise','detailed']).optional(),
  sessionDifficulty: z.enum(['easy','medium','hard']).optional(),
  defaultQCount:     z.number().int().min(3).max(20).optional(),
  showLeaderboard:   z.boolean().optional(),
  publicProfile:     z.boolean().optional(),
}).strict();

// ── GET /users/me ─────────────────────────────────────────────────
router.get('/me', async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound('User not found.');
    res.json({ user: sanitize(user) });
  } catch (err) { next(err); }
});

// ── PATCH /users/me ───────────────────────────────────────────────
router.patch('/me', validate(updateProfileSchema), async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound('User not found.');
    const updated = await db.update('users', user.id, req.body);
    res.json({ user: sanitize(updated) });
  } catch (err) { next(err); }
});

// ── GET /users/me/preferences ─────────────────────────────────────
router.get('/me/preferences', async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound();
    res.json({ preferences: user.preferences || defaultPrefs() });
  } catch (err) { next(err); }
});

// ── PATCH /users/me/preferences ───────────────────────────────────
router.patch('/me/preferences', validate(updatePrefsSchema), async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound();
    const merged = { ...(user.preferences || defaultPrefs()), ...req.body };
    const updated = await db.update('users', user.id, { preferences: merged });
    res.json({ preferences: updated.preferences });
  } catch (err) { next(err); }
});

// ── GET /users/me/stats ───────────────────────────────────────────
router.get('/me/stats', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const sessions = await db.findMany('sessions', s => s.userId === userId && s.status === 'completed');

    const scores = sessions.filter(s => s.overallScore != null).map(s => s.overallScore);
    const avg = scores.length ? Math.round(scores.reduce((a,b)=>a+b,0)/scores.length) : null;
    const best = scores.length ? Math.max(...scores) : null;

    // Streak: consecutive days with at least one session
    const streak = computeStreak(sessions);

    // Score trend (last 10)
    const recent = sessions
      .filter(s => s.overallScore != null)
      .sort((a,b) => new Date(b.completedAt) - new Date(a.completedAt))
      .slice(0, 10)
      .map(s => ({ date: s.completedAt.slice(0,10), score: s.overallScore }))
      .reverse();

    res.json({
      totalSessions:     sessions.length,
      averageScore:      avg,
      bestScore:         best,
      streakDays:        streak,
      sessionsThisWeek:  sessionsThisWeek(sessions),
      scoreImprovement:  scores.length >= 2 ? scores[scores.length-1] - scores[0] : null,
      scoreTrend:        recent,
    });
  } catch (err) { next(err); }
});

// ── GET /users/me/export — GDPR data export ───────────────────────
router.get('/me/export', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const user     = await db.findById('users', userId);
    const sessions = await db.findMany('sessions', s => s.userId === userId);
    const resumes  = await db.findMany('resumes',  r => r.userId === userId);

    const exportData = {
      exportedAt: new Date().toISOString(),
      user:       sanitize(user),
      sessions:   sessions.map(s => ({ ...s })),
      resumes:    resumes.map(r => ({ ...r, content: undefined })), // exclude file content
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="getjobs-data-export.json"');
    res.json(exportData);
  } catch (err) { next(err); }
});

// ── DELETE /users/me — account deletion ───────────────────────────
router.delete('/me', async (req, res, next) => {
  try {
    const userId = req.user.userId;

    // Cascade deletes
    const sessions = await db.findMany('sessions', s => s.userId === userId);
    const resumes  = await db.findMany('resumes',  r => r.userId === userId);
    const tokens   = await db.findMany('refresh_tokens', t => t.userId === userId);

    await Promise.all([
      ...sessions.map(s => db.remove('sessions', s.id)),
      ...resumes.map(r  => db.remove('resumes',  r.id)),
      ...tokens.map(t   => db.remove('refresh_tokens', t.id)),
      db.remove('users', userId),
    ]);

    res.json({ message: 'Account deleted. All data has been removed.' });
  } catch (err) { next(err); }
});

// ── GET /users/me/sessions/summary ────────────────────────────────
router.get('/me/sessions/summary', async (req, res, next) => {
  try {
    const sessions = await db.findMany('sessions', s =>
      s.userId === req.user.userId && s.status === 'completed'
    );
    const byType = {};
    for (const s of sessions) {
      byType[s.type] = (byType[s.type] || 0) + 1;
    }
    res.json({ total: sessions.length, byType });
  } catch (err) { next(err); }
});

// ── Helpers ────────────────────────────────────────────────────────
function sanitize(user) {
  if (!user) return null;
  const { passwordHash, verifyCode, verifyCodeExpiry, resetCode, resetCodeExpiry, ...safe } = user;
  return safe;
}

function defaultPrefs() {
  return {
    emailNotifications: { sessionReport:true, weeklyDigest:true, streakReminder:true, productUpdates:false },
    aiVoice: 'standard',
    sessionDifficulty: 'medium',
    defaultQCount: 6,
    showLeaderboard: true,
    publicProfile: false,
  };
}

function computeStreak(sessions) {
  if (!sessions.length) return 0;
  const days = new Set(sessions.map(s => (s.completedAt||s.createdAt).slice(0,10)));
  let streak = 0;
  const today = new Date();
  for (let i = 0; i <= 365; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    if (days.has(d.toISOString().slice(0,10))) streak++;
    else if (i > 0) break;
  }
  return streak;
}

function sessionsThisWeek(sessions) {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  return sessions.filter(s => (s.completedAt||s.createdAt) >= weekAgo).length;
}

module.exports = router;
