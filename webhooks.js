'use strict';

const { Router } = require('express');
const { ApiError } = require('./errorHandler');
const db = require('./db');
const config = require('./config');

const router = Router();

// POST /webhooks/stripe
// Body is raw (mounted before json parser in server.js)
router.post('/stripe', async (req, res, next) => {
  try {
    const sig = req.headers['stripe-signature'];
    if (!sig) throw ApiError.badRequest('Missing stripe-signature header.');

    let event;
    if (!config.stripe.secretKey) {
      // Dev mode: parse body directly
      event = JSON.parse(req.body.toString());
    } else {
      // Production: verify signature
      // const stripe = require('stripe')(config.stripe.secretKey);
      // event = stripe.webhooks.constructEvent(req.body, sig, config.stripe.webhookSecret);
      throw ApiError.internal('Stripe not configured.');
    }

    console.log(`[WEBHOOK] Stripe event: ${event.type}`);

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const userId = session.metadata?.userId;
        const plan   = session.metadata?.plan || 'pro';
        if (userId) {
          await db.update('users', userId, {
            plan,
            sessionsLimit: -1,
            stripeCustomerId: session.customer,
          });
          console.log(`[WEBHOOK] Upgraded user ${userId} to ${plan}`);
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const user = await db.findOne('users', u => u.stripeCustomerId === sub.customer);
        if (user) {
          await db.update('users', user.id, { plan: 'free', sessionsLimit: 3 });
          const dbSub = await db.findOne('subscriptions', s => s.stripeSubscriptionId === sub.id);
          if (dbSub) await db.update('subscriptions', dbSub.id, { status: 'cancelled', cancelledAt: new Date().toISOString() });
          console.log(`[WEBHOOK] Downgraded user ${user.id} to free`);
        }
        break;
      }

      case 'invoice.payment_succeeded': {
        console.log(`[WEBHOOK] Payment succeeded for customer ${event.data.object.customer}`);
        break;
      }

      case 'invoice.payment_failed': {
        const inv = event.data.object;
        const user = await db.findOne('users', u => u.stripeCustomerId === inv.customer);
        if (user) {
          console.log(`[WEBHOOK] Payment failed for user ${user.id} — would send dunning email`);
        }
        break;
      }
    }

    res.json({ received: true });
  } catch (err) {
    if (err.type === 'StripeSignatureVerificationError') {
      return res.status(400).json({ error: 'Invalid Stripe signature.' });
    }
    next(err);
  }
});

module.exports = router;
