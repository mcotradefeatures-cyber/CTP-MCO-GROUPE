import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { v4 as uuidv4 } from 'uuid';
import { User } from '../src/types';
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

type StoredUser = User & { active_session_id?: string | null };

const USER_SELECT_COLUMNS =
  'id, phone_number, company_name, role, is_blacklisted, active_session_id, created_at, updated_at';

// In-memory fallback store used ONLY if Supabase env vars are missing
// or the database schema (/supabase/schema.sql) is unreachable.
const memoryUsers = new Map<string, StoredUser>();
const memoryOtps: OtpRecord[] = [];
const memoryUserData = new Map<string, any>();

function createDefaultAdminUser(): StoredUser {
  const now = new Date().toISOString();
  return {
    id: '00000000-0000-0000-0000-000000000002',
    phone_number: ADMIN_PHONE,
    company_name: 'ADMIN MCO',
    role: 'admin',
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
    const [uRes, oRes, dRes] = await Promise.all([
      supabase
        .from('users')
        .select('id, phone_number, role, active_session_id, is_blacklisted')
        .limit(1),
      supabase
        .from('otp_codes')
        .select('id, phone_number, code_hash, expires_at, attempts, max_attempts, consumed_at')
        .limit(1),
      supabase.from('user_data').select('user_id').limit(1)
    ]);

    const firstErr = uRes.error || oRes.error || dRes.error;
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

  const { error } = await supabase.from('users').upsert(
    [
      {
        phone_number: ADMIN_PHONE,
        company_name: 'ADMIN MCO',
        role: 'admin',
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
  const { active_session_id: _omitted, ...rest } = raw;
  const isAdmin = rest.phone_number === ADMIN_PHONE || rest.role === 'admin';
  return {
    id: rest.id,
    phone_number: rest.phone_number,
    company_name: rest.company_name,
    role: isAdmin ? 'admin' : 'user',
    is_blacklisted: isAdmin ? false : Boolean(rest.is_blacklisted),
    created_at: rest.created_at,
    updated_at: rest.updated_at
  };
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
        .select(USER_SELECT_COLUMNS)
        .eq('phone_number', phoneNumber)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? computeEffectiveUser(data as StoredUser) : null;
    }
    const found = memoryUsers.get(phoneNumber) || null;
    return found ? computeEffectiveUser(found) : null;
  },

  async findUserById(id: string): Promise<User | null> {
    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .select(USER_SELECT_COLUMNS)
        .eq('id', id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? computeEffectiveUser(data as StoredUser) : null;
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
  }): Promise<User> {
    const { phoneNumber, companyName } = params;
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
        patch.is_blacklisted = false;
      } else {
        patch.role = 'user';
      }

      return (await this.updateUser(existing.id, patch)) as User;
    }

    const newUser: StoredUser = {
      id: isAdmin ? '00000000-0000-0000-0000-000000000002' : uuidv4(),
      phone_number: phoneNumber,
      company_name: companyName?.trim() || (isAdmin ? 'ADMIN MCO' : ''),
      role: isAdmin ? 'admin' : 'user',
      active_session_id: null,
      is_blacklisted: false,
      created_at: now,
      updated_at: now
    };

    if (await isSupabaseReady() && supabase) {
      const { data, error } = await supabase
        .from('users')
        .insert([newUser])
        .select(USER_SELECT_COLUMNS)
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
        .select(USER_SELECT_COLUMNS)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? computeEffectiveUser(data as StoredUser) : null;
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
        .select(USER_SELECT_COLUMNS)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      rows = (data || []).map((u: any) => computeEffectiveUser(u as StoredUser));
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

    if (statusFilter === 'active') {
      rows = rows.filter((u) => !u.is_blacklisted);
    } else if (statusFilter === 'suspended') {
      rows = rows.filter((u) => Boolean(u.is_blacklisted));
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
