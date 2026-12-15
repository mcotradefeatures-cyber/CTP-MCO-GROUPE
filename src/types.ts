export type TableData = number[][];

export interface HistoryEntry {
  id: string;
  date: string;
  time: string;
  title: string;
  pages: TableData[];
  bagsPages?: TableData[];
  total: number;
  totalBags?: number;
  bagPrice?: number;
  includeBagPrice?: boolean;
  countNumber?: string;
  clientName?: string;
  clientMobile?: string;
  transactionType?: 'achat' | 'vente';
  unitPrice?: number;
  companyName?: string;
  decimalHandling?: 'all' | 'none' | 'threshold';
}

export type SubscriptionPlan = 'pending' | 'trial' | 'monthly' | 'yearly' | 'unlimited';
export type SubscriptionStatus = 'inactive' | 'pending_payment' | 'active' | 'expired' | 'suspended';

export interface User {
  id: string;
  phone_number: string;
  company_name?: string;
  role: 'admin' | 'user';
  subscription_plan: SubscriptionPlan;
  subscription_status: SubscriptionStatus;
  subscription_start_at?: string | null;
  subscription_end_at?: string | null;
  is_blacklisted?: boolean;
  active_session_id?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export type SmsOperator = 'mvola' | 'unknown';
export type SmsLogStatus =
  | 'activated'
  | 'ignored_unregistered'
  | 'ignored_duplicate_day'
  | 'ignored_invalid_sms';

export interface PaymentSmsLog {
  id: string;
  raw_sms: string;
  source: 'manual' | 'webhook';
  operator: SmsOperator;
  sender_phone: string | null;
  amount: number | null;
  transaction_ref: string | null;
  validation_date: string;
  status: SmsLogStatus;
  status_reason: string | null;
  matched_user_id: string | null;
  created_at: string;
}

export interface SubscriptionConfig {
  monthly: number;
  yearly: number;
  trialDays: number;
  monthlyDays: number;
  yearlyDays: number;
  mvolaMerchant: string;
  mvolaUssdTemplate: string;
}
