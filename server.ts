import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db, getMadagascarDateString } from './server/db';
import { parsePaymentSms, splitMultipleSms } from './server/smsParser';
import {
  ADMIN_PHONE,
  buildTelUri,
  buildUssdCode,
  normalizePhoneNumber
} from './src/utils/phone';
import {
  SubscriptionPlan,
  SubscriptionStatus,
  User
} from './src/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// Disable caching for API and dynamic responses
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const OTP_SECRET = process.env.OTP_SECRET || JWT_SECRET;
const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;

// ============================================================================
// HELPERS: COOKIES, OTP CRYPTO, TIMING-SAFE COMPARE, WEBSOCKET CLIENTS
// ============================================================================

const clients = new Map<string, Set<WebSocket>>();
const activeSessionIds = new Map<string, string>();

function hasOpenWebSocket(userId: string): boolean {
  const set = clients.get(userId);
  if (!set) return false;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) {
      return true;
    }
    set.delete(ws);
  }
  if (set.size === 0) clients.delete(userId);
  return false;
}

function pushUserUpdate(user: User) {
  clients.get(user.id)?.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'user_update', user }));
    }
  });
}

function isHttpsRequest(req: express.Request): boolean {
  return req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
}

function setSessionCookie(req: express.Request, res: express.Response, token: string) {
  const maxAge = 30 * 24 * 60 * 60;
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `mco_session=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; ${attrs}`);
}

function clearSessionCookie(req: express.Request, res: express.Response) {
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `mco_session=; Path=/; Max-Age=0; ${attrs}`);
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function hashOtp(phoneNumber: string, code: string): string {
  return crypto
    .createHmac('sha256', OTP_SECRET)
    .update(`${phoneNumber}:${code}`)
    .digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  return crypto.timingSafeEqual(Buffer.from(aHex, 'hex'), Buffer.from(bHex, 'hex'));
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

const TRACCAR_CLOUD_SMS_URL = 'https://www.traccar.org/sms/';

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const second = parseInt(m172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function isTraccarGateway(url: URL, apiKey: string): boolean {
  return (
    url.hostname.toLowerCase().includes('traccar.org') ||
    url.port === '8082' ||
    apiKey.includes(':APA91b')
  );
}

async function postSmsGateway(
  targetUrl: URL,
  apiKey: string,
  phoneNumber: string,
  message: string,
  timeoutMs: number
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };

  if (apiKey) {
    if (isTraccarGateway(targetUrl, apiKey)) {
      headers['Authorization'] = apiKey.replace(/^Bearer\s+/i, '');
    } else if (/^(Bearer|Basic)\s+/i.test(apiKey)) {
      headers['Authorization'] = apiKey;
    } else {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
  }

  const slotRaw = process.env.SMS_GATEWAY_SLOT?.trim();
  const payload: Record<string, unknown> = {
    to: phoneNumber,
    message
  };
  if (slotRaw !== undefined && slotRaw !== '' && /^\d+$/.test(slotRaw)) {
    payload.slot = parseInt(slotRaw, 10);
  }

  const response = await fetch(targetUrl.toString(), {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(payload)
  });

  const rawText = await response.text().catch(() => '');

  if (!response.ok) {
    throw new Error(`Erreur passerelle SMS (${response.status}): ${rawText || response.statusText}`);
  }

  // Traccar Cloud (https://www.traccar.org/sms/) returns HTTP 200 even when FCM fails!
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText);
      const firstErr = parsed?.responses?.find((r: any) => r && r.success === false)?.error;
      if (
        (typeof parsed?.failureCount === 'number' && parsed.failureCount > 0) ||
        parsed?.successCount === 0 ||
        firstErr
      ) {
        const errCode = firstErr?.code || 'unknown';
        const errMsg = firstErr?.message || rawText;
        console.error('[SMS Gateway Delivery Failed]', {
          url: targetUrl.toString(),
          errCode,
          errMsg
        });
        if (/registration-token-not-registered|invalid-argument/i.test(String(errCode))) {
          throw new Error(
            `Jeton Traccar Cloud invalide ou expiré (${errCode}). Ouvrez Traccar SMS Gateway sur Android, copiez le nouveau Cloud API Key et mettez à jour SMS_GATEWAY_API_KEY.`
          );
        }
        throw new Error(`Échec passerelle Traccar (${errCode}): ${errMsg}`);
      }
    } catch (jsonErr: any) {
      if (
        jsonErr?.message?.startsWith('Jeton Traccar') ||
        jsonErr?.message?.startsWith('Échec passerelle')
      ) {
        throw jsonErr;
      }
      // Non-JSON 200 OK from custom SMS gateway -> treat as accepted
    }
  }
}

