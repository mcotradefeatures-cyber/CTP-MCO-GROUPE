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

export interface User {
  id: string;
  phone_number: string;
  company_name?: string;
  role: 'admin' | 'user';
  is_blacklisted?: boolean;
  active_session_id?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}
