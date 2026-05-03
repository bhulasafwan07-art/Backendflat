'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');

const { validate, authenticate } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db  = require('./db');
const { hashPassword, verifyPassword, makeTokenPair, verifyRefresh, generateOTP } = require('./authUtils');

const router = Router();

// Stricter rate limit for auth endpoints
const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many auth attempts, please try again later.' },
});

// ── Schemas ──────────────────────────────────────────────────────────
const registerSchema = z.object({
  email:    z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  name:     z.string().min(1).max(100),
  role:     z.enum(['user', 'admin']).default('user').optional(),
});

const loginSchema = z.object({
  email:    z.string().email(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

const verifyEmailSchema = z.object({
  email: z.string().email(),
  code:  z.string().length(6),
});

const forgotSchema = z.object({
  email: z.string().email(),
});

const resetSchema = z.object({
  email:       z.string().email(),
  code:        z.string().length(6),
  newPassword: z.string().min(8),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword:     z.string().min(8),
});

// ── POST /auth/register ───────────────────────────────────────────────
router.post('/register', authLimit, validate(registerSchema), async (req, res, next) => {
  try {
    const { email, password, name } = req.body;

    // Check duplicate
    const existing = await db.findOne('users', u => u.email === email.toLowerCase());
    if (existing) throw ApiError.conflict('An account with this email already exists.');

    const passwordHash = await hashPassword(password);
    const verifyCode   = generateOTP();

    const user = await db.insert('users', {
      email:          email.toLowerCase(),
      passwordHash,
      name,
      plan:           'free',
      role:           'user',
      emailVerified:  false,
      verifyCode,
      verifyCodeExpiry: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      sessionsUsed:   0,
      sessionsLimit:  3,
      avatarUrl:      null,
      targetRole:     null,
      targetCompany:  null,
      experienceLevel: null,
      stripeCustomerId: null,
    });

    // In production: send verification email via Postmark
    console.log(`[AUTH] Verify code for ${email}: ${verifyCode}`);

    const tokens = makeTokenPair(user);

    res.status(201).json({
      message: 'Account created. Please verify your email.',
      user: sanitize(user),
      ...tokens,
    });
  } catch (err) { next(err); }
});

// ── POST /auth/login ───────────────────────────────────────────────
router.post('/login', authLimit, validate(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const user = await db.findOne('users', u => u.email === email.toLowerCase());
    if (!user) throw ApiError.unauthorized('Invalid email or password.');

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) throw ApiError.unauthorized('Invalid email or password.');

    if (!user.emailVerified) {
      return res.status(403).json({
        error: 'Email not verified.',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    // Store refresh token
    const tokens = makeTokenPair(user);
    await db.insert('refresh_tokens', {
      userId:    user.id,
      token:     tokens.refreshToken,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      userAgent: req.headers['user-agent'] || '',
      ip:        req.ip,
    });

    // Update last login
    await db.update('users', user.id, { lastLoginAt: new Date().toISOString() });

    res.json({ user: sanitize(user), ...tokens });
  } catch (err) { next(err); }
});

// ── POST /auth/refresh ────────────────────────────────────────────
router.post('/refresh', validate(refreshSchema), async (req, res, next) => {
  try {
    const { refreshToken } = req.body;

    let payload;
    try { payload = verifyRefresh(refreshToken); }
    catch { throw ApiError.unauthorized('Invalid or expired refresh token.'); }

    // Confirm token exists in DB (allows revocation)
    const stored = await db.findOne('refresh_tokens', t => t.token === refreshToken);
    if (!stored || new Date(stored.expiresAt) < new Date()) {
      throw ApiError.unauthorized('Refresh token not found or expired.');
    }

    const user = await db.findById('users', payload.userId);
    if (!user) throw ApiError.unauthorized('User not found.');

    // Rotate: delete old, issue new
    await db.remove('refresh_tokens', stored.id);
    const tokens = makeTokenPair(user);
    await db.insert('refresh_tokens', {
      userId:    user.id,
      token:     tokens.refreshToken,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });

    res.json({ user: sanitize(user), ...tokens });
  } catch (err) { next(err); }
});

// ── POST /auth/logout ─────────────────────────────────────────────
router.post('/logout', validate(refreshSchema), async (req, res, next) => {
  try {
    const { refreshToken } = req.body;
    const stored = await db.findOne('refresh_tokens', t => t.token === refreshToken);
    if (stored) await db.remove('refresh_tokens', stored.id);
    res.json({ message: 'Logged out successfully.' });
  } catch (err) { next(err); }
});

// ── POST /auth/logout-all ─────────────────────────────────────────
router.post('/logout-all', authenticate, async (req, res, next) => {
  try {
    const tokens = await db.findMany('refresh_tokens', t => t.userId === req.user.userId);
    await Promise.all(tokens.map(t => db.remove('refresh_tokens', t.id)));
    res.json({ message: `Revoked ${tokens.length} sessions.` });
  } catch (err) { next(err); }
});

// ── POST /auth/verify-email ───────────────────────────────────────
router.post('/verify-email', authLimit, validate(verifyEmailSchema), async (req, res, next) => {
  try {
    const { email, code } = req.body;
    const user = await db.findOne('users', u => u.email === email.toLowerCase());
    if (!user) throw ApiError.badRequest('Invalid verification attempt.');

    if (user.emailVerified) return res.json({ message: 'Email already verified.' });

    if (user.verifyCode !== code) throw ApiError.badRequest('Invalid verification code.');
    if (new Date(user.verifyCodeExpiry) < new Date()) {
      throw ApiError.badRequest('Verification code has expired. Request a new one.');
    }

    await db.update('users', user.id, {
      emailVerified:   true,
      verifyCode:      null,
      verifyCodeExpiry: null,
    });

    res.json({ message: 'Email verified successfully.' });
  } catch (err) { next(err); }
});

// ── POST /auth/resend-verification ───────────────────────────────
router.post('/resend-verification', authLimit, validate(forgotSchema), async (req, res, next) => {
  try {
    const { email } = req.body;
    const user = await db.findOne('users', u => u.email === email.toLowerCase());

    // Always return success to avoid email enumeration
    if (!user || user.emailVerified) {
      return res.json({ message: 'If that email exists, a new code has been sent.' });
    }

    const verifyCode = generateOTP();
    await db.update('users', user.id, {
      verifyCode,
      verifyCodeExpiry: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });

    console.log(`[AUTH] New verify code for ${email}: ${verifyCode}`);
    res.json({ message: 'Verification code sent.' });
  } catch (err) { next(err); }
});

// ── POST /auth/forgot-password ────────────────────────────────────
router.post('/forgot-password', authLimit, validate(forgotSchema), async (req, res, next) => {
  try {
    const { email } = req.body;
    const user = await db.findOne('users', u => u.email === email.toLowerCase());

    if (user) {
      const resetCode = generateOTP();
      await db.update('users', user.id, {
        resetCode,
        resetCodeExpiry: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      });
      console.log(`[AUTH] Password reset code for ${email}: ${resetCode}`);
    }

    res.json({ message: 'If that email exists, a reset code has been sent.' });
  } catch (err) { next(err); }
});

// ── POST /auth/reset-password ─────────────────────────────────────
router.post('/reset-password', authLimit, validate(resetSchema), async (req, res, next) => {
  try {
    const { email, code, newPassword } = req.body;
    const user = await db.findOne('users', u => u.email === email.toLowerCase());
    if (!user || user.resetCode !== code) throw ApiError.badRequest('Invalid or expired reset code.');
    if (new Date(user.resetCodeExpiry) < new Date()) throw ApiError.badRequest('Reset code has expired.');

    const passwordHash = await hashPassword(newPassword);
    await db.update('users', user.id, {
      passwordHash,
      resetCode:      null,
      resetCodeExpiry: null,
    });

    // Revoke all refresh tokens on password change
    const tokens = await db.findMany('refresh_tokens', t => t.userId === user.id);
    await Promise.all(tokens.map(t => db.remove('refresh_tokens', t.id)));

    res.json({ message: 'Password reset successfully. Please log in.' });
  } catch (err) { next(err); }
});

// ── POST /auth/change-password ────────────────────────────────────
router.post('/change-password', authenticate, validate(changePasswordSchema), async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.unauthorized();

    const ok = await verifyPassword(currentPassword, user.passwordHash);
    if (!ok) throw ApiError.badRequest('Current password is incorrect.');

    const passwordHash = await hashPassword(newPassword);
    await db.update('users', user.id, { passwordHash });

    res.json({ message: 'Password changed successfully.' });
  } catch (err) { next(err); }
});

// ── GET /auth/me ───────────────────────────────────────────────────
router.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound('User not found.');
    res.json({ user: sanitize(user) });
  } catch (err) { next(err); }
});

// ── Helpers ────────────────────────────────────────────────────────
function sanitize(user) {
  const { passwordHash, verifyCode, verifyCodeExpiry, resetCode, resetCodeExpiry, ...safe } = user;
  return safe;
}

module.exports = router;