async function sendSmsOtp(phoneNumber: string, code: string): Promise<{ sentViaGateway: boolean; devPreviewCode?: string }> {
  const gatewayUrl = process.env.SMS_GATEWAY_URL?.trim();
  const gatewayApiKey = process.env.SMS_GATEWAY_API_KEY?.trim() || '';
  const smsMessage = `Comptage MCO : votre code de validation est ${code}. Valable 5 minutes.`;

  if (gatewayUrl) {
    let parsed: URL;
    try {
      parsed = new URL(gatewayUrl);
    } catch {
      throw new Error('URL de passerelle SMS invalide (SMS_GATEWAY_URL)');
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('URL de passerelle SMS invalide (protocole http/https requis)');
    }

    const isLoopback =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    const isPrivate = isPrivateOrLocalHost(parsed.hostname);
    const hasFcmCloudToken = gatewayApiKey.includes(':APA91b');

    // In cloud production (e.g. Railway), a non-loopback private LAN/hotspot IP cannot be reached:
    // go straight to Traccar Cloud relay if an FCM Cloud token is present.
    if (process.env.NODE_ENV === 'production' && isPrivate && !isLoopback && hasFcmCloudToken) {
      await postSmsGateway(new URL(TRACCAR_CLOUD_SMS_URL), gatewayApiKey, phoneNumber, smsMessage, 10000);
      return { sentViaGateway: true };
    }

    try {
      await postSmsGateway(parsed, gatewayApiKey, phoneNumber, smsMessage, isPrivate ? 2000 : 10000);
      return { sentViaGateway: true };
    } catch (primaryErr: any) {
      if (isPrivate && !isLoopback && hasFcmCloudToken) {
        await postSmsGateway(new URL(TRACCAR_CLOUD_SMS_URL), gatewayApiKey, phoneNumber, smsMessage, 10000);
        return { sentViaGateway: true };
      }
      throw primaryErr;
    }
  }

  // No external SMS gateway configured
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Passerelle SMS non configurée (SMS_GATEWAY_URL requis en production)');
  }

  console.log(`[OTP DEV] Code pour ${phoneNumber}: ${code}`);
  return { sentViaGateway: false, devPreviewCode: code };
}

// ============================================================================
// AUTH MIDDLEWARES
// ============================================================================

interface AuthenticatedRequest extends express.Request {
  authUser?: User;
}

async function authenticateBearer(req: AuthenticatedRequest): Promise<User | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const decoded = jwt.verify(token, JWT_SECRET) as {
    userId: string;
    phoneNumber: string;
    sessionId?: string;
  };
  if (!decoded?.userId) return null;

  const user = await db.findUserById(decoded.userId);
  if (!user || user.is_blacklisted) return null;

  let expectedSessionId = activeSessionIds.get(user.id);
  if (!expectedSessionId) {
    expectedSessionId = (await db.getActiveSessionId(user.id)) ?? undefined;
    if (expectedSessionId) activeSessionIds.set(user.id, expectedSessionId);
  }
  if (expectedSessionId && decoded.sessionId !== expectedSessionId) {
    return null;
  }
  if (!expectedSessionId && decoded.sessionId) {
    activeSessionIds.set(user.id, decoded.sessionId);
    await db.setActiveSessionId(user.id, decoded.sessionId);
  }

  return user;
}

async function requireAuth(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  try {
    const user = await authenticateBearer(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentification OTP requise' });
    }
    req.authUser = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Session invalide ou expirée' });
  }
}

async function requireAdmin(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  try {
    const user = await authenticateBearer(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentification OTP requise' });
    }
    // Exclusive Admin Authority strictly bound to OTP-verified +261347685594
    if (user.role !== 'admin' || user.phone_number !== ADMIN_PHONE) {
      return res.status(403).json({
        error: 'Accès refusé : réservé exclusivement au numéro administrateur 0347685594'
      });
    }
    req.authUser = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Session invalide ou expirée' });
  }
}

// ============================================================================
// HEALTH & PUBLIC CONFIG
// ============================================================================

app.get('/api/ping', (_req, res) => {
  res.json({ status: 'ok', time: Date.now(), storage: db.getStorageMode() });
});

