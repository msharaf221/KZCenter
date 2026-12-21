import type { Subject } from '../subject';
import { matchSubject } from '../../lib/subjects';
import { extractGroupName, isPlaceholderHeader, parseDays, parseTimeRange } from './matrixHeaders';
import { foldedName, incomingIdentityKey } from './identity';
import { extractPhone, neutralizeFormulaText, normalize } from './normalization';
import type { ParsedGroup, SheetParseResult, StudentMeta } from './types';

/**
 * فضّ الاشتباك لو مدرس عنده مجموعتين بنفس الاسم بعد التنظيف
 * (مثال: «level 3 السبت من 4/5» و«level 3 السبت من5/6» عند ايمان عبدالرحيم).
 */
export function disambiguateGroups(groups: ParsedGroup[]): void {
  const counts = new Map<string, number>();
  for (const g of groups) {
    const k = `${g.teacherName}::${g.name}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  for (const g of groups) {
    if ((counts.get(`${g.teacherName}::${g.name}`) || 0) > 1) {
      const extra = [g.dayLabels.join(' و '), g.timeLabel].filter(Boolean).join(' ');
      if (extra) g.name = `${g.name} (${extra})`;
    }
  }
}

// ==================== COURSE FAMILY ====================

/**
 * «عائلة» المجموعة = اسم المجموعة من غير الأرقام/الميعاد،
 * وتُستخدم لو استراتيجية الكورسات «كورس لكل نوع مجموعة».
 */
export function courseFamily(group: Pick<ParsedGroup, 'name' | 'teacherName'>): string {
  if (group.name.includes(group.teacherName)) return group.teacherName;
  const cleaned = normalize(
    group.name
      .replace(/\([^)]*\)/g, ' ') // «level 3 (السبت 4/5)» → «level 3»
      .replace(/\d+(\s*\/\s*\d+)?/g, ' '),
  )
    .replace(/^[-–—/\s]+|[-–—/\s]+$/g, '')
    .replace(/\s+/g, ' ');
  return cleaned || group.teacherName;
}

// ==================== PARSER ====================

export function parseSheetRows(sheets: { name: string; rows: string[][] }[]): SheetParseResult {
  const warnings: string[] = [];
  const groups: ParsedGroup[] = [];
  const teachers: string[] = [];
  const seenStudents = new Map<string, number>();
  /** مفتاح الهوية (اسم+رقم) ← بيانات الطالب. نفس الاسم برقمين = شخصين محتملين، مش واحد. */
  const studentMeta = new Map<string, StudentMeta>();
  /** الاسم الموحّد ← الأرقام اللي ظهر بيها */
  const phonesByName = new Map<string, Set<string>>();
  let totalSlots = 0;
  let skippedColumns = 0;

  const registerMeta = (meta: StudentMeta) => {
    const nameKey = foldedName(meta.name);
    if (meta.phone) {
      const phones = phonesByName.get(nameKey) || new Set<string>();
      phones.add(meta.phone);
      phonesByName.set(nameKey, phones);
      // نسخة من غير رقم اتسجلت قبل كده لنفس الاسم: الرقم بيكمّلها لو هو الرقم الوحيد
      const bareKey = incomingIdentityKey({ name: meta.name });
      if (studentMeta.has(bareKey) && phones.size === 1) studentMeta.delete(bareKey);
    }
    const key = incomingIdentityKey({ name: meta.name, anyPhone: meta.phone });
    if (!studentMeta.has(key)) studentMeta.set(key, meta);
  };

  for (const sheet of sheets) {
    const rows = sheet.rows;
    if (rows.length === 0) {
      skippedColumns++;
      continue;
    }

    const teacherName = neutralizeFormulaText(normalize(sheet.name));
    const header = (rows[0] || []).map(normalize);
    let teacherHasStudents = false;

    for (let c = 0; c < header.length; c++) {
      const refs: StudentMeta[] = [];
      for (let r = 1; r < rows.length; r++) {
        const v = normalize((rows[r] || [])[c]);
        if (!v) continue;
        const extracted = extractPhone(v);
        const name = neutralizeFormulaText(extracted.name);
        if (!name) continue;
        refs.push({ name, phone: extracted.phone, raw: v });
      }

      // عمود من غير طلاب = placeholder أو مجموعة لسه فاضية → نتخطاه
      // (وطلابه ما بيتسجلوش في studentMeta أصلاً)
      if (refs.length === 0) {
        skippedColumns++;
        continue;
      }
      if (isPlaceholderHeader(header[c])) {
        skippedColumns++;
        warnings.push(`«${teacherName}»: العمود «${header[c]}» شكله placeholder وفيه ${refs.length} طالب — اتخطى`);
        continue;
      }

      const days = parseDays(header[c]);
      const time = parseTimeRange(header[c]);
      if (days.keys.length === 0) warnings.push(`«${teacherName}»: مفيش يوم واضح في «${header[c]}»`);
      if (!time) warnings.push(`«${teacherName}»: مفيش ميعاد واضح في «${header[c]}»`);

      for (const ref of refs) registerMeta(ref);
      groups.push({
        teacherName,
        rawHeader: header[c],
        name: neutralizeFormulaText(extractGroupName({ rawHeader: header[c], teacherName, days, time })),
        days: days.keys,
        dayLabels: days.labels,
        startTime: time?.start || '',
        endTime: time?.end || '',
        timeLabel: time?.label || '',
        students: refs.map(ref => ref.name),
        studentRefs: refs,
      });

      totalSlots += refs.length;
      for (const ref of refs) {
        const key = incomingIdentityKey({ name: ref.name, anyPhone: ref.phone });
        seenStudents.set(key, (seenStudents.get(key) || 0) + 1);
      }
      teacherHasStudents = true;
    }

    if (teacherHasStudents && !teachers.includes(teacherName)) teachers.push(teacherName);
  }

  disambiguateGroups(groups);

  const duplicateNames = [...studentMeta.values()]
    .filter(meta => (phonesByName.get(foldedName(meta.name))?.size || 0) > 1)
    .map(meta => meta.name);

  return {
    teachers,
    groups,
    uniqueStudents: [...studentMeta.values()].map(meta => meta.name),
    studentMeta: [...studentMeta.values()],
    duplicateNames: [...new Set(duplicateNames)],
    totalSlots,
    multiGroupStudents: [...seenStudents.values()].filter(n => n > 1).length,
    skippedColumns,
    looksLikeCenterSheet: groups.some(g => g.days.length > 0 || !!g.timeLabel),
    warnings,
  };
}

export function subjectOfParsedGroup(g: ParsedGroup): Subject | null {
  return matchSubject(g.name) ?? matchSubject(g.rawHeader) ?? matchSubject(g.teacherName);
}
