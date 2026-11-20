import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore as AdminFirestore } from 'firebase-admin/firestore';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import {
  FIXED_HOD_EMAIL,
  getAdminServices,
  loadAppletConfig,
} from './adminFirebase.js';
import { createPushRouter, purgeUserNotificationRecords } from './pushService.js';

export { FIXED_HOD_EMAIL, loadAppletConfig };
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export function validatePersonalRecoveryEmail(rawEmail: string): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  const normalized = String(rawEmail || '').trim().toLowerCase();
  const parsed = z.string().email().max(128).safeParse(normalized);
  if (!parsed.success) {
    return {
      valid: false,
      error: 'Enter a valid personal recovery email address (e.g. name@gmail.com).',
    };
  }
  if (/@(sistec|tg)\.com$/i.test(normalized)) {
    return {
      valid: false,
      error: 'Institutional IDs (@sistec.com / @tg.com) cannot be used as a recovery email.',
    };
  }
  if (normalized === FIXED_HOD_EMAIL) {
    return {
      valid: false,
      error: 'The HOD institutional email cannot be used as a Student/TG personal recovery email.',
    };
  }
  return { valid: true, normalized };
}

export function extractOobCodeFromResetLink(resetLink: string): string | null {
  try {
    const parsed = new URL(resetLink);
    const code = parsed.searchParams.get('oobCode');
    return code && code.trim().length > 0 ? code.trim() : null;
  } catch {
    return null;
  }
}

