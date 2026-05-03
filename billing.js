'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, validate } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');
const config = require('./config');

const router = Router();

const checkoutSchema = z.object({
  plan:       z.enum(['pro', 'teams']),
  interval:   z.enum(['month', 'year']).default('month'),
  seats:      z.number().int().min(1).max(500).default(1),
  successUrl: z.string().url().optional(),
  cancelUrl:  z.string().url().optional(),
});

// GET /billing/plans — public
router.get('/plans', (req, res) => {
  res.json({
    plans: [
      {
        id: 'free', name: 'Free',
        price: { month: 0, year: 0 },
        sessions: 3, features: ['3 sessions/month','Basic AI coaching','Question bank access'],
      },
      {
        id: 'pro', name: 'Pro',
        price: { month: 19, year: 190 },
        sessions: -1, features: ['Unlimited sessions','Full AI coaching','All question types','Resume analysis','Priority support'],
      },
      {
        id: 'teams', name: 'Teams',
        price: { month: 49, year: 490 },
        sessions: -1, perSeat: true,
        features: ['Everything in Pro','Team dashboard','Custom question banks','SSO','Dedicated CSM'],
      },
    ],
  });
});

// GET /billing/subscription — current user subscription
router.get('/subscription', authenticate, async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound();
    const sub = await db.findOne('subscriptions', s => s.userId === user.id && s.status === 'active');
    res.json({
      plan:  user.plan || 'free',
      subscription: sub || null,
      sessionsUsed:  user.sessionsUsed || 0,
      sessionsLimit: user.sessionsLimit || 3,
    });
  } catch (err) { next(err); }
});

// POST /billing/checkout — create Stripe checkout session
router.post('/checkout', authenticate, validate(checkoutSchema), async (req, res, next) => {
  try {
    const { plan, interval, seats, successUrl, cancelUrl } = req.body;
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound();

    if (!config.stripe.secretKey) {
      // Dev mode: simulate upgrade
      const limits = { pro: -1, teams: -1 };
      await db.update('users', user.id, {
        plan,
        sessionsLimit: limits[plan] || 3,
      });
      await db.insert('subscriptions', {
        userId:   user.id,
        plan,
        interval,
        seats,
        status:   'active',
        amount:   plan === 'pro' ? (interval === 'year' ? 190 : 19) * 100 : (interval === 'year' ? 490 : 49) * seats * 100,
        currency: 'usd',
        currentPeriodStart: new Date().toISOString(),
        currentPeriodEnd:   new Date(Date.now() + (interval === 'year' ? 365 : 30) * 86400000).toISOString(),
        stripeSubscriptionId: 'dev_sub_' + Date.now(),
        stripeCustomerId:     'dev_cus_' + user.id,
      });
      return res.json({
        mode: 'dev',
        message: `Upgraded to ${plan} (dev mode — no Stripe key configured)`,
        redirectUrl: successUrl || '/billing',
      });
    }

    // Production: create real Stripe checkout session
    // This requires stripe npm package: const stripe = require('stripe')(config.stripe.secretKey);
    // const session = await stripe.checkout.sessions.create({ ... });
    // res.json({ checkoutUrl: session.url });
    throw ApiError.internal('Stripe not configured. Set STRIPE_SECRET_KEY in .env');
  } catch (err) { next(err); }
});

// POST /billing/portal — Stripe customer portal
router.post('/portal', authenticate, async (req, res, next) => {
  try {
    if (!config.stripe.secretKey) {
      return res.json({ mode: 'dev', redirectUrl: '/settings' });
    }
    throw ApiError.internal('Stripe not configured.');
  } catch (err) { next(err); }
});

// POST /billing/cancel — cancel subscription
router.post('/cancel', authenticate, async (req, res, next) => {
  try {
    const user = await db.findById('users', req.user.userId);
    if (!user) throw ApiError.notFound();
    const sub = await db.findOne('subscriptions', s => s.userId === user.id && s.status === 'active');
    if (!sub) throw ApiError.badRequest('No active subscription found.');

    await db.update('subscriptions', sub.id, {
      status: 'cancelled',
      cancelledAt: new Date().toISOString(),
    });
    await db.update('users', user.id, { plan: 'free', sessionsLimit: 3, sessionsUsed: 0 });

    res.json({ message: 'Subscription cancelled. Access continues until end of billing period.' });
  } catch (err) { next(err); }
});

// GET /billing/invoices
router.get('/invoices', authenticate, async (req, res, next) => {
  try {
    const subs = await db.findMany('subscriptions', s => s.userId === req.user.userId);
    const invoices = subs.map((s, i) => ({
      id:       `INV-${String(i+1).padStart(4,'0')}`,
      date:     s.createdAt.slice(0,10),
      amount:   (s.amount / 100).toFixed(2),
      currency: s.currency || 'usd',
      plan:     s.plan,
      status:   s.status === 'active' ? 'paid' : s.status,
      pdfUrl:   null,
    }));
    res.json({ invoices });
  } catch (err) { next(err); }
});

module.exports = router;
