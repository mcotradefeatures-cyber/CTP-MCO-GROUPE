import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { v4 as uuidv4 } from 'uuid';
import WebSocket from 'ws';
import {
  PaymentSmsLog,
  SubscriptionConfig,
  SubscriptionPlan,
  SubscriptionStatus,
  User
} from '../src/types';
import { ADMIN_PHONE } from '../src/utils/phone';

const __dbDir = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dbDir, '..');

function hydrateEnvFromFiles() {
  const dirs = Array.from(new Set([process.cwd(), PROJECT_ROOT]));
  const candidates = ['.env.local', '.env', '.env.example'];
  for (const dir of dirs) {
    for (const filename of candidates) {
      const filePath = path.resolve(dir, filename);
      if (!fs.existsSync(filePath)) continue;
      try {
        const content = fs.readFileSync(filePath, 'utf8');
        for (const rawLine of content.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('#')) continue;
          const eqIdx = line.indexOf('=');
          if (eqIdx <= 0) continue;
          const key = line.slice(0, eqIdx).trim();
          let value = line.slice(eqIdx + 1).trim();
          if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
          ) {
            value = value.slice(1, -1);
          }
          if (key && value && !process.env[key]) {
            process.env[key] = value;
          }
        }
      } catch {
        // ignore unreadable env file
      }
    }
  }
}

hydrateEnvFromFiles();

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  ''
).trim();

const hasValidSupabaseUrl = (() => {
  if (!supabaseUrl) return false;
  try {
    const parsed = new URL(supabaseUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
})();

const fetchWithTimeout: typeof fetch = (input, init) => {
  const timeoutSignal = AbortSignal.timeout(4500);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  return fetch(input, { ...init, signal });
};

export const supabase: SupabaseClient | null =
  hasValidSupabaseUrl && supabaseKey
    ? createClient(supabaseUrl, supabaseKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        },
        global: {
          fetch: fetchWithTimeout
        },
        realtime: {
          transport: WebSocket as any
        }
      })
    : null;

export interface OtpRecord {
  id: string;
  phone_number: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  max_attempts: number;
  consumed_at: string | null;
  created_at: string;
}

export function getMadagascarDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Indian/Antananarivo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

type StoredUser = User & { active_session_id?: string | null };

const DEFAULT_CONFIG: SubscriptionConfig = {
  monthly: 2000,
  yearly: 20000,
  trialDays: 3,
  monthlyDays: 30,
  yearlyDays: 365,
  mvolaMerchant: process.env.MVOLA_MERCHANT_NUMBER?.trim() || '0347685594',
  mvolaUssdTemplate: '#111*1*2*{merchant}*{amount}*1#'
};

// In-memory fallback store used ONLY if Supabase env vars are missing
// or the new schema (/supabase/schema.sql) has not yet been applied.
const memoryUsers = new Map<string, StoredUser>();
const memoryOtps: OtpRecord[] = [];
const memorySmsLogs: PaymentSmsLog[] = [];
const memoryUserData = new Map<string, any>();
const memoryConfig: Record<string, string> = {
  monthly_price: String(DEFAULT_CONFIG.monthly),
  yearly_price: String(DEFAULT_CONFIG.yearly),
  trial_days: String(DEFAULT_CONFIG.trialDays),
  monthly_days: String(DEFAULT_CONFIG.monthlyDays),
  yearly_days: String(DEFAULT_CONFIG.yearlyDays),
  mvola_merchant: DEFAULT_CONFIG.mvolaMerchant,
  mvola_ussd_template: DEFAULT_CONFIG.mvolaUssdTemplate
};

function createDefaultAdminUser(): StoredUser {
  const now = new Date().toISOString();
  return {
    id: '00000000-0000-0000-0000-000000000002',
    phone_number: ADMIN_PHONE,
    company_name: 'ADMIN MCO',
    role: 'admin',
    subscription_plan: 'unlimited',
    subscription_status: 'active',
    subscription_start_at: now,
    subscription_end_at: null,
    active_session_id: null,
    is_blacklisted: false,
    created_at: now,
    updated_at: now
  };
}

memoryUsers.set(ADMIN_PHONE, createDefaultAdminUser());

let useSupabase: boolean | null = null;
let lastSupabaseCheckAt = 0;
let lastFailureLog = '';
let readyCheckPromise: Promise<boolean> | null = null;
const SUPABASE_RETRY_INTERVAL_MS = 60_000;