export function maskEmailAddress(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, Math.max(2, local.length - 2)))}@${domain}`;
}

interface MemoryRateEntry {
  timestamps: number[];
}

const memoryRateMap = new Map<string, MemoryRateEntry>();

export function checkSlidingWindowMemoryLimit(
  key: string,
  maxCount: number,
  windowMs = RATE_LIMIT_WINDOW_MS,
  now = Date.now()
): boolean {
  const existing = memoryRateMap.get(key) || { timestamps: [] };
  const recent = existing.timestamps.filter((ts) => now - ts < windowMs);
  if (recent.length >= maxCount) {
    memoryRateMap.set(key, { timestamps: recent });
    return false;
  }
  recent.push(now);
  memoryRateMap.set(key, { timestamps: recent });
  return true;
}

const strongPasswordSchema = z
  .object({
    oobCode: z.string().trim().min(8).max(512),
    newPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128)
      .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
      .regex(/[0-9]/, 'Password must contain at least one digit')
      .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });



export interface EmailProviderStatus {
  configured: boolean;
  provider: 'BREVO' | 'RESEND' | 'SMTP' | null;
  missing: string[];
}

export function getEmailProviderStatus(): EmailProviderStatus {
  const brevoKey = (process.env.BREVO_API_KEY || '').trim();
  if (brevoKey) {
    return { configured: true, provider: 'BREVO', missing: [] };
  }

  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    return { configured: true, provider: 'RESEND', missing: [] };
  }

  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  if (smtpHost && smtpUser && smtpPass) {
    return { configured: true, provider: 'SMTP', missing: [] };
  }

  return {
    configured: false,
    provider: null,
    missing: ['BREVO_API_KEY (or RESEND_API_KEY / SMTP_HOST, SMTP_USER, SMTP_PASS)'],
  };
}

function parseSenderIdentity(): { name: string; email: string; formatted: string } {
  const explicitEmail = (process.env.BREVO_SENDER_EMAIL || '').trim();
  const explicitName = (process.env.BREVO_SENDER_NAME || '').trim();
  const rawFrom = (process.env.EMAIL_FROM || '').trim();

  if (explicitEmail) {
    const name = explicitName || 'SISTec Digital Gate Pass';
    return { name, email: explicitEmail, formatted: `${name} <${explicitEmail}>` };
  }

  if (rawFrom) {
    const angleMatch = rawFrom.match(/^(.+?)\s*<([^>]+)>$/);
    if (angleMatch) {
      const name = angleMatch[1].trim().replace(/^["']|["']$/g, '') || 'SISTec Digital Gate Pass';
      const email = angleMatch[2].trim();
      return { name, email, formatted: `${name} <${email}>` };
    }
    return {
      name: explicitName || 'SISTec Digital Gate Pass',
      email: rawFrom,
      formatted: `${explicitName || 'SISTec Digital Gate Pass'} <${rawFrom}>`,
    };
  }

  if (process.env.SMTP_USER?.trim()) {
    const email = process.env.SMTP_USER.trim();
    const name = explicitName || 'SISTec Digital Gate Pass';
    return { name, email, formatted: `${name} <${email}>` };
  }

  const fallbackEmail = 'no-reply@sistec.ac.in';
  const fallbackName = explicitName || 'SISTec Digital Gate Pass';
  return { name: fallbackName, email: fallbackEmail, formatted: `${fallbackName} <${fallbackEmail}>` };
}

async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  const status = getEmailProviderStatus();
  if (!status.configured) {
    throw new Error('MISSING_EMAIL_CONFIG');
  }

  const sender = parseSenderIdentity();

  if (status.provider === 'BREVO') {
    const brevoKey = (process.env.BREVO_API_KEY || '').trim();
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: {
          name: sender.name,
          email: sender.email,
        },
        to: [{ email: params.to }],
        subject: params.subject,
        textContent: params.text,
        htmlContent: params.html,
      }),
    });

    if (!resp.ok) {
      const errBody = await resp.text();
      throw new Error(`Email delivery rejected by Brevo (${resp.status}): ${errBody}`);
    }
    return;
  }

  if (status.provider === 'RESEND') {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${(process.env.RESEND_API_KEY || '').trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: sender.formatted,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        html: params.html,
      }),
    });

    if (!resp.ok) {
      const errBody = await resp.text();
      throw new Error(`Email delivery rejected by Resend (${resp.status}): ${errBody}`);
    }
    return;
  }

  const port = Number(process.env.SMTP_PORT || '587');
  const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
  const transporter = nodemailer.createTransport({
    host: (process.env.SMTP_HOST || '').trim(),
    port: Number.isFinite(port) ? port : 587,
    secure,
    auth: {
      user: (process.env.SMTP_USER || '').trim(),
      pass: (process.env.SMTP_PASS || '').trim(),
    },
  });

  await transporter.sendMail({
    from: sender.formatted,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });
}

const PROFILE_VERIFY_TTL_MS = 30 * 60 * 1000;
const usedProfileVerifyNonces = new Set<string>();

function getProfileVerifyHmacSecret(): string {
  return (
    (process.env.BREVO_API_KEY || '').trim() ||
    (process.env.RESEND_API_KEY || '').trim() ||
    (process.env.SMTP_PASS || '').trim() ||
    'sistec-gatepass-profile-verify-fallback'
  );
}

function signProfileVerificationToken(payload: {
  uid: string;
  email: string;
  exp: number;
  nonce: string;
}): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getProfileVerifyHmacSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyProfileVerificationToken(token: string): {
  valid: boolean;
  payload?: { uid: string; email: string; exp: number; nonce: string };
  error?: string;
} {
  const parts = token.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, error: 'Malformed verification token.' };
  }
  const [encoded, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getProfileVerifyHmacSecret())
    .update(encoded)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, error: 'Invalid verification link signature.' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      exp?: number;
      nonce?: string;
    };
    if (!parsed.uid || !parsed.email || !parsed.exp || !parsed.nonce) {
      return { valid: false, error: 'Incomplete verification token payload.' };
    }
    if (Date.now() > Number(parsed.exp)) {
      return {
        valid: false,
        error: 'This verification link has expired. Please request a fresh verification link.',
      };
    }
    return {
      valid: true,
      payload: {
        uid: String(parsed.uid),
        email: String(parsed.email).trim().toLowerCase(),
        exp: Number(parsed.exp),
        nonce: String(parsed.nonce),
      },
    };
  } catch {
    return { valid: false, error: 'Could not decode verification token.' };
  }
}

async function enforceFirestoreRateLimit(
  db: AdminFirestore,
  limitId: string,
  scope: 'FORGOT_PASSWORD',
  maxCount: number
): Promise<boolean> {
  const safeId = limitId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const ref = db.collection('recoveryRateLimits').doc(safeId);
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, {
        id: safeId,
        scope,
        count: 1,
        windowStartedAt: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    const data = snap.data()!;
    const windowStartedAt = Number(data.windowStartedAt || 0);
    const count = Number(data.count || 0);

    if (now - windowStartedAt >= RATE_LIMIT_WINDOW_MS) {
      tx.set(ref, {
        id: safeId,
        scope,
        count: 1,
        windowStartedAt: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    if (count >= maxCount) {
      return false;
    }

    tx.update(ref, {
      count: count + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}

function buildAuditDoc(params: {
  actorUid: string;
  actorRole: 'HOD' | 'TG' | 'STUDENT';
  actorName: string;
  action:
    | 'PASSWORD_RESET_REQUESTED'
    | 'PASSWORD_RESET_EMAIL_SENT'
    | 'PASSWORD_RESET_COMPLETED'
    | 'INVALID_RECOVERY_ATTEMPT';
  requestId?: string;
  metadata?: Record<string, unknown>;
}) {
  const id = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  return {
    id,
    payload: {
      id,
      ...(params.requestId ? { requestId: params.requestId } : {}),
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      actorName: params.actorName.slice(0, 100) || 'User',
      action: params.action,
      timestamp: FieldValue.serverTimestamp(),
      ...(params.metadata ? { metadata: params.metadata } : {}),
    },
  };
}

function resolveAppBaseUrl(req: Request): string {
  const envUrl = (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (hostHeader) {
    const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
    return `${protoHeader}://${hostHeader}`;
  }
  const vercelHost = (
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL ||
    'localhost:3000'
  ).trim();
  const proto = vercelHost.startsWith('localhost') ? 'http' : 'https';
  return `${proto}://${vercelHost}`;
}

