'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, validate, requireRole } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();
router.use(authenticate);

const rangeSchema = z.object({
  range:   z.enum(['7d','30d','90d','1y','all']).default('30d'),
  type:    z.enum(['behavioral','technical','system_design','case','mixed']).optional(),
  company: z.string().optional(),
}).passthrough();

// ── GET /analytics/overview ───────────────────────────────────────
router.get('/overview', validate(rangeSchema, 'query'), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const cutoff = rangeToCutoff(req.query.range);

    const sessions = await db.findMany('sessions', s =>
      s.userId === userId &&
      s.status === 'completed' &&
      (!cutoff || s.completedAt >= cutoff) &&
      (!req.query.type    || s.type    === req.query.type) &&
      (!req.query.company || s.company === req.query.company)
    );

    const scores = sessions.map(s => s.overallScore).filter(s => s != null);
    const allSessions = await db.findMany('sessions', s => s.userId === userId && s.status === 'completed');
    const allScores = allSessions.map(s => s.overallScore).filter(s => s != null);

    res.json({
      totalSessions:   sessions.length,
      averageScore:    avg(scores),
      bestScore:       scores.length ? Math.max(...scores) : null,
      improvement:     allScores.length >= 2 ? allScores[allScores.length-1] - allScores[0] : 0,
      scoresByType:    scoresByType(sessions),
      scoreTimeline:   buildTimeline(sessions, req.query.range),
      weeklyActivity:  weeklyActivity(allSessions),
      skillBreakdown:  aggregateSkills(sessions),
      companies:       topCompanies(sessions),
    });
  } catch (err) { next(err); }
});

// ── GET /analytics/score-trend ────────────────────────────────────
router.get('/score-trend', validate(rangeSchema, 'query'), async (req, res, next) => {
  try {
    const cutoff = rangeToCutoff(req.query.range);
    const sessions = await db.findMany('sessions', s =>
      s.userId === req.user.userId &&
      s.status === 'completed' &&
      s.overallScore != null &&
      (!cutoff || s.completedAt >= cutoff)
    );
    sessions.sort((a,b) => new Date(a.completedAt) - new Date(b.completedAt));

    res.json({
      trend: sessions.map((s,i) => ({
        index: i + 1,
        date:  s.completedAt.slice(0,10),
        score: s.overallScore,
        type:  s.type,
        company: s.company || null,
      })),
      movingAvg: movingAverage(sessions.map(s => s.overallScore), 3),
    });
  } catch (err) { next(err); }
});

// ── GET /analytics/skills ─────────────────────────────────────────
router.get('/skills', validate(rangeSchema, 'query'), async (req, res, next) => {
  try {
    const cutoff = rangeToCutoff(req.query.range);
    const sessions = await db.findMany('sessions', s =>
      s.userId === req.user.userId &&
      s.status === 'completed' &&
      (!cutoff || s.completedAt >= cutoff)
    );

    res.json({ skills: aggregateSkills(sessions) });
  } catch (err) { next(err); }
});

// ── GET /analytics/leaderboard ────────────────────────────────────
router.get('/leaderboard', async (req, res, next) => {
  try {
    const { period = 'week', limit = 50 } = req.query;
    const cutoff = period === 'week'  ? new Date(Date.now() - 7  * 86400000).toISOString()
                 : period === 'month' ? new Date(Date.now() - 30 * 86400000).toISOString()
                 : null;

    const users = await db.findMany('users', () => true);
    const board = await Promise.all(users.map(async user => {
      const sessions = await db.findMany('sessions', s =>
        s.userId === user.id &&
        s.status === 'completed' &&
        (!cutoff || (s.completedAt||'') >= cutoff)
      );
      const scores = sessions.map(s => s.overallScore).filter(s => s != null);
      return {
        userId:       user.id,
        name:         user.name,
        avatarUrl:    user.avatarUrl || null,
        sessionCount: sessions.length,
        avgScore:     avg(scores),
        bestScore:    scores.length ? Math.max(...scores) : 0,
      };
    }));

    // Rank by avg score, tiebreak by session count
    board.sort((a,b) => (b.avgScore - a.avgScore) || (b.sessionCount - a.sessionCount));
    const ranked = board.slice(0, parseInt(limit)).map((entry, i) => ({ ...entry, rank: i + 1 }));

    // Find current user's rank
    const myRank = board.findIndex(e => e.userId === req.user.userId) + 1;

    res.json({ leaderboard: ranked, myRank: myRank || null, period, total: board.length });
  } catch (err) { next(err); }
});