async function runSupabaseReadinessCheck(): Promise<boolean> {
  if (!supabase) return false;
  lastSupabaseCheckAt = Date.now();
  try {
    const [uRes, oRes, sRes, cRes, dRes] = await Promise.all([
      supabase
        .from('users')
        .select('id, phone_number, role, subscription_plan, subscription_status, active_session_id, is_blacklisted')
        .limit(1),
      supabase
        .from('otp_codes')
        .select('id, phone_number, code_hash, expires_at, attempts, max_attempts, consumed_at')
        .limit(1),
      supabase.from('payment_sms_logs').select('id').limit(1),
      supabase.from('config').select('key, value').limit(1),
      supabase.from('user_data').select('user_id').limit(1)
    ]);

    const firstErr = uRes.error || oRes.error || sRes.error || cRes.error || dRes.error;
    if (firstErr) {
      const reason = firstErr.message || 'schema unavailable';
      const isNetworkFailure = /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|aborted|timeout/i.test(reason);
      const isPermissionDenied = firstErr.code === '42501' || /permission denied/i.test(reason);
      const msg = isNetworkFailure
        ? '[DB] Supabase unreachable in this environment; using in-memory storage.'
        : isPermissionDenied
          ? '[DB] Supabase permission denied (42501): run the updated supabase/schema.sql in Supabase SQL Editor.'
          : `[DB] Supabase schema pending (${reason}); using in-memory storage.`;
      if (msg !== lastFailureLog) {
        console.log(msg);
        lastFailureLog = msg;
      }
      useSupabase = false;
      return false;
    }

    lastFailureLog = '';
    useSupabase = true;
    await ensureAdminUser();
    return true;
  } catch {
    const msg = '[DB] Supabase unavailable; using in-memory storage.';
    if (msg !== lastFailureLog) {
      console.log(msg);
      lastFailureLog = msg;
    }
    useSupabase = false;
    return false;
  }
}

async function isSupabaseReady(): Promise<boolean> {
  if (!supabase) return false;
  if (useSupabase === true) return true;
  if (useSupabase === false && Date.now() - lastSupabaseCheckAt < SUPABASE_RETRY_INTERVAL_MS) {
    return false;
  }
  if (!readyCheckPromise) {
    readyCheckPromise = runSupabaseReadinessCheck().finally(() => {
      readyCheckPromise = null;
    });
  }
  return readyCheckPromise;
}

export async function ensureAdminUser(): Promise<void> {
  const ready = supabase && useSupabase;
  if (!ready || !supabase) {
    const existing = memoryUsers.get(ADMIN_PHONE);
    if (!existing) {
      memoryUsers.set(ADMIN_PHONE, createDefaultAdminUser());
    }
    return;
  }

  const now = new Date().toISOString();
  const { error } = await supabase.from('users').upsert(
    [
      {
        phone_number: ADMIN_PHONE,
        company_name: 'ADMIN MCO',
        role: 'admin',
        subscription_plan: 'unlimited',
        subscription_status: 'active',
        subscription_start_at: now,
        subscription_end_at: null,
        is_blacklisted: false
      }
    ],
    { onConflict: 'phone_number' }
  );
  if (error) {
    console.log('[DB] Admin user sync skipped:', error.message);
  }
}

export function computeEffectiveUser(raw: StoredUser): User {
  const { active_session_id: _omitted, ...user } = raw;
  if (user.phone_number === ADMIN_PHONE || user.role === 'admin') {
    return {
      ...user,
      role: 'admin',
      subscription_plan: 'unlimited',
      subscription_status: 'active',
      subscription_end_at: null
    };
  }

  if (
    user.subscription_status === 'active' &&
    user.subscription_plan !== 'unlimited' &&
    user.subscription_end_at &&
    new Date(user.subscription_end_at).getTime() <= Date.now()
  ) {
    return {
      ...user,
      subscription_status: 'expired'
    };
  }

  return user;
}

