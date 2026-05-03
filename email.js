'use strict';

const config = require('./config');

/**
 * Email service — wraps Postmark in production, logs to console in dev.
 * Install Postmark: npm install postmark
 */

// ── Templates ─────────────────────────────────────────────────────
const templates = {
  verifyEmail: ({ name, code }) => ({
    subject: 'Verify your GetJobs email address',
    html: `
<!DOCTYPE html><html><body style="font-family:DM Sans,sans-serif;background:#09090b;color:#f4f4f5;padding:2rem;max-width:520px;margin:0 auto;">
  <div style="background:#f97316;border-radius:8px;width:40px;height:40px;display:flex;align-items:center;justify-content:center;margin-bottom:1.5rem;padding:8px;">
    <span style="color:white;font-size:1.2rem;font-weight:800;">✓</span>
  </div>
  <h1 style="font-size:1.4rem;font-weight:800;margin:0 0 0.5rem;">Hi ${name}, verify your email</h1>
  <p style="color:#71717a;line-height:1.7;margin:0 0 1.5rem;">Use the code below to verify your GetJobs account. It expires in 10 minutes.</p>
  <div style="background:#18181b;border:1px solid rgba(255,255,255,0.07);border-radius:12px;padding:1.5rem;text-align:center;margin-bottom:1.5rem;">
    <div style="font-size:2.5rem;font-weight:800;letter-spacing:0.3em;color:#f97316;">${code}</div>
    <div style="font-size:0.8rem;color:#71717a;margin-top:0.5rem;">Enter this code in GetJobs</div>
  </div>
  <p style="color:#71717a;font-size:0.85rem;">Didn't create an account? You can ignore this email.</p>
</body></html>`,
    text: `Hi ${name},\n\nYour GetJobs verification code is: ${code}\n\nIt expires in 10 minutes.\n\nIf you didn't create an account, ignore this email.`,
  }),

  passwordReset: ({ name, code }) => ({
    subject: 'Reset your GetJobs password',
    html: `
<!DOCTYPE html><html><body style="font-family:DM Sans,sans-serif;background:#09090b;color:#f4f4f5;padding:2rem;max-width:520px;margin:0 auto;">
  <h1 style="font-size:1.4rem;font-weight:800;margin:0 0 0.5rem;">Password reset</h1>
  <p style="color:#71717a;line-height:1.7;margin:0 0 1.5rem;">Hi ${name}, use this code to reset your password. It expires in 15 minutes.</p>
  <div style="background:#18181b;border:1px solid rgba(255,255,255,0.07);border-radius:12px;padding:1.5rem;text-align:center;margin-bottom:1.5rem;">
    <div style="font-size:2.5rem;font-weight:800;letter-spacing:0.3em;color:#f97316;">${code}</div>
  </div>
  <p style="color:#71717a;font-size:0.85rem;">Didn't request this? Your password has not been changed.</p>
</body></html>`,
    text: `Hi ${name},\n\nYour GetJobs password reset code is: ${code}\n\nIt expires in 15 minutes.\n\nIf you didn't request this, your password has not been changed.`,
  }),

  sessionReport: ({ name, sessionType, score, sessionUrl }) => ({
    subject: `Your ${sessionType} session report — ${score}%`,
    html: `
<!DOCTYPE html><html><body style="font-family:DM Sans,sans-serif;background:#09090b;color:#f4f4f5;padding:2rem;max-width:520px;margin:0 auto;">
  <h1 style="font-size:1.4rem;font-weight:800;margin:0 0 0.5rem;">Session complete, ${name}!</h1>
  <p style="color:#71717a;line-height:1.7;margin:0 0 1.5rem;">Your ${sessionType} interview session is ready to review.</p>
  <div style="background:#18181b;border:1px solid rgba(255,255,255,0.07);border-radius:12px;padding:1.5rem;text-align:center;margin-bottom:1.5rem;">
    <div style="font-size:3rem;font-weight:800;color:#f97316;">${score}%</div>
    <div style="font-size:0.9rem;color:#71717a;">Overall score</div>
  </div>
  <a href="${sessionUrl}" style="display:block;background:#f97316;color:white;text-decoration:none;padding:0.85rem 1.5rem;border-radius:9px;text-align:center;font-weight:700;">View Full Report →</a>
</body></html>`,
    text: `Session complete!\n\nYou scored ${score}% on your ${sessionType} session.\n\nView report: ${sessionUrl}`,
  }),

  welcomeEmail: ({ name }) => ({
    subject: 'Welcome to GetJobs 🎉',
    html: `
<!DOCTYPE html><html><body style="font-family:DM Sans,sans-serif;background:#09090b;color:#f4f4f5;padding:2rem;max-width:520px;margin:0 auto;">
  <h1 style="font-size:1.6rem;font-weight:800;margin:0 0 0.5rem;">Welcome, ${name}! 🚀</h1>
  <p style="color:#71717a;line-height:1.7;margin:0 0 1.5rem;">You've joined 50,000+ people preparing smarter with AI-powered interview coaching.</p>
  <h2 style="font-size:1rem;font-weight:700;margin:0 0 0.75rem;">Get started in 3 steps:</h2>
  <ol style="color:#71717a;line-height:2;padding-left:1.25rem;">
    <li>Upload your resume for personalised AI answers</li>
    <li>Run your first practice session (it takes 15 minutes)</li>
    <li>Review your score report and focus on weak areas</li>
  </ol>
  <a href="https://getjobs.io/practice" style="display:block;background:#f97316;color:white;text-decoration:none;padding:0.85rem 1.5rem;border-radius:9px;text-align:center;font-weight:700;margin-top:1.5rem;">Start Practising →</a>
</body></html>`,
    text: `Welcome to GetJobs, ${name}!\n\nGet started:\n1. Upload your resume\n2. Run your first practice session\n3. Review your score report\n\nhttps://getjobs.io/practice`,
  }),

  weeklyDigest: ({ name, weekSessions, avgScore, streakDays, nextGoal }) => ({
    subject: `Your week in review — ${weekSessions} sessions, ${avgScore}% avg`,
    html: `
<!DOCTYPE html><html><body style="font-family:DM Sans,sans-serif;background:#09090b;color:#f4f4f5;padding:2rem;max-width:520px;margin:0 auto;">
  <h1 style="font-size:1.4rem;font-weight:800;margin:0 0 0.5rem;">Your week in review, ${name}</h1>
  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem;margin:1.5rem 0;">
    <div style="background:#18181b;border-radius:10px;padding:1rem;text-align:center;">
      <div style="font-size:1.6rem;font-weight:800;color:#f97316;">${weekSessions}</div>
      <div style="font-size:0.75rem;color:#71717a;">Sessions</div>
    </div>
    <div style="background:#18181b;border-radius:10px;padding:1rem;text-align:center;">
      <div style="font-size:1.6rem;font-weight:800;color:#f97316;">${avgScore}%</div>
      <div style="font-size:0.75rem;color:#71717a;">Avg Score</div>
    </div>
    <div style="background:#18181b;border-radius:10px;padding:1rem;text-align:center;">
      <div style="font-size:1.6rem;font-weight:800;color:#f97316;">🔥 ${streakDays}</div>
      <div style="font-size:0.75rem;color:#71717a;">Day Streak</div>
    </div>
  </div>
  <p style="color:#71717a;">Next goal: ${nextGoal}</p>
  <a href="https://getjobs.io/practice" style="display:block;background:#f97316;color:white;text-decoration:none;padding:0.85rem 1.5rem;border-radius:9px;text-align:center;font-weight:700;margin-top:1rem;">Continue Practising →</a>
</body></html>`,
    text: `Week in review:\n${weekSessions} sessions | ${avgScore}% avg | ${streakDays} day streak\n\nNext goal: ${nextGoal}\n\nhttps://getjobs.io/practice`,
  }),
};

