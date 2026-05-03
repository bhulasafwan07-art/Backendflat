'use strict';

const config = require('./config');

/**
 * Centralised AI service.
 * All Anthropic API calls flow through here so retry logic,
 * logging, caching and stubbing are in one place.
 */

// ── Simple in-process cache (swap for Redis in production) ────────
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function cacheKey(...parts) {
  return parts.join('::');
}

function fromCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL) { cache.delete(key); return null; }
  return hit.value;
}

function toCache(key, value) {
  cache.set(key, { value, ts: Date.now() });
  // Evict oldest entries when cache grows large
  if (cache.size > 500) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

// ── Core Anthropic caller ─────────────────────────────────────────
async function callAnthropic({ system, messages, maxTokens, model, stream = false }) {
  if (!config.ai.apiKey) {
    return '[AI stub] Set ANTHROPIC_API_KEY in .env to enable real AI responses.';
  }

  const body = {
    model:      model || config.ai.model,
    max_tokens: maxTokens || config.ai.maxTokens,
    system,
    messages,
  };

  let attempt = 0;
  const maxAttempts = 3;

  while (attempt < maxAttempts) {
    attempt++;
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type':      'application/json',
          'x-api-key':         config.ai.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.ai.timeoutMs),
      });

      if (res.status === 429 || res.status === 529) {
        // Rate limited or overloaded — exponential backoff
        const wait = Math.pow(2, attempt) * 1000 + Math.random() * 500;
        console.warn(`[AI] Rate limited (attempt ${attempt}/${maxAttempts}), retrying in ${Math.round(wait)}ms`);
        await new Promise(r => setTimeout(r, wait));
        continue;
      }

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Anthropic API ${res.status}: ${text}`);
      }

      const data = await res.json();
      return data.content.map(b => b.type === 'text' ? b.text : '').join('');
    } catch (err) {
      if (attempt >= maxAttempts) throw err;
      if (err.name === 'TimeoutError') {
        console.warn(`[AI] Request timed out (attempt ${attempt}/${maxAttempts})`);
        continue;
      }
      throw err;
    }
  }
}

// ── Parse JSON responses safely ───────────────────────────────────
function parseJSON(raw) {
  const cleaned = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  return JSON.parse(cleaned);
}

// ── Public API ────────────────────────────────────────────────────

/**
 * Generate a model interview answer.
 */
async function generateAnswer({ question, questionType, company, role, experienceLevel, resumeContext, style = 'standard' }) {
  const key = cacheKey('answer', questionType, company || '', question.slice(0, 80), style);
  const cached = fromCache(key);
  if (cached) return cached;

  const styleGuide = {
    concise:  'Keep to 60–90 seconds spoken. Be punchy and direct.',
    standard: 'Aim for 90–120 seconds spoken. Full STAR structure.',
    detailed: '120–180 seconds. Full depth with multiple data points.',
  };

  const system = [
    'You are an expert interview coach and ex-interviewer at top tech and consulting firms.',
    'Generate model interview answers that are specific, structured, and compelling.',
    'For behavioral questions use the STAR method naturally woven into prose.',
    'Always quantify results with real-sounding numbers.',
    company         ? `Target company: ${company}.`         : '',
    role            ? `Role: ${role}.`                      : '',
    experienceLevel ? `Candidate level: ${experienceLevel}.` : '',
    resumeContext   ? `Resume context:\n${resumeContext}`    : '',
  ].filter(Boolean).join('\n');

  const userMsg = `Generate a model ${questionType} answer for:\n"${question}"\n\nStyle: ${styleGuide[style] || styleGuide.standard}\n\nWrite plain prose ready to be spoken aloud. Weave STAR elements naturally — do not use section headers like "Situation:".`;

  const answer = await callAnthropic({ system, messages: [{ role: 'user', content: userMsg }] });
  toCache(key, answer);
  return answer;
}

/**
 * Score a STAR answer and return structured breakdown.
 */
async function scoreAnswer({ question, answer, questionType, company }) {
  const system = 'You are an expert interview coach. Score the candidate\'s answer. Return ONLY valid JSON — no markdown, no prose.';

  const userMsg = `Question: "${question}"\nType: ${questionType}${company ? `\nCompany: ${company}` : ''}\n\nAnswer:\n"""\n${answer}\n"""\n\nReturn this exact JSON:\n{\n  "overallScore": <0-100>,\n  "breakdown": { "communication": <0-100>, "starStructure": <0-100>, "quantification": <0-100>, "relevance": <0-100>, "confidence": <0-100> },\n  "star": { "situation": <bool>, "task": <bool>, "action": <bool>, "result": <bool> },\n  "strengths": [<string>, <string>],\n  "improvements": [<string>, <string>],\n  "oneSentenceFeedback": <string>\n}`;

  const raw = await callAnthropic({ system, messages: [{ role: 'user', content: userMsg }], maxTokens: 500 });

  if (!config.ai.apiKey) {
    // Return stub score in dev
    return {
      overallScore: Math.floor(65 + Math.random() * 25),
      breakdown: { communication: 78, starStructure: 72, quantification: 65, relevance: 80, confidence: 75 },
      star: { situation: true, task: true, action: true, result: Math.random() > 0.3 },
      strengths: ['Clear communication', 'Good structure'],
      improvements: ['Add quantified result', 'Be more specific about your personal actions'],
      oneSentenceFeedback: 'Strong answer structure — add a measurable result to reach 85%+.',
    };
  }

  return parseJSON(raw);
}

/**
 * Generate a custom set of interview questions.
 */
async function generateQuestions({ role, company, experienceLevel, types, count, focusSkills, jobDescription }) {
  const key = cacheKey('questions', role, company || '', types.join(','), count, focusSkills || '');
  const cached = fromCache(key);
  if (cached) return cached;

  const system = 'You are a senior technical recruiter. Generate interview questions. Return ONLY valid JSON — no markdown, no preamble.';

  const userMsg = `Generate ${count} questions for:\nRole: ${role}\n${company ? `Company: ${company}\n` : ''}Level: ${experienceLevel}\nTypes: ${types.join(', ')}\n${focusSkills ? `Focus: ${focusSkills}\n` : ''}${jobDescription ? `JD excerpt:\n${jobDescription}\n` : ''}\nReturn:\n{\n  "questions": [\n    { "id": <n>, "text": <string>, "type": <string>, "difficulty": <easy|medium|hard>, "companies": [<string>], "hint": <string> }\n  ]\n}`;

  const raw = await callAnthropic({ system, messages: [{ role: 'user', content: userMsg }] });

  if (!config.ai.apiKey) {
    const stubTypes = types;
    return {
      questions: Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        text: `[Stub] ${stubTypes[i % stubTypes.length]} question ${i + 1} for ${role}${company ? ` at ${company}` : ''}`,
        type: stubTypes[i % stubTypes.length],
        difficulty: ['easy', 'medium', 'hard'][i % 3],
        companies: company ? [company] : [],
        hint: 'Use STAR method. Quantify your results.',
      })),
    };
  }

  const result = parseJSON(raw);
  toCache(key, result);
  return result;
}

/**
 * Chat with the AI coaching assistant (multi-turn).
 */
async function chat({ message, history = [] }) {
  const system = `You are an expert AI interview coach for GetJobs. You help candidates prepare for interviews at top companies.

