#!/usr/bin/env node
/**
 * أرشفة نسخة احتياطية مُصدَّرة من التطبيق داخل backups/ بتاريخ اليوم.
 * ================================================================
 * هذا السكربت لا يستطيع قراءة IndexedDB من Node، ولا توجد أي نقطة HTTP
 * لتصدير النسخ (حُذفت عمداً لأسباب أمنية). لذلك:
 *  - بدون --from يفشل صراحة ويشرح الطريق الصحيح، ولا يكتب أي ملف.
 *  - مع --from <file> يتحقق من الملف (شكل/حداثة/عدم الفراغ) ثم ينسخه
 *    إلى backup_YYYY-MM-DD.json دون الكتابة فوق نسخة موجودة أبداً.
 * لا يُعاد استخدام نسخة قديمة ولا يُكتب قالب فارغ فوق نسخة اليوم.
 *
 * الاستخدام:
 *   node scripts/backup.mjs --from ./exported.json
 *   node scripts/backup.mjs --from ./exported.json --out ./custom-backups
 *   node scripts/backup.mjs --from ./exported.json --allow-empty --allow-stale
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
function getArg(flag, defaultValue) {
  const index = args.indexOf(flag);
  return index !== -1 && args[index + 1] ? args[index + 1] : defaultValue;
}
const hasFlag = flag => args.includes(flag);

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CORE_TABLES = ['students', 'teachers', 'courses', 'groups'];

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(1);
}

const from = getArg('--from', null);
if (!from) {
  fail(
    'لا توجد بيانات لنسخها من هنا: بيانات النظام داخل IndexedDB في المتصفح/تطبيق سطح المكتب.\n' +
    '   الطريق الصحيح: من داخل النظام ← الإعدادات ← النسخ الاحتياطي ← «نسخ احتياطي محلي»\n' +
    '   (في Electron تُحفظ تلقائياً في مجلد النسخ، وفي المتصفح تُنزَّل ملف JSON).\n' +
    '   لأرشفة ملف مُصدَّر هنا: node scripts/backup.mjs --from <الملف>',
  );
}

const sourcePath = path.resolve(from);
let stat;
try {
  stat = fs.statSync(sourcePath);
} catch {
  fail(`الملف غير موجود: ${sourcePath}`);
}
if (!stat.isFile()) fail(`المسار ليس ملفاً: ${sourcePath}`);
if (stat.size === 0) fail('الملف فارغ — لن يُكتب فوق أي نسخة.');
if (stat.size > MAX_BYTES) fail(`الملف أكبر من الحد المسموح (${MAX_BYTES} بايت).`);

let payload;
try {
  payload = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
} catch {
  fail('الملف ليس JSON صالحاً.');
}
if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
  fail('شكل النسخة غير صالح: المتوقع كائن JSON.');
}
for (const table of CORE_TABLES) {
  if (!Array.isArray(payload[table])) fail(`شكل النسخة غير صالح: الجدول ${table} مفقود أو ليس قائمة.`);
}
const coreRows = CORE_TABLES.reduce((sum, table) => sum + payload[table].length, 0);
if (coreRows === 0 && !hasFlag('--allow-empty')) {
  fail('النسخة فارغة (لا طلاب/مدرسين/كورسات/مجموعات) — لن تُكتب فوق نسخة اليوم. أضف --allow-empty إن كان ذلك مقصوداً فعلاً.');
}
const exportedAt = typeof payload.exportedAt === 'string' ? Date.parse(payload.exportedAt) : NaN;
if (!hasFlag('--allow-stale')) {
  if (!Number.isFinite(exportedAt)) {
    fail('النسخة بلا exportedAt صالح — لا يمكن التأكد من حداثتها. أضف --allow-stale إن كنت متأكداً.');
  }
  if (Date.now() - exportedAt > MAX_AGE_MS) {
    fail('النسخة قديمة (أكثر من 24 ساعة) — لن تُقدَّم كنسخة اليوم. صدّر نسخة جديدة أو أضف --allow-stale.');
  }
}

const today = new Date().toISOString().split('T')[0];
const targetDir = path.resolve(getArg('--out', 'backups'));
fs.mkdirSync(targetDir, { recursive: true });
const filename = `backup_${today}.json`;
const fullPath = path.join(targetDir, filename);

try {
  // 'wx': يفشل إن وجدت نسخة اليوم بدل الكتابة فوقها.
  fs.copyFileSync(sourcePath, fullPath, fs.constants.COPYFILE_EXCL);
} catch (error) {
  if (error && error.code === 'EEXIST') {
    fail(`نسخة اليوم موجودة أصلاً ولن يُكتب فوقها: ${fullPath}`);
  }
  throw error;
}

const sizeKb = (fs.statSync(fullPath).size / 1024).toFixed(2);
console.log('✅ تمت أرشفة النسخة الاحتياطية بنجاح!');
console.log(`   - المسار: ${fullPath}`);
console.log(`   - الحجم: ${sizeKb} KB`);
console.log(`   - سجلات الجداول الأساسية: ${coreRows}`);