export function createRecoveryRouter(): Router {
  const router = express.Router();

  // 1. Backend readiness endpoint (zero secrets returned)
  router.get('/status', (_req: Request, res: Response) => {
    const adminRes = getAdminServices();
    const emailStatus = getEmailProviderStatus();
    const missingConfig = [
      ...(adminRes.ok ? [] : adminRes.missingConfig),
      ...emailStatus.missing,
    ];

    res.json({
      ok: adminRes.ok,
      adminSdkConfigured: adminRes.ok,
      emailProviderConfigured: emailStatus.configured,
      emailProvider: emailStatus.provider,
      firebaseLinkResetAvailable: adminRes.ok,
      missingConfig,
    });
  });

function resolveSafeClientOrigin(req: Request, rawRequestedOrigin: string): string {
  const serverBase = resolveAppBaseUrl(req);
  const candidate = rawRequestedOrigin.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(candidate)) {
    return serverBase;
  }

  try {
    const parsedCandidate = new URL(candidate);
    const parsedServer = new URL(serverBase);
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();

    if (
      parsedCandidate.host.toLowerCase() === parsedServer.host.toLowerCase() ||
      (rawHost && parsedCandidate.host.toLowerCase() === rawHost)
    ) {
      return parsedCandidate.origin;
    }
  } catch {
    // Fall back to serverBase
  }
  return serverBase;
}

