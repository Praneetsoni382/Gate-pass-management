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
  enforceSharedRateLimit,
  getAdminServices,
  isProtectedHodEmail,
  loadAppletConfig,
  resolveAuthoritativeHod,
  verifyAuthoritativeHodCaller,
} from './adminFirebase.js';
import type { SharedRateLimitScope } from './adminFirebase.js';
import { createPushRouter, purgeUserNotificationRecords } from './pushService.js';

export { FIXED_HOD_EMAIL, loadAppletConfig };
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const EPHEMERAL_PROFILE_VERIFY_SECRET = crypto.randomBytes(32).toString('hex');

function getSafeClientIp(req: Request): string {
  const raw = String(req.headers['x-forwarded-for'] || req.ip || 'unknown')
    .split(',')[0]
    .trim();
  return raw.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64) || 'unknown';
}

function sendSafeRecoveryError(
  res: Response,
  status: number,
  code: string,
  message: string,
  route: string,
  internalErr?: unknown
): void {
  const requestId = crypto.randomUUID();
  if (internalErr) {
    const raw = internalErr instanceof Error ? internalErr.message : String(internalErr);
    const sanitized = raw
      .replace(/-----BEGIN[\s\S]*?-----END[^-]+-----/g, '[REDACTED_KEY]')
      .slice(0, 260);
    console.error(
      '[RecoveryAPI]',
      JSON.stringify({ requestId, route, status, code, detail: sanitized })
    );
  }
  if (!res.headersSent) {
    res.status(status).json({
      success: false,
      ok: false,
      code,
      error: message,
      message,
      requestId,
    });
  }
}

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
  .strict()
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const sendProfileVerifySchema = z
  .object({
    recoveryEmail: z.string().trim().min(5).max(128),
    uid: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(128).optional()),
    displayName: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(100).optional()),
    loginId: z.preprocess(emptyToUndefined, z.string().trim().min(3).max(128).optional()),
    origin: z.preprocess(emptyToUndefined, z.string().trim().max(256).optional()),
  })
  .strict();

const verifyProfileTokenSchema = z
  .object({
    token: z.string().trim().min(10).max(2048),
    recoveryEmail: z.preprocess(emptyToUndefined, z.string().trim().max(128).optional()),
    uid: z.preprocess(emptyToUndefined, z.string().trim().max(128).optional()),
  })
  .strict();

const forgotPasswordSchema = z
  .object({
    loginId: z.string().trim().min(3).max(128),
    confirmRecoveryEmail: z.preprocess(emptyToUndefined, z.string().trim().max(128).optional()),
  })
  .strict();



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
    (process.env.PROFILE_VERIFY_SECRET || '').trim() ||
    (process.env.BREVO_API_KEY || '').trim() ||
    (process.env.RESEND_API_KEY || '').trim() ||
    (process.env.SMTP_PASS || '').trim() ||
    EPHEMERAL_PROFILE_VERIFY_SECRET
  );
}

type ProfileVerifyTokenPurpose = 'PROFILE_EMAIL_VERIFY' | 'HOD_EMAIL_CHANGE';

function signProfileVerificationToken(payload: {
  uid: string;
  email: string;
  exp: number;
  nonce: string;
  purpose?: ProfileVerifyTokenPurpose;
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
  payload?: {
    uid: string;
    email: string;
    exp: number;
    nonce: string;
    purpose?: ProfileVerifyTokenPurpose;
  };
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
      purpose?: ProfileVerifyTokenPurpose;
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
        ...(parsed.purpose ? { purpose: parsed.purpose } : {}),
      },
    };
  } catch {
    return { valid: false, error: 'Could not decode verification token.' };
  }
}

async function enforceFirestoreRateLimit(
  db: AdminFirestore,
  limitId: string,
  scope: SharedRateLimitScope,
  maxCount: number
): Promise<boolean> {
  return enforceSharedRateLimit(db, limitId, scope, maxCount, RATE_LIMIT_WINDOW_MS);
}

