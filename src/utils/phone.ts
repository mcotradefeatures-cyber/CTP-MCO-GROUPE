export const ADMIN_PHONE = '+261347685594';

/**
 * Normalizes Madagascar mobile numbers (032, 033, 034, 037, 038) to E.164 (+261XXXXXXXXX).
 * Examples:
 * - 0347685594 -> +261347685594
 * - 347685594 -> +261347685594
 * - 00261 34 76 855 94 -> +261347685594
 * - +261347685594 -> +261347685594
 */
export function normalizePhoneNumber(input: string): string | null {
  if (!input || typeof input !== 'string') return null;

  // Keep only digits and leading +
  const cleaned = input.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return null;

  let local = cleaned;

  if (local.startsWith('+261')) {
    local = local.slice(4);
  } else if (local.startsWith('00261')) {
    local = local.slice(5);
  } else if (local.startsWith('261') && local.length === 12) {
    local = local.slice(3);
  } else if (local.startsWith('0')) {
    local = local.slice(1);
  }

  // Must match 9 digits starting with 32, 33, 34, 37, or 38
  if (!/^(32|33|34|37|38)\d{7}$/.test(local)) {
    return null;
  }

  return `+261${local}`;
}

export function formatPhoneDisplay(phone: string): string {
  const normalized = normalizePhoneNumber(phone);
  if (!normalized) return phone;
  // +261 34 76 855 94
  const local = '0' + normalized.slice(4);
  return `${local.slice(0, 3)} ${local.slice(3, 5)} ${local.slice(5, 8)} ${local.slice(8, 10)}`;
}

export function isAdminPhone(phone: string | null | undefined): boolean {
  if (!phone) return false;
  return normalizePhoneNumber(phone) === ADMIN_PHONE;
}

export function buildUssdCode(
  template: string,
  merchant: string,
  amount: number
): string {
  return template
    .replace(/\{merchant\}/g, merchant.trim())
    .replace(/\{amount\}/g, String(Math.round(amount)));
}

export function buildTelUri(ussdCode: string): string {
  // Encode '#' as '%23' so mobile dialers keep the trailing '#' instead of treating it as a URL fragment
  return `tel:${ussdCode.trim().replace(/#/g, '%23')}`;
}