function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

  // 1B. Send Profile Completion Recovery Email Verification Link via Brevo / external email provider
  router.post('/send-profile-verification', async (req: Request, res: Response) => {
    const emailStatus = getEmailProviderStatus();
    if (!emailStatus.configured) {
      res.status(503).json({
        code: 'MISSING_EMAIL_CONFIG',
        error:
          'External email delivery service is not configured on the server. Contact your system administrator.',
        missingConfig: emailStatus.missing,
      });
      return;
    }

    const rawEmail = String(req.body?.recoveryEmail || '').trim().toLowerCase();
    const emailCheck = validatePersonalRecoveryEmail(rawEmail);
    if (!emailCheck.valid || !emailCheck.normalized) {
      res.status(400).json({ error: emailCheck.error || 'Enter a valid personal recovery email.' });
      return;
    }

    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    let verifiedUid = String(req.body?.uid || '').trim();
    let displayName = String(req.body?.displayName || 'SISTec User').trim().slice(0, 100);
    let loginId = String(req.body?.loginId || '').trim().toLowerCase();

    const adminRes = getAdminServices();
    if (adminRes.ok) {
      if (!idToken) {
        res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
        return;
      }
      try {
        const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
        verifiedUid = decoded.uid;
        loginId = String(decoded.email || loginId).trim().toLowerCase();
        const userSnap = await adminRes.db.collection('users').doc(decoded.uid).get();
        if (userSnap.exists) {
          displayName = String(userSnap.data()?.displayName || displayName);
        }
      } catch (err) {
        res.status(401).json({
          error: err instanceof Error ? err.message : 'Invalid or expired session token.',
        });
        return;
      }
    } else if (!verifiedUid) {
      res.status(400).json({ error: 'Missing user identifier for email verification.' });
      return;
    }

    const memAllowed = checkSlidingWindowMemoryLimit(`profile_verify:${verifiedUid}`, 6);
    if (!memAllowed) {
      res.status(429).json({
        error: 'Too many verification emails requested. Please wait 15 minutes and try again.',
      });
      return;
    }

    const nonce = crypto.randomBytes(12).toString('hex');
    const exp = Date.now() + PROFILE_VERIFY_TTL_MS;
    const token = signProfileVerificationToken({
      uid: verifiedUid,
      email: emailCheck.normalized,
      exp,
      nonce,
    });

    const appBaseUrl = resolveSafeClientOrigin(req, String(req.body?.origin || ''));

    const verifyUrl = `${appBaseUrl}/?recoveryVerify=1&provider=brevo&token=${encodeURIComponent(
      token
    )}&uid=${encodeURIComponent(verifiedUid)}&recoveryEmail=${encodeURIComponent(
      emailCheck.normalized
    )}`;

    const safeDisplayName = escapeEmailHtml(displayName);
    const safeLoginId = escapeEmailHtml(loginId);

    try {
      if (adminRes.ok) {
        await adminRes.db.collection('recoveryChallenges').doc(`pv_${nonce}`).set({
          id: `pv_${nonce}`,
          type: 'PROFILE_EMAIL_VERIFY',
          uid: verifiedUid,
          recoveryEmail: emailCheck.normalized,
          expiresAt: exp,
          used: false,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      await sendTransactionalEmail({
        to: emailCheck.normalized,
        subject: 'SISTec Digital Gate Pass — Verify Your Personal Recovery Email',
        text: [
          `Hello ${displayName},`,
          '',
          `Please verify this personal recovery email for your SISTec Digital Gate Pass profile${
            loginId ? ` (${loginId})` : ''
          }.`,
          '',
          'Open the link below to verify automatically and return to your registration form (valid for 30 minutes):',
          verifyUrl,
          '',
          'Note: This email is used ONLY for password recovery. Always sign in using your institutional login ID.',
        ].join('\n'),
        html: `
          <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
            <h2 style="color: #0b235a;">SISTec Digital Gate Pass — Email Verification</h2>
            <p>Hello <strong>${safeDisplayName}</strong>,</p>
            <p>Confirm this personal recovery email for your SISTec Digital Gate Pass profile${
              safeLoginId ? ` (<code>${safeLoginId}</code>)` : ''
            }.</p>
            <p style="margin: 24px 0;">
              <a href="${verifyUrl}" style="display: inline-block; background: #1768eb; color: #ffffff; text-decoration: none; font-weight: 700; padding: 12px 22px; border-radius: 10px;">
                Verify Recovery Email
              </a>
            </p>
            <p style="font-size: 12px; color: #475569;">
              If the button does not open automatically, click or open this link in your browser:<br/>
              <a href="${verifyUrl}" style="word-break: break-all; color: #1d4ed8;">${verifyUrl}</a>
            </p>
            <p style="font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px;">
              This link expires in 30 minutes. Always sign in using your institutional ID, not your personal recovery email.
            </p>
          </div>
        `,
      });

      res.json({
        sent: true,
        provider: emailStatus.provider,
        redirectOrigin: appBaseUrl,
        sentTo: emailCheck.normalized,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to send verification email via external provider.',
      });
    }
  });

  // 1C. Verify Profile Completion Recovery Email Token sent via Brevo
  router.post('/verify-profile-token', async (req: Request, res: Response) => {
    const token = String(req.body?.token || '').trim();
    const expectedEmail = String(req.body?.recoveryEmail || '').trim().toLowerCase();
    const expectedUid = String(req.body?.uid || '').trim();

    if (!token) {
      res.status(400).json({ error: 'Missing verification token.' });
      return;
    }

    const check = verifyProfileVerificationToken(token);
    if (!check.valid || !check.payload) {
      res.status(400).json({ error: check.error || 'Invalid or expired verification link.' });
      return;
    }

    const { uid, email, nonce } = check.payload;
    if (expectedEmail && email !== expectedEmail) {
      res.status(400).json({
        error: 'The verification link does not match the entered personal recovery email.',
      });
      return;
    }
    if (expectedUid && uid !== expectedUid) {
      res.status(403).json({
        error: 'This verification link belongs to a different institutional account.',
      });
      return;
    }

    if (usedProfileVerifyNonces.has(nonce)) {
      res.status(400).json({
        error: 'This verification link has already been used. Request a fresh verification link.',
      });
      return;
    }

    const adminRes = getAdminServices();
    if (adminRes.ok) {
      try {
        const ref = adminRes.db.collection('recoveryChallenges').doc(`pv_${nonce}`);
        const snap = await ref.get();
        if (snap.exists && snap.data()?.used === true) {
          res.status(400).json({
            error: 'This verification link has already been used. Request a fresh verification link.',
          });
          return;
        }
        if (snap.exists) {
          await ref.update({
            used: true,
            usedAt: FieldValue.serverTimestamp(),
          });
        }
      } catch {
        // Non-fatal if Firestore check fails; HMAC signature & expiry already validated
      }
    }

    usedProfileVerifyNonces.add(nonce);
    res.json({ ok: true, verifiedEmail: email, uid });
  });

  // 2. Institutional Forgot Password for Students & TGs:
  //    - If Resend/SMTP is configured: sends ?mode=resetPassword&oobCode=... directly to user's verified recoveryEmail.
  //    - If Resend/SMTP is NOT configured: validates confirmRecoveryEmail == user's verified recoveryEmail and issues a single-use challenge so Firebase Auth Email Link sends the verification email directly to the verified personal recoveryEmail.
  router.post('/forgot-password', async (req: Request, res: Response) => {
    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.status(503).json({
        code: adminRes.code,
        error: adminRes.message,
        missingConfig: adminRes.missingConfig,
      });
      return;
    }

    const rawLoginId = String(req.body?.loginId || '').trim().toLowerCase();
    if (!rawLoginId || !z.string().email().max(128).safeParse(rawLoginId).success) {
      res.status(400).json({ error: 'Enter your institutional login ID (e.g. name1234@sistec.com).' });
      return;
    }

    if (rawLoginId === FIXED_HOD_EMAIL) {
      res.status(400).json({
        error: 'HOD accounts must use the built-in Firebase HOD Password Reset.',
      });
      return;
    }

    if (!/@(sistec|tg)\.com$/i.test(rawLoginId)) {
      res.status(400).json({
        error:
          'Enter your institutional login ID (@sistec.com or @tg.com), NOT your personal recovery email.',
      });
      return;
    }

    const emailStatus = getEmailProviderStatus();
    const confirmRecoveryEmailRaw = String(req.body?.confirmRecoveryEmail || '').trim().toLowerCase();

    if (!emailStatus.configured && !confirmRecoveryEmailRaw) {
      res.json({
        accepted: false,
        requiresRecoveryEmailConfirmation: true,
        deliveryMode: 'FIREBASE_EMAIL_LINK',
        message:
          'Enter your registered personal recovery email to confirm ownership and receive a Firebase password recovery verification link.',
      });
      return;
    }

    if (!emailStatus.configured && confirmRecoveryEmailRaw) {
      const checkConfirm = validatePersonalRecoveryEmail(confirmRecoveryEmailRaw);
      if (!checkConfirm.valid) {
        res.status(400).json({ error: checkConfirm.error });
        return;
      }
    }

    const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown')
      .split(',')[0]
      .trim();

    const memIdAllowed = checkSlidingWindowMemoryLimit(`forgot_id:${rawLoginId}`, 5);
    const memIpAllowed = checkSlidingWindowMemoryLimit(`forgot_ip:${clientIp}`, 15);
    if (!memIdAllowed || !memIpAllowed) {
      res.status(429).json({
        error: 'Too many password reset attempts. Please wait 15 minutes and try again.',
      });
      return;
    }

    const genericSuccessMessage =
      'If the institutional account is eligible for password recovery, reset instructions have been sent to its registered recovery email.';

    try {
      const dbIdAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `forgot_${rawLoginId}`,
        'FORGOT_PASSWORD',
        5
      );
      if (!dbIdAllowed) {
        res.status(429).json({
          error: 'Too many password reset requests for this login ID. Wait 15 minutes and try again.',
        });
        return;
      }

      const usersSnap = await adminRes.db
        .collection('users')
        .where('loginId', '==', rawLoginId)
        .limit(1)
        .get();

      if (usersSnap.empty) {
        if (!emailStatus.configured) {
          res.status(400).json({
            error:
              'The institutional login ID and personal recovery email do not match an eligible verified account.',
          });
          return;
        }
        res.json({ accepted: true, deliveryMode: 'EMAIL_RESET_LINK', message: genericSuccessMessage });
        return;
      }

      const userDoc = usersSnap.docs[0];
      const userData = userDoc.data();
      const uid = userDoc.id;
      const role = String(userData.role || '');

      if (role !== 'STUDENT' && role !== 'TG') {
        res.json({ accepted: true, deliveryMode: 'EMAIL_RESET_LINK', message: genericSuccessMessage });
        return;
      }

      const reqAudit = buildAuditDoc({
        actorUid: uid,
        actorRole: role as 'STUDENT' | 'TG',
        actorName: String(userData.displayName || 'User'),
        action: 'PASSWORD_RESET_REQUESTED',
        metadata: { loginId: rawLoginId },
      });
      await adminRes.db.collection('gatePassAuditEvents').doc(reqAudit.id).set(reqAudit.payload);

      const recoveryEmail = String(userData.recoveryEmail || '').trim().toLowerCase();
      const recoveryCheck = validatePersonalRecoveryEmail(recoveryEmail);
      const isEligible =
        userData.accountStatus === 'ACTIVE' &&
        userData.profileCompleted === true &&
        userData.recoveryEmailVerified === true &&
        recoveryCheck.valid;

      if (!isEligible) {
        const badAudit = buildAuditDoc({
          actorUid: uid,
          actorRole: role as 'STUDENT' | 'TG',
          actorName: String(userData.displayName || 'User'),
          action: 'INVALID_RECOVERY_ATTEMPT',
          metadata: {
            stage: 'FORGOT_PASSWORD',
            reason:
              userData.accountStatus !== 'ACTIVE'
                ? 'ACCOUNT_INACTIVE'
                : userData.profileCompleted !== true
                  ? 'PROFILE_INCOMPLETE'
                  : 'RECOVERY_EMAIL_UNVERIFIED',
          },
        });
        await adminRes.db.collection('gatePassAuditEvents').doc(badAudit.id).set(badAudit.payload);
        if (!emailStatus.configured) {
          res.status(400).json({
            error:
              'This account is not eligible for password recovery (ensure profile registration and recovery email verification are completed).',
          });
          return;
        }
        res.json({ accepted: true, deliveryMode: 'EMAIL_RESET_LINK', message: genericSuccessMessage });
        return;
      }

      // Firebase Email Link path (zero SMTP/Resend needed — requires exact match on registered recoveryEmail)
      if (!emailStatus.configured) {
        if (confirmRecoveryEmailRaw !== recoveryEmail) {
          const mismatchAudit = buildAuditDoc({
            actorUid: uid,
            actorRole: role as 'STUDENT' | 'TG',
            actorName: String(userData.displayName || 'User'),
            action: 'INVALID_RECOVERY_ATTEMPT',
            metadata: {
              stage: 'FORGOT_PASSWORD_LINK_MATCH',
              reason: 'RECOVERY_EMAIL_MISMATCH',
            },
          });
          await adminRes.db
            .collection('gatePassAuditEvents')
            .doc(mismatchAudit.id)
            .set(mismatchAudit.payload);
          res.status(400).json({
            error:
              'The entered email does not match the registered personal recovery email for this institutional account.',
          });
          return;
        }

        const challengeId = `rc_${Date.now()}_${crypto.randomBytes(12).toString('hex')}`;
        await adminRes.db.collection('recoveryChallenges').doc(challengeId).set({
          id: challengeId,
          uid,
          loginId: rawLoginId,
          recoveryEmail,
          expiresAt: Date.now() + 15 * 60 * 1000,
          used: false,
          createdAt: FieldValue.serverTimestamp(),
        });

        res.json({
          accepted: true,
          deliveryMode: 'FIREBASE_EMAIL_LINK',
          challengeId,
          loginId: rawLoginId,
          confirmedRecoveryEmail: recoveryEmail,
          message: `Confirmed match! Sending Firebase verification link exclusively to ${maskEmailAddress(
            recoveryEmail
          )}.`,
        });
        return;
      }

      const firebaseResetUrl = await adminRes.adminAuth.generatePasswordResetLink(rawLoginId);
      const oobCode = extractOobCodeFromResetLink(firebaseResetUrl);
      if (!oobCode) {
        throw new Error('Failed to extract Firebase password reset token.');
      }

      const appBaseUrl = resolveAppBaseUrl(req);
      const appResetLink = `${appBaseUrl}/?mode=resetPassword&oobCode=${encodeURIComponent(oobCode)}`;

      await sendTransactionalEmail({
        to: recoveryEmail,
        subject: 'SISTec Digital Gate Pass — Password Reset Instructions',
        text: [
          `Hello ${String(userData.displayName || 'User')},`,
          '',
          `A password reset was requested for your SISTec Digital Gate Pass institutional login ID: ${rawLoginId}`,
          '',
          `Open the secure link below to set a new password:`,
          appResetLink,
          '',
          'REMINDER: After resetting your password, continue signing in with your institutional ID above — NOT with this personal recovery email.',
        ].join('\n'),
        html: `
          <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
            <h2 style="color: #1e3a8a;">SISTec Digital Gate Pass — Password Reset</h2>
            <p>Hello <strong>${String(userData.displayName || 'User')}</strong>,</p>
            <p>A password reset was requested for your institutional account: <code>${rawLoginId}</code>.</p>
            <p style="margin: 24px 0;">
              <a href="${appResetLink}" style="display: inline-block; background: #1d4ed8; color: #ffffff; text-decoration: none; font-weight: 700; padding: 12px 22px; border-radius: 10px;">
                Reset Institutional Password
              </a>
            </p>
            <p style="font-size: 12px; color: #475569;">
              If the button does not work, copy and paste this link:<br/>
              <span style="word-break: break-all; color: #1d4ed8;">${appResetLink}</span>
            </p>
            <p style="font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px;">
              <strong>Login Reminder:</strong> Your personal recovery email is only for password recovery. Always sign in using <strong>${rawLoginId}</strong>.
            </p>
          </div>
        `,
      });

      const sentAudit = buildAuditDoc({
        actorUid: uid,
        actorRole: role as 'STUDENT' | 'TG',
        actorName: String(userData.displayName || 'User'),
        action: 'PASSWORD_RESET_EMAIL_SENT',
        metadata: {
          loginId: rawLoginId,
          maskedRecoveryEmail: maskEmailAddress(recoveryEmail),
        },
      });
      await adminRes.db.collection('gatePassAuditEvents').doc(sentAudit.id).set(sentAudit.payload);

      res.json({
        accepted: true,
        deliveryMode: 'EMAIL_RESET_LINK',
        message: genericSuccessMessage,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Could not process password recovery request.',
      });
    }
  });

  // 3. Confirm Password Reset using verified Firebase Email Link ID token (zero-SMTP path)
  router.post('/confirm-link-reset', async (req: Request, res: Response) => {
    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.status(503).json({
        code: adminRes.code,
        error: adminRes.message,
        missingConfig: adminRes.missingConfig,
      });
      return;
    }

    const linkResetSchema = z
      .object({
        challengeId: z.string().trim().min(8).max(128),
        recoveryIdToken: z.string().trim().min(20),
        newPassword: z
          .string()
          .min(8, 'Password must be at least 8 characters')
          .max(128)
          .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
          .regex(/[0-9]/, 'Password must contain at least one digit')
          .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
        confirmPassword: z.string(),
      })
      .refine((data) => data.newPassword === data.confirmPassword, {
        message: 'Passwords do not match',
        path: ['confirmPassword'],
      });

    const parsed = linkResetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.errors[0]?.message || 'Invalid password reset request.',
      });
      return;
    }

    const { challengeId, recoveryIdToken, newPassword } = parsed.data;

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(recoveryIdToken);
      const tokenEmail = String(decoded.email || '').trim().toLowerCase();
      if (!tokenEmail || !decoded.email_verified) {
        res.status(403).json({ error: 'Verified personal recovery email token is required.' });
        return;
      }

      const challengeRef = adminRes.db.collection('recoveryChallenges').doc(challengeId);
      const challengeSnap = await challengeRef.get();
      if (!challengeSnap.exists) {
        res.status(400).json({
          error: 'Recovery challenge was not found. Request a new password recovery link.',
        });
        return;
      }

      const challenge = challengeSnap.data()!;
      if (challenge.used === true || Number(challenge.expiresAt || 0) <= Date.now()) {
        res.status(400).json({
          error: 'This password recovery session has expired or was already used.',
        });
        return;
      }

      if (String(challenge.recoveryEmail || '').toLowerCase() !== tokenEmail) {
        res.status(403).json({
          error: 'Verified email does not match the registered personal recovery email.',
        });
        return;
      }

      const uid = String(challenge.uid);
      const loginId = String(challenge.loginId || '').toLowerCase();
      const userRef = adminRes.db.collection('users').doc(uid);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        res.status(403).json({ error: 'User account record not found.' });
        return;
      }

      const userData = userSnap.data()!;
      if (
        (userData.role !== 'STUDENT' && userData.role !== 'TG') ||
        userData.accountStatus !== 'ACTIVE' ||
        userData.profileCompleted !== true ||
        userData.recoveryEmailVerified !== true ||
        String(userData.recoveryEmail || '').toLowerCase() !== tokenEmail
      ) {
        res.status(403).json({ error: 'Account is not eligible for password recovery.' });
        return;
      }

      await adminRes.adminAuth.updateUser(uid, { password: newPassword });
      await adminRes.adminAuth.revokeRefreshTokens(uid);

      const audit = buildAuditDoc({
        actorUid: uid,
        actorRole: userData.role as 'STUDENT' | 'TG',
        actorName: String(userData.displayName || 'User'),
        action: 'PASSWORD_RESET_COMPLETED',
        metadata: {
          loginId,
          method: 'FIREBASE_EMAIL_LINK',
          tokensRevoked: true,
        },
      });

      const batch = adminRes.db.batch();
      batch.update(challengeRef, {
        used: true,
        usedAt: FieldValue.serverTimestamp(),
      });
      batch.update(userRef, {
        mustChangePassword: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(adminRes.db.collection('gatePassAuditEvents').doc(audit.id), audit.payload);
      await batch.commit();

      res.json({ success: true, loginId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update institutional password.',
      });
    }
  });

  // 4. Confirm Password Reset using oobCode -> update Auth password, revoke tokens, audit
  router.post('/confirm-reset', async (req: Request, res: Response) => {
    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.status(503).json({
        code: adminRes.code,
        error: adminRes.message,
        missingConfig: adminRes.missingConfig,
      });
      return;
    }

    const parsed = strongPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.errors[0]?.message || 'Invalid password reset payload.' });
      return;
    }

    const { oobCode, newPassword } = parsed.data;
    const identityToolkitUrl = `https://identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=${encodeURIComponent(
      adminRes.appletConfig.apiKey
    )}`;

    try {
      const checkResp = await fetch(identityToolkitUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oobCode }),
      });
      const checkJson = (await checkResp.json()) as { email?: string; error?: { message?: string } };
      if (!checkResp.ok || !checkJson.email) {
        const reason = checkJson.error?.message || 'INVALID_OOB_CODE';
        res.status(400).json({
          error:
            reason.includes('EXPIRED')
              ? 'This password reset link has expired. Request a new password reset.'
              : 'This password reset link is invalid or has already been used.',
        });
        return;
      }

      const targetEmail = checkJson.email.trim().toLowerCase();
      if (targetEmail === FIXED_HOD_EMAIL) {
        res.status(403).json({ error: 'HOD reset codes cannot be processed through this Student/TG endpoint.' });
        return;
      }

      const authUser = await adminRes.adminAuth.getUserByEmail(targetEmail);
      const userRef = adminRes.db.collection('users').doc(authUser.uid);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        res.status(403).json({ error: 'User account record not found.' });
        return;
      }

      const userData = userSnap.data()!;
      if (
        (userData.role !== 'STUDENT' && userData.role !== 'TG') ||
        userData.accountStatus !== 'ACTIVE' ||
        userData.profileCompleted !== true ||
        userData.recoveryEmailVerified !== true
      ) {
        res.status(403).json({ error: 'Account is not eligible for self-service password recovery.' });
        return;
      }

      const confirmResp = await fetch(identityToolkitUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oobCode, newPassword }),
      });
      const confirmJson = (await confirmResp.json()) as { email?: string; error?: { message?: string } };
      if (!confirmResp.ok) {
        res.status(400).json({
          error: confirmJson.error?.message || 'Could not apply the new password. Please request a fresh link.',
        });
        return;
      }

      await adminRes.adminAuth.revokeRefreshTokens(authUser.uid);

      const audit = buildAuditDoc({
        actorUid: authUser.uid,
        actorRole: userData.role as 'STUDENT' | 'TG',
        actorName: String(userData.displayName || 'User'),
        action: 'PASSWORD_RESET_COMPLETED',
        metadata: {
          loginId: targetEmail,
          tokensRevoked: true,
        },
      });

      const batch = adminRes.db.batch();
      batch.update(userRef, {
        mustChangePassword: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(adminRes.db.collection('gatePassAuditEvents').doc(audit.id), audit.payload);
      await batch.commit();

      res.json({
        success: true,
        loginId: targetEmail,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to complete password reset.',
      });
    }
  });

  // 5. HOD-only Firebase Auth user & server recoveryChallenge permanent purge
  router.post('/purge-auth-user', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const purgeSchema = z.object({
      targetUid: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      expectedRole: z.enum(['STUDENT', 'TG']),
    });
    const parsed = purgeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid target UID or role.' });
      return;
    }

    const { targetUid } = parsed.data;
    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.json({
        success: true,
        authDeleted: false,
        code: adminRes.code,
        reason: adminRes.message,
      });
      return;
    }

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const callerEmail = String(decoded.email || '').trim().toLowerCase();
      const signInProvider = (decoded.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider;
      if (callerEmail !== FIXED_HOD_EMAIL || decoded.email_verified !== true || signInProvider !== 'password') {
        res.status(403).json({
          error: 'Only the verified institutional HOD account may purge user credentials.',
        });
        return;
      }

      if (targetUid === decoded.uid) {
        res.status(400).json({ error: 'Cannot delete the HOD administrator account.' });
        return;
      }

      const [adminDoc, callerUserDoc] = await Promise.all([
        adminRes.db.collection('admins').doc(decoded.uid).get(),
        adminRes.db.collection('users').doc(decoded.uid).get(),
      ]);
      if (!adminDoc.exists || !callerUserDoc.exists || callerUserDoc.data()?.role !== 'HOD') {
        res.status(403).json({ error: 'Authoritative HOD admin verification failed.' });
        return;
      }

      let authDeleted = false;
      try {
        const targetAuthUser = await adminRes.adminAuth.getUser(targetUid);
        if (String(targetAuthUser.email || '').trim().toLowerCase() === FIXED_HOD_EMAIL) {
          res.status(403).json({ error: 'Cannot delete the HOD administrator account.' });
          return;
        }
        await adminRes.adminAuth.deleteUser(targetUid);
        authDeleted = true;
      } catch (authErr: unknown) {
        const code = (authErr as { code?: string })?.code;
        if (code === 'auth/user-not-found') {
          authDeleted = true;
        } else {
          throw authErr;
        }
      }

      // Clean up any server-only recoveryChallenges & notification records bound to this purged UID
      const challengeSnap = await adminRes.db
        .collection('recoveryChallenges')
        .where('uid', '==', targetUid)
        .get();
      if (!challengeSnap.empty) {
        const batch = adminRes.db.batch();
        challengeSnap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
        await batch.commit();
      }
      await purgeUserNotificationRecords(adminRes.db, targetUid).catch(() => 0);

      res.json({
        success: true,
        authDeleted,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to purge Firebase Authentication user.',
      });
    }
  });

  return router;
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  const jsonParser = express.json({ limit: '512kb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, runtime: process.env.VERCEL ? 'vercel' : 'node' });
  });

  app.use('/api/recovery', createRecoveryRouter());
  app.use('/api/push', createPushRouter());

  // Final Express error handler — guarantees every route error returns structured JSON
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = crypto.randomUUID();
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      '[ApiError]',
      JSON.stringify({
        requestId,
        method: req.method,
        path: req.originalUrl || req.url,
        error: detail.slice(0, 300),
      })
    );
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        ok: false,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred. Please try again.',
        error: 'An unexpected server error occurred. Please try again.',
        requestId,
      });
    }
  });

  return app;
}
