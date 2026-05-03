'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, validate } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();
router.use(authenticate);

// ── Schemas ───────────────────────────────────────────────────────
const uploadSchema = z.object({
  filename:    z.string().max(255),
  contentType: z.enum(['application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain']),
  sizeBytes:   z.number().int().min(1).max(5 * 1024 * 1024), // 5 MB max
  content:     z.string().max(50000), // extracted text
  targetRole:  z.string().max(100).optional(),
});

const updateSchema = z.object({
  filename:   z.string().max(255).optional(),
  targetRole: z.string().max(100).optional().nullable(),
  isDefault:  z.boolean().optional(),
}).strict();

// ── GET /resumes ──────────────────────────────────────────────────
router.get('/', async (req, res, next) => {
  try {
    const resumes = await db.findMany('resumes', r => r.userId === req.user.userId);
    resumes.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    // Strip full content for list view
    res.json({ resumes: resumes.map(r => omit(r, ['content'])) });
  } catch (err) { next(err); }
});

// ── POST /resumes — upload and analyse ───────────────────────────
router.post('/', validate(uploadSchema), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { filename, contentType, sizeBytes, content, targetRole } = req.body;

    // Limit: 3 resumes per user on free plan
    const user = await db.findById('users', userId);
    const existing = await db.findMany('resumes', r => r.userId === userId);
    if (user.plan === 'free' && existing.length >= 3) {
      throw ApiError.forbidden('Free plan allows up to 3 saved resumes. Upgrade to Pro for unlimited.');
    }

    // If first resume, set as default
    const isDefault = existing.length === 0;

    // Basic parsing: extract sections heuristically
    const parsed = parseResumeText(content);

    const resume = await db.insert('resumes', {
      userId,
      filename,
      contentType,
      sizeBytes,
      content,          // stored encrypted in production (S3 + KMS)
      targetRole,
      isDefault,
      parsed,
      atsScore: null,   // filled by background job / explicit analyse call
      analysisStatus: 'pending',
    });

    // Trigger async analysis (in production: queue job)
    setImmediate(() => analyseResume(resume.id, content, targetRole));

    res.status(201).json({ resume: omit(resume, ['content']) });
  } catch (err) { next(err); }
});

// ── GET /resumes/:id ──────────────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const resume = await db.findById('resumes', req.params.id);
    if (!resume || resume.userId !== req.user.userId) throw ApiError.notFound('Resume not found.');
    res.json({ resume: omit(resume, ['content']) });
  } catch (err) { next(err); }
});

// ── GET /resumes/:id/content — full text (for AI context) ─────────
router.get('/:id/content', async (req, res, next) => {
  try {
    const resume = await db.findById('resumes', req.params.id);
    if (!resume || resume.userId !== req.user.userId) throw ApiError.notFound('Resume not found.');
    res.json({ content: resume.content, parsed: resume.parsed });
  } catch (err) { next(err); }
});

// ── PATCH /resumes/:id ────────────────────────────────────────────
router.patch('/:id', validate(updateSchema), async (req, res, next) => {
  try {
    const resume = await db.findById('resumes', req.params.id);
    if (!resume || resume.userId !== req.user.userId) throw ApiError.notFound('Resume not found.');

    // If setting as default, un-default others
    if (req.body.isDefault) {
      const others = await db.findMany('resumes', r => r.userId === req.user.userId && r.id !== resume.id);
      await Promise.all(others.map(r => db.update('resumes', r.id, { isDefault: false })));
    }

    const updated = await db.update('resumes', resume.id, req.body);
    res.json({ resume: omit(updated, ['content']) });
  } catch (err) { next(err); }
});

// ── DELETE /resumes/:id ───────────────────────────────────────────
router.delete('/:id', async (req, res, next) => {
  try {
    const resume = await db.findById('resumes', req.params.id);
    if (!resume || resume.userId !== req.user.userId) throw ApiError.notFound('Resume not found.');
    await db.remove('resumes', resume.id);
    // In production: delete S3 object too
    res.json({ message: 'Resume deleted.' });
  } catch (err) { next(err); }
});

