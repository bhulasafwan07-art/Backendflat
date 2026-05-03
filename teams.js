'use strict';

const { Router } = require('express');
const { z } = require('zod');
const { authenticate, validate, requirePlan } = require('./middleware');
const { ApiError } = require('./errorHandler');
const db = require('./db');

const router = Router();
router.use(authenticate, requirePlan('teams'));

const createTeamSchema = z.object({
  name:         z.string().min(1).max(100),
  description:  z.string().max(500).optional(),
  seats:        z.number().int().min(1).max(500).default(5),
});

const inviteSchema = z.object({
  email: z.string().email(),
  role:  z.enum(['member','manager']).default('member'),
});

// GET /teams/me
router.get('/me', async (req, res, next) => {
  try {
    const membership = await db.findOne('team_members', m => m.userId === req.user.userId);
    if (!membership) return res.json({ team: null });
    const team = await db.findById('teams', membership.teamId);
    res.json({ team, role: membership.role });
  } catch (err) { next(err); }
});

// POST /teams
router.post('/', validate(createTeamSchema), async (req, res, next) => {
  try {
    const existing = await db.findOne('team_members', m => m.userId === req.user.userId);
    if (existing) throw ApiError.conflict('You are already a member of a team.');

    const team = await db.insert('teams', {
      ...req.body,
      ownerId:     req.user.userId,
      membersUsed: 1,
    });
    await db.insert('team_members', {
      teamId:    team.id,
      userId:    req.user.userId,
      role:      'owner',
      joinedAt:  new Date().toISOString(),
    });
    res.status(201).json({ team });
  } catch (err) { next(err); }
});

// GET /teams/:id/members
router.get('/:id/members', async (req, res, next) => {
  try {
    const members = await db.findMany('team_members', m => m.teamId === req.params.id);
    const withUsers = await Promise.all(members.map(async m => {
      const user = await db.findById('users', m.userId);
      return { ...m, user: user ? { id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl } : null };
    }));
    res.json({ members: withUsers });
  } catch (err) { next(err); }
});

// POST /teams/:id/invite
router.post('/:id/invite', validate(inviteSchema), async (req, res, next) => {
  try {
    const team = await db.findById('teams', req.params.id);
    if (!team) throw ApiError.notFound('Team not found.');
    if (team.ownerId !== req.user.userId) throw ApiError.forbidden('Only the team owner can invite members.');

    const { email, role } = req.body;
    const invitedUser = await db.findOne('users', u => u.email === email.toLowerCase());
    if (!invitedUser) throw ApiError.notFound(`No account found for ${email}.`);

    const alreadyMember = await db.findOne('team_members', m => m.userId === invitedUser.id);
    if (alreadyMember) throw ApiError.conflict('User is already a team member.');

    await db.insert('team_members', {
      teamId: team.id, userId: invitedUser.id, role, joinedAt: new Date().toISOString(),
    });
    await db.update('teams', team.id, { membersUsed: (team.membersUsed || 0) + 1 });

    console.log(`[TEAMS] Invited ${email} to team ${team.name}`);
    res.json({ message: `${email} added to ${team.name}.` });
  } catch (err) { next(err); }
});

// DELETE /teams/:id/members/:userId
router.delete('/:id/members/:userId', async (req, res, next) => {
  try {
    const team = await db.findById('teams', req.params.id);
    if (!team) throw ApiError.notFound();
    if (team.ownerId !== req.user.userId && req.params.userId !== req.user.userId) {
      throw ApiError.forbidden('Insufficient permissions.');
    }
    const member = await db.findOne('team_members', m => m.teamId === req.params.id && m.userId === req.params.userId);
    if (!member) throw ApiError.notFound('Member not found.');
    await db.remove('team_members', member.id);
    await db.update('teams', team.id, { membersUsed: Math.max(0, (team.membersUsed||1) - 1) });
    res.json({ message: 'Member removed.' });
  } catch (err) { next(err); }
});

// GET /teams/:id/analytics
router.get('/:id/analytics', async (req, res, next) => {
  try {
    const team = await db.findById('teams', req.params.id);
    if (!team) throw ApiError.notFound();
    const members = await db.findMany('team_members', m => m.teamId === req.params.id);

    const memberStats = await Promise.all(members.map(async m => {
      const user = await db.findById('users', m.userId);
      const sessions = await db.findMany('sessions', s => s.userId === m.userId && s.status === 'completed');
      const scores = sessions.map(s => s.overallScore).filter(s => s != null);
      const avg = scores.length ? Math.round(scores.reduce((a,b)=>a+b,0)/scores.length) : null;
      return {
        userId: m.userId, role: m.role,
        name: user?.name, email: user?.email,
        sessionCount: sessions.length,
        averageScore: avg,
        lastActive: sessions[0]?.completedAt || null,
      };
    }));

    memberStats.sort((a,b) => (b.averageScore||0) - (a.averageScore||0));
    res.json({ team, members: memberStats });
  } catch (err) { next(err); }
});

module.exports = router;