export const db = {
  getStorageMode(): 'supabase' | 'memory' | 'checking' {
    if (!supabase) return 'memory';
    if (useSupabase === true) return 'supabase';
    if (useSupabase === false) return 'memory';
    return 'checking';
  },

  async init(): Promise<{ storage: 'supabase' | 'memory' }> {
    const ready = await isSupabaseReady();
    return { storage: ready ? 'supabase' : 'memory' };
  },

  async findUserByPhone(phoneNumber: string): Promise<User | null> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .eq('phone_number', phoneNumber)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? computeEffectiveUser(data as User) : null;
    }
    const found = memoryUsers.get(phoneNumber) || null;
    return found ? computeEffectiveUser(found) : null;
  },

  async findUserById(id: string): Promise<User | null> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? computeEffectiveUser(data as User) : null;
    }
    for (const u of memoryUsers.values()) {
      if (u.id === id) return computeEffectiveUser(u);
    }
    return null;
  },

  async getActiveSessionId(userId: string): Promise<string | null> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .select('active_session_id')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data?.active_session_id as string | null) ?? null;
    }
    for (const u of memoryUsers.values()) {
      if (u.id === userId) return u.active_session_id ?? null;
    }
    return null;
  },

  async setActiveSessionId(userId: string, sessionId: string | null): Promise<void> {
    const now = new Date().toISOString();
    if (await isSupabaseReady() && supabase) {
      const { error } = await supabase
        .from('users')
        .update({ active_session_id: sessionId, updated_at: now })
        .eq('id', userId);
      if (error) throw new Error(error.message);
      return;
    }
    for (const [phone, u] of memoryUsers.entries()) {
      if (u.id === userId) {
        memoryUsers.set(phone, { ...u, active_session_id: sessionId, updated_at: now });
        return;
      }
    }
  },

  async upsertValidatedUser(params: {
    phoneNumber: string;
    companyName?: string;
    subscriptionPlan?: SubscriptionPlan;
  }): Promise<User> {
    const { phoneNumber, companyName, subscriptionPlan } = params;
    const isAdmin = phoneNumber === ADMIN_PHONE;
    const now = new Date().toISOString();

    const existing = await this.findUserByPhone(phoneNumber);

    if (existing) {
      const patch: Partial<StoredUser> = {
        updated_at: now
      };
      if (companyName && companyName.trim()) {
        patch.company_name = companyName.trim();
      }
      if (isAdmin) {
        patch.role = 'admin';
        patch.subscription_plan = 'unlimited';
        patch.subscription_status = 'active';
        patch.subscription_end_at = null;
        patch.is_blacklisted = false;
      } else {
        patch.role = 'user';
        // If user never activated yet and chose a plan, update desired pending plan
        if (
          subscriptionPlan &&
          subscriptionPlan !== 'unlimited' &&
          (existing.subscription_status === 'pending_payment' || existing.subscription_status === 'inactive')
        ) {
          patch.subscription_plan = subscriptionPlan;
        }
        // Persist expired status if end date passed
        if (
          existing.subscription_plan !== 'unlimited' &&
          existing.subscription_end_at &&
          new Date(existing.subscription_end_at).getTime() <= Date.now()
        ) {
          patch.subscription_status = 'expired';
        }
      }

      return (await this.updateUser(existing.id, patch)) as User;
    }

    const safePlan: SubscriptionPlan = isAdmin
      ? 'unlimited'
      : subscriptionPlan && subscriptionPlan !== 'unlimited'
        ? subscriptionPlan
        : 'pending';
    const safeStatus: SubscriptionStatus = isAdmin ? 'active' : 'pending_payment';

    const newUser: StoredUser = {
      id: isAdmin ? '00000000-0000-0000-0000-000000000002' : uuidv4(),
      phone_number: phoneNumber,
      company_name: companyName?.trim() || (isAdmin ? 'ADMIN MCO' : ''),
      role: isAdmin ? 'admin' : 'user',
      subscription_plan: safePlan,
      subscription_status: safeStatus,
      subscription_start_at: isAdmin ? now : null,
      subscription_end_at: null,
      active_session_id: null,
      is_blacklisted: false,
      created_at: now,
      updated_at: now
    };

    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .insert([newUser])
        .select()
        .single();
      if (error) throw new Error(error.message);
      return computeEffectiveUser(data as StoredUser);
    }

    memoryUsers.set(phoneNumber, newUser);
    return computeEffectiveUser(newUser);
  },

  async updateUser(id: string, patch: Partial<User>): Promise<User | null> {
    const nextPatch = { ...patch, updated_at: new Date().toISOString() };
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .update(nextPatch)
        .eq('id', id)
        .select()
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? computeEffectiveUser(data as User) : null;
    }

    for (const [phone, u] of memoryUsers.entries()) {
      if (u.id === id) {
        const updated = { ...u, ...nextPatch };
        memoryUsers.set(phone, updated);
        return computeEffectiveUser(updated);
      }
    }
    return null;
  },

  async listUsers(search?: string, statusFilter?: string): Promise<User[]> {
    let rows: User[] = [];
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      rows = (data || []).map((u: any) => computeEffectiveUser(u as User));
    } else {
      rows = Array.from(memoryUsers.values())
        .map(computeEffectiveUser)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      const digits = q.replace(/\D/g, '');
      const localDigits = digits.startsWith('0') ? digits.slice(1) : digits;
      rows = rows.filter((u) => {
        const e164Digits = u.phone_number.replace(/\D/g, '');
        const localPhone = '0' + u.phone_number.slice(4);
        const phoneMatch =
          u.phone_number.toLowerCase().includes(q) ||
          localPhone.includes(q) ||
          (digits.length >= 3 && e164Digits.includes(digits)) ||
          (localDigits.length >= 2 && e164Digits.includes(localDigits));
        const companyMatch = (u.company_name || '').toLowerCase().includes(q);
        return phoneMatch || companyMatch;
      });
    }

    if (statusFilter && statusFilter !== 'all') {
      rows = rows.filter((u) => u.subscription_status === statusFilter);
    }

    return rows;
  },

  async deleteUser(id: string): Promise<boolean> {
    if (await isSupabaseReady() && supabase) {
      const { error, count } = await supabase
        .from('users')
        .delete({ count: 'exact' })
        .eq('id', id);
      if (error) throw new Error(error.message);
      return (count || 0) > 0;
    }

    for (const [phone, u] of memoryUsers.entries()) {
      if (u.id === id) {
        memoryUsers.delete(phone);
        return true;
      }
    }
    return false;
  },

  // OTP operations
  async getLatestOtp(phoneNumber: string): Promise<OtpRecord | null> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('otp_codes')
        .select('*')
        .eq('phone_number', phoneNumber)
        .is('consumed_at', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data as OtpRecord | null;
    }

    const matches = memoryOtps
      .filter((o) => o.phone_number === phoneNumber && !o.consumed_at)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    return matches[0] || null;
  },

  async createOtp(record: Omit<OtpRecord, 'id' | 'created_at' | 'consumed_at'>): Promise<OtpRecord> {
    const newRec: OtpRecord = {
      id: uuidv4(),
      ...record,
      consumed_at: null,
      created_at: new Date().toISOString()
    };

    if (await isSupabaseReady() && supabase) {
      // Invalidate older unconsumed OTPs for this phone
      await supabase
        .from('otp_codes')
        .update({ consumed_at: new Date().toISOString() })
        .eq('phone_number', record.phone_number)
        .is('consumed_at', null);

      const { data, error } = await supabase
        .from('otp_codes')
        .insert([newRec])
        .select()
        .single();
      if (error) throw new Error(error.message);
      return data as OtpRecord;
    }

    const now = new Date().toISOString();
    for (const o of memoryOtps) {
      if (o.phone_number === record.phone_number && !o.consumed_at) {
        o.consumed_at = now;
      }
    }
    memoryOtps.push(newRec);
    return newRec;
  },

  async incrementOtpAttempts(id: string, nextAttempts: number): Promise<void> {
    if (await isSupabaseReady() && supabase) {
      const { error } = await supabase
        .from('otp_codes')
        .update({ attempts: nextAttempts })
        .eq('id', id);
      if (error) throw new Error(error.message);
      return;
    }
    const found = memoryOtps.find((o) => o.id === id);
    if (found) found.attempts = nextAttempts;
  },

  async consumeOtp(id: string): Promise<void> {
    const now = new Date().toISOString();
    if (await isSupabaseReady() && supabase) {
      const { error } = await supabase
        .from('otp_codes')
        .update({ consumed_at: now })
        .eq('id', id);
      if (error) throw new Error(error.message);
      return;
    }
    const found = memoryOtps.find((o) => o.id === id);
    if (found) found.consumed_at = now;
  },

  // SMS Payment Logs & Reconciliation
  async hasSmsActivationForDay(phoneNumber: string, validationDate: string): Promise<boolean> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('payment_sms_logs')
        .select('id')
        .eq('sender_phone', phoneNumber)
        .eq('validation_date', validationDate)
        .eq('status', 'activated')
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return !!data;
    }

    return memorySmsLogs.some(
      (log) =>
        log.sender_phone === phoneNumber &&
        log.validation_date === validationDate &&
        log.status === 'activated'
    );
  },

  async createSmsLog(entry: Omit<PaymentSmsLog, 'id' | 'created_at'>): Promise<PaymentSmsLog> {
    const log: PaymentSmsLog = {
      id: uuidv4(),
      ...entry,
      created_at: new Date().toISOString()
    };

    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('payment_sms_logs')
        .insert([log])
        .select()
        .single();
      if (error) {
        // Unique index uq_sms_activation_per_day race condition safeguard
        if (error.code === '23505') {
          const dupLog: PaymentSmsLog = {
            ...log,
            status: 'ignored_duplicate_day',
            status_reason: 'Doublon détecté sur la même journée (contrainte base de données)'
          };
          const { data: fallbackData } = await supabase
            .from('payment_sms_logs')
            .insert([dupLog])
            .select()
            .single();
          return (fallbackData as PaymentSmsLog) || dupLog;
        }
        throw new Error(error.message);
      }
      return data as PaymentSmsLog;
    }

    memorySmsLogs.unshift(log);
    return log;
  },

  async listSmsLogs(limit = 100): Promise<PaymentSmsLog[]> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('payment_sms_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) throw new Error(error.message);
      return (data || []) as PaymentSmsLog[];
    }
    return memorySmsLogs.slice(0, limit);
  },

  // Config
  async getConfig(): Promise<SubscriptionConfig> {
    const map: Record<string, string> = { ...memoryConfig };
    if (await isSupabaseReady() && supabase) {
      const { data } = await supabase.from('config').select('key, value');
      if (data) {
        for (const item of data) {
          map[item.key] = item.value;
        }
      }
    }

    return {
      monthly: Number(map.monthly_price) || DEFAULT_CONFIG.monthly,
      yearly: Number(map.yearly_price) || DEFAULT_CONFIG.yearly,
      trialDays: Number(map.trial_days) || DEFAULT_CONFIG.trialDays,
      monthlyDays: Number(map.monthly_days) || DEFAULT_CONFIG.monthlyDays,
      yearlyDays: Number(map.yearly_days) || DEFAULT_CONFIG.yearlyDays,
      mvolaMerchant: map.mvola_merchant || DEFAULT_CONFIG.mvolaMerchant,
      mvolaUssdTemplate: map.mvola_ussd_template || DEFAULT_CONFIG.mvolaUssdTemplate
    };
  },

  async updateConfig(partial: Partial<SubscriptionConfig>): Promise<SubscriptionConfig> {
    const pairs: { key: string; value: string }[] = [];
    const pushIfValid = (key: string, val?: number) => {
      if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
        pairs.push({ key, value: String(val) });
        memoryConfig[key] = String(val);
      }
    };
    const pushIfStr = (key: string, val?: string) => {
      if (typeof val === 'string' && val.trim()) {
        pairs.push({ key, value: val.trim() });
        memoryConfig[key] = val.trim();
      }
    };

    pushIfValid('monthly_price', partial.monthly);
    pushIfValid('yearly_price', partial.yearly);
    pushIfValid('trial_days', partial.trialDays);
    pushIfValid('monthly_days', partial.monthlyDays);
    pushIfValid('yearly_days', partial.yearlyDays);
    pushIfStr('mvola_merchant', partial.mvolaMerchant);
    pushIfStr('mvola_ussd_template', partial.mvolaUssdTemplate);

    if (pairs.length > 0 && (await isSupabaseReady()) && supabase) {
      const { error } = await supabase.from('config').upsert(pairs);
      if (error) throw new Error(error.message);
    }

    return this.getConfig();
  },

  // User synced data
  async getUserState(userId: string): Promise<any | null> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('user_data')
        .select('state')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data?.state ?? null;
    }
    return memoryUserData.get(userId) ?? null;
  },

  async upsertUserState(userId: string, state: any): Promise<void> {
    if (await isSupabaseReady() && supabase) {
      const { error } = await supabase
        .from('user_data')
        .upsert({ user_id: userId, state, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
      return;
    }
    memoryUserData.set(userId, state);
  }
};
