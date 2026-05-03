'use strict';

// Re-export everything from the consolidated middleware index
// so routes can import from either path interchangeably
const {
  requestId,
  authenticate,
  optionalAuth,
  requireRole,
  requirePlan,
  validate,
} = require('./middleware');

module.exports = {
  requestId,
  authenticate,
  optionalAuth,
  requireRole,
  requirePlan,
  validate,
};
