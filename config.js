'use strict';
require('dotenv').config();

function required(key) {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

function optional(key, fallback) {
  return process.env[key] ?? fallback;
}

const config = {
  env: optional('NODE_ENV', 'development'),
  isDev: optional('NODE_ENV', 'development') === 'development',
  isProd: optional('NODE_ENV', 'development') === 'production',

  server: {
    port: parseInt(optional('PORT', '3001'), 10),
    apiVersion: optional('API_VERSION', 'v1'),
  },

  db: {
    url: optional('DATABASE_URL', 'postgresql://postgres:password@localhost:5432/getjobs_dev'),
    poolMin: parseInt(optional('DB_POOL_MIN', '2'), 10),
    poolMax: parseInt(optional('DB_POOL_MAX', '10'), 10),
  },

  auth: {
    jwtSecret: optional('JWT_SECRET', 'dev-jwt-secret-change-in-prod'),
    jwtExpiresIn: optional('JWT_EXPIRES_IN', '7d'),
    jwtRefreshSecret: optional('JWT_REFRESH_SECRET', 'dev-refresh-secret'),
    jwtRefreshExpiresIn: optional('JWT_REFRESH_EXPIRES_IN', '30d'),
    bcryptRounds: parseInt(optional('BCRYPT_ROUNDS', '12'), 10),
  },

  ai: {
    apiKey: optional('ANTHROPIC_API_KEY', ''),
    model: optional('ANTHROPIC_MODEL', 'claude-sonnet-4-20250514'),
    maxTokens: parseInt(optional('AI_MAX_TOKENS', '1024'), 10),
    timeoutMs: parseInt(optional('AI_TIMEOUT_MS', '15000'), 10),
  },

  email: {
    apiKey: optional('POSTMARK_API_KEY', ''),
    from: optional('EMAIL_FROM', 'noreply@getjobs.io'),
    fromName: optional('EMAIL_FROM_NAME', 'GetJobs'),
  },

  stripe: {
    secretKey: optional('STRIPE_SECRET_KEY', ''),
    webhookSecret: optional('STRIPE_WEBHOOK_SECRET', ''),
    proPriceId: optional('STRIPE_PRO_PRICE_ID', ''),
    teamsPriceId: optional('STRIPE_TEAMS_PRICE_ID', ''),
  },

  s3: {
    bucket: optional('S3_BUCKET', 'getjobs-resumes'),
    region: optional('S3_REGION', 'us-east-1'),
    accessKeyId: optional('S3_ACCESS_KEY_ID', ''),
    secretAccessKey: optional('S3_SECRET_ACCESS_KEY', ''),
    endpoint: optional('S3_ENDPOINT', ''),
  },

  redis: {
    url: optional('REDIS_URL', 'redis://localhost:6379'),
  },

  cors: {
    origins: optional('CORS_ORIGINS', 'http://localhost:5173').split(',').map(s => s.trim()),
  },

  rateLimit: {
    windowMs: parseInt(optional('RATE_LIMIT_WINDOW_MS', '900000'), 10),
    max: parseInt(optional('RATE_LIMIT_MAX', '100'), 10),
    aiMax: parseInt(optional('AI_RATE_LIMIT_MAX', '20'), 10),
  },

  log: {
    level: optional('LOG_LEVEL', 'debug'),
    format: optional('LOG_FORMAT', 'combined'),
  },
};

module.exports = config;