function buildAuditDoc(params: {
  actorUid: string;
  actorRole: 'HOD' | 'TG' | 'STUDENT';
  actorName: string;
  action:
    | 'PASSWORD_RESET_REQUESTED'
    | 'PASSWORD_RESET_EMAIL_SENT'
    | 'PASSWORD_RESET_COMPLETED'
    | 'INVALID_RECOVERY_ATTEMPT'
    | 'HOD_PASSWORD_RESET'
    | 'HOD_PROFILE_UPDATED'
    | 'HOD_EMAIL_CHANGED'
    | 'GUARD_PASSWORD_RESET';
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

    const bodyParsed = sendProfileVerifySchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: 'Invalid email verification request payload.' });
      return;
    }

    const rawEmail = bodyParsed.data.recoveryEmail.trim().toLowerCase();
    const emailCheck = validatePersonalRecoveryEmail(rawEmail);
    if (!emailCheck.valid || !emailCheck.normalized) {
      res.status(400).json({ error: emailCheck.error || 'Enter a valid personal recovery email.' });
      return;
    }

    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    let verifiedUid = String(bodyParsed.data.uid || '').trim();
    let displayName = String(bodyParsed.data.displayName || 'SISTec User').trim().slice(0, 100);
    let loginId = String(bodyParsed.data.loginId || '').trim().toLowerCase();
    const clientIp = getSafeClientIp(req);

    const adminRes = getAdminServices();
    if (adminRes.ok) {
      if (!idToken) {
        res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
        return;
      }
      try {
        const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
        const signInProvider = (decoded.firebase as { sign_in_provider?: string } | undefined)
          ?.sign_in_provider;
        if (signInProvider !== 'password') {
          res.status(403).json({ error: 'Institutional email/password authentication is required.' });
          return;
        }
        verifiedUid = decoded.uid;
        loginId = String(decoded.email || loginId).trim().toLowerCase();
        const userSnap = await adminRes.db.collection('users').doc(decoded.uid).get();
        if (!userSnap.exists || userSnap.data()?.accountStatus !== 'ACTIVE') {
          res.status(403).json({ error: 'Your institutional account is not active.' });
          return;
        }
        displayName = String(userSnap.data()?.displayName || displayName);

        const [uidAllowed, ipAllowed] = await Promise.all([
          enforceFirestoreRateLimit(adminRes.db, `pv_uid_${verifiedUid}`, 'PROFILE_VERIFY', 6),
          enforceFirestoreRateLimit(adminRes.db, `pv_ip_${clientIp}`, 'PROFILE_VERIFY_IP', 12),
        ]);
        if (!uidAllowed || !ipAllowed) {
          res.status(429).json({
            error: 'Too many verification emails requested. Please wait 15 minutes and try again.',
          });
          return;
        }
      } catch {
        res.status(401).json({
          error: 'Invalid or expired session token.',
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

    const appBaseUrl = resolveSafeClientOrigin(req, String(bodyParsed.data.origin || ''));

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
      sendSafeRecoveryError(
        res,
        500,
        'PROFILE_VERIFICATION_EMAIL_FAILED',
        'Failed to send verification email via external provider.',
        'POST /api/recovery/send-profile-verification',
        err
      );
    }
  });

  // 1C. Verify Profile Completion Recovery Email Token sent via Brevo
  router.post('/verify-profile-token', async (req: Request, res: Response) => {
    const bodyParsed = verifyProfileTokenSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: 'Invalid verification token payload.' });
      return;
    }

    const token = bodyParsed.data.token;
    const expectedEmail = String(bodyParsed.data.recoveryEmail || '').trim().toLowerCase();
    const expectedUid = String(bodyParsed.data.uid || '').trim();

    const check = verifyProfileVerificationToken(token);
    if (!check.valid || !check.payload) {
      res.status(400).json({ error: check.error || 'Invalid or expired verification link.' });
      return;
    }
    if (check.payload.purpose && check.payload.purpose !== 'PROFILE_EMAIL_VERIFY') {
      res.status(400).json({ error: 'This verification link is not valid for Student/TG recovery verification.' });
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

    const adminRes = getAdminServices();
    if (adminRes.ok) {
      const authHeader = String(req.headers.authorization || '');
      const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!idToken) {
        res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
        return;
      }

      try {
        const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
        const signInProvider = (decoded.firebase as { sign_in_provider?: string } | undefined)
          ?.sign_in_provider;
        if (signInProvider !== 'password') {
          res.status(403).json({ error: 'Institutional email/password authentication is required.' });
          return;
        }
        if (decoded.uid !== uid) {
          res.status(403).json({ error: 'This verification link belongs to a different institutional account.' });
          return;
        }

        const userSnap = await adminRes.db.collection('users').doc(decoded.uid).get();
        if (!userSnap.exists || userSnap.data()?.accountStatus !== 'ACTIVE') {
          res.status(403).json({ error: 'Your institutional account is not active.' });
          return;
        }

        const challengeRef = adminRes.db.collection('recoveryChallenges').doc(`pv_${nonce}`);
        const txOutcome = await adminRes.db.runTransaction(async (tx) => {
          const snap = await tx.get(challengeRef);
          if (!snap.exists) {
            return { ok: false as const, status: 400, error: 'Verification challenge record not found or expired.' };
          }
          const challenge = snap.data()!;
          if (challenge.used === true) {
            return {
              ok: false as const,
              status: 400,
              error: 'This verification link has already been used. Request a fresh verification link.',
            };
          }
          if (Number(challenge.expiresAt || 0) <= Date.now()) {
            return {
              ok: false as const,
              status: 400,
              error: 'This verification link has expired. Please request a fresh verification link.',
            };
          }
          if (
            String(challenge.uid || '') !== decoded.uid ||
            String(challenge.recoveryEmail || '').toLowerCase() !== email
          ) {
            return {
              ok: false as const,
              status: 403,
              error: 'Verification link ownership or email mismatch.',
            };
          }

          tx.update(challengeRef, {
            used: true,
            usedAt: FieldValue.serverTimestamp(),
          });
          return { ok: true as const };
        });

        if (!txOutcome.ok) {
          res.status(txOutcome.status).json({ error: txOutcome.error });
          return;
        }

        res.json({ ok: true, verifiedEmail: email, uid });
        return;
      } catch {
        res.status(401).json({ error: 'Invalid or expired session token.' });
        return;
      }
    }

    if (usedProfileVerifyNonces.has(nonce)) {
      res.status(400).json({
        error: 'This verification link has already been used. Request a fresh verification link.',
      });
      return;
    }

    usedProfileVerifyNonces.add(nonce);
    res.json({ ok: true, verifiedEmail: email, uid });
  });

  // 1D. HOD-Only: Send Verification Link via Brevo to New HOD Login Email (Old email remains untouched until verified)
  router.post('/send-hod-email-verification', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.status(503).json({
        code: adminRes.code,
        error: adminRes.message,
        missingConfig: adminRes.missingConfig,
      });
      return;
    }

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

    const sendHodEmailVerifySchema = z
      .object({
        newEmail: z.string().trim().email().max(128),
        origin: z.preprocess(emptyToUndefined, z.string().trim().max(256).optional()),
      })
      .strict();

    const bodyParsed = sendHodEmailVerifySchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: 'Enter a valid new email address for the HOD account.' });
      return;
    }

    const cleanNewEmail = bodyParsed.data.newEmail.trim().toLowerCase();
    if (/@(sistec|tg)\.com$/i.test(cleanNewEmail)) {
      res.status(400).json({
        error: 'Student (@sistec.com) and TG (@tg.com) domain IDs cannot be used as the HOD login email.',
      });
      return;
    }

    const clientIp = getSafeClientIp(req);

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }

      if (cleanNewEmail === hodAuth.email) {
        res.status(400).json({ error: 'The new email matches your current active HOD login email.' });
        return;
      }

      const memUidOk = checkSlidingWindowMemoryLimit(`hod_email_change:${hodAuth.uid}`, 6);
      const memIpOk = checkSlidingWindowMemoryLimit(`hod_email_change_ip:${clientIp}`, 12);
      if (!memUidOk || !memIpOk) {
        res.status(429).json({
          error: 'Too many HOD email verification requests. Please wait 15 minutes and try again.',
        });
        return;
      }

      const [uidAllowed, ipAllowed] = await Promise.all([
        enforceFirestoreRateLimit(adminRes.db, `hod_ev_${hodAuth.uid}`, 'HOD_EMAIL_CHANGE', 6),
        enforceFirestoreRateLimit(adminRes.db, `hod_ev_ip_${clientIp}`, 'PROFILE_VERIFY_IP', 12),
      ]);
      if (!uidAllowed || !ipAllowed) {
        res.status(429).json({
          error: 'Too many HOD email verification requests. Please wait 15 minutes and try again.',
        });
        return;
      }

      const existingUsersSnap = await adminRes.db
        .collection('users')
        .where('loginId', '==', cleanNewEmail)
        .limit(5)
        .get();
      if (existingUsersSnap.docs.some((docSnap) => docSnap.id !== hodAuth.uid)) {
        res.status(409).json({
          error: 'This email address is already assigned to another institutional account.',
        });
        return;
      }

      try {
        const existingAuth = await adminRes.adminAuth.getUserByEmail(cleanNewEmail);
        if (existingAuth.uid !== hodAuth.uid) {
          res.status(409).json({
            error: 'This email address is already registered to another user account.',
          });
          return;
        }
      } catch (lookupErr: unknown) {
        const code = (lookupErr as { code?: string })?.code;
        if (code !== 'auth/user-not-found') {
          throw lookupErr;
        }
      }

      const nonce = crypto.randomBytes(12).toString('hex');
      const exp = Date.now() + PROFILE_VERIFY_TTL_MS;
      const token = signProfileVerificationToken({
        uid: hodAuth.uid,
        email: cleanNewEmail,
        exp,
        nonce,
        purpose: 'HOD_EMAIL_CHANGE',
      });

      const appBaseUrl = resolveSafeClientOrigin(req, String(bodyParsed.data.origin || ''));
      const verifyUrl = `${appBaseUrl}/?hodEmailVerify=1&provider=brevo&token=${encodeURIComponent(
        token
      )}&uid=${encodeURIComponent(hodAuth.uid)}&newEmail=${encodeURIComponent(cleanNewEmail)}`;

      await adminRes.db.collection('recoveryChallenges').doc(`hod_email_${nonce}`).set({
        id: `hod_email_${nonce}`,
        type: 'HOD_EMAIL_CHANGE',
        uid: hodAuth.uid,
        loginId: hodAuth.email,
        recoveryEmail: cleanNewEmail,
        expiresAt: exp,
        used: false,
        createdAt: FieldValue.serverTimestamp(),
      });

      const safeDisplayName = escapeEmailHtml(hodAuth.displayName);
      const safeNewEmail = escapeEmailHtml(cleanNewEmail);

      await sendTransactionalEmail({
        to: cleanNewEmail,
        subject: 'SISTec Digital Gate Pass — Verify New HOD Login Email',
        text: [
          `Hello ${hodAuth.displayName},`,
          '',
          `A request was initiated from your HOD Dashboard to change your HOD login email to: ${cleanNewEmail}`,
          '',
          'Your previous HOD email remains active until you complete verification below (valid for 30 minutes):',
          verifyUrl,
          '',
          'Once verified, your new email will be bound to your preserved HOD UID and your old email will lose all HOD access.',
        ].join('\n'),
        html: `
          <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
            <h2 style="color: #0b235a;">SISTec Digital Gate Pass — HOD Email Verification</h2>
            <p>Hello <strong>${safeDisplayName}</strong>,</p>
            <p>Confirm changing your authoritative HOD login email to <strong>${safeNewEmail}</strong>.</p>
            <p style="margin: 24px 0;">
              <a href="${verifyUrl}" style="display: inline-block; background: #1768eb; color: #ffffff; text-decoration: none; font-weight: 700; padding: 12px 22px; border-radius: 10px;">
                Verify &amp; Activate New HOD Email
              </a>
            </p>
            <p style="font-size: 12px; color: #475569;">
              If the button does not open automatically, click or open this link in your browser:<br/>
              <a href="${verifyUrl}" style="word-break: break-all; color: #1d4ed8;">${verifyUrl}</a>
            </p>
            <p style="font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px;">
              This link expires in 30 minutes. Until verified, your existing HOD email continues working normally. Once confirmed, your old email will lose all HOD access and your HOD UID will remain unchanged.
            </p>
          </div>
        `,
      });

      res.json({
        sent: true,
        provider: emailStatus.provider,
        sentTo: cleanNewEmail,
        redirectOrigin: appBaseUrl,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'HOD_EMAIL_VERIFICATION_FAILED',
        'Failed to dispatch HOD verification email.',
        'POST /api/recovery/send-hod-email-verification',
        err
      );
    }
  });

  // 1E. HOD-Only: Confirm Verified Token & Atomically Transfer Same-UID HOD Email (Vanishes Old Email)
  router.post('/confirm-hod-email-change', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.status(503).json({
        code: adminRes.code,
        error: adminRes.message,
        missingConfig: adminRes.missingConfig,
      });
      return;
    }

    const confirmHodEmailSchema = z
      .object({
        token: z.string().trim().min(10).max(2048),
        newEmail: z.string().trim().email().max(128),
      })
      .strict();

    const bodyParsed = confirmHodEmailSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: 'Invalid HOD email confirmation payload.' });
      return;
    }

    const cleanNewEmail = bodyParsed.data.newEmail.trim().toLowerCase();
    if (/@(sistec|tg)\.com$/i.test(cleanNewEmail)) {
      res.status(400).json({
        error: 'Student (@sistec.com) and TG (@tg.com) domain IDs cannot be used as the HOD login email.',
      });
      return;
    }

    const check = verifyProfileVerificationToken(bodyParsed.data.token);
    if (!check.valid || !check.payload || check.payload.purpose !== 'HOD_EMAIL_CHANGE') {
      res.status(400).json({ error: check.error || 'Invalid or expired HOD email verification link.' });
      return;
    }

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }

      if (check.payload.uid !== hodAuth.uid) {
        res.status(403).json({
          error: 'This verification link belongs to a different institutional account.',
        });
        return;
      }

      if (check.payload.email !== cleanNewEmail) {
        res.status(400).json({
          error: 'The verification link does not match the entered new HOD email address.',
        });
        return;
      }

      if (cleanNewEmail === hodAuth.email) {
        res.status(400).json({ error: 'This email is already your active HOD login email.' });
        return;
      }

      const existingUsersSnap = await adminRes.db
        .collection('users')
        .where('loginId', '==', cleanNewEmail)
        .limit(5)
        .get();
      if (existingUsersSnap.docs.some((docSnap) => docSnap.id !== hodAuth.uid)) {
        res.status(409).json({
          error: 'This email address is already assigned to another institutional account.',
        });
        return;
      }

      try {
        const existingAuth = await adminRes.adminAuth.getUserByEmail(cleanNewEmail);
        if (existingAuth.uid !== hodAuth.uid) {
          res.status(409).json({
            error: 'This email address is already registered to another user account.',
          });
          return;
        }
      } catch (lookupErr: unknown) {
        const code = (lookupErr as { code?: string })?.code;
        if (code !== 'auth/user-not-found') {
          throw lookupErr;
        }
      }

      const challengeRef = adminRes.db
        .collection('recoveryChallenges')
        .doc(`hod_email_${check.payload.nonce}`);
      const txOutcome = await adminRes.db.runTransaction(async (tx) => {
        const snap = await tx.get(challengeRef);
        if (!snap.exists) {
          return {
            ok: false as const,
            status: 400,
            error: 'Verification challenge record not found or expired. Request a new link.',
          };
        }
        const challenge = snap.data()!;
        if (challenge.type !== 'HOD_EMAIL_CHANGE') {
          return { ok: false as const, status: 400, error: 'Invalid verification challenge type.' };
        }
        if (challenge.used === true) {
          return {
            ok: false as const,
            status: 400,
            error: 'This verification link has already been used. Request a fresh verification link.',
          };
        }
        if (Number(challenge.expiresAt || 0) <= Date.now()) {
          return {
            ok: false as const,
            status: 400,
            error: 'This verification link has expired. Please request a fresh verification link.',
          };
        }
        if (
          String(challenge.uid || '') !== hodAuth.uid ||
          String(challenge.recoveryEmail || '').trim().toLowerCase() !== cleanNewEmail
        ) {
          return {
            ok: false as const,
            status: 403,
            error: 'Verification link ownership or new email mismatch.',
          };
        }

        tx.update(challengeRef, {
          used: true,
          usedAt: FieldValue.serverTimestamp(),
        });
        return { ok: true as const };
      });

      if (!txOutcome.ok) {
        res.status(txOutcome.status).json({ error: txOutcome.error });
        return;
      }

      // 1. Update Firebase Auth email for the SAME preserved HOD UID
      await adminRes.adminAuth.updateUser(hodAuth.uid, {
        email: cleanNewEmail,
        emailVerified: true,
      });

      // 2. Atomically update admins/primary, admins/{uid}, users/{uid}, purge stale admin docs, and log audit
      const [adminsSnap, primarySnap, userSnap] = await Promise.all([
        adminRes.db.collection('admins').get(),
        adminRes.db.collection('admins').doc('primary').get(),
        adminRes.db.collection('users').doc(hodAuth.uid).get(),
      ]);

      const resolvedDisplayName =
        String(
          userSnap.data()?.displayName || primarySnap.data()?.displayName || hodAuth.displayName
        ).trim() || 'Dr. Vivek Sharma (HOD)';

      const batch = adminRes.db.batch();
      const serverTs = FieldValue.serverTimestamp();

      batch.set(
        adminRes.db.collection('admins').doc('primary'),
        {
          uid: hodAuth.uid,
          email: cleanNewEmail,
          displayName: resolvedDisplayName,
          ...(primarySnap.exists && primarySnap.data()?.createdAt
            ? { createdAt: primarySnap.data()?.createdAt }
            : { createdAt: serverTs }),
          updatedAt: serverTs,
        },
        { merge: true }
      );

      batch.set(
        adminRes.db.collection('admins').doc(hodAuth.uid),
        {
          uid: hodAuth.uid,
          email: cleanNewEmail,
          displayName: resolvedDisplayName,
          updatedAt: serverTs,
        },
        { merge: true }
      );

      adminsSnap.docs.forEach((docSnap) => {
        if (docSnap.id !== 'primary' && docSnap.id !== hodAuth.uid) {
          batch.delete(docSnap.ref);
        }
      });

      batch.update(adminRes.db.collection('users').doc(hodAuth.uid), {
        loginId: cleanNewEmail,
        recoveryEmail: cleanNewEmail,
        recoveryEmailVerified: true,
        updatedAt: serverTs,
      });

      const audit = buildAuditDoc({
        actorUid: hodAuth.uid,
        actorRole: 'HOD',
        actorName: resolvedDisplayName,
        action: 'HOD_EMAIL_CHANGED',
        metadata: {
          newEmail: cleanNewEmail,
          sameUid: true,
          verificationMethod: 'EMAIL_LINK',
        },
      });
      batch.set(adminRes.db.collection('gatePassAuditEvents').doc(audit.id), audit.payload);
      await batch.commit();

      await adminRes.adminAuth.revokeRefreshTokens(hodAuth.uid).catch(() => {});

      res.json({
        ok: true,
        uid: hodAuth.uid,
        newEmail: cleanNewEmail,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'HOD_EMAIL_CHANGE_FAILED',
        'Failed to confirm and update HOD email.',
        'POST /api/recovery/confirm-hod-email-change',
        err
      );
    }
  });

  // 1F. Authoritative HOD Forgot Password (works seamlessly after HOD email changes, zero email enumeration)
  router.post('/hod-forgot-password', async (req: Request, res: Response) => {
    const hodForgotSchema = z
      .object({
        email: z.string().trim().email().max(128),
        origin: z.preprocess(emptyToUndefined, z.string().trim().max(256).optional()),
      })
      .strict();

    const parsed = hodForgotSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }

    const cleanEmail = parsed.data.email.trim().toLowerCase();
    const clientIp = getSafeClientIp(req);
    const neutralMessage =
      'If this email matches the registered institutional HOD account, password reset instructions have been sent.';

    const memIpAllowed = checkSlidingWindowMemoryLimit(`hod_forgot_ip:${clientIp}`, 15);
    const memEmailAllowed = checkSlidingWindowMemoryLimit(`hod_forgot_email:${cleanEmail}`, 6);
    if (!memIpAllowed || !memEmailAllowed) {
      res.status(429).json({
        error: 'Too many password reset requests. Please wait 15 minutes and try again.',
      });
      return;
    }

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.json({
        accepted: false,
        adminSdkConfigured: false,
        code: adminRes.code,
        message: 'Server credentials are not configured on this environment.',
      });
      return;
    }

    try {
      const [dbIpAllowed, dbEmailAllowed] = await Promise.all([
        enforceFirestoreRateLimit(adminRes.db, `hod_forgot_ip_${clientIp}`, 'FORGOT_PASSWORD_IP', 15),
        enforceFirestoreRateLimit(adminRes.db, `hod_forgot_${cleanEmail}`, 'HOD_FORGOT_PASSWORD', 6),
      ]);
      if (!dbIpAllowed || !dbEmailAllowed) {
        res.status(429).json({
          error: 'Too many password reset requests. Please wait 15 minutes and try again.',
        });
        return;
      }

      const hod = await resolveAuthoritativeHod(adminRes.db);
      if (!hod || hod.email !== cleanEmail) {
        res.json({
          accepted: true,
          deliveryMode: 'NEUTRAL',
          message: neutralMessage,
        });
        return;
      }

      const reqAudit = buildAuditDoc({
        actorUid: hod.uid,
        actorRole: 'HOD',
        actorName: hod.displayName,
        action: 'PASSWORD_RESET_REQUESTED',
        metadata: { loginId: hod.email },
      });
      await adminRes.db.collection('gatePassAuditEvents').doc(reqAudit.id).set(reqAudit.payload);

      const emailStatus = getEmailProviderStatus();
      if (!emailStatus.configured) {
        res.json({
          accepted: true,
          deliveryMode: 'FIREBASE_CLIENT_RESET',
          message: neutralMessage,
        });
        return;
      }

      const firebaseResetUrl = await adminRes.adminAuth.generatePasswordResetLink(hod.email);
      const oobCode = extractOobCodeFromResetLink(firebaseResetUrl);
      if (!oobCode) {
        throw new Error('Failed to extract Firebase password reset token.');
      }

      const appBaseUrl = resolveSafeClientOrigin(req, String(parsed.data.origin || ''));
      const appResetLink = `${appBaseUrl}/?mode=resetPassword&oobCode=${encodeURIComponent(oobCode)}`;
      const safeName = escapeEmailHtml(hod.displayName);
      const safeEmail = escapeEmailHtml(hod.email);

      await sendTransactionalEmail({
        to: hod.email,
        subject: 'SISTec Digital Gate Pass — HOD Password Reset',
        text: [
          `Hello ${hod.displayName},`,
          '',
          `A password reset was requested for your HOD account (${hod.email}).`,
          '',
          'Open the secure link below to set a new password:',
          appResetLink,
          '',
          'If you did not request this reset, you can safely ignore this email.',
        ].join('\n'),
        html: `
          <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
            <h2 style="color: #0b235a;">SISTec Digital Gate Pass — HOD Password Reset</h2>
            <p>Hello <strong>${safeName}</strong>,</p>
            <p>A password reset was requested for your HOD account (<code>${safeEmail}</code>).</p>
            <p style="margin: 24px 0;">
              <a href="${appResetLink}" style="display: inline-block; background: #1d4ed8; color: #ffffff; text-decoration: none; font-weight: 700; padding: 12px 22px; border-radius: 10px;">
                Reset HOD Password
              </a>
            </p>
            <p style="font-size: 12px; color: #475569;">
              If the button does not work, copy and paste this link:<br/>
              <span style="word-break: break-all; color: #1d4ed8;">${appResetLink}</span>
            </p>
          </div>
        `,
      });

      const sentAudit = buildAuditDoc({
        actorUid: hod.uid,
        actorRole: 'HOD',
        actorName: hod.displayName,
        action: 'PASSWORD_RESET_EMAIL_SENT',
        metadata: {
          loginId: hod.email,
          maskedRecoveryEmail: maskEmailAddress(hod.email),
        },
      });
      await adminRes.db.collection('gatePassAuditEvents').doc(sentAudit.id).set(sentAudit.payload);

      res.json({
        accepted: true,
        deliveryMode: 'EMAIL_RESET_LINK',
        message: neutralMessage,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'HOD_FORGOT_PASSWORD_FAILED',
        'Could not process HOD password reset request.',
        'POST /api/recovery/hod-forgot-password',
        err
      );
    }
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

    const bodyParsed = forgotPasswordSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: 'Invalid password recovery request payload.' });
      return;
    }

    const rawLoginId = bodyParsed.data.loginId.trim().toLowerCase();
    if (!rawLoginId || !z.string().email().max(128).safeParse(rawLoginId).success) {
      res.status(400).json({ error: 'Enter your institutional login ID (e.g. name1234@sistec.com).' });
      return;
    }

    if (await isProtectedHodEmail(adminRes.db, rawLoginId)) {
      res.status(400).json({
        error: 'HOD accounts must use the HOD Password Reset flow.',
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
    const confirmRecoveryEmailRaw = String(bodyParsed.data.confirmRecoveryEmail || '').trim().toLowerCase();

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

    const clientIp = getSafeClientIp(req);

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
      const [dbIdAllowed, dbIpAllowed] = await Promise.all([
        enforceFirestoreRateLimit(adminRes.db, `forgot_${rawLoginId}`, 'FORGOT_PASSWORD', 5),
        enforceFirestoreRateLimit(adminRes.db, `forgot_ip_${clientIp}`, 'FORGOT_PASSWORD_IP', 15),
      ]);
      if (!dbIdAllowed || !dbIpAllowed) {
        res.status(429).json({
          error: 'Too many password reset requests. Wait 15 minutes and try again.',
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
      sendSafeRecoveryError(
        res,
        500,
        'FORGOT_PASSWORD_FAILED',
        'Could not process password recovery request.',
        'POST /api/recovery/forgot-password',
        err
      );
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
        challengeId: z.string().trim().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/),
        recoveryIdToken: z.string().trim().min(20).max(4096),
        newPassword: z
          .string()
          .min(8, 'Password must be at least 8 characters')
          .max(128)
          .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
          .regex(/[0-9]/, 'Password must contain at least one digit')
          .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
        confirmPassword: z.string(),
      })
      .strict()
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
    const clientIp = getSafeClientIp(req);

    try {
      const ipAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `confirm_link_ip_${clientIp}`,
        'CONFIRM_LINK_RESET',
        10
      );
      if (!ipAllowed) {
        res.status(429).json({
          error: 'Too many password reset confirmation attempts. Please wait 15 minutes and try again.',
        });
        return;
      }

      const decoded = await adminRes.adminAuth.verifyIdToken(recoveryIdToken);
      const tokenEmail = String(decoded.email || '').trim().toLowerCase();
      if (!tokenEmail || !decoded.email_verified) {
        res.status(403).json({ error: 'Verified personal recovery email token is required.' });
        return;
      }

      const challengeRef = adminRes.db.collection('recoveryChallenges').doc(challengeId);
      const txResult = await adminRes.db.runTransaction(async (tx) => {
        const challengeSnap = await tx.get(challengeRef);
        if (!challengeSnap.exists) {
          return {
            ok: false as const,
            status: 400,
            error: 'Recovery challenge was not found. Request a new password recovery link.',
          };
        }

        const challenge = challengeSnap.data()!;
        if (challenge.used === true || Number(challenge.expiresAt || 0) <= Date.now()) {
          return {
            ok: false as const,
            status: 400,
            error: 'This password recovery session has expired or was already used.',
          };
        }

        if (String(challenge.recoveryEmail || '').toLowerCase() !== tokenEmail) {
          return {
            ok: false as const,
            status: 403,
            error: 'Verified email does not match the registered personal recovery email.',
          };
        }

        const uid = String(challenge.uid || '');
        const loginId = String(challenge.loginId || '').toLowerCase();
        const userRef = adminRes.db.collection('users').doc(uid);
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists) {
          return {
            ok: false as const,
            status: 403,
            error: 'User account record not found.',
          };
        }

        const userData = userSnap.data()!;
        if (
          (userData.role !== 'STUDENT' && userData.role !== 'TG') ||
          userData.accountStatus !== 'ACTIVE' ||
          userData.profileCompleted !== true ||
          userData.recoveryEmailVerified !== true ||
          String(userData.recoveryEmail || '').toLowerCase() !== tokenEmail
        ) {
          return {
            ok: false as const,
            status: 403,
            error: 'Account is not eligible for password recovery.',
          };
        }

        tx.update(challengeRef, {
          used: true,
          usedAt: FieldValue.serverTimestamp(),
        });

        return {
          ok: true as const,
          uid,
          loginId,
          role: userData.role as 'STUDENT' | 'TG',
          displayName: String(userData.displayName || 'User'),
        };
      });

      if (!txResult.ok) {
        res.status(txResult.status).json({ error: txResult.error });
        return;
      }

      await adminRes.adminAuth.updateUser(txResult.uid, { password: newPassword });
      await adminRes.adminAuth.revokeRefreshTokens(txResult.uid);

      const audit = buildAuditDoc({
        actorUid: txResult.uid,
        actorRole: txResult.role,
        actorName: txResult.displayName,
        action: 'PASSWORD_RESET_COMPLETED',
        metadata: {
          loginId: txResult.loginId,
          method: 'FIREBASE_EMAIL_LINK',
          tokensRevoked: true,
        },
      });

      const batch = adminRes.db.batch();
      batch.update(adminRes.db.collection('users').doc(txResult.uid), {
        mustChangePassword: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(adminRes.db.collection('gatePassAuditEvents').doc(audit.id), audit.payload);
      await batch.commit();

      res.json({ success: true, loginId: txResult.loginId });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'CONFIRM_LINK_RESET_FAILED',
        'Failed to update institutional password.',
        'POST /api/recovery/confirm-link-reset',
        err
      );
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
    const clientIp = getSafeClientIp(req);
    const identityToolkitUrl = `https://identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=${encodeURIComponent(
      adminRes.appletConfig.apiKey
    )}`;

    try {
      const ipAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `confirm_reset_ip_${clientIp}`,
        'CONFIRM_RESET',
        10
      );
      if (!ipAllowed) {
        res.status(429).json({
          error: 'Too many password reset confirmation attempts. Please wait 15 minutes and try again.',
        });
        return;
      }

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

      const authUser = await adminRes.adminAuth.getUserByEmail(targetEmail);
      const userRef = adminRes.db.collection('users').doc(authUser.uid);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        res.status(403).json({ error: 'User account record not found.' });
        return;
      }

      const userData = userSnap.data()!;
      const role = String(userData.role || '');
      let auditAction: 'PASSWORD_RESET_COMPLETED' | 'HOD_PASSWORD_RESET' = 'PASSWORD_RESET_COMPLETED';

      if (role === 'HOD') {
        const activeHod = await resolveAuthoritativeHod(adminRes.db);
        if (
          !activeHod ||
          activeHod.uid !== authUser.uid ||
          activeHod.email !== targetEmail ||
          userData.accountStatus !== 'ACTIVE'
        ) {
          res.status(403).json({ error: 'Account is not authorized for HOD password reset.' });
          return;
        }
        auditAction = 'HOD_PASSWORD_RESET';
      } else if (
        (role !== 'STUDENT' && role !== 'TG') ||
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
      if (!confirmResp.ok) {
        await confirmResp.body?.cancel().catch(() => {});
        res.status(400).json({
          error: 'Could not apply the new password. Please request a fresh reset link.',
        });
        return;
      }

      await adminRes.adminAuth.revokeRefreshTokens(authUser.uid);

      const audit = buildAuditDoc({
        actorUid: authUser.uid,
        actorRole: role as 'HOD' | 'STUDENT' | 'TG',
        actorName: String(userData.displayName || 'User'),
        action: auditAction,
        metadata: {
          loginId: targetEmail,
          tokensRevoked: true,
        },
      });

      const batch = adminRes.db.batch();
      batch.update(
        userRef,
        role === 'HOD'
          ? { updatedAt: FieldValue.serverTimestamp() }
          : { mustChangePassword: false, updatedAt: FieldValue.serverTimestamp() }
      );
      batch.set(adminRes.db.collection('gatePassAuditEvents').doc(audit.id), audit.payload);
      await batch.commit();

      res.json({
        success: true,
        loginId: targetEmail,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'CONFIRM_RESET_FAILED',
        'Failed to complete password reset.',
        'POST /api/recovery/confirm-reset',
        err
      );
    }
  });

  // 4E. HOD-only Guard password reset (available when Firebase Admin SDK is configured)
  router.post('/hod-reset-guard-password', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.status(503).json({
        code: adminRes.code,
        error: adminRes.message,
        missingConfig: adminRes.missingConfig,
      });
      return;
    }

    const resetGuardSchema = z
      .object({
        guardUid: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
        newPassword: strongPasswordSchema,
      })
      .strict();

    const parsed = resetGuardSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error:
          parsed.error.errors[0]?.message ||
          'Provide a valid guard UID and strong password (8+ chars, uppercase, digit, special character).',
      });
      return;
    }

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }

      const { guardUid, newPassword } = parsed.data;
      if (guardUid === hodAuth.uid) {
        res.status(400).json({ error: 'Use HOD self-service reset for your own account.' });
        return;
      }

      const allowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `guard_pwd_${hodAuth.uid}`,
        'GUARD_PASSWORD_RESET',
        20
      );
      if (!allowed) {
        res.status(429).json({
          error: 'Too many guard password reset requests. Please wait 15 minutes and try again.',
        });
        return;
      }

      const guardRef = adminRes.db.collection('users').doc(guardUid);
      const guardSnap = await guardRef.get();
      if (!guardSnap.exists || guardSnap.data()?.role !== 'GUARD') {
        res.status(404).json({ error: 'Target security guard account was not found.' });
        return;
      }

      const guardEmail = String(guardSnap.data()?.loginId || '').trim().toLowerCase();
      const guardName = String(guardSnap.data()?.displayName || 'Security Guard').trim();

      await adminRes.adminAuth.updateUser(guardUid, { password: newPassword });
      await adminRes.adminAuth.revokeRefreshTokens(guardUid);

      const audit = buildAuditDoc({
        actorUid: hodAuth.uid,
        actorRole: 'HOD',
        actorName: hodAuth.displayName,
        action: 'GUARD_PASSWORD_RESET',
        requestId: guardUid,
        metadata: {
          guardUid,
          guardName,
          guardEmail,
          tokensRevoked: true,
        },
      });

      const batch = adminRes.db.batch();
      batch.update(guardRef, { updatedAt: FieldValue.serverTimestamp() });
      batch.set(adminRes.db.collection('gatePassAuditEvents').doc(audit.id), audit.payload);
      await batch.commit();

      res.json({
        success: true,
        email: guardEmail,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'GUARD_PASSWORD_RESET_FAILED',
        'Failed to reset guard password.',
        'POST /api/recovery/hod-reset-guard-password',
        err
      );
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

    const purgeSchema = z
      .object({
        targetUid: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
        expectedRole: z.enum(['STUDENT', 'TG']),
      })
      .strict();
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
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }

      if (targetUid === hodAuth.uid) {
        res.status(400).json({ error: 'Cannot delete the HOD administrator account.' });
        return;
      }

      const purgeAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `purge_${hodAuth.uid}`,
        'PURGE_USER',
        30
      );
      if (!purgeAllowed) {
        res.status(429).json({
          error: 'Too many purge operations in a short window. Wait 15 minutes and try again.',
        });
        return;
      }

      let authDeleted = false;
      try {
        const targetAuthUser = await adminRes.adminAuth.getUser(targetUid);
        const targetEmail = String(targetAuthUser.email || '').trim().toLowerCase();
        if (
          targetAuthUser.uid === hodAuth.uid ||
          (await isProtectedHodEmail(adminRes.db, targetEmail))
        ) {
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

      // Clean up any server-only recoveryChallenges, photo versions & notification records bound to this purged UID
      const [challengeSnap, photoVerSnap] = await Promise.all([
        adminRes.db.collection('recoveryChallenges').where('uid', '==', targetUid).get(),
        adminRes.db.collection('studentPhotoVersions').where('studentUid', '==', targetUid).get(),
      ]);
      const extraDeleteRefs = [...challengeSnap.docs, ...photoVerSnap.docs];
      if (extraDeleteRefs.length > 0) {
        for (let i = 0; i < extraDeleteRefs.length; i += 400) {
          const batch = adminRes.db.batch();
          extraDeleteRefs.slice(i, i + 400).forEach((docSnap) => batch.delete(docSnap.ref));
          await batch.commit();
        }
      }
      await purgeUserNotificationRecords(adminRes.db, targetUid).catch(() => 0);

      res.json({
        success: true,
        authDeleted,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'PURGE_AUTH_USER_FAILED',
        'Failed to purge Firebase Authentication user.',
        'POST /api/recovery/purge-auth-user',
        err
      );
    }
  });

  // 5B. HOD-only Bulk Batch & Student Firebase Auth + server-side records permanent purge
  router.post('/purge-batch-auth-users', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const purgeBatchSchema = z
      .object({
        batchId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
        batchName: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(60).optional()),
        hodName: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(100).optional()),
        serverFullPurge: z.boolean().optional(),
        purgedRequestsCount: z.number().int().min(0).max(100000).optional(),
        studentUids: z
          .array(z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/))
          .max(1000),
        studentLoginIds: z.array(z.string().trim().email().max(128)).max(1000).optional(),
      })
      .strict();

    const parsed = purgeBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid batch purge request payload.' });
      return;
    }

    const {
      batchId,
      batchName,
      hodName,
      serverFullPurge = false,
      purgedRequestsCount: clientRequestsCount = 0,
      studentUids,
      studentLoginIds = [],
    } = parsed.data;
    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.json({
        success: true,
        authDeleted: false,
        authDeletedCount: 0,
        authFailedCount: 0,
        cleanedServerRecordsCount: 0,
        code: adminRes.code,
        reason: adminRes.message,
      });
      return;
    }

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }
      const activeHodEmail = hodAuth.email;

      if (
        studentUids.includes(hodAuth.uid) ||
        studentLoginIds.some((email) => {
          const clean = email.trim().toLowerCase();
          return clean === activeHodEmail || clean === FIXED_HOD_EMAIL;
        })
      ) {
        res.status(403).json({ error: 'Cannot delete the HOD administrator account.' });
        return;
      }

      const purgeAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `batch_purge_${hodAuth.uid}`,
        'BATCH_PURGE',
        15
      );
      if (!purgeAllowed) {
        res.status(429).json({
          error: 'Too many batch purge operations in a short window. Wait 15 minutes and try again.',
        });
        return;
      }

      const normalizeBatch = (val: string) => val.trim().toLowerCase().replace(/[\s–—-]+/g, '');
      const targetNorm = batchName ? normalizeBatch(batchName) : '';

      const targetUidSet = new Set<string>(studentUids.filter((u) => u !== hodAuth.uid));
      const targetEmailSet = new Set<string>(
        studentLoginIds
          .map((e) => e.trim().toLowerCase())
          .filter((e) => e && e !== activeHodEmail && e !== FIXED_HOD_EMAIL && /@sistec\.com$/i.test(e))
      );

      // Server-side discovery safeguard for any remaining student records tied to this batch
      const [remProfilesSnap, remInvitesSnap, tgDirWithBatchSnap, tgProfWithBatchSnap] =
        await Promise.all([
          targetNorm
            ? adminRes.db.collection('studentProfiles').get()
            : adminRes.db.collection('studentProfiles').where('batchId', '==', batchId).get(),
          targetNorm
            ? adminRes.db.collection('invites').where('role', '==', 'STUDENT').get()
            : adminRes.db
                .collection('invites')
                .where('batchId', '==', batchId)
                .where('role', '==', 'STUDENT')
                .get(),
          adminRes.db
            .collection('tgDirectory')
            .where('assignedBatchIds', 'array-contains', batchId)
            .get(),
          adminRes.db
            .collection('tgProfiles')
            .where('assignedBatchIds', 'array-contains', batchId)
            .get(),
        ]);

      const refsToDelete = new Map<string, FirebaseFirestore.DocumentReference>();
      const deletedRequestIds = new Set<string>();
      const uidsInOtherBatches = new Set<string>();
      const loginsInOtherBatches = new Set<string>();

      const batchDocRef = adminRes.db.collection('batches').doc(batchId);
      const batchDocSnap = await batchDocRef.get();
      const effectiveBatchName = String(
        batchDocSnap.data()?.name || batchName || batchId
      ).trim();
      const effectiveNorm = effectiveBatchName ? normalizeBatch(effectiveBatchName) : targetNorm;
      const batchStillExisted = batchDocSnap.exists;
      if (batchDocSnap.exists) {
        refsToDelete.set(batchDocRef.path, batchDocRef);
      }

      remProfilesSnap.docs.forEach((d) => {
        const spBatchId = String(d.data()?.batchId || '').trim();
        const spBatchName = String(d.data()?.batchName || '').trim();
        const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
        const matchesBatch =
          spBatchId === batchId ||
          (effectiveNorm !== '' && normalizeBatch(spBatchName) === effectiveNorm);
        if (matchesBatch) {
          refsToDelete.set(d.ref.path, d.ref);
          targetUidSet.add(d.id);
          if (loginId && /@sistec\.com$/i.test(loginId)) targetEmailSet.add(loginId);
        } else {
          uidsInOtherBatches.add(d.id);
          if (loginId) loginsInOtherBatches.add(loginId);
        }
      });

      remInvitesSnap.docs.forEach((d) => {
        const invBatchId = String(d.data()?.batchId || '').trim();
        const invBatchName = String(d.data()?.batchName || '').trim();
        const claimed = String(d.data()?.claimedByUid || '').trim();
        const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
        const matchesBatch =
          invBatchId === batchId ||
          (effectiveNorm !== '' && normalizeBatch(invBatchName) === effectiveNorm);
        if (matchesBatch) {
          refsToDelete.set(d.ref.path, d.ref);
          if (claimed && claimed !== decoded.uid) targetUidSet.add(claimed);
          if (loginId && /@sistec\.com$/i.test(loginId)) targetEmailSet.add(loginId);
        } else {
          if (claimed) uidsInOtherBatches.add(claimed);
          if (loginId) loginsInOtherBatches.add(loginId);
        }
      });

      if (effectiveBatchName) {
        const extraReqsByBatch = await adminRes.db
          .collection('gatePassRequests')
          .where('academicBatch', '==', effectiveBatchName)
          .get();
        extraReqsByBatch.docs.forEach((d) => {
          const sUid = String(d.data()?.studentUid || '').trim();
          const sLogin = String(d.data()?.studentLoginId || '').trim().toLowerCase();
          if (!uidsInOtherBatches.has(sUid) && !loginsInOtherBatches.has(sLogin)) {
            refsToDelete.set(d.ref.path, d.ref);
            deletedRequestIds.add(d.id);
            if (sUid && sUid !== decoded.uid) targetUidSet.add(sUid);
          }
        });
      }

      // Verify none of the target UIDs belong to an HOD or TG account before purging
      const candidateUids = Array.from(targetUidSet);
      const verifiedStudentUids = new Set<string>();

      for (let i = 0; i < candidateUids.length; i += 100) {
        const chunk = candidateUids.slice(i, i + 100);
        const userRefs = chunk.map((uid) => adminRes.db.collection('users').doc(uid));
        const userSnaps = userRefs.length > 0 ? await adminRes.db.getAll(...userRefs) : [];
        userSnaps.forEach((snap, idx) => {
          const uid = chunk[idx];
          if (!snap.exists) {
            // User doc already deleted by client batch purge; safe to purge Auth/challenges/notifications
            verifiedStudentUids.add(uid);
            return;
          }
          const data = snap.data()!;
          const role = String(data.role || '');
          const loginId = String(data.loginId || '').trim().toLowerCase();
          if (role === 'STUDENT' && loginId !== activeHodEmail && loginId !== FIXED_HOD_EMAIL) {
            verifiedStudentUids.add(uid);
            refsToDelete.set(snap.ref.path, snap.ref);
            refsToDelete.set(
              adminRes.db.collection('studentProfiles').doc(uid).path,
              adminRes.db.collection('studentProfiles').doc(uid)
            );
            refsToDelete.set(
              adminRes.db.collection('studentRequestLocks').doc(uid).path,
              adminRes.db.collection('studentRequestLocks').doc(uid)
            );
          }
        });
      }

      // Resolve any remaining email-only Auth users (only @sistec.com, never HOD)
      const candidateEmails = Array.from(targetEmailSet);
      for (let i = 0; i < candidateEmails.length; i += 100) {
        const emailChunk = candidateEmails
          .slice(i, i + 100)
          .filter(
            (email) =>
              email !== activeHodEmail && email !== FIXED_HOD_EMAIL && /@sistec\.com$/i.test(email)
          );
        if (emailChunk.length === 0) continue;
        const lookupRes = await adminRes.adminAuth.getUsers(
          emailChunk.map((email) => ({ email }))
        );
        lookupRes.users.forEach((userRecord) => {
          const authEmail = String(userRecord.email || '').trim().toLowerCase();
          if (
            userRecord.uid !== hodAuth.uid &&
            authEmail !== activeHodEmail &&
            authEmail !== FIXED_HOD_EMAIL &&
            /@sistec\.com$/i.test(authEmail)
          ) {
            verifiedStudentUids.add(userRecord.uid);
          }
        });
      }

      const finalUids = Array.from(verifiedStudentUids);

      // Collect any remaining recoveryChallenges, studentPhotoVersions, and gatePassRequests for verified student UIDs
      for (let i = 0; i < finalUids.length; i += 30) {
        const uidChunk = finalUids.slice(i, i + 30);
        const [challengesSnap, photoVersSnap, reqsSnap] = await Promise.all([
          adminRes.db.collection('recoveryChallenges').where('uid', 'in', uidChunk).get(),
          adminRes.db.collection('studentPhotoVersions').where('studentUid', 'in', uidChunk).get(),
          adminRes.db.collection('gatePassRequests').where('studentUid', 'in', uidChunk).get(),
        ]);
        challengesSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
        photoVersSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
        reqsSnap.docs.forEach((d) => {
          refsToDelete.set(d.ref.path, d.ref);
          deletedRequestIds.add(d.id);
        });
      }

      // Commit Firestore deletions + strip purged batchId from TG directory & TG profiles
      let cleanedServerRecordsCount = 0;
      const allDeleteRefs = Array.from(refsToDelete.values());
      for (let i = 0; i < allDeleteRefs.length; i += 400) {
        const chunk = allDeleteRefs.slice(i, i + 400);
        const batch = adminRes.db.batch();
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
        cleanedServerRecordsCount += chunk.length;
      }

      const tgUpdateDocs = [...tgDirWithBatchSnap.docs, ...tgProfWithBatchSnap.docs];
      for (let i = 0; i < tgUpdateDocs.length; i += 400) {
        const chunk = tgUpdateDocs.slice(i, i + 400);
        const batch = adminRes.db.batch();
        chunk.forEach((d) => {
          const existingIds = Array.isArray(d.data()?.assignedBatchIds)
            ? (d.data().assignedBatchIds as string[])
            : [];
          const nextIds = existingIds.filter((id) => id !== batchId);
          batch.update(d.ref, {
            assignedBatchIds: nextIds,
            updatedAt: FieldValue.serverTimestamp(),
          });
        });
        await batch.commit();
      }

      // Purge notifications, devices, and preferences for all purged students in bounded batches
      for (let i = 0; i < finalUids.length; i += 10) {
        const slice = finalUids.slice(i, i + 10);
        const counts = await Promise.all(
          slice.map((uid) => purgeUserNotificationRecords(adminRes.db, uid).catch(() => 0))
        );
        cleanedServerRecordsCount += counts.reduce((acc, n) => acc + n, 0);
      }

      // Bulk-delete Firebase Authentication accounts (max 1000 per deleteUsers call)
      let authDeletedCount = 0;
      let authFailedCount = 0;

      for (let i = 0; i < finalUids.length; i += 1000) {
        const uidChunk = finalUids.slice(i, i + 1000);
        if (uidChunk.length === 0) continue;
        const delResult = await adminRes.adminAuth.deleteUsers(uidChunk);
        authDeletedCount += delResult.successCount;
        for (const errItem of delResult.errors) {
          const code = (errItem.error as { code?: string } | undefined)?.code;
          if (code === 'auth/user-not-found') {
            authDeletedCount += 1;
          } else {
            authFailedCount += 1;
          }
        }
      }

      const totalPurgedRequests = Math.max(clientRequestsCount, deletedRequestIds.size);

      if (serverFullPurge || batchStillExisted) {
        const auditId = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await adminRes.db
          .collection('gatePassAuditEvents')
          .doc(auditId)
          .set({
            id: auditId,
            requestId: batchId,
            actorUid: decoded.uid,
            actorRole: 'HOD',
            actorName: (hodName || 'Dr. Vivek Sharma (HOD)').slice(0, 100),
            action: 'BATCH_PURGED',
            timestamp: FieldValue.serverTimestamp(),
            metadata: {
              batchId,
              batchName: effectiveBatchName,
              purgedStudentsCount: finalUids.length,
              purgedRequestsCount: totalPurgedRequests,
              purgedFirestoreDocs: cleanedServerRecordsCount,
            },
          });
      }

      res.json({
        success: true,
        serverPurgeCompleted: true,
        authDeleted: authFailedCount === 0,
        authDeletedCount,
        authFailedCount,
        cleanedServerRecordsCount,
        purgedStudentsCount: finalUids.length,
        purgedRequestsCount: totalPurgedRequests,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'PURGE_BATCH_AUTH_USERS_FAILED',
        'Failed to purge batch authentication credentials.',
        'POST /api/recovery/purge-batch-auth-users',
        err
      );
    }
  });

  // 5C. HOD-only Bulk All-TGs Firebase Auth + server-side records permanent purge
  router.post('/purge-all-tgs-auth-users', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const purgeAllTgsSchema = z
      .object({
        hodName: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(100).optional()),
        serverFullPurge: z.boolean().optional(),
        purgedPendingRequestsCount: z.number().int().min(0).max(100000).optional(),
        tgUids: z
          .array(z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/))
          .max(1000),
        tgLoginIds: z.array(z.string().trim().email().max(128)).max(1000).optional(),
      })
      .strict();

    const parsed = purgeAllTgsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid bulk TG purge request payload.' });
      return;
    }

    const {
      hodName,
      serverFullPurge = false,
      purgedPendingRequestsCount: clientPendingRequestsCount = 0,
      tgUids,
      tgLoginIds = [],
    } = parsed.data;

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      res.json({
        success: true,
        authDeleted: false,
        authDeletedCount: 0,
        authFailedCount: 0,
        cleanedServerRecordsCount: 0,
        code: adminRes.code,
        reason: adminRes.message,
      });
      return;
    }

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }
      const activeHodEmail = hodAuth.email;

      if (
        tgUids.includes(hodAuth.uid) ||
        tgLoginIds.some((email) => {
          const clean = email.trim().toLowerCase();
          return clean === activeHodEmail || clean === FIXED_HOD_EMAIL;
        })
      ) {
        res.status(403).json({ error: 'Cannot delete the HOD administrator account.' });
        return;
      }

      const purgeAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `tg_bulk_purge_${hodAuth.uid}`,
        'TG_BULK_PURGE',
        30
      );
      if (!purgeAllowed) {
        res.status(429).json({
          error: 'Too many bulk TG purge operations in a short window. Wait 15 minutes and try again.',
        });
        return;
      }

      const targetUidSet = new Set<string>(tgUids.filter((u) => u && u !== hodAuth.uid));
      const targetEmailSet = new Set<string>(
        tgLoginIds
          .map((e) => e.trim().toLowerCase())
          .filter((e) => e && e !== activeHodEmail && e !== FIXED_HOD_EMAIL && /@tg\.com$/i.test(e))
      );

      // Server-side discovery safeguard for any remaining TG records
      const [remTgUsersSnap, remTgInvitesSnap, remTgProfilesSnap, remTgDirSnap, pendingTgReqsSnap] =
        await Promise.all([
          adminRes.db.collection('users').where('role', '==', 'TG').get(),
          adminRes.db.collection('invites').where('role', '==', 'TG').get(),
          adminRes.db.collection('tgProfiles').get(),
          adminRes.db.collection('tgDirectory').get(),
          adminRes.db.collection('gatePassRequests').where('status', '==', 'PENDING_TG').get(),
        ]);

      const refsToDelete = new Map<string, FirebaseFirestore.DocumentReference>();
      const discoveredTgUids = new Set<string>();
      const deletedRequestIds = new Set<string>();

      remTgUsersSnap.docs.forEach((d) => {
        const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
        if (d.id === hodAuth.uid || loginId === activeHodEmail || loginId === FIXED_HOD_EMAIL) return;
        refsToDelete.set(d.ref.path, d.ref);
        targetUidSet.add(d.id);
        discoveredTgUids.add(d.id);
        if (loginId && /@tg\.com$/i.test(loginId)) targetEmailSet.add(loginId);
      });

      remTgInvitesSnap.docs.forEach((d) => {
        const claimed = String(d.data()?.claimedByUid || '').trim();
        const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
        if (loginId === activeHodEmail || loginId === FIXED_HOD_EMAIL || claimed === hodAuth.uid) return;
        refsToDelete.set(d.ref.path, d.ref);
        if (claimed) {
          targetUidSet.add(claimed);
          discoveredTgUids.add(claimed);
        }
        if (loginId && /@tg\.com$/i.test(loginId)) targetEmailSet.add(loginId);
      });

      remTgProfilesSnap.docs.forEach((d) => {
        const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
        if (d.id === hodAuth.uid || loginId === activeHodEmail || loginId === FIXED_HOD_EMAIL) return;
        refsToDelete.set(d.ref.path, d.ref);
        targetUidSet.add(d.id);
        discoveredTgUids.add(d.id);
        if (loginId && /@tg\.com$/i.test(loginId)) targetEmailSet.add(loginId);
      });

      remTgDirSnap.docs.forEach((d) => {
        if (d.id === decoded.uid) return;
        refsToDelete.set(d.ref.path, d.ref);
        targetUidSet.add(d.id);
        discoveredTgUids.add(d.id);
      });

      // Verify candidate UIDs strictly belong to TG accounts (never HOD or STUDENT)
      const candidateUids = Array.from(targetUidSet);
      const verifiedTgUids = new Set<string>();

      for (let i = 0; i < candidateUids.length; i += 100) {
        const chunk = candidateUids.slice(i, i + 100);
        const userRefs = chunk.map((uid) => adminRes.db.collection('users').doc(uid));
        const studentRefs = chunk.map((uid) => adminRes.db.collection('studentProfiles').doc(uid));
        const adminRefs = chunk.map((uid) => adminRes.db.collection('admins').doc(uid));
        const [userSnaps, studentSnaps, adminSnaps] =
          chunk.length > 0
            ? await Promise.all([
                adminRes.db.getAll(...userRefs),
                adminRes.db.getAll(...studentRefs),
                adminRes.db.getAll(...adminRefs),
              ])
            : [[], [], []];

        userSnaps.forEach((snap, idx) => {
          const uid = chunk[idx];
          if (uid === decoded.uid || adminSnaps[idx]?.exists || studentSnaps[idx]?.exists) {
            return;
          }
          if (!snap.exists) {
            // User doc already deleted by client TG purge; safe to purge TG Auth/challenges/notifications
            verifiedTgUids.add(uid);
            return;
          }
          const data = snap.data()!;
          const role = String(data.role || '');
          const loginId = String(data.loginId || '').trim().toLowerCase();
          if (role === 'TG' && loginId !== activeHodEmail && loginId !== FIXED_HOD_EMAIL) {
            verifiedTgUids.add(uid);
            refsToDelete.set(snap.ref.path, snap.ref);
            refsToDelete.set(
              adminRes.db.collection('tgProfiles').doc(uid).path,
              adminRes.db.collection('tgProfiles').doc(uid)
            );
            refsToDelete.set(
              adminRes.db.collection('tgDirectory').doc(uid).path,
              adminRes.db.collection('tgDirectory').doc(uid)
            );
          }
        });
      }

      // Resolve any remaining email-only Auth users (strictly @tg.com, never HOD or STUDENT)
      const candidateEmails = Array.from(targetEmailSet);
      for (let i = 0; i < candidateEmails.length; i += 100) {
        const emailChunk = candidateEmails
          .slice(i, i + 100)
          .filter(
            (email) =>
              email !== activeHodEmail && email !== FIXED_HOD_EMAIL && /@tg\.com$/i.test(email)
          );
        if (emailChunk.length === 0) continue;
        const lookupRes = await adminRes.adminAuth.getUsers(
          emailChunk.map((email) => ({ email }))
        );
        lookupRes.users.forEach((userRecord) => {
          const authEmail = String(userRecord.email || '').trim().toLowerCase();
          if (
            userRecord.uid !== hodAuth.uid &&
            authEmail !== activeHodEmail &&
            authEmail !== FIXED_HOD_EMAIL &&
            /@tg\.com$/i.test(authEmail)
          ) {
            verifiedTgUids.add(userRecord.uid);
          }
        });
      }

      const finalUids = Array.from(verifiedTgUids).filter((uid) => uid !== decoded.uid);

      // Clear stuck PENDING_TG requests and unlock affected students
      const candidateLockStudentUids: Array<{ reqId: string; studentUid: string }> = [];
      pendingTgReqsSnap.docs.forEach((d) => {
        const reqTgUid = String(d.data()?.tgUid || '').trim();
        const studentUid = String(d.data()?.studentUid || '').trim();
        if (serverFullPurge || verifiedTgUids.has(reqTgUid) || discoveredTgUids.has(reqTgUid)) {
          refsToDelete.set(d.ref.path, d.ref);
          deletedRequestIds.add(d.id);
          if (studentUid) {
            candidateLockStudentUids.push({ reqId: d.id, studentUid });
          }
        }
      });

      for (let i = 0; i < candidateLockStudentUids.length; i += 100) {
        const slice = candidateLockStudentUids.slice(i, i + 100);
        const lockRefs = slice.map((item) =>
          adminRes.db.collection('studentRequestLocks').doc(item.studentUid)
        );
        const lockSnaps = lockRefs.length > 0 ? await adminRes.db.getAll(...lockRefs) : [];
        lockSnaps.forEach((lockSnap, idx) => {
          if (
            lockSnap.exists &&
            lockSnap.data()?.activeRequestId === slice[idx].reqId
          ) {
            refsToDelete.set(lockSnap.ref.path, lockSnap.ref);
          }
        });
      }

      // Collect recoveryChallenges for verified TG UIDs
      for (let i = 0; i < finalUids.length; i += 30) {
        const uidChunk = finalUids.slice(i, i + 30);
        const challengesSnap = await adminRes.db
          .collection('recoveryChallenges')
          .where('uid', 'in', uidChunk)
          .get();
        challengesSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
      }

      // Commit Firestore deletions
      let cleanedServerRecordsCount = 0;
      const allDeleteRefs = Array.from(refsToDelete.values());
      for (let i = 0; i < allDeleteRefs.length; i += 400) {
        const chunk = allDeleteRefs.slice(i, i + 400);
        const batch = adminRes.db.batch();
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
        cleanedServerRecordsCount += chunk.length;
      }

      // Purge notifications, devices, and preferences for all purged TGs
      for (let i = 0; i < finalUids.length; i += 10) {
        const slice = finalUids.slice(i, i + 10);
        const counts = await Promise.all(
          slice.map((uid) => purgeUserNotificationRecords(adminRes.db, uid).catch(() => 0))
        );
        cleanedServerRecordsCount += counts.reduce((acc, n) => acc + n, 0);
      }

      // Bulk-delete Firebase Authentication TG accounts (max 1000 per deleteUsers call)
      let authDeletedCount = 0;
      let authFailedCount = 0;

      for (let i = 0; i < finalUids.length; i += 1000) {
        const uidChunk = finalUids.slice(i, i + 1000);
        if (uidChunk.length === 0) continue;
        const delResult = await adminRes.adminAuth.deleteUsers(uidChunk);
        authDeletedCount += delResult.successCount;
        for (const errItem of delResult.errors) {
          const code = (errItem.error as { code?: string } | undefined)?.code;
          if (code === 'auth/user-not-found') {
            authDeletedCount += 1;
          } else {
            authFailedCount += 1;
          }
        }
      }

      const totalPurgedPendingRequests = Math.max(
        clientPendingRequestsCount,
        deletedRequestIds.size
      );

      if (serverFullPurge) {
        const auditId = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await adminRes.db
          .collection('gatePassAuditEvents')
          .doc(auditId)
          .set({
            id: auditId,
            requestId: 'ALL_TGS',
            actorUid: decoded.uid,
            actorRole: 'HOD',
            actorName: (hodName || 'Dr. Vivek Sharma (HOD)').slice(0, 100),
            action: 'ALL_TGS_PURGED',
            timestamp: FieldValue.serverTimestamp(),
            metadata: {
              purgedTgsCount: finalUids.length,
              purgedPendingRequestsCount: totalPurgedPendingRequests,
              purgedFirestoreDocs: cleanedServerRecordsCount,
            },
          });
      }

      res.json({
        success: true,
        serverPurgeCompleted: true,
        authDeleted: authFailedCount === 0,
        authDeletedCount,
        authFailedCount,
        cleanedServerRecordsCount,
        purgedTgsCount: finalUids.length,
        purgedPendingRequestsCount: totalPurgedPendingRequests,
      });
    } catch (err) {
      sendSafeRecoveryError(
        res,
        500,
        'PURGE_ALL_TGS_AUTH_USERS_FAILED',
        'Failed to purge Teacher Guardian authentication credentials.',
        'POST /api/recovery/purge-all-tgs-auth-users',
        err
      );
    }
  });

  // 6. HOD-only Chunked Firebase Admin SDK Roster Provisioning (bypasses client signup IP limits)
  router.post('/provision-roster-chunk', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      res.status(401).json({ error: 'Missing Authorization Bearer ID token.' });
      return;
    }

    const chunkRowSchema = z
      .object({
        rowNumber: z.number().int().min(1).max(100000),
        fullName: z.string().trim().min(2).max(100),
        branch: z.preprocess(emptyToUndefined, z.string().trim().min(2).max(100).optional()),
        batchName: z.preprocess(emptyToUndefined, z.string().trim().min(2).max(60).optional()),
        loginId: z.string().trim().email().max(128),
        temporaryPassword: z.string().min(8).max(128),
      })
      .strict();

    const provisionChunkSchema = z
      .object({
        role: z.enum(['STUDENT', 'TG']),
        hodName: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(100).optional()),
        batch: z
          .object({
            id: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
            name: z.string().trim().min(2).max(60),
          })
          .strict()
          .optional(),
        rows: z.array(chunkRowSchema).min(1).max(40),
        isFinalChunk: z.boolean().optional(),
        cumulativeSucceeded: z.number().int().min(0).max(100000).optional(),
        cumulativeFailed: z.number().int().min(0).max(100000).optional(),
      })
      .strict();

    const parsed = provisionChunkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid roster provisioning chunk payload.' });
      return;
    }

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      // Allow client orchestrator to transparently switch to paced client-side provisioning
      res.json({
        ok: false,
        adminSdkConfigured: false,
        code: adminRes.code,
        error: adminRes.message,
      });
      return;
    }

    const generateServerInstitutionalLoginId = (name: string, role: 'STUDENT' | 'TG'): string => {
      const cleaned = name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      const prefix = cleaned.length > 0 ? cleaned.slice(0, 12) : 'user';
      const digits = '0123456789';
      const all = '0123456789abcdefghijklmnopqrstuvwxyz';
      const suffixChars = [digits[crypto.randomInt(digits.length)]];
      for (let i = 1; i < 4; i++) {
        suffixChars.push(all[crypto.randomInt(all.length)]);
      }
      for (let i = suffixChars.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [suffixChars[i], suffixChars[j]] = [suffixChars[j], suffixChars[i]];
      }
      return `${prefix}${suffixChars.join('')}@${role === 'STUDENT' ? 'sistec.com' : 'tg.com'}`;
    };

    const makeServerSafeDocId = (prefix: string, seed: string): string => {
      const clean = seed.trim().toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_');
      return `${prefix}_${clean}`.slice(0, 120);
    };

    const createdAuthUids: string[] = [];

    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const hodAuth = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodAuth.ok) {
        res.status(hodAuth.status).json({ error: hodAuth.error });
        return;
      }

      const chunkAllowed = await enforceFirestoreRateLimit(
        adminRes.db,
        `prov_chunk_${hodAuth.uid}`,
        'PROVISION_CHUNK',
        300
      );
      if (!chunkAllowed) {
        res.status(429).json({
          error: 'Provisioning chunk rate limit reached. Wait 15 minutes and resume remaining accounts.',
        });
        return;
      }

      const {
        role,
        hodName = hodAuth.displayName || 'Dr. Vivek Sharma (HOD)',
        batch,
        rows,
        isFinalChunk = false,
        cumulativeSucceeded = 0,
        cumulativeFailed = 0,
      } = parsed.data;

      const resolvedBatchId = batch?.id || 'batch_2025_29';
      const resolvedBatchName = (batch?.name || rows[0]?.batchName || 'General').slice(0, 60);
      const expectedDomain = role === 'STUDENT' ? '@sistec.com' : '@tg.com';

      const credentials: Array<{
        fullName: string;
        loginId: string;
        temporaryPassword: string;
        role: string;
        branch?: string;
        batchName?: string;
        branchOrScope: string;
      }> = [];
      const failed: Array<{
        rowNumber: number;
        fullName: string;
        loginId: string;
        error: string;
      }> = [];

      const reservedChunkEmails = new Set<string>(
        rows.map((r) => r.loginId.trim().toLowerCase()).filter(Boolean)
      );

      const allocateFreshLoginId = (name: string): string => {
        for (let guard = 0; guard < 100; guard++) {
          const next = generateServerInstitutionalLoginId(name, role);
          if (!reservedChunkEmails.has(next)) {
            reservedChunkEmails.add(next);
            return next;
          }
        }
        const fallback = generateServerInstitutionalLoginId(name, role);
        reservedChunkEmails.add(fallback);
        return fallback;
      };

      const createAdminAuthWithRetry = async (row: (typeof rows)[number]) => {
        const cleanName = row.fullName.trim().slice(0, 100);
        let candidate = row.loginId.trim().toLowerCase();
        if (
          !candidate.endsWith(expectedDomain) ||
          candidate === hodAuth.email ||
          candidate === FIXED_HOD_EMAIL
        ) {
          candidate = allocateFreshLoginId(cleanName);
        } else {
          reservedChunkEmails.add(candidate);
        }

        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            const userRecord = await adminRes.adminAuth.createUser({
              email: candidate,
              password: row.temporaryPassword,
              displayName: cleanName,
              emailVerified: false,
              disabled: false,
            });
            createdAuthUids.push(userRecord.uid);
            return {
              ok: true as const,
              uid: userRecord.uid,
              finalLoginId: candidate,
              row,
            };
          } catch (err: unknown) {
            const code = (err as { code?: string })?.code || '';
            if (
              (code === 'auth/email-already-exists' || code === 'auth/email-already-in-use') &&
              attempt < 5
            ) {
              candidate = allocateFreshLoginId(cleanName);
              continue;
            }
            const msg = err instanceof Error ? err.message : 'Account provisioning failed.';
            return {
              ok: false as const,
              row,
              error: msg,
            };
          }
        }

        return {
          ok: false as const,
          row,
          error: 'Could not allocate unique institutional login ID.',
        };
      };

      const outcomes: Array<Awaited<ReturnType<typeof createAdminAuthWithRetry>>> = [];
      for (let i = 0; i < rows.length; i += 8) {
        const slice = rows.slice(i, i + 8);
        const batchOutcomes = await Promise.all(slice.map((row) => createAdminAuthWithRetry(row)));
        outcomes.push(...batchOutcomes);
      }

      const dbBatch = adminRes.db.batch();
      const serverTimestamp = FieldValue.serverTimestamp();

      for (const outcome of outcomes) {
        if (!outcome.ok) {
          failed.push({
            rowNumber: outcome.row.rowNumber,
            fullName: outcome.row.fullName,
            loginId: outcome.row.loginId,
            error: outcome.error,
          });
          const failAuditId = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
          dbBatch.set(adminRes.db.collection('gatePassAuditEvents').doc(failAuditId), {
            id: failAuditId,
            actorUid: decoded.uid,
            actorRole: 'HOD',
            actorName: hodName.slice(0, 100),
            action: 'PROVISIONING_FAILED',
            timestamp: serverTimestamp,
            metadata: {
              role,
              rowNumber: outcome.row.rowNumber,
              loginId: outcome.row.loginId,
              reason: outcome.error.slice(0, 160),
            },
          });
          continue;
        }

        const { uid, finalLoginId, row } = outcome;
        const cleanName = row.fullName.trim().slice(0, 100);
        const inviteId = makeServerSafeDocId('inv', finalLoginId);

        if (role === 'STUDENT') {
          const cleanBranch = (row.branch || 'General').trim().slice(0, 100);
          const cleanBatchName = (batch?.name || row.batchName || resolvedBatchName).trim().slice(0, 60);

          dbBatch.set(adminRes.db.collection('invites').doc(inviteId), {
            id: inviteId,
            loginId: finalLoginId,
            displayName: cleanName,
            role: 'STUDENT',
            branch: cleanBranch,
            batchId: resolvedBatchId,
            batchName: cleanBatchName,
            status: 'CLAIMED',
            claimedByUid: uid,
            createdBy: decoded.uid,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
          });

          dbBatch.set(adminRes.db.collection('users').doc(uid), {
            uid,
            loginId: finalLoginId,
            role: 'STUDENT',
            displayName: cleanName,
            accountStatus: 'ACTIVE',
            profileCompleted: false,
            mustChangePassword: true,
            recoveryEmail: '',
            recoveryEmailVerified: false,
            inviteId,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
          });

          credentials.push({
            fullName: row.fullName,
            loginId: finalLoginId,
            temporaryPassword: row.temporaryPassword,
            role: 'Student',
            branch: cleanBranch,
            batchName: cleanBatchName,
            branchOrScope: `${cleanBranch} (${cleanBatchName})`,
          });
        } else {
          const assignedBatchIds = [resolvedBatchId];

          dbBatch.set(adminRes.db.collection('invites').doc(inviteId), {
            id: inviteId,
            loginId: finalLoginId,
            displayName: cleanName,
            role: 'TG',
            assignedBatchIds,
            status: 'CLAIMED',
            claimedByUid: uid,
            createdBy: decoded.uid,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
          });

          dbBatch.set(adminRes.db.collection('users').doc(uid), {
            uid,
            loginId: finalLoginId,
            role: 'TG',
            displayName: cleanName,
            accountStatus: 'ACTIVE',
            profileCompleted: false,
            mustChangePassword: true,
            recoveryEmail: '',
            recoveryEmailVerified: false,
            inviteId,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
          });

          dbBatch.set(adminRes.db.collection('tgDirectory').doc(uid), {
            uid,
            fullName: cleanName,
            department: 'First Year Engineering',
            assignedBatchIds,
            active: true,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
          });

          dbBatch.set(adminRes.db.collection('tgProfiles').doc(uid), {
            uid,
            loginId: finalLoginId,
            fullName: cleanName,
            assignedBatchIds,
            recoveryEmail: '',
            recoveryEmailVerified: false,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
          });

          credentials.push({
            fullName: row.fullName,
            loginId: finalLoginId,
            temporaryPassword: row.temporaryPassword,
            role: 'Teacher Guardian',
            branchOrScope: batch?.name || 'First Year Engineering',
          });
        }
      }

      const totalSucceeded = cumulativeSucceeded + credentials.length;
      const totalFailed = cumulativeFailed + failed.length;
      if (isFinalChunk && totalSucceeded > 0) {
        const exportAuditId = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        dbBatch.set(adminRes.db.collection('gatePassAuditEvents').doc(exportAuditId), {
          id: exportAuditId,
          actorUid: decoded.uid,
          actorRole: 'HOD',
          actorName: hodName.slice(0, 100),
          action: 'CREDENTIALS_EXPORTED',
          timestamp: serverTimestamp,
          metadata: {
            role,
            batchName: batch?.name || 'All',
            succeeded: totalSucceeded,
            failed: totalFailed,
          },
        });
      }

      await dbBatch.commit();

      res.json({
        ok: true,
        adminSdkConfigured: true,
        credentials,
        failed,
      });
    } catch (err) {
      if (createdAuthUids.length > 0) {
        await adminRes.adminAuth.deleteUsers(createdAuthUids).catch(() => {});
      }
      sendSafeRecoveryError(
        res,
        500,
        'PROVISION_ROSTER_CHUNK_FAILED',
        'Failed to provision institutional roster chunk.',
        'POST /api/recovery/provision-roster-chunk',
        err
      );
    }
  });

  return router;
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers for API responses & local Express serving
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if ((req.path || '').startsWith('/api/')) {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  const jsonParser = express.json({ limit: '64kb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      next();
      return;
    }
    jsonParser(req, res, (parseErr: unknown) => {
      if (!parseErr) {
        next();
        return;
      }
      const errObj = parseErr as { status?: number; statusCode?: number; type?: string };
      if (errObj.type === 'entity.too.large' || errObj.status === 413 || errObj.statusCode === 413) {
        res.status(413).json({
          success: false,
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          error: 'Request payload exceeds the 64KB limit.',
        });
        return;
      }
      if (parseErr instanceof SyntaxError || errObj.type === 'entity.parse.failed' || errObj.status === 400) {
        res.status(400).json({
          success: false,
          ok: false,
          code: 'MALFORMED_JSON',
          error: 'Malformed JSON request body.',
        });
        return;
      }
      next(parseErr);
    });
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, runtime: process.env.VERCEL ? 'vercel' : 'node', serverNowMs: Date.now() });
  });

  app.get('/api/server-time', (_req: Request, res: Response) => {
    const serverNowMs = Date.now();
    res.json({
      ok: true,
      serverNowMs,
      timezone: 'Asia/Kolkata',
      istOffsetMinutes: 330,
    });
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