app.get('/api/config', async (_req, res) => {
  const prices = await db.getConfig();
  res.json({
    prices,
    merchants: {
      mvola: prices.mvolaMerchant
    }
  });
});

// ============================================================================
// MOBILE OTP AUTHENTICATION ROUTES (NO EMAIL)
// ============================================================================

app.get('/api/auth/check-phone', async (req, res) => {
  try {
    const raw = typeof req.query.phoneNumber === 'string' ? req.query.phoneNumber : '';
    const normalized = normalizePhoneNumber(raw);
    if (!normalized) {
      return res.json({ valid: false, exists: false });
    }
    const existingUser = await db.findUserByPhone(normalized);
    return res.json({
      valid: true,
      exists: Boolean(existingUser)
    });
  } catch {
    return res.json({ valid: false, exists: false });
  }
});

app.post('/api/auth/otp/send', async (req, res) => {
  try {
    const { phoneNumber } = req.body || {};
    const normalized = normalizePhoneNumber(phoneNumber);

    if (!normalized) {
      return res.status(400).json({
        error: 'Numéro mobile invalide. Utilisez un numéro Madagascar valide (032, 033, 034, 037, 038).'
      });
    }

    const existingUser = await db.findUserByPhone(normalized);
    if (existingUser?.is_blacklisted) {
      return res.status(403).json({ error: 'Ce numéro est bloqué sur la plateforme.' });
    }
    if (existingUser && hasOpenWebSocket(existingUser.id)) {
      return res.status(409).json({
        error: 'Ce numéro est déjà connecté sur un autre appareil. Déconnectez-le d’abord.'
      });
    }

    const latestOtp = await db.getLatestOtp(normalized);
    if (latestOtp) {
      const elapsed = Date.now() - new Date(latestOtp.created_at).getTime();
      if (elapsed < OTP_RESEND_COOLDOWN_MS) {
        const waitSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
        return res.status(429).json({
          error: `Veuillez patienter ${waitSeconds}s avant de demander un nouveau code.`,
          cooldownRemaining: waitSeconds
        });
      }
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = hashOtp(normalized, code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    const createdOtp = await db.createOtp({
      phone_number: normalized,
      code_hash: codeHash,
      expires_at: expiresAt,
      attempts: 0,
      max_attempts: OTP_MAX_ATTEMPTS
    });

    let smsResult: { sentViaGateway: boolean; devPreviewCode?: string };
    try {
      smsResult = await sendSmsOtp(normalized, code);
    } catch (sendErr) {
      await db.consumeOtp(createdOtp.id).catch(() => {});
      throw sendErr;
    }

    res.json({
      success: true,
      phoneNumber: normalized,
      expiresInSeconds: OTP_TTL_MS / 1000,
      cooldownSeconds: OTP_RESEND_COOLDOWN_MS / 1000,
      sentViaGateway: smsResult.sentViaGateway,
      ...(smsResult.devPreviewCode ? { devPreviewCode: smsResult.devPreviewCode } : {})
    });
  } catch (err: any) {
    console.error('[OTP Send Error]', err);
    res.status(500).json({ error: err.message || "Erreur lors de l'envoi du code OTP" });
  }
});

app.post('/api/auth/otp/verify', async (req, res) => {
  try {
    const { phoneNumber, code, subscriptionPlan } = req.body || {};
    const normalized = normalizePhoneNumber(phoneNumber);

    if (!normalized) {
      return res.status(400).json({ error: 'Numéro mobile invalide' });
    }

    const cleanCode = String(code || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return res.status(400).json({ error: 'Le code OTP doit contenir 6 chiffres' });
    }

    const otpRecord = await db.getLatestOtp(normalized);
    if (!otpRecord) {
      return res.status(400).json({ error: 'Aucun code actif trouvé. Demandez un nouveau code.' });
    }

    if (new Date(otpRecord.expires_at).getTime() <= Date.now()) {
      await db.consumeOtp(otpRecord.id);
      return res.status(400).json({ error: 'Code OTP expiré. Veuillez en demander un nouveau.' });
    }

    if (otpRecord.attempts >= otpRecord.max_attempts) {
      await db.consumeOtp(otpRecord.id);
      return res.status(429).json({
        error: 'Nombre maximal de tentatives atteint. Demandez un nouveau code.'
      });
    }

    const candidateHash = hashOtp(normalized, cleanCode);
    if (!timingSafeHexEqual(candidateHash, otpRecord.code_hash)) {
      const nextAttempts = otpRecord.attempts + 1;
      await db.incrementOtpAttempts(otpRecord.id, nextAttempts);
      const remaining = Math.max(0, otpRecord.max_attempts - nextAttempts);
      return res.status(401).json({
        error:
          remaining > 0
            ? `Code OTP incorrect (${remaining} tentative${remaining > 1 ? 's' : ''} restante${remaining > 1 ? 's' : ''})`
            : 'Code OTP incorrect. Nombre maximal de tentatives atteint, demandez un nouveau code.',
        attemptsRemaining: remaining
      });
    }

    await db.consumeOtp(otpRecord.id);

    const allowedPlans: SubscriptionPlan[] = ['pending', 'trial', 'monthly', 'yearly'];
    const safePlan: SubscriptionPlan = allowedPlans.includes(subscriptionPlan)
      ? subscriptionPlan
      : 'pending';

    const user = await db.upsertValidatedUser({
      phoneNumber: normalized,
      subscriptionPlan: safePlan
    });

    if (user.is_blacklisted) {
      return res.status(403).json({ error: 'Votre compte est suspendu / bloqué.' });
    }

    if (hasOpenWebSocket(user.id)) {
      return res.status(409).json({
        error: 'Ce numéro est déjà connecté sur un autre appareil. Déconnectez-le d’abord.'
      });
    }

    const sessionId = crypto.randomUUID();
    activeSessionIds.set(user.id, sessionId);
    await db.setActiveSessionId(user.id, sessionId);

    const token = jwt.sign(
      { userId: user.id, phoneNumber: user.phone_number, role: user.role, sessionId },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err: any) {
    console.error('[OTP Verify Error]', err);
    res.status(500).json({ error: err.message || 'Erreur lors de la vérification OTP' });
  }
});

app.get('/api/auth/session', async (req, res) => {
  try {
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : null;
    const cookieToken = parseCookie(req.headers.cookie, 'mco_session');
    const token = bearer || cookieToken;

    if (!token) {
      return res.status(401).json({ error: 'Non connecté' });
    }

    const decoded = jwt.verify(token, JWT_SECRET) as { userId: string; sessionId?: string };
    const user = await db.findUserById(decoded.userId);
    if (!user || user.is_blacklisted) {
      clearSessionCookie(req, res);
      return res.status(401).json({ error: 'Session invalide' });
    }

    let expectedSessionId = activeSessionIds.get(user.id);
    if (!expectedSessionId) {
      expectedSessionId = (await db.getActiveSessionId(user.id)) ?? undefined;
      if (expectedSessionId) activeSessionIds.set(user.id, expectedSessionId);
    }
    if (expectedSessionId && decoded.sessionId !== expectedSessionId) {
      clearSessionCookie(req, res);
      return res.status(401).json({ error: 'Ce numéro est connecté sur un autre appareil' });
    }
    if (!expectedSessionId && decoded.sessionId) {
      activeSessionIds.set(user.id, decoded.sessionId);
      await db.setActiveSessionId(user.id, decoded.sessionId);
    }

    res.json({ token, user });
  } catch {
    clearSessionCookie(req, res);
    res.status(401).json({ error: 'Session expirée' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : null;
    const cookieToken = parseCookie(req.headers.cookie, 'mco_session');
    const token = bearer || cookieToken;
    if (token) {
      const decoded = jwt.verify(token, JWT_SECRET) as { userId: string; sessionId?: string };
      if (decoded?.userId) {
        const expected =
          activeSessionIds.get(decoded.userId) ??
          (await db.getActiveSessionId(decoded.userId));
        if (!expected || !decoded.sessionId || expected === decoded.sessionId) {
          activeSessionIds.delete(decoded.userId);
          await db.setActiveSessionId(decoded.userId, null);
          clients.get(decoded.userId)?.forEach((ws) => ws.close());
          clients.delete(decoded.userId);
        }
      }
    }
  } catch {
    // ignore invalid token on logout
  }
  clearSessionCookie(req, res);
  res.json({ success: true });
});

// ============================================================================
// AUTHENTICATED USER ROUTES
// ============================================================================

app.post('/api/user/update-company-name', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { companyName } = req.body || {};
    if (typeof companyName !== 'string' || !companyName.trim()) {
      return res.status(400).json({ error: 'Nom de société invalide' });
    }
    const updated = await db.updateUser(req.authUser!.id, {
      company_name: companyName.trim().slice(0, 80)
    });
    if (!updated) return res.status(404).json({ error: 'Utilisateur non trouvé' });
    pushUserUpdate(updated);
    res.json({ user: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/select-plan', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { subscriptionPlan } = req.body || {};
    const allowed: SubscriptionPlan[] = ['pending', 'trial', 'monthly', 'yearly'];
    if (!allowed.includes(subscriptionPlan)) {
      return res.status(400).json({ error: 'Offre invalide' });
    }
    if (req.authUser!.role === 'admin') {
      return res.json({ user: req.authUser });
    }
    const updated = await db.updateUser(req.authUser!.id, {
      subscription_plan: subscriptionPlan,
      subscription_status:
        req.authUser!.subscription_status === 'active' ? 'active' : 'pending_payment'
    });
    if (!updated) return res.status(404).json({ error: 'Utilisateur non trouvé' });
    pushUserUpdate(updated);
    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// DIRECT USSD PAYMENT LINKED TO REGISTERED PHONE NUMBER (NO EXTERNAL PAYMENT API)
// ============================================================================

app.post('/api/payment/initiate', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const user = req.authUser!;
    const { operator = 'mvola', plan } = req.body || {};

    if (operator !== 'mvola') {
      return res.status(400).json({ error: 'Opérateur invalide (mvola requis)' });
    }

    const config = await db.getConfig();
    const targetPlan: SubscriptionPlan =
      plan === 'yearly' ? 'yearly' : plan === 'monthly' ? 'monthly' : user.subscription_plan;
    const amount = targetPlan === 'yearly' ? config.yearly : config.monthly;

    // Update user's selected plan to pending_payment if not already active
    if (user.role !== 'admin' && user.subscription_status !== 'active') {
      await db.updateUser(user.id, {
        subscription_plan: targetPlan === 'pending' ? 'monthly' : targetPlan,
        subscription_status: 'pending_payment'
      });
    }

    const registeredLocalPhone = '0' + user.phone_number.slice(4);
    const merchantNumber = config.mvolaMerchant;
    const template = config.mvolaUssdTemplate;
    const ussdCode = buildUssdCode(template, merchantNumber, amount);
    const telUri = buildTelUri(ussdCode);

    return res.json({
      mode: 'ussd',
      operator: 'mvola',
      phoneNumber: user.phone_number,
      merchantNumber,
      amount,
      ussdCode,
      telUri,
      message: `Composez ${ussdCode} (MVola) uniquement depuis votre numéro inscrit (${registeredLocalPhone}). L'abonnement sera activé dès réception du SMS.`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Erreur lors de la préparation USSD' });
  }
});

// ============================================================================
// SMS RECONCILIATION ENGINE (SHARED BY MANUAL ADMIN INGESTION & WEBHOOK)
// ============================================================================

async function processPaymentSms(rawSms: string, source: 'manual' | 'webhook') {
  const config = await db.getConfig();
  const merchantNumbers = [
    config.mvolaMerchant,
    ADMIN_PHONE
  ];
  const parsed = parsePaymentSms(rawSms, merchantNumbers);
  const validationDate = getMadagascarDateString();

  // Rule 0: Invalid / unparseable SMS
  if (!parsed.isValidPayment || !parsed.senderPhone || !parsed.amount) {
    return db.createSmsLog({
      raw_sms: rawSms,
      source,
      operator: parsed.operator,
      sender_phone: parsed.senderPhone,
      amount: parsed.amount,
      transaction_ref: parsed.transactionRef,
      validation_date: validationDate,
      status: 'ignored_invalid_sms',
      status_reason: parsed.parseError || 'SMS de paiement invalide',
      matched_user_id: null
    });
  }

  // Rule 1: Unregistered phone number -> IGNORE (do NOT create user, do NOT activate)
  const matchedUser = await db.findUserByPhone(parsed.senderPhone);
  if (!matchedUser) {
    return db.createSmsLog({
      raw_sms: rawSms,
      source,
      operator: parsed.operator,
      sender_phone: parsed.senderPhone,
      amount: parsed.amount,
      transaction_ref: parsed.transactionRef,
      validation_date: validationDate,
      status: 'ignored_unregistered',
      status_reason: `Numéro ${parsed.senderPhone} non inscrit dans la base admin`,
      matched_user_id: null
    });
  }

  // Rule 2: Same calendar day duplicate -> IGNORE
  const alreadyActivatedToday = await db.hasSmsActivationForDay(
    parsed.senderPhone,
    validationDate
  );
  if (alreadyActivatedToday) {
    return db.createSmsLog({
      raw_sms: rawSms,
      source,
      operator: parsed.operator,
      sender_phone: parsed.senderPhone,
      amount: parsed.amount,
      transaction_ref: parsed.transactionRef,
      validation_date: validationDate,
      status: 'ignored_duplicate_day',
      status_reason: `Une activation automatique a déjà été enregistrée aujourd'hui (${validationDate}) pour ${parsed.senderPhone}`,
      matched_user_id: matchedUser.id
    });
  }

  // Check minimum amount against config (already loaded above)
  const minAmount = config.monthly;
  if (parsed.amount < minAmount) {
    return db.createSmsLog({
      raw_sms: rawSms,
      source,
      operator: parsed.operator,
      sender_phone: parsed.senderPhone,
      amount: parsed.amount,
      transaction_ref: parsed.transactionRef,
      validation_date: validationDate,
      status: 'ignored_invalid_sms',
      status_reason: `Montant reçu (${parsed.amount} Ar) inférieur au tarif minimum (${minAmount} Ar)`,
      matched_user_id: matchedUser.id
    });
  }

  // Determine plan & duration
  let targetPlan: SubscriptionPlan = 'monthly';
  let daysToAdd = config.monthlyDays;

  if (parsed.amount >= config.yearly) {
    targetPlan = 'yearly';
    daysToAdd = config.yearlyDays;
  }

  // Record activation log FIRST (unique index uq_sms_activation_per_day guards against races)
  const log = await db.createSmsLog({
    raw_sms: rawSms,
    source,
    operator: parsed.operator,
    sender_phone: parsed.senderPhone,
    amount: parsed.amount,
    transaction_ref: parsed.transactionRef,
    validation_date: validationDate,
    status: 'activated',
    status_reason: `Abonnement ${targetPlan} (+${daysToAdd} jours) activé via MVola`,
    matched_user_id: matchedUser.id
  });

  if (log.status !== 'activated') {
    return log;
  }

  // Rule 3: Activate or extend subscription (unless admin already unlimited)
  if (matchedUser.role !== 'admin') {
    const now = Date.now();
    const currentEnd = matchedUser.subscription_end_at
      ? new Date(matchedUser.subscription_end_at).getTime()
      : 0;
    const baseTime = Math.max(now, currentEnd);
    const startAt =
      matchedUser.subscription_status === 'active' && matchedUser.subscription_start_at
        ? matchedUser.subscription_start_at
        : new Date(now).toISOString();
    const endAt = new Date(baseTime + daysToAdd * 24 * 60 * 60 * 1000).toISOString();

    const updatedUser = await db.updateUser(matchedUser.id, {
      subscription_plan: targetPlan,
      subscription_status: 'active',
      subscription_start_at: startAt,
      subscription_end_at: endAt
    });

    if (updatedUser) {
      pushUserUpdate(updatedUser);
    }
  }

  return log;
}

// Secure public webhook for automated SMS gateway / Android forwarder
app.post('/api/webhooks/sms', async (req, res) => {
  try {
    const expectedSecret = process.env.SMS_WEBHOOK_SECRET?.trim();
    if (!expectedSecret) {
      return res.status(503).json({
        error: 'Webhook SMS non configuré (SMS_WEBHOOK_SECRET manquant côté serveur)'
      });
    }

    const headerSecret =
      (req.headers['x-webhook-secret'] as string) ||
      (req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '');

    if (!headerSecret || !timingSafeStringEqual(headerSecret, expectedSecret)) {
      return res.status(401).json({ error: 'Signature webhook invalide' });
    }

    const body = req.body || {};
    const rawSms = body.text || body.sms || body.message || body.body || body.content || body.msg;
    if (typeof rawSms !== 'string' || !rawSms.trim()) {
      return res.status(400).json({ error: 'Champ SMS manquant (text / sms / message / body)' });
    }

    const result = await processPaymentSms(rawSms, 'webhook');
    res.json({ success: true, result });
  } catch (err: any) {
    console.error('[SMS Webhook Error]', err);
    res.status(500).json({ error: err.message || 'Erreur traitement webhook SMS' });
  }
});

// ============================================================================
// ADMIN ROUTES (EXCLUSIVELY OTP-AUTHENTICATED +261347685594)
// ============================================================================

app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const users = await db.listUsers(search, status);
    res.json(users);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Unlimited Admin Authority: update plan, status, custom days, unlimited, or suspend
app.post('/api/admin/users/subscription', requireAdmin, async (req, res) => {
  try {
    const {
      userId,
      subscriptionPlan,
      subscriptionStatus,
      addDays,
      setDaysFromNow,
      setUnlimited
    } = req.body || {};

    if (!userId) return res.status(400).json({ error: 'userId requis' });

    const user = await db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'Utilisateur non trouvé' });

    const now = Date.now();
    const patch: Partial<User> = {};

    const validPlans: SubscriptionPlan[] = ['pending', 'trial', 'monthly', 'yearly', 'unlimited'];
    const validStatuses: SubscriptionStatus[] = [
      'inactive',
      'pending_payment',
      'active',
      'expired',
      'suspended'
    ];

    if (subscriptionPlan && validPlans.includes(subscriptionPlan)) {
      patch.subscription_plan = subscriptionPlan;
    }

    if (subscriptionStatus && validStatuses.includes(subscriptionStatus)) {
      patch.subscription_status = subscriptionStatus;
    }

    if (setUnlimited === true || subscriptionPlan === 'unlimited') {
      patch.subscription_plan = 'unlimited';
      patch.subscription_status = 'active';
      patch.subscription_start_at = user.subscription_start_at || new Date(now).toISOString();
      patch.subscription_end_at = null;
    } else if (typeof setDaysFromNow === 'number' && Number.isFinite(setDaysFromNow)) {
      const endMs = now + setDaysFromNow * 24 * 60 * 60 * 1000;
      patch.subscription_start_at = new Date(now).toISOString();
      patch.subscription_end_at = new Date(endMs).toISOString();
      if (!patch.subscription_status) {
        patch.subscription_status = setDaysFromNow > 0 ? 'active' : 'expired';
      }
    } else if (typeof addDays === 'number' && Number.isFinite(addDays) && addDays !== 0) {
      const currentEnd = user.subscription_end_at
        ? new Date(user.subscription_end_at).getTime()
        : 0;
      const base = Math.max(now, currentEnd);
      patch.subscription_start_at = user.subscription_start_at || new Date(now).toISOString();
      patch.subscription_end_at = new Date(base + addDays * 24 * 60 * 60 * 1000).toISOString();
      if (!patch.subscription_status) {
        patch.subscription_status = 'active';
      }
      if (!patch.subscription_plan && user.subscription_plan === 'pending') {
        patch.subscription_plan = addDays >= 365 ? 'yearly' : addDays <= 7 ? 'trial' : 'monthly';
      }
    }

    if (subscriptionStatus === 'suspended' || subscriptionStatus === 'inactive') {
      patch.subscription_status = subscriptionStatus;
    }

    // Protect Admin's own unlimited access
    if (user.phone_number === ADMIN_PHONE) {
      patch.role = 'admin';
      patch.subscription_plan = 'unlimited';
      patch.subscription_status = 'active';
      patch.subscription_end_at = null;
    }

    const updated = await db.updateUser(userId, patch);
    if (!updated) return res.status(404).json({ error: 'Erreur mise à jour' });

    pushUserUpdate(updated);
    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/users/toggle-blacklist', requireAdmin, async (req, res) => {
  try {
    const { userId } = req.body || {};
    const user = await db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'Non trouvé' });
    if (user.phone_number === ADMIN_PHONE) {
      return res.status(400).json({ error: 'Impossible de bloquer le compte administrateur principal' });
    }

    const newStatus = !user.is_blacklisted;
    const updated = await db.updateUser(userId, {
      is_blacklisted: newStatus,
      subscription_status: newStatus ? 'suspended' : user.subscription_status
    });

    if (newStatus) {
      clients.get(userId)?.forEach((ws) => ws.close());
      clients.delete(userId);
    }

    res.json({ success: true, isBlacklisted: newStatus, user: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/users/delete', requireAdmin, async (req, res) => {
  try {
    const { userId } = req.body || {};
    const user = await db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'Utilisateur non trouvé' });
    if (user.phone_number === ADMIN_PHONE) {
      return res.status(400).json({ error: 'Impossible de supprimer le compte administrateur principal' });
    }

    const deleted = await db.deleteUser(userId);
    if (!deleted) return res.status(500).json({ error: 'Suppression échouée' });

    clients.get(userId)?.forEach((ws) => ws.close());
    clients.delete(userId);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/sms/ingest', requireAdmin, async (req, res) => {
  try {
    const { smsText, messages } = req.body || {};
    const list: string[] = Array.isArray(messages)
      ? messages.map((m) => String(m || '').trim()).filter(Boolean)
      : splitMultipleSms(String(smsText || ''));

    if (list.length === 0) {
      return res.status(400).json({ error: 'Aucun SMS à analyser' });
    }

    const results = [];
    for (const raw of list) {
      const log = await processPaymentSms(raw, 'manual');
      results.push(log);
    }

    res.json({ success: true, results });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Erreur traitement SMS' });
  }
});

app.get('/api/admin/sms/logs', requireAdmin, async (_req, res) => {
  try {
    const logs = await db.listSmsLogs(100);
    res.json(logs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/config', requireAdmin, async (_req, res) => {
  const prices = await db.getConfig();
  res.json({ prices });
});

app.post('/api/admin/update-config', requireAdmin, async (req, res) => {
  try {
    const {
      monthlyPrice,
      yearlyPrice,
      trialDays,
      monthlyDays,
      yearlyDays,
      mvolaMerchant,
      mvolaUssdTemplate
    } = req.body || {};
    const updated = await db.updateConfig({
      monthly: typeof monthlyPrice === 'number' ? monthlyPrice : undefined,
      yearly: typeof yearlyPrice === 'number' ? yearlyPrice : undefined,
      trialDays: typeof trialDays === 'number' ? trialDays : undefined,
      monthlyDays: typeof monthlyDays === 'number' ? monthlyDays : undefined,
      yearlyDays: typeof yearlyDays === 'number' ? yearlyDays : undefined,
      mvolaMerchant: typeof mvolaMerchant === 'string' ? mvolaMerchant : undefined,
      mvolaUssdTemplate: typeof mvolaUssdTemplate === 'string' ? mvolaUssdTemplate : undefined
    });
    res.json({ success: true, prices: updated });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ============================================================================
// WEBSOCKET REAL-TIME SYNC
// ============================================================================

wss.on('connection', (ws) => {
  let userId: string | null = null;

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message.toString());

      if (data.type === 'auth') {
        const decoded = jwt.verify(data.token, JWT_SECRET) as { userId: string; sessionId?: string };
        userId = decoded.userId;
        const user = await db.findUserById(userId);

        if (!user || user.is_blacklisted) {
          ws.send(JSON.stringify({ type: 'error', message: 'Votre compte est bloqué.' }));
          ws.close();
          return;
        }

        let expectedSessionId = activeSessionIds.get(userId) || null;
        if (!expectedSessionId) {
          expectedSessionId = await db.getActiveSessionId(userId);
          if (expectedSessionId) {
            activeSessionIds.set(userId, expectedSessionId);
          }
        }
        if (expectedSessionId && decoded.sessionId !== expectedSessionId) {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Ce numéro est déjà connecté sur un autre appareil.'
          }));
          ws.close();
          return;
        }
        if (!expectedSessionId && decoded.sessionId) {
          activeSessionIds.set(userId, decoded.sessionId);
          await db.setActiveSessionId(userId, decoded.sessionId);
        }

        if (hasOpenWebSocket(userId)) {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Ce numéro est déjà ouvert sur un autre appareil (1 connexion simultanée max).'
          }));
          ws.close();
          return;
        }

        if (!clients.has(userId)) clients.set(userId, new Set());
        clients.get(userId)!.add(ws);

        const state = await db.getUserState(userId);
        if (state) {
          ws.send(JSON.stringify({ type: 'init', state }));
        }
      }

      if (data.type === 'update' && userId) {
        await db.upsertUserState(userId, data.state);
        clients.get(userId)?.forEach((client) => {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: 'update', state: data.state }));
          }
        });
      }
    } catch {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'error', message: 'Session WebSocket invalide' }));
      }
    }
  });

  ws.on('close', () => {
    if (userId && clients.has(userId)) {
      clients.get(userId)!.delete(ws);
      if (clients.get(userId)!.size === 0) clients.delete(userId);
    }
  });
});

// ============================================================================
// SERVER STARTUP (VITE DEV MIDDLEWARE / STATIC PROD)
// ============================================================================

async function startServer() {
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Route API introuvable' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server }
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      if (!fs.existsSync(indexHtmlPath)) {
        return res.status(503).send('Build manquant : exécutez "npm run build" avant de démarrer.');
      }
      res.sendFile(indexHtmlPath);
    });
  }

  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });

  db.init()
    .then((dbStatus) => {
      console.log(`Database mode: ${dbStatus.storage}`);
    })
    .catch((err) => {
      console.error('Database init warning:', err);
    });
}

startServer();