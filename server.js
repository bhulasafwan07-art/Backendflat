'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const { v4: uuidv4 } = require('uuid');

const config = require('./config');
const { errorHandler, notFound } = require('./errorHandler');

const authRoutes      = require('./auth');
const userRoutes      = require('./users');
const sessionRoutes   = require('./sessions');
const questionRoutes  = require('./questions');
const aiRoutes        = require('./ai');
const resumeRoutes    = require('./resumes');
const billingRoutes   = require('./billing');
const analyticsRoutes = require('./analytics');
const companiesRoutes = require('./companies');
const teamsRoutes     = require('./teams');
const webhookRoutes   = require('./webhooks');

const app = express();
app.set('trust proxy', 1);

app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: '*', credentials: true, methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'], allowedHeaders: ['Content-Type','Authorization','X-Request-ID'] }));

// Request ID
app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || uuidv4();
  res.setHeader('X-Request-ID', req.id);
  next();
});

if (process.env.NODE_ENV !== 'test') app.use(morgan('combined'));

app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use(rateLimit({ windowMs: 900000, max: 100, standardHeaders: true, legacyHeaders: false, skip: (req) => req.url === '/health' || req.url === '/' }));

// ROOT route — fixes "Not Found" on Render
app.get('/', (req, res) => {
  res.json({
    name: 'GetJobs API',
    version: '1.0.0',
    status: 'running ✅',
    environment: process.env.NODE_ENV || 'production',
    endpoints: {
      health:    '/health',
      auth:      '/api/v1/auth',
      sessions:  '/api/v1/sessions',
      questions: '/api/v1/questions',
      ai:        '/api/v1/ai',
      analytics: '/api/v1/analytics',
      billing:   '/api/v1/billing',
      companies: '/api/v1/companies',
    },
    timestamp: new Date().toISOString(),
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() });
});

app.get('/api/v1', (req, res) => {
  res.json({ message: 'GetJobs API v1 — see / for all endpoints' });
});

const api = '/api/v1';
app.use(`${api}/auth`,      authRoutes);
app.use(`${api}/users`,     userRoutes);
app.use(`${api}/sessions`,  sessionRoutes);
app.use(`${api}/questions`, questionRoutes);
app.use(`${api}/ai`,        aiRoutes);
app.use(`${api}/resumes`,   resumeRoutes);
app.use(`${api}/billing`,   billingRoutes);
app.use(`${api}/analytics`, analyticsRoutes);
app.use(`${api}/companies`, companiesRoutes);
app.use(`${api}/teams`,     teamsRoutes);
app.use('/webhooks',        webhookRoutes);

app.use(notFound);
app.use(errorHandler);

if (require.main === module) {
  const PORT = parseInt(process.env.PORT || '10000', 10);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n🚀 GetJobs API running on port ${PORT}`);
    console.log(`   http://0.0.0.0:${PORT}\n`);
  });
}

module.exports = app;