// ── GET /analytics/heatmap — session frequency by day ────────────
router.get('/heatmap', async (req, res, next) => {
  try {
    const sessions = await db.findMany('sessions', s => s.userId === req.user.userId);
    const heatmap = {};
    for (const s of sessions) {
      const day = (s.completedAt || s.createdAt).slice(0, 10);
      heatmap[day] = (heatmap[day] || 0) + 1;
    }
    res.json({ heatmap });
  } catch (err) { next(err); }
});

// ── GET /analytics/platform (admin only) ─────────────────────────
router.get('/platform', requireRole('admin'), async (req, res, next) => {
  try {
    const [totalUsers, totalSessions, allSessions] = await Promise.all([
      db.count('users'),
      db.count('sessions'),
      db.findMany('sessions', s => s.status === 'completed'),
    ]);

    const scores = allSessions.map(s => s.overallScore).filter(s => s != null);
    const today  = new Date().toISOString().slice(0,10);
    const todaySessions = allSessions.filter(s => (s.completedAt||'').startsWith(today));

    res.json({
      totalUsers,
      totalSessions,
      completedSessions: allSessions.length,
      averageScore:      avg(scores),
      todaySessions:     todaySessions.length,
    });
  } catch (err) { next(err); }
});

// ── Helpers ────────────────────────────────────────────────────────
function avg(arr) {
  if (!arr.length) return null;
  return Math.round(arr.reduce((a,b)=>a+b,0) / arr.length);
}

function rangeToCutoff(range) {
  const ms = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };
  const days = ms[range];
  if (!days) return null;
  return new Date(Date.now() - days * 86400000).toISOString();
}

function scoresByType(sessions) {
  const map = {};
  for (const s of sessions) {
    if (s.overallScore == null) continue;
    if (!map[s.type]) map[s.type] = [];
    map[s.type].push(s.overallScore);
  }
  return Object.fromEntries(Object.entries(map).map(([type, scores]) => [type, avg(scores)]));
}

function buildTimeline(sessions, range) {
  const sorted = sessions
    .filter(s => s.overallScore != null)
    .sort((a,b) => new Date(a.completedAt) - new Date(b.completedAt));
  return sorted.map(s => ({ date: s.completedAt.slice(0,10), score: s.overallScore }));
}

function weeklyActivity(sessions) {
  const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const counts = new Array(7).fill(0);
  for (const s of sessions) {
    const d = new Date(s.completedAt || s.createdAt);
    counts[d.getDay()]++;
  }
  return days.map((day, i) => ({ day, count: counts[i] }));
}

function aggregateSkills(sessions) {
  // Flatten all answer-level scores from sessions that have them
  const allAnswers = sessions.flatMap(s => s.answers || []).filter(a => a.score != null);
  if (!allAnswers.length) return null;

  // Simulate skill dimensions from STAR components
  const starComplete  = allAnswers.filter(a => a.starS && a.starT && a.starA && a.starR).length;
  const starR         = allAnswers.filter(a => a.starR).length;

  return {
    communication:  avg(allAnswers.map(a => a.score ? a.score + 5 : null).filter(Boolean)),
    starStructure:  Math.round((starComplete / Math.max(allAnswers.length, 1)) * 100),
    quantification: Math.round((starR / Math.max(allAnswers.length, 1)) * 100),
    technical:      avg(sessions.filter(s=>s.type==='technical').flatMap(s=>s.answers||[]).map(a=>a.score).filter(s=>s!=null)),
    confidence:     avg(allAnswers.map(a => a.score).filter(s=>s!=null)),
  };
}

function topCompanies(sessions) {
  const map = {};
  for (const s of sessions) {
    if (s.company) map[s.company] = (map[s.company] || 0) + 1;
  }
  return Object.entries(map).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([company,count])=>({ company, count }));
}

function movingAverage(arr, window) {
  return arr.map((_, i) => {
    const slice = arr.slice(Math.max(0, i - window + 1), i + 1);
    return Math.round(slice.reduce((a,b)=>a+b,0) / slice.length);
  });
}

module.exports = router;