// ── POST /resumes/:id/analyse — (re)run AI analysis ──────────────
router.post('/:id/analyse', async (req, res, next) => {
  try {
    const resume = await db.findById('resumes', req.params.id);
    if (!resume || resume.userId !== req.user.userId) throw ApiError.notFound('Resume not found.');

    await db.update('resumes', resume.id, { analysisStatus: 'pending' });
    setImmediate(() => analyseResume(resume.id, resume.content, resume.targetRole));

    res.json({ message: 'Analysis started. Check back in a few seconds.', analysisStatus: 'pending' });
  } catch (err) { next(err); }
});

// ── GET /resumes/default — get user's default resume ─────────────
router.get('/me/default', async (req, res, next) => {
  try {
    const resume = await db.findOne('resumes', r => r.userId === req.user.userId && r.isDefault);
    if (!resume) return res.json({ resume: null });
    res.json({ resume: omit(resume, ['content']) });
  } catch (err) { next(err); }
});

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Very lightweight heuristic resume parser.
 * In production, use a dedicated NLP service or pdf-parse + structured extraction.
 */
function parseResumeText(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const sections = { contact: [], experience: [], education: [], skills: [], summary: [] };
  let current = 'contact';

  const sectionPatterns = {
    experience:  /^(experience|work history|employment)/i,
    education:   /^(education|academic)/i,
    skills:      /^(skills|technical skills|competencies)/i,
    summary:     /^(summary|about|profile|objective)/i,
  };

  for (const line of lines) {
    const matched = Object.entries(sectionPatterns).find(([, re]) => re.test(line));
    if (matched) { current = matched[0]; continue; }
    sections[current].push(line);
  }

  // Extract email and phone from contact lines
  const fullText = text;
  const emailMatch = fullText.match(/[\w.+-]+@[\w-]+\.\w+/);
  const phoneMatch = fullText.match(/[\+]?[\d\s\-().]{10,}/);

  return {
    sections,
    extractedEmail: emailMatch?.[0] || null,
    extractedPhone: phoneMatch?.[0]?.trim() || null,
    wordCount: text.split(/\s+/).length,
    lineCount: lines.length,
  };
}

/**
 * Simulated async AI analysis.
 * In production: call AI route service, then update DB.
 */
async function analyseResume(resumeId, content, targetRole) {
  try {
    // Simulate AI scoring
    await new Promise(r => setTimeout(r, 500));

    const wordCount = content.split(/\s+/).length;
    const hasNumbers = /\d+%|\$\d+|\d+[kK]|\d+\s*(users|customers|engineers)/i.test(content);
    const hasActionVerbs = /\b(led|built|increased|reduced|improved|launched|managed|shipped|designed|architected)\b/i.test(content);

    const atsScore = Math.min(99, Math.round(
      55 +
      (Math.min(wordCount, 600) / 600) * 15 +
      (hasNumbers   ? 15 : 0) +
      (hasActionVerbs ? 10 : 0) +
      Math.random() * 5
    ));

    const improvements = [];
    if (!hasNumbers)    improvements.push('Add quantified results (%, $, user counts) to your experience bullets');
    if (!hasActionVerbs) improvements.push('Start bullets with strong action verbs (Led, Built, Increased...)');
    if (wordCount < 300) improvements.push('Your resume seems short — add more detail to experience sections');
    if (wordCount > 800) improvements.push('Consider trimming to 1 page for roles with < 10 years experience');

    await db.update('resumes', resumeId, {
      atsScore,
      analysis: {
        atsScore,
        dimensions: {
          formatting:     Math.round(70 + Math.random() * 25),
          keywords:       Math.round(60 + Math.random() * 35),
          quantification: hasNumbers ? Math.round(75 + Math.random() * 20) : Math.round(35 + Math.random() * 25),
          experience:     Math.round(65 + Math.random() * 30),
          skills:         Math.round(70 + Math.random() * 25),
        },
        strengths: [
          hasActionVerbs ? 'Strong action verbs throughout' : 'Clear structure',
          'Consistent formatting',
        ],
        improvements,
        targetRoleFit: targetRole ? Math.round(65 + Math.random() * 30) : null,
        analyzedAt: new Date().toISOString(),
      },
      analysisStatus: 'complete',
    });
  } catch (err) {
    await db.update('resumes', resumeId, { analysisStatus: 'failed' }).catch(() => {});
    console.error('[RESUME ANALYSIS ERROR]', err.message);
  }
}

function omit(obj, keys) {
  const copy = { ...obj };
  keys.forEach(k => delete copy[k]);
  return copy;
}

module.exports = router;