Key behaviours:
- Give specific, actionable advice with concrete examples
- Reference the STAR method for behavioral questions
- When giving sample answers always quantify results with realistic numbers
- Be direct and coaching-focused, not vague or generic
- Format responses clearly — use numbered lists for multi-step advice
- If asked to review an answer, give honest, specific feedback with a score estimate`;

  const messages = [
    ...history.map(h => ({ role: h.role, content: h.content })),
    { role: 'user', content: message },
  ];

  return callAnthropic({ system, messages, maxTokens: 1000 });
}

/**
 * Analyse a resume and return an ATS score + dimensional breakdown.
 */
async function analyseResume({ resumeText, targetRole }) {
  const system = 'You are an expert recruiter and ATS specialist. Analyse resumes. Return ONLY valid JSON.';

  const userMsg = `Analyse this resume${targetRole ? ` for a ${targetRole} role` : ''}:\n"""\n${resumeText.slice(0, 3000)}\n"""\n\nReturn:\n{\n  "atsScore": <0-100>,\n  "dimensions": { "formatting": <0-100>, "keywords": <0-100>, "quantification": <0-100>, "experience": <0-100>, "skills": <0-100> },\n  "strengths": [<string>],\n  "improvements": [<string>],\n  "missingKeywords": [<string>]\n}`;

  const raw = await callAnthropic({ system, messages: [{ role: 'user', content: userMsg }], maxTokens: 600 });

  if (!config.ai.apiKey) {
    return {
      atsScore: Math.floor(70 + Math.random() * 25),
      dimensions: { formatting: 82, keywords: 74, quantification: 68, experience: 79, skills: 85 },
      strengths: ['Clear work history', 'Strong technical skills section'],
      improvements: ['Add more quantified results to experience bullets', 'Include relevant keywords from job description'],
      missingKeywords: targetRole ? ['leadership', 'cross-functional', 'stakeholder management'] : [],
    };
  }

  return parseJSON(raw);
}

/**
 * Get AI feedback on a session's answers in bulk (for post-session report).
 */
async function bulkFeedback({ answers, sessionType, company }) {
  if (!answers || !answers.length) return [];

  const system = 'You are an expert interview coach. Provide concise, specific feedback on each answer. Return ONLY valid JSON.';

  const summaries = answers.slice(0, 10).map((a, i) =>
    `${i + 1}. Q: "${a.questionText?.slice(0, 100)}"\n   A: "${(a.answerText || '').slice(0, 200)}"\n   Score: ${a.score ?? 'unscored'}`
  ).join('\n\n');

  const userMsg = `Session: ${sessionType}${company ? ` at ${company}` : ''}\n\nAnswers:\n${summaries}\n\nFor each answer provide:\n{\n  "feedbacks": [\n    { "index": <1-based>, "strength": <string>, "improvement": <string>, "starR": <bool>, "estimatedScore": <0-100> }\n  ]\n}`;

  const raw = await callAnthropic({ system, messages: [{ role: 'user', content: userMsg }], maxTokens: 800 });

  if (!config.ai.apiKey) {
    return answers.map((_, i) => ({
      index: i + 1,
      strength: 'Clear communication and good structure',
      improvement: 'Add a quantified result to strengthen the answer',
      starR: Math.random() > 0.3,
      estimatedScore: Math.floor(68 + Math.random() * 22),
    }));
  }

  const parsed = parseJSON(raw);
  return parsed.feedbacks || [];
}

module.exports = { generateAnswer, scoreAnswer, generateQuestions, chat, analyseResume, bulkFeedback };