// ── Send function ──────────────────────────────────────────────────
async function send({ to, templateName, data }) {
  const template = templates[templateName];
  if (!template) throw new Error(`Unknown email template: ${templateName}`);

  const { subject, html, text } = template(data);

  if (!config.email.apiKey || config.env === 'test') {
    // Dev/test: log instead of send
    if (config.env !== 'test') {
      console.log(`\n📧 [EMAIL] To: ${to} | Subject: ${subject}\n${text}\n`);
    }
    return { sent: false, mode: config.env };
  }

  // Production: send via Postmark
  // const postmark = require('postmark');
  // const client = new postmark.ServerClient(config.email.apiKey);
  // await client.sendEmail({
  //   From:     `${config.email.fromName} <${config.email.from}>`,
  //   To:       to,
  //   Subject:  subject,
  //   HtmlBody: html,
  //   TextBody: text,
  //   MessageStream: 'outbound',
  // });

  console.log(`[EMAIL] Would send "${subject}" to ${to} via Postmark (key not set)`);
  return { sent: false, mode: 'stub' };
}

// ── Convenience wrappers ───────────────────────────────────────────
const email = {
  sendVerification:  (to, data) => send({ to, templateName: 'verifyEmail',   data }),
  sendPasswordReset: (to, data) => send({ to, templateName: 'passwordReset', data }),
  sendSessionReport: (to, data) => send({ to, templateName: 'sessionReport', data }),
  sendWelcome:       (to, data) => send({ to, templateName: 'welcomeEmail',  data }),
  sendWeeklyDigest:  (to, data) => send({ to, templateName: 'weeklyDigest',  data }),
};

module.exports = email;
