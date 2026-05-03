'use strict';

const jwt      = require('jsonwebtoken');
const bcrypt   = require('bcryptjs');
const config   = require('./config');

// ── JWT ─────────────────────────────────────────────────────────────
function signAccess(payload) {
  return jwt.sign(payload, config.auth.jwtSecret, {
    expiresIn: config.auth.jwtExpiresIn,
    issuer: 'getjobs-api',
  });
}

function signRefresh(payload) {
  return jwt.sign(payload, config.auth.jwtRefreshSecret, {
    expiresIn: config.auth.jwtRefreshExpiresIn,
    issuer: 'getjobs-api',
  });
}

function verifyRefresh(token) {
  return jwt.verify(token, config.auth.jwtRefreshSecret);
}

function makeTokenPair(user) {
  const payload = {
    userId: user.id,
    email:  user.email,
    plan:   user.plan  || 'free',
    role:   user.role  || 'user',
  };
  return {
    accessToken:  signAccess(payload),
    refreshToken: signRefresh({ userId: user.id }),
    expiresIn:    config.auth.jwtExpiresIn,
  };
}

// ── Password ────────────────────────────────────────────────────────
async function hashPassword(plain) {
  return bcrypt.hash(plain, config.auth.bcryptRounds);
}

async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// ── OTP (6-digit numeric) ────────────────────────────────────────────
function generateOTP() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

module.exports = { signAccess, signRefresh, verifyRefresh, makeTokenPair, hashPassword, verifyPassword, generateOTP };
