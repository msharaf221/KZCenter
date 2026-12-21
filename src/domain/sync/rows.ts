/** حقول حساسة بتتشال من أي صف قبل الرفع (دفاع في العمق) */
export const SENSITIVE_FIELDS = ['passwordHash', 'password_hash', 'password', 'token', 'secret', 'apiKey', 'api_key'];

/**
 * حقول داخلية لقاعدة السحابة فقط (tenant_id يُفرض من trigger، ممنوع تعيينه من
 * العميل؛ server_updated_at ختم السيرفر). تُزال من أي صف وارد حتى لا تُكتب
 * في IndexedDB، ومن أي صف صادر حتى لا يرفضها الـ allowlist/الـ trigger.
 */
export const INTERNAL_CLOUD_FIELDS = ['tenant_id', 'tenantId', 'server_updated_at', 'serverUpdatedAt'];

// ==================== KEY TRANSFORMS ====================

export function toSnakeCase(str: string): string {
  return str.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
}

export function toCamelCase(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

export function transformKeys(
  obj: Record<string, unknown>,
  transformer: (key: string) => string,
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).map(([key, value]) => [transformer(key), value]));
}

/** يشيل الحقول الحساسة من صف قبل رفعه */
export function stripSensitive(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !SENSITIVE_FIELDS.includes(key)));
}

/** يشيل الحقول الداخلية للسحابة (مثل tenant_id) قبل الكتابة محلياً */
export function stripInternalCloud(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !INTERNAL_CLOUD_FIELDS.includes(key)));
}

// ==================== ROW MERGE (pure) ====================

export type MergeDecision = 'insert' | 'update' | 'skip';

/**
 * هامش تحمّل انحراف ساعة الأجهزة: فروق التوقيت الأصغر من كده بتتعتبر
 * «نفس اللحظة» فلا السحابة تطغى على المحلي ولا العكس بسبب ساعة جهاز
 * متقدّمة دقايق. التعديل المحلي المعلّق في الـ outbox بيتحمي لوحده في
 * محرك المزامنة (pending) بغض النظر عن التوقيتات.
 */
export const CLOCK_SKEW_TOLERANCE_MS = 2 * 60 * 1000;

export function rowTimestamp(row: Record<string, unknown> | undefined): number | null {
  if (!row) return null;
  const raw = row.updatedAt ?? row.updated_at ?? row.createdAt ?? row.created_at;
  if (typeof raw !== 'string' || !raw) return null;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * مقارنة حداثة صفين: 1 لو a أحدث من b بفرق يتجاوز هامش انحراف الساعة،
 * ‎-1 لو b أحدث، 0 لو متقاربين/ناقصين التوقيت.
 */
export function compareRowFreshness(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): number {
  const aAt = rowTimestamp(a);
  const bAt = rowTimestamp(b);
  if (aAt === null || bAt === null) return 0;
  if (aAt - bAt > CLOCK_SKEW_TOLERANCE_MS) return 1;
  if (bAt - aAt > CLOCK_SKEW_TOLERANCE_MS) return -1;
  return 0;
}

/**
 * قرار دمج صف سحابي مع المحلي:
 *  - مفيش محلي → insert
 *  - السحابي أحدث بفرق واضح (updatedAt/createdAt) → update
 *  - المحلي أحدث أو متقارب التوقيت (انحراف ساعة) → skip
 *
 * ملاحظة: صفوف من غير توقيت بتعتبر السحابة مرجّحة لو المحلي فاضي
 * التوقيت، وإلا بنسيب المحلي (أأمن).
 */
export function decideMerge(
  local: Record<string, unknown> | undefined,
  remote: Record<string, unknown>,
): MergeDecision {
  if (!local) return 'insert';

  const localAt = rowTimestamp(local);
  const remoteAt = rowTimestamp(remote);

  if (localAt === null && remoteAt === null) return 'skip';
  if (remoteAt === null) return 'skip';
  if (localAt === null) return 'update';

  return remoteAt - localAt > CLOCK_SKEW_TOLERANCE_MS ? 'update' : 'skip';
}
