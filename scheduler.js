'use strict';

/**
 * Background job scheduler.
 * Uses setInterval for simplicity — swap for node-cron, BullMQ, or
 * a managed scheduler (AWS EventBridge, Render Cron Jobs) in production.
 */

const db    = require('./db');
const email = require('./email');

const MINUTE = 60 * 1000;
const HOUR   = 60 * MINUTE;
const DAY    = 24 * HOUR;

let started = false;

function start() {
  if (started) return;
  started = true;

  // Weekly digest — every Sunday at midnight UTC (simplified: check every hour)
  setInterval(runWeeklyDigest,   HOUR);

  // Streak reminder — daily at 6 PM UTC
  setInterval(runStreakReminders, HOUR);

  // Expired refresh token cleanup — every 12 hours
  setInterval(cleanExpiredTokens, 12 * HOUR);

  // Abandoned session cleanup — every day
  setInterval(cleanAbandonedSessions, DAY);

  console.log('[SCHEDULER] Background jobs registered');
}

// ── Jobs ──────────────────────────────────────────────────────────

async function runWeeklyDigest() {
  const now = new Date();
  // Only run on Sundays between midnight–01:00 UTC
  if (now.getUTCDay() !== 0 || now.getUTCHours() !== 0) return;

  console.log('[JOB] Running weekly digest...');
  try {
    const users = await db.findMany('users', u =>
      u.emailVerified &&
      u.preferences?.emailNotifications?.weeklyDigest !== false
    );

    let sent = 0;
    for (const user of users) {
      try {
        const weekAgo = new Date(Date.now() - 7 * DAY).toISOString();
        const sessions = await db.findMany('sessions', s =>
          s.userId === user.id && s.status === 'completed' && s.completedAt >= weekAgo
        );
        if (!sessions.length) continue;

        const scores = sessions.map(s => s.overallScore).filter(s => s != null);
        const avgScore = scores.length
          ? Math.round(scores.reduce((a,b)=>a+b,0) / scores.length)
          : 0;

        const streak = await computeStreak(user.id);

        await email.sendWeeklyDigest(user.email, {
          name:         user.name.split(' ')[0],
          weekSessions: sessions.length,
          avgScore,
          streakDays:   streak,
          nextGoal:     avgScore < 75 ? 'Hit 75% on your next session'
                      : avgScore < 85 ? 'Hit 85% — you\'re close!'
                      : 'Maintain your streak this week',
        });
        sent++;
      } catch (err) {
        console.error(`[JOB] Weekly digest failed for ${user.email}:`, err.message);
      }
    }
    console.log(`[JOB] Weekly digest sent to ${sent} users`);
  } catch (err) {
    console.error('[JOB] Weekly digest error:', err.message);
  }
}

async function runStreakReminders() {
  const now = new Date();
  // Only run at 6 PM UTC
  if (now.getUTCHours() !== 18) return;

  console.log('[JOB] Running streak reminders...');
  try {
    const users = await db.findMany('users', u =>
      u.emailVerified &&
      u.preferences?.emailNotifications?.streakReminder !== false
    );

    let sent = 0;
    for (const user of users) {
      try {
        const today = new Date().toISOString().slice(0,10);
        const todaySessions = await db.findMany('sessions', s =>
          s.userId === user.id &&
          s.status === 'completed' &&
          (s.completedAt || '').startsWith(today)
        );
        // Already practised today — no reminder needed
        if (todaySessions.length) continue;

        const streak = await computeStreak(user.id);
        if (streak < 2) continue; // Only remind users with active streaks

        // In production: send actual email
        console.log(`[JOB] Would send streak reminder to ${user.email} (streak: ${streak} days)`);
        sent++;
      } catch (err) {
        console.error(`[JOB] Streak reminder failed for ${user.email}:`, err.message);
      }
    }
    console.log(`[JOB] Streak reminders queued for ${sent} users`);
  } catch (err) {
    console.error('[JOB] Streak reminder error:', err.message);
  }
}

async function cleanExpiredTokens() {
  console.log('[JOB] Cleaning expired refresh tokens...');
  try {
    const now = new Date().toISOString();
    const expired = await db.findMany('refresh_tokens', t => t.expiresAt < now);
    await Promise.all(expired.map(t => db.remove('refresh_tokens', t.id)));
    if (expired.length) console.log(`[JOB] Removed ${expired.length} expired refresh tokens`);
  } catch (err) {
    console.error('[JOB] Token cleanup error:', err.message);
  }
}

async function cleanAbandonedSessions() {
  console.log('[JOB] Cleaning abandoned sessions...');
  try {
    // Sessions active for > 24 hours without completion → mark abandoned
    const cutoff = new Date(Date.now() - DAY).toISOString();
    const stale  = await db.findMany('sessions', s =>
      s.status === 'active' && s.startedAt < cutoff
    );
    await Promise.all(stale.map(s => db.update('sessions', s.id, { status: 'abandoned' })));
    if (stale.length) console.log(`[JOB] Marked ${stale.length} sessions as abandoned`);
  } catch (err) {
    console.error('[JOB] Abandoned session cleanup error:', err.message);
  }
}

// ── Helpers ────────────────────────────────────────────────────────
async function computeStreak(userId) {
  const sessions = await db.findMany('sessions', s =>
    s.userId === userId && s.status === 'completed'
  );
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

module.exports = { start };
