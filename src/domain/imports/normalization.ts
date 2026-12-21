import type { Gender } from '../models';

/** أرقام عربية مشرقية (٠-٩) وفارسية (۰-۹) → لاتينية، عشان الشيتات المصرية بتتكتب بيها كتير. */
export function toLatinDigits(s: unknown): string {
  return String(s ?? '').replace(/[٠-٩۰-۹]/g, ch => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/**
 * تحييد حقن الصيغ: قيمة نصية مستوردة تبدأ بـ = + - @ (أو تاب/CR قبلها) ممكن
 * تتنفذ كصيغة لو اتصدّرت CSV واتفتحت في Excel. بنشيل البادئة الخطرة من
 * الحقول النصية المستوردة (أسماء/ملاحظات) بدل ما نخزنها زي ما هي.
 */
export function neutralizeFormulaText(s: unknown): string {
  return String(s ?? '').replace(/^[\t\r ]*[=+\-@]+/, '').trim();
}

/**
 * استخراج رقم موبايل مصري من نص الخلية.
 * بيدعم: 01012345678 · 1012345678 · +201012345678 · 00201012345678 ·
 * 010-1234-5678 · 010 1234 5678 · والأرقام العربية ٠١٠١٢٣٤٥٦٧٨
 */
export function extractPhone(text: string): { phone?: string; name: string } {
  const raw = toLatinDigits(text ?? '');
  // نوحّد الفواصل عشان الأرقام المتقطعة تتجمع
  const compact = raw.replace(/[\s\-().]/g, '');
  // رقم موبايل مصري: 1[0125] + 8 أرقام (10 من غير الصفر)
  // ممكن تسبقه بادئة دولة (0020 / +20 / 20) أو صفر محلي، وما بعدهوش رقم تاني
  const m = compact.match(/(?:0020|\+?20|0)?(1[0125][0-9]{8})(?![0-9])/);
  if (!m) return { name: raw.trim() };

  const phone = `0${m[1]}`;
  // نشيل الرقم كامل من الاسم — بالبادئة (دولة/صفر محلي) وأي فواصل بين الأرقام
  const sep = '[\\s\\-().]*';
  const joinDigits = (d: string) => d.split('').join(sep);
  const prefixPat = `(?:\\+?${joinDigits('0020')}|\\+?${joinDigits('20')}|0)?`;
  const name = raw
    .replace(new RegExp(`${prefixPat}${sep}${joinDigits(m[1])}(?![0-9])`, 'g'), ' ')
    .replace(/[\s\-().]+/g, ' ')
    .trim();
  return { phone, name: name || raw.trim() };
}

// ==================== NORMALIZATION ====================

export const normalize = (s: unknown): string =>
  toLatinDigits(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * خلية CSV آمنة للتصدير: اقتباس + تحييد بداية الصيغة (= + - @) بفاصلة علوية.
 * مواقع التصدير الحالية برا نطاق الاستيراد؛ دي الأداة اللي لازم يستخدموها.
 */
export function escapeCsvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** توحيد الألف عشان الأخطاء الإملائية والهمزات في الشيت */
export function foldArabic(s: string): string {
  return s
    .replace(/[\u064B-\u0652\u0640]/g, '') // تشكيل وتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه');
}

// ==================== GENDER GUESS ====================

/**
 * تخمين النوع من الاسم الأول — تقريبي، والمستخدم هيراجعه.
 * أي اسم مش في القائمة بيتحسب «ولد».
 */
export const FEMALE_FIRST_NAMES = new Set(
  `فاطمه مريم عائشه زينب ساره نورهان مني هدي امنيه رقيه جودي جود ليلي ليان لين لمار لينا لوتس
   مكه كارما كارلا كارن كارين كنده تاليا تالين تيا فريده سدره سلمي سمر سجي سجى شروق شيماء يارا
   جنه حور داليدا روفان روفيده ريم زينه ملك منار مناره ميار ندي نوال نور نوران هاجر وتين ايسل
   اسيل سيليا بسملة تمارا ايلن ايه اسماء افنان ايمان انجي تسنيم تقى حبيبه خديجه داليا دانه رنا
   رحاب زهراء سما سهيله صفا عهد غاده ماهيتاب منه مها مي نجوي نهى هبه هند ولاء ياسمين يمنى
   روان رزان ريتال ريتاج مليكه رودينا ساندي نرمين اروى جنى هنا شهد لي لي تالا لمى سلسبيل ميس
   جويريه خديجة فاطمة سارة هدى رقية مكة فريدة سدرة سلمى زينة منارة ندى نوال نوران آية أسماء
   أفنان إيمان إنجي حبيبة دانا سهيلة غادة منة نجوى هبة أروى جنى تالا`
    .split(/\s+/)
    .filter(Boolean)
    .map(foldArabic),
);

export function guessGender(fullName: string): Gender {
  const first = foldArabic(normalize(fullName).split(' ')[0] || '');
  return FEMALE_FIRST_NAMES.has(first) ? 'female' : 'male';
}

export const fold = (s: unknown): string => foldArabic(normalize(s).toLowerCase());

/**
 * توحيد رقم الموبايل المصري (01xxxxxxxxx).
 * بيدعم: 01012345678 · 1012345678 · +201012345678 · 201012345678 ·
 * 00201012345678 · 002001012345678 · أرقام عربية · فواصل/شرط.
 * أي حاجة مش موبايل مصري صالح (01[0125] + 8 أرقام) بترجع '' بدل ما
 * تتخزن كأنها هوية — الرقم الغلط أخطر من الرقم الناقص.
 */
export function normalizePhone(p?: string): string {
  let d = toLatinDigits(p || '').replace(/\D/g, '');
  if (d.startsWith('0020')) d = d.slice(4);
  else if (d.length === 12 && d.startsWith('20')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^1[0125]\d{8}$/.test(d) ? `0${d}` : '';
}

/**
 * أرقام placeholder اللي الاستيراد القديم كان بيخترعها (0100000xxxx و
 * 01000000000 للمدرسين). دي مش هوية وماينفعش تطابق طالبين ببعض أبداً.
 */
export function isPlaceholderPhone(p?: string): boolean {
  const d = normalizePhone(p);
  return /^0100000\d{4}$/.test(d);
}

/** رقم صالح للاستخدام كهوية (مش فاضي ومش placeholder مخترع). */
export function identityPhone(p?: string): string {
  const d = normalizePhone(p);
  return d && !isPlaceholderPhone(d) ? d : '';
}
