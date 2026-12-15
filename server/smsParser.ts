import { normalizePhoneNumber } from '../src/utils/phone';
import { SmsOperator } from '../src/types';

export interface ParsedPaymentSms {
  rawSms: string;
  operator: SmsOperator;
  senderPhone: string | null;
  amount: number | null;
  transactionRef: string | null;
  isValidPayment: boolean;
  parseError?: string;
}

function detectOperator(text: string, phone: string | null): SmsOperator {
  const lower = text.toLowerCase();
  if (/\bmvola\b|\btelma\b|\byas\b/.test(lower)) {
    return 'mvola';
  }
  if (/\borange\s*money\b|\borange\b|\bmoney\s*om\b|\bdepot\s*om\b/.test(lower)) {
    return 'unknown';
  }
  if (phone) {
    const prefix = phone.slice(4, 6);
    if (prefix === '34' || prefix === '38') return 'mvola';
  }
  return 'unknown';
}

function extractAmount(text: string): number | null {
  // Matches e.g. "2 000 Ar", "10,000.00 Ar", "2000 MGA", "1 000 Ariary"
  const match = text.match(/(\d[\d\s.,]*)\s*(?:ar|ariary|mga)\b/i);
  if (!match) return null;

  let raw = match[1].trim().replace(/\s+/g, '');
  // Handle "10.000,00" or "10,000.00" or "2000,00"
  if (/^\d+[.,]\d{2}$/.test(raw)) {
    raw = raw.replace(',', '.');
  } else {
    raw = raw.replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  }

  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

function extractTransactionRef(text: string): string | null {
  const match = text.match(
    /(?:ref(?:erence|érence)?|id\s*(?:transaction|txn)?|txn|trans(?:action)?)\s*[:#-]?\s*([A-Z0-9._-]{4,40})/i
  );
  return match ? match[1].trim() : null;
}

function extractSenderPhone(text: string, excludePhones: Set<string>): string | null {
  // Prioritize phone numbers right after "de ", "du ", "from ", "part de "
  const contextualMatch = text.match(
    /(?:re[cç]u\s+(?:de|du)|de\s+la\s+part\s+de|de|du|from|par)\s+((?:\+?261|00261|0)?[\s.-]?(?:32|33|34|37|38)(?:[\s.-]?\d){7})/i
  );

  if (contextualMatch) {
    const normalized = normalizePhoneNumber(contextualMatch[1]);
    if (normalized && !excludePhones.has(normalized)) {
      return normalized;
    }
  }

  // Fallback: scan all Madagascar mobile numbers in the SMS
  const globalRegex = /(?:\+?261|00261|0)?[\s.-]?(?:32|33|34|37|38)(?:[\s.-]?\d){7}/g;
  const matches = text.match(globalRegex) || [];
  for (const candidate of matches) {
    const normalized = normalizePhoneNumber(candidate);
    if (normalized && !excludePhones.has(normalized)) {
      return normalized;
    }
  }

  return null;
}

export function parsePaymentSms(
  rawSms: string,
  merchantNumbers: string[] = []
): ParsedPaymentSms {
  const text = (rawSms || '').trim();
  const excludePhones = new Set<string>();
  for (const num of merchantNumbers) {
    const n = normalizePhoneNumber(num);
    if (n) excludePhones.add(n);
  }

  if (!text) {
    return {
      rawSms: text,
      operator: 'unknown',
      senderPhone: null,
      amount: null,
      transactionRef: null,
      isValidPayment: false,
      parseError: 'SMS vide'
    };
  }

  const senderPhone = extractSenderPhone(text, excludePhones);
  const amount = extractAmount(text);
  const transactionRef = extractTransactionRef(text);
  const operator = detectOperator(text, senderPhone);

  if (!senderPhone) {
    return {
      rawSms: text,
      operator,
      senderPhone: null,
      amount,
      transactionRef,
      isValidPayment: false,
      parseError: 'Numéro mobile client introuvable dans le SMS'
    };
  }

  if (operator === 'unknown') {
    return {
      rawSms: text,
      operator,
      senderPhone,
      amount,
      transactionRef,
      isValidPayment: false,
      parseError: 'Opérateur non reconnu (MVola uniquement)'
    };
  }

  if (!amount) {
    return {
      rawSms: text,
      operator,
      senderPhone,
      amount: null,
      transactionRef,
      isValidPayment: false,
      parseError: 'Montant introuvable dans le SMS'
    };
  }

  return {
    rawSms: text,
    operator,
    senderPhone,
    amount,
    transactionRef,
    isValidPayment: true
  };
}

export function splitMultipleSms(input: string): string[] {
  const trimmed = (input || '').trim();
  if (!trimmed) return [];
  // Split by explicit separator `---` or blank lines (double newline)
  return trimmed
    .split(/\n\s*---+\s*\n|\n\s*\n+/)
    .map(chunk => chunk.trim())
    .filter(Boolean);
}
