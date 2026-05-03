'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { optionalAuth, authenticate, validate, requireRole } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();

const listSchema = z.object({
  page:     z.coerce.number().int().min(1).default(1),
  limit:    z.coerce.number().int().min(1).max(50).default(12),
  industry: z.string().optional(),
  search:   z.string().max(100).optional(),
}).passthrough();

// GET /companies
router.get('/', optionalAuth, validate(listSchema, 'query'), async (req, res, next) => {
  try {
    const { page, limit, industry, search } = req.query;
    let companies = await db.findMany('companies', c => {
      if (industry && c.industry !== industry) return false;
      if (search) {
        const s = search.toLowerCase();
        if (!c.name.toLowerCase().includes(s)) return false;
      }
      return true;
    });
    companies.sort((a,b) => a.name.localeCompare(b.name));
    res.json(db.paginate(companies, page, limit));
  } catch (err) { next(err); }
});

// GET /companies/:slug
router.get('/:slug', optionalAuth, async (req, res, next) => {
  try {
    const company = await db.findOne('companies', c => c.slug === req.params.slug);
    if (!company) throw ApiError.notFound('Company not found.');
    res.json({ company });
  } catch (err) { next(err); }
});

// GET /companies/:slug/questions
router.get('/:slug/questions', optionalAuth, async (req, res, next) => {
  try {
    const company = await db.findOne('companies', c => c.slug === req.params.slug);
    if (!company) throw ApiError.notFound('Company not found.');
    const questions = await db.findMany('questions', q =>
      q.isPublic && (q.companies||[]).includes(company.name)
    );
    questions.sort(() => Math.random() - 0.5); // shuffle
    res.json({ company: company.name, questions: questions.slice(0, 20) });
  } catch (err) { next(err); }
});

// GET /companies/meta/industries
router.get('/meta/industries', async (req, res, next) => {
  try {
    const companies = await db.findMany('companies', () => true);
    const industries = [...new Set(companies.map(c => c.industry).filter(Boolean))].sort();
    res.json({ industries });
  } catch (err) { next(err); }
});

module.exports = router;
