'use strict';

const { z } = require('zod');

// ── Primitives ────────────────────────────────────────────────────
const uuid = z.string().uuid();
const email = z.string().email().toLowerCase();
const password = z.string().min(8, 'Password must be at least 8 characters');
const otp = z.string().length(6).regex(/^\d{6}$/, 'Code must be 6 digits');
const url = z.string().url().optional().nullable();

// ── Enums ─────────────────────────────────────────────────────────
const sessionType = z.enum(['behavioral', 'technical', 'system_design', 'case', 'mixed']);
const questionType = z.enum(['behavioral', 'technical', 'system_design', 'case', 'situational', 'culture']);
const difficulty   = z.enum(['easy', 'medium', 'hard']);
const plan         = z.enum(['free', 'pro', 'teams', 'enterprise']);
const experienceLevel = z.enum(['entry', 'mid', 'senior', 'staff', 'manager']);

// ── Pagination ────────────────────────────────────────────────────
const pagination = z.object({
  page:  z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).passthrough();

// ── Date range ────────────────────────────────────────────────────
const dateRange = z.enum(['7d', '30d', '90d', '1y', 'all']).default('30d');

// ── Answer ────────────────────────────────────────────────────────
const answerSchema = z.object({
  questionId:   z.string(),
  questionText: z.string().max(500),
  answerText:   z.string().max(10000).optional(),
  score:        z.number().min(0).max(100).optional(),
  starS:        z.boolean().optional(),
  starT:        z.boolean().optional(),
  starA:        z.boolean().optional(),
  starR:        z.boolean().optional(),
  aiFeedback:   z.string().max(2000).optional(),
  durationSecs: z.number().min(0).optional(),
});

// ── Auth schemas ──────────────────────────────────────────────────
const registerSchema = z.object({
  email,
  password,
  name: z.string().min(1).max(100).trim(),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

const verifyEmailSchema = z.object({ email, code: otp });
const forgotPasswordSchema = z.object({ email });

const resetPasswordSchema = z.object({
  email,
  code:        otp,
  newPassword: password,
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword:     password,
});

// ── Session schemas ───────────────────────────────────────────────
const createSessionSchema = z.object({
  type:            sessionType,
  company:         z.string().max(100).optional(),
  role:            z.string().max(100).optional(),
  timePerQuestion: z.number().int().min(60).max(600).default(120),
  questionCount:   z.number().int().min(1).max(20).default(6),
});

const updateSessionSchema = z.object({
  status:       z.enum(['active', 'paused', 'completed', 'abandoned']).optional(),
  overallScore: z.number().min(0).max(100).optional(),
  answers:      z.array(answerSchema).optional(),
  durationSecs: z.number().int().min(0).optional(),
  notes:        z.string().max(5000).optional(),
});

// ── Question schemas ──────────────────────────────────────────────
const createQuestionSchema = z.object({
  text:        z.string().min(10).max(500),
  type:        questionType,
  difficulty:  difficulty.default('medium'),
  companies:   z.array(z.string().max(100)).default([]),
  tags:        z.array(z.string().max(50)).default([]),
  modelAnswer: z.string().max(5000).optional(),
  hint:        z.string().max(500).optional(),
  isPublic:    z.boolean().default(true),
});

// ── AI schemas ────────────────────────────────────────────────────
const aiAnswerSchema = z.object({
  question:        z.string().min(5).max(500),
  questionType,
  company:         z.string().max(100).optional(),
  role:            z.string().max(100).optional(),
  experienceLevel: experienceLevel.optional(),
  resumeContext:   z.string().max(2000).optional(),
  style:           z.enum(['concise', 'standard', 'detailed']).default('standard'),
});

const aiScoreSchema = z.object({
  question:     z.string().min(5).max(500),
  answer:       z.string().min(10).max(5000),
  questionType,
  company:      z.string().max(100).optional(),
});

const aiGenerateSchema = z.object({
  role:            z.string().min(1).max(100),
  company:         z.string().max(100).optional(),
  experienceLevel: experienceLevel.default('senior'),
  types:           z.array(questionType).min(1),
  count:           z.number().int().min(1).max(20).default(10),
  focusSkills:     z.string().max(200).optional(),
  jobDescription:  z.string().max(2000).optional(),
});

const aiChatSchema = z.object({
  message:   z.string().min(1).max(2000),
  sessionId: uuid.optional(),
  history:   z.array(z.object({
    role:    z.enum(['user', 'assistant']),
    content: z.string().max(2000),
  })).max(20).default([]),
});

// ── User schemas ──────────────────────────────────────────────────
const updateProfileSchema = z.object({
  name:            z.string().min(1).max(100).optional(),
  avatarUrl:       url,
  targetRole:      z.string().max(100).optional().nullable(),
  targetCompany:   z.string().max(100).optional().nullable(),
  experienceLevel: experienceLevel.optional().nullable(),
  industry:        z.string().max(100).optional().nullable(),
  linkedinUrl:     url,
  timezone:        z.string().max(60).optional(),
}).strict();

const updatePrefsSchema = z.object({
  emailNotifications: z.object({
    sessionReport:  z.boolean().optional(),
    weeklyDigest:   z.boolean().optional(),
    streakReminder: z.boolean().optional(),
    productUpdates: z.boolean().optional(),
  }).optional(),
  aiVoice:           z.enum(['default', 'concise', 'detailed']).optional(),
  sessionDifficulty: difficulty.optional(),
  defaultQCount:     z.number().int().min(3).max(20).optional(),
  showLeaderboard:   z.boolean().optional(),
  publicProfile:     z.boolean().optional(),
}).strict();

// ── Billing schemas ───────────────────────────────────────────────
const checkoutSchema = z.object({
  plan:       z.enum(['pro', 'teams']),
  interval:   z.enum(['month', 'year']).default('month'),
  seats:      z.number().int().min(1).max(500).default(1),
  successUrl: z.string().url().optional(),
  cancelUrl:  z.string().url().optional(),
});

// ── Resume schemas ────────────────────────────────────────────────
const uploadResumeSchema = z.object({
  filename:    z.string().max(255),
  contentType: z.enum([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
  ]),
  sizeBytes:  z.number().int().min(1).max(5 * 1024 * 1024),
  content:    z.string().max(50000),
  targetRole: z.string().max(100).optional(),
});

module.exports = {
  // primitives
  uuid, email, password, otp, url,
  // enums
  sessionType, questionType, difficulty, plan, experienceLevel,
  // reusable
  pagination, dateRange, answerSchema,
  // auth
  registerSchema, loginSchema, refreshSchema, verifyEmailSchema,
  forgotPasswordSchema, resetPasswordSchema, changePasswordSchema,
  // sessions
  createSessionSchema, updateSessionSchema,
  // questions
  createQuestionSchema,
  // ai
  aiAnswerSchema, aiScoreSchema, aiGenerateSchema, aiChatSchema,
  // users
  updateProfileSchema, updatePrefsSchema,
  // billing
  checkoutSchema,
  // resumes
  uploadResumeSchema,
};
