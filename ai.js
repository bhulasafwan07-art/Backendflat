'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const { authenticate, validate } = require('./middleware');
const { ApiError } = require('./errorHandler');
const config = require('./config');

const router = Router();
router.use(authenticate);

// Stricter rate limit for AI endpoints (costs money)
const aiLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.rateLimit.aiMax,
  message: { error: 'AI rate limit reached. Please wait before making more requests.' },
});
router.use(aiLimit);

// ── Schemas ───────────────────────────────────────────────────────
const answerSchema = z.object({
  question:        z.string().min(5).max(500),
  questionType:    z.enum(['behavioral', 'technical', 'system_design', 'case', 'situational']),
  company:         z.string().max(100).optional(),
  role:            z.string().max(100).optional(),
  experienceLevel: z.enum(['entry', 'mid', 'senior', 'staff', 'manager']).optional(),
  resumeContext:   z.string().max(2000).optional(),
  style:           z.enum(['concise', 'standard', 'detailed']).default('standard'),
});

const scoreSchema = z.object({
  question:     z.string().min(5).max(500),
  answer:       z.string().min(10).max(5000),
  questionType: z.enum(['behavioral', 'technical', 'system_design', 'case', 'situational']),
  company:      z.string().max(100).optional(),
});

const generateSchema = z.object({
  role:            z.string().min(1).max(100),
  company:         z.string().max(100).optional(),
  experienceLevel: z.enum(['entry', 'mid', 'senior', 'staff', 'manager']).default('senior'),
  types:           z.array(z.enum(['behavioral','technical','system_design','case','situational','culture'])).min(1),
  count:           z.number().int().min(1).max(20).default(10),
  focusSkills:     z.string().max(200).optional(),
  jobDescription:  z.string().max(2000).optional(),
});

const chatSchema = z.object({
  message:   z.string().min(1).max(2000),
  sessionId: z.string().optional(),
  history:   z.array(z.object({
    role:    z.enum(['user', 'assistant']),
    content: z.string().max(2000),
  })).max(20).default([]),
});

// ── POST /ai/answer — generate a model answer ────────────────────
router.post('/answer', validate(answerSchema), async (req, res, next) => {
  try {
    const { question, questionType, company, role, experienceLevel, resumeContext, style } = req.body;

    const systemPrompt = buildAnswerSystemPrompt({ company, role, experienceLevel, resumeContext });
    const userPrompt   = buildAnswerUserPrompt({ question, questionType, style });

    const response = await callClaude(systemPrompt, userPrompt);
    res.json({ answer: response, question, questionType });
  } catch (err) { next(err); }
});

// ── POST /ai/score — score a STAR answer ─────────────────────────
router.post('/score', validate(scoreSchema), async (req, res, next) => {
  try {
    const { question, answer, questionType, company } = req.body;

    const systemPrompt = `You are an expert interview coach and hiring committee member at top companies.
Score the candidate's answer to an interview question. Return ONLY valid JSON — no markdown, no prose.`;

    const userPrompt = `Question: "${question}"
Question type: ${questionType}${company ? `\nTarget company: ${company}` : ''}

Candidate's answer:
"""
${answer}
"""

Return this exact JSON:
{
  "overallScore": <0-100>,
  "breakdown": {
    "communication": <0-100>,
    "starStructure": <0-100>,
    "quantification": <0-100>,
    "relevance": <0-100>,
    "confidence": <0-100>
  },
  "star": {
    "situation": <true|false>,
    "task": <true|false>,
    "action": <true|false>,
    "result": <true|false>
  },
  "strengths": [<string>, <string>],
  "improvements": [<string>, <string>],
  "oneSentenceFeedback": <string>
}`;

    const raw = await callClaude(systemPrompt, userPrompt);

    let parsed;
    try {
      parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    } catch {
      throw ApiError.internal('AI returned malformed scoring response.');
    }

    res.json(parsed);
  } catch (err) { next(err); }
});

// ── POST /ai/generate-questions ───────────────────────────────────
router.post('/generate-questions', validate(generateSchema), async (req, res, next) => {
  try {
    const { role, company, experienceLevel, types, count, focusSkills, jobDescription } = req.body;

    const systemPrompt = `You are a senior technical recruiter and interview coach.
Generate interview questions. Return ONLY valid JSON — no markdown, no preamble.`;

    const userPrompt = `Generate ${count} interview questions for:
Role: ${role}
${company ? `Company: ${company}` : ''}
Level: ${experienceLevel}
Types: ${types.join(', ')}
${focusSkills ? `Focus skills: ${focusSkills}` : ''}
${jobDescription ? `Job description excerpt:\n${jobDescription}` : ''}

Return this exact JSON:
{
  "questions": [
    {
      "id": <number>,
      "text": <question string>,
      "type": <one of: ${types.join('|')}>,
      "difficulty": <"easy"|"medium"|"hard">,
      "companies": [<company name string>],
      "hint": <brief coaching hint string>
    }
  ]
}`;

    const raw = await callClaude(systemPrompt, userPrompt);

    let parsed;
    try {
      parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    } catch {
      throw ApiError.internal('AI returned malformed question list.');
    }

    res.json(parsed);
  } catch (err) { next(err); }
});

// ── POST /ai/chat — coaching conversation ─────────────────────────
router.post('/chat', validate(chatSchema), async (req, res, next) => {
  try {
    const { message, history } = req.body;

    const systemPrompt = `You are an expert AI interview coach for GetJobs. You help candidates prepare for interviews at top companies.

Key behaviours:
- Give specific, actionable advice with concrete examples
- Reference the STAR method for behavioral questions
- When giving sample answers, always quantify results
- Be direct and coaching-focused, not vague
- Keep responses clear and well-structured
- If asked to review an answer, give honest, specific feedback`;

    const messages = [
      ...history.map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: message },
    ];

    const answer = await callClaudeMessages(systemPrompt, messages);
    res.json({ message: answer, role: 'assistant' });
  } catch (err) { next(err); }
});

// ── POST /ai/resume-score — score a resume ────────────────────────
router.post('/resume-score', async (req, res, next) => {
  try {
    const { resumeText, targetRole } = req.body;
    if (!resumeText) throw ApiError.badRequest('resumeText is required.');

    const systemPrompt = `You are an expert recruiter and ATS specialist. Score resumes. Return ONLY valid JSON.`;
    const userPrompt = `Score this resume${targetRole ? ` for a ${targetRole} role` : ''}:

"""
${resumeText.slice(0, 3000)}
"""

Return:
{
  "atsScore": <0-100>,
  "dimensions": {
    "formatting": <0-100>,
    "keywords": <0-100>,
    "quantification": <0-100>,
    "experience": <0-100>,
    "skills": <0-100>
  },
  "strengths": [<string>],
  "improvements": [<string>],
  "missingKeywords": [<string>]
}`;

    const raw = await callClaude(systemPrompt, userPrompt);
    let parsed;
    try { parsed = JSON.parse(raw.replace(/```json|```/g, '').trim()); }
    catch { throw ApiError.internal('AI returned malformed resume score.'); }

    res.json(parsed);
  } catch (err) { next(err); }
});

// ── Anthropic API helpers ──────────────────────────────────────────
async function callClaude(systemPrompt, userPrompt) {
  return callClaudeMessages(systemPrompt, [{ role: 'user', content: userPrompt }]);
}

async function callClaudeMessages(systemPrompt, messages) {
  if (!config.ai.apiKey) {
    // Return stub data in development when no API key is set
    return '[AI stub] No ANTHROPIC_API_KEY set. This is a placeholder response.';
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type':      'application/json',
      'x-api-key':         config.ai.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model:      config.ai.model,
      max_tokens: config.ai.maxTokens,
      system:     systemPrompt,
      messages,
    }),
    signal: AbortSignal.timeout(config.ai.timeoutMs),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${body}`);
  }

  const data = await res.json();
  return data.content.map(b => b.type === 'text' ? b.text : '').join('');
}

// ── System prompt builders ─────────────────────────────────────────
function buildAnswerSystemPrompt({ company, role, experienceLevel, resumeContext }) {
  return `You are an expert interview coach and ex-interviewer at top tech and consulting firms.
Generate model interview answers that are specific, structured, and compelling.

Guidelines:
- Use STAR method for behavioral questions (Situation → Task → Action → Result)
- Always quantify results (%, $, time saved, user count, etc.)
- Answers should be 90-150 seconds when spoken
- Tailor language and examples to the candidate's level
- Be concrete — never vague
${company ? `- The candidate is interviewing at ${company}. Tailor accordingly.` : ''}
${role ? `- Role: ${role}` : ''}
${experienceLevel ? `- Experience level: ${experienceLevel}` : ''}
${resumeContext ? `\nResume context (use to personalise the answer):\n${resumeContext}` : ''}`;
}

function buildAnswerUserPrompt({ question, questionType, style }) {
  const styleGuide = {
    concise:  'Keep the answer to 60-90 seconds (spoken). Be punchy and direct.',
    standard: 'Aim for 90-120 seconds (spoken). Full STAR structure.',
    detailed: 'Provide a 120-180 second answer with full depth and multiple data points.',
  };

  return `Generate a model ${questionType} interview answer for this question:

"${question}"

Style: ${styleGuide[style] || styleGuide.standard}

Provide the answer in plain prose, ready to be spoken. Do not include headings like "Situation:" — weave the STAR elements naturally into the answer.`;
}

module.exports = router;
