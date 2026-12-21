/**
 * اختبارات مطابقة الطلاب في استيراد الشيت — src/lib/sheetImport.ts
 *
 * المشكلة القديمة: المطابقة كانت **بالاسم فقط**، والشيتات الحقيقية فيها:
 *  - أسماء متشابهة/مكررة (طالبين بنفس الاسم بيتدمجوا في واحد)
 *  - تليفونات مكتوبة جنب الاسم في نفس الخلية
 *  - طالب موجود بالفعل بيتعمله نسخة مكررة
 * دلوقتي المطابقة بالتليفون الأول، وبعدين بالاسم الموحّد، والغموض بيتسجل للمراجعة.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { buildXlsxBuffer, type SheetSpec } from './helpers/excel';
import {
  extractPhone, parseSheetBuffer, importSheetIntoDb, foldArabic,
  DEFAULT_IMPORT_OPTIONS,
} from '../lib/sheetImport';
import {
  dbAdd, dbGetAll, dbClearStore, generateId,
  type Student, type Enrollment, type Group,
} from '../lib/db';

const adminActor = { id: 'admin-1', username: 'admin', role: 'admin' as const };

const NOW = '2026-03-10T10:00:00.000Z';

async function makeWorkbook(sheets: SheetSpec[]): Promise<Uint8Array> {
  return buildXlsxBuffer(sheets);
}

/** شيت بعمود واحد ومجموعة واحدة — أبسط حالة للتركيز على منطق المطابقة */
function sheetWithStudents(names: string[], sheetName = 'ولاء'): Promise<Uint8Array> {
  return makeWorkbook([
    { name: sheetName, rows: [['s.r السبت من 4/5'], ...names.map(n => [n])] },
  ]);
}

async function clearAll() {
  for (const store of ['installments', 'enrollments', 'students', 'groups', 'teachers', 'courses', 'payments'] as const) {
    await dbClearStore(store);
  }
}

async function seedStudent(o: Partial<Student> & { name: string }): Promise<Student> {
  const student: Student = {
    id: generateId(),
    name: o.name,
    age: o.age ?? 12,
    gender: o.gender ?? 'male',
    phone: o.phone,
    parentPhone: o.parentPhone ?? '01000000000',
    status: o.status ?? 'active',
    totalPaid: o.totalPaid ?? 0,
    enrolledGroups: o.enrolledGroups ?? [],
    createdAt: NOW,
    updatedAt: NOW,
  };
  await dbAdd('students', student);
  return student;
}

beforeEach(async () => {
  await clearAll();
});

describe('extractPhone — استخراج التليفون من الخلية', () => {
  it('اسم من غير رقم بيرجع زي ما هو', async () => {
    expect(extractPhone('أحمد محمد علي')).toEqual({ name: 'أحمد محمد علي' });
  });

  it('رقم بعد الاسم', async () => {
    const r = extractPhone('أحمد محمد 01012345678');
    expect(r.phone).toBe('01012345678');
    expect(r.name).toBe('أحمد محمد');
  });

  it('رقم قبل الاسم', async () => {
    const r = extractPhone('01012345678 أحمد محمد');
    expect(r.phone).toBe('01012345678');
    expect(r.name).toBe('أحمد محمد');
  });

  it('رقم من غير الصفر الأول', async () => {
    expect(extractPhone('أحمد 1012345678').phone).toBe('01012345678');
  });

  it('الصيغة الدولية +20', async () => {
    expect(extractPhone('أحمد +201012345678').phone).toBe('01012345678');
    expect(extractPhone('أحمد 201012345678').phone).toBe('01012345678');
  });

  it('رقم متقطع بشرط ومسافات', async () => {
    expect(extractPhone('أحمد 010-1234-5678').phone).toBe('01012345678');
    expect(extractPhone('أحمد 010 1234 5678').phone).toBe('01012345678');
    expect(extractPhone('أحمد 010(1234)5678').phone).toBe('01012345678');
  });

  it('كل شبكات الموبايل المصري', async () => {
    for (const p of ['01012345678', '01112345678', '01212345678', '01512345678']) {
      expect(extractPhone(`طالب ${p}`).phone).toBe(p);
    }
  });

  it('أرقام مش موبايل ما تتحسبش تليفون', async () => {
    expect(extractPhone('أحمد 123').phone).toBeUndefined();
    expect(extractPhone('أحمد 0212345678').phone).toBeUndefined();   // أرضي قديم
    expect(extractPhone('أحمد 2026').phone).toBeUndefined();
  });

  it('الخلية الفاضية', async () => {
    expect(extractPhone('')).toEqual({ name: '' });
    expect(extractPhone(undefined as unknown as string).phone).toBeUndefined();
  });

  it('الاسم بيتنضف من الفواصل الزايدة', async () => {
    const r = extractPhone('أحمد  -  محمد   01012345678');
    expect(r.name).toBe('أحمد محمد');
  });

  it('لو الخلية كلها رقم (مفيش اسم) الاسم ما يفضلش فاضي', async () => {
    const r = extractPhone('01012345678');
    expect(r.phone).toBe('01012345678');
    expect(r.name).toBe('01012345678');
  });
});

describe('parseSheetBuffer — studentMeta', () => {
  it('بيستخرج التليفونات مع الأسماء', async () => {
    const parsed = await parseSheetBuffer(await sheetWithStudents([
      'أحمد محمد 01012345678',
      'منى علي',
      'سارة حسن 01198765432',
    ]));

    expect(parsed.uniqueStudents).toEqual(['أحمد محمد', 'منى علي', 'سارة حسن']);
    expect(parsed.studentMeta).toHaveLength(3);
    expect(parsed.studentMeta[0]).toMatchObject({ name: 'أحمد محمد', phone: '01012345678' });
    expect(parsed.studentMeta[1].phone).toBeUndefined();
    expect(parsed.studentMeta[2].phone).toBe('01198765432');
  });

  it('قوائم الطلاب في المجموعات من غير أرقام (نظيفة للعرض)', async () => {
    const parsed = await parseSheetBuffer(await sheetWithStudents(['أحمد محمد 01012345678']));
    expect(parsed.groups[0].students).toEqual(['أحمد محمد']);
  });

  it('نفس الطالب في مجموعتين بيظهر مرة واحدة في meta', async () => {
    const parsed = await parseSheetBuffer(await makeWorkbook([
      { name: 'ولاء', rows: [['s.r السبت من 4/5', 's.r الاحد من 5/6'], ['أحمد محمد 01012345678', 'أحمد محمد 01012345678']] },
    ]));
    expect(parsed.studentMeta).toHaveLength(1);
    expect(parsed.studentMeta[0].phone).toBe('01012345678');
    expect(parsed.uniqueStudents).toHaveLength(1);
  });

  it('اسم واحد برقمين مختلفين → duplicateNames', async () => {
    const parsed = await parseSheetBuffer(await makeWorkbook([
      { name: 'ولاء', rows: [['s.r السبت من 4/5', 's.r الاحد من 5/6'], ['أحمد محمد 01012345678', 'أحمد محمد 01198765432']] },
    ]));
    expect(parsed.duplicateNames).toEqual(['أحمد محمد']);
  });

  it('اسم من غير رقم مش duplicate', async () => {
    const parsed = await parseSheetBuffer(await makeWorkbook([
      { name: 'ولاء', rows: [['s.r السبت من 4/5', 's.r الاحد من 5/6'], ['أحمد محمد', 'أحمد محمد']] },
    ]));
    expect(parsed.duplicateNames).toEqual([]);
  });

  it('لو ظهر الرقم في خلية والاسم لوحده في تانية، الرقم بيتحفظ', async () => {
    const parsed = await parseSheetBuffer(await makeWorkbook([
      { name: 'ولاء', rows: [['s.r السبت من 4/5', 's.r الاحد من 5/6'], ['أحمد محمد', 'أحمد محمد 01012345678']] },
    ]));
    expect(parsed.studentMeta).toHaveLength(1);
    expect(parsed.studentMeta[0].phone).toBe('01012345678');
  });
});

describe('importSheetIntoDb — المطابقة بالتليفون', () => {
  it('طالب موجود بنفس الرقم ما يتكررش حتى لو الاسم مكتوب بشكل مختلف', async () => {
    await seedStudent({ name: 'احمد محمد علي', parentPhone: '01012345678' });

    const parsed = await parseSheetBuffer(await sheetWithStudents(['أحمد محمد علي 01012345678']));
    const report = await importSheetIntoDb(parsed, { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(report.studentsCreated).toBe(0);
    expect(report.studentsExisting).toBe(1);
    expect(report.studentsMatchedByPhone).toBe(1);

    const students = await dbGetAll<Student>('students');
    expect(students).toHaveLength(1);
    expect(students[0].name).toBe('احمد محمد علي');   // الاسم الأصلي ما اتغيرش
  });

  it('الرقم في خانة الطالب نفسه كمان بيتطابق', async () => {
    await seedStudent({ name: 'منى', phone: '01198765432', parentPhone: '01000000000' });

    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['منى علي 01198765432'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    expect(report.studentsMatchedByPhone).toBe(1);
    expect(await dbGetAll<Student>('students')).toHaveLength(1);
  });

  it('صيغ الرقم المختلفة بتتطابق (+20 / من غير صفر / بشرط)', async () => {
    await seedStudent({ name: 'أحمد', parentPhone: '01012345678' });

    for (const written of ['أحمد محمد +201012345678', 'أحمد محمد 1012345678', 'أحمد محمد 010-1234-5678']) {
      await clearAll();
      await seedStudent({ name: 'أحمد', parentPhone: '01012345678' });
      const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents([written])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
      expect(report.studentsMatchedByPhone, written).toBe(1);
      expect(report.studentsCreated, written).toBe(0);
    }
  });

  it('طالب جديد برقم حقيقي بيتحفظ رقمه (مش placeholder)', async () => {
    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['طالب جديد 01099998888'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    expect(report.studentsCreated).toBe(1);

    const [student] = await dbGetAll<Student>('students');
    // الرقم من الخلية مش معروف صاحبه (طالب ولا ولي أمر) فبيتحفظ كرقم ولي أمر بس
    expect(student.phone).toBeUndefined();
    expect(student.parentPhone).toBe('01099998888');
    expect(student.age).toBe(0); // العمر غير معروف — ما بنخترعش
    expect(student.notes).toContain('العمر غير معروف');
  });

  it('طالب جديد من غير رقم بيبقى من غير رقم (ما بنخترعش placeholder) وملاحظة توضح', async () => {
    await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['طالب من غير رقم'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    const [student] = await dbGetAll<Student>('students');
    expect(student.phone).toBeUndefined();
    expect(student.parentPhone).toBe('');
    expect(student.notes).toContain('التليفون ناقص');
  });

  it('طلاب من غير أرقام ما بيشاركوش هوية مخترعة', async () => {
    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['واحد', 'اتنين', 'تلاتة'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    expect(report.studentsCreated).toBe(3);
    const students = await dbGetAll<Student>('students');
    expect(students.every(s => !s.phone && s.parentPhone === '')).toBe(true);
  });
});

describe('importSheetIntoDb — المطابقة بالاسم', () => {
  it('اسم موجود بيتطابق (مفيش تكرار)', async () => {
    await seedStudent({ name: 'ليلي صلاح احمد محمد' });
    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['ليلي صلاح احمد محمد'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(report.studentsExisting).toBe(1);
    expect(report.studentsCreated).toBe(0);
    expect(report.studentsMatchedByPhone).toBe(0);
    expect(await dbGetAll<Student>('students')).toHaveLength(1);
  });

  it('التوحيد بيصلح الهمزات والتاء المربوطة والي', async () => {
    expect(foldArabic('أحمد')).toBe(foldArabic('احمد'));
    expect(foldArabic('فاطمة')).toBe(foldArabic('فاطمه'));
    expect(foldArabic('على')).toBe(foldArabic('علي'));
    expect(foldArabic('إبراهيم')).toBe(foldArabic('ابراهيم'));
  });

  it('اسم موجود بهمْزة مختلفة بيتطابق', async () => {
    await seedStudent({ name: 'احمد محمد' });
    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    expect(report.studentsExisting).toBe(1);
    expect(report.studentsCreated).toBe(0);
  });

  it('المسافات الزايدة ما تمنعش المطابقة', async () => {
    await seedStudent({ name: 'أحمد   محمد' });
    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    expect(report.studentsCreated).toBe(0);
  });

  it('اسم مختلف = طالب جديد', async () => {
    await seedStudent({ name: 'أحمد محمد' });
    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['منى علي'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    expect(report.studentsCreated).toBe(1);
    expect(await dbGetAll<Student>('students')).toHaveLength(2);
  });
});

describe('importSheetIntoDb — الأسماء المكررة (الغموض)', () => {
  it('اسم مطابق لطالبين موجودين → بيتسجل للمراجعة ومش بيخلق تالت', async () => {
    await seedStudent({ name: 'أحمد محمد', parentPhone: '01011111111' });
    await seedStudent({ name: 'أحمد محمد', parentPhone: '01022222222' });

    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(report.studentsCreated).toBe(0);
    // الغامض بيقف لمراجعة بشرية: ما بنختارش أول واحد ولا بنسجّله
    expect(report.studentsExisting).toBe(0);
    expect(report.enrollmentsCreated).toBe(0);
    expect(report.ambiguousStudents).toEqual(['أحمد محمد']);
    expect(report.errors.some(e => e.includes('أحمد محمد') && e.includes('غامضة'))).toBe(true);
    expect(await dbGetAll<Student>('students')).toHaveLength(2);   // مفيش نسخة تالتة
    expect(await dbGetAll<Enrollment>('enrollments')).toHaveLength(0);
  });

  it('التليفون بيحسم الغموض (ما يبقى ambiguous)', async () => {
    const second = await seedStudent({ name: 'أحمد محمد', parentPhone: '01022222222' });
    await seedStudent({ name: 'أحمد محمد', parentPhone: '01011111111' });

    const report = await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد 01022222222'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(report.ambiguousStudents).toEqual([]);
    expect(report.studentsMatchedByPhone).toBe(1);
    expect(report.studentsCreated).toBe(0);

    const enrollments = await dbGetAll<Enrollment>('enrollments');
    expect(enrollments[0].studentId).toBe(second.id);   // التسجيل راح للطالب الصح
  });

  it('الاسم المكرر بيتسجل مرة واحدة في القائمة', async () => {
    await seedStudent({ name: 'منى علي', parentPhone: '01033333333' });
    await seedStudent({ name: 'منى علي', parentPhone: '01044444444' });

    const report = await importSheetIntoDb(await parseSheetBuffer(await makeWorkbook([
      { name: 'ولاء', rows: [['s.r السبت من 4/5', 's.r الاحد من 5/6'], ['منى علي', 'منى علي']] },
    ])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(report.ambiguousStudents.filter(n => n === 'منى علي')).toHaveLength(1);
  });

  it('اسم مكرر في الشيت برقمين مختلفين → تنبيه', async () => {
    const report = await importSheetIntoDb(await parseSheetBuffer(await makeWorkbook([
      { name: 'ولاء', rows: [['s.r السبت من 4/5', 's.r الاحد من 5/6'], ['أحمد محمد 01012345678', 'أحمد محمد 01198765432']] },
    ])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(report.errors.some(e => e.includes('أحمد محمد') && e.includes('أكتر من رقم'))).toBe(true);
    // الأول بيتنشئ والتاني بيقف غامض (نفس الاسم برقم مختلف) لمراجعة بشرية
    expect(report.studentsCreated).toBe(1);
    expect(report.ambiguousStudents).toEqual(['أحمد محمد']);
  });
});

describe('importSheetIntoDb — التسجيلات بعد المطابقة', () => {
  it('الطالب المتطابق بالتليفون بيتسجل في المجموعة', async () => {
    const existing = await seedStudent({ name: 'احمد محمد', parentPhone: '01012345678' });

    await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد علي 01012345678'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    const enrollments = await dbGetAll<Enrollment>('enrollments');
    expect(enrollments).toHaveLength(1);
    expect(enrollments[0].studentId).toBe(existing.id);

    const group = await dbGetAll<Group>('groups');
    expect(group[0].studentIds).toContain(existing.id);
  });

  it('الطالب المتطابق بالاسم بيتسجل في المجموعة', async () => {
    const existing = await seedStudent({ name: 'ليلي صلاح' });
    await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['ليلي صلاح'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    const enrollments = await dbGetAll<Enrollment>('enrollments');
    expect(enrollments[0].studentId).toBe(existing.id);
  });

  it('الاستيراد مرتين idempotent (مفيش طلاب ولا مجموعات مكررة)', async () => {
    const buffer = sheetWithStudents(['أحمد محمد 01012345678', 'منى علي']);
    const first = await importSheetIntoDb(await parseSheetBuffer(await buffer), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    const second = await importSheetIntoDb(await parseSheetBuffer(await buffer), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });

    expect(first.studentsCreated).toBe(2);
    expect(second.studentsCreated).toBe(0);
    expect(second.studentsExisting).toBe(2);
    expect(await dbGetAll<Student>('students')).toHaveLength(2);
  });

  it('استيراد تاني بنفس الرقم بيضيف المجموعة الجديدة بس', async () => {
    await seedStudent({ name: 'أحمد', parentPhone: '01012345678' });
    await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد 01012345678'])), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    const afterFirst = await dbGetAll<Enrollment>('enrollments');

    await importSheetIntoDb(await parseSheetBuffer(await sheetWithStudents(['أحمد محمد 01012345678'], 'هاجر')), { ...DEFAULT_IMPORT_OPTIONS, actor: adminActor });
    const afterSecond = await dbGetAll<Enrollment>('enrollments');

    expect(afterFirst).toHaveLength(1);
    expect(afterSecond).toHaveLength(2);
    expect(await dbGetAll<Student>('students')).toHaveLength(1);
  });
});

// ==================== المواد والأسعار في الاستيراد ====================

describe('استيراد الشيت — المواد وأسعارها', () => {
  beforeEach(clearAll);

  /** شيت بمدرس واحد وأعمدة مواد مختلفة */
  async function subjectsSheet(): Promise<Uint8Array> {
    return makeWorkbook([
      {
        name: 'ولاء',
        rows: [
          ['s.r 1 السبت من 4/5', 'ماث 2 الاحد من 5/6', 'حساب 3 الاثنين من 4/5', 'قرآن 1 الثلاثاء من 5/6', 'عربي 2 الخميس من 4/5'],
          ['أحمد محمد', 'سارة علي', 'محمود حسن', 'مريم سيد', 'يوسف طارق'],
        ],
      },
    ]);
  }

  it('كل مجموعة بتاخد سعر مادتها (ماث 250 · حساب 200 · قرآن 200)', async () => {
    const parsed = await parseSheetBuffer(await subjectsSheet());
    const report = await importSheetIntoDb(parsed, { actor: adminActor,
      courseStrategy: 'bySubject',
      coursePrice: 0,
      durationMonths: 1,
      phonePrefix: '0100000',
      maxStudents: 40,
      useSubjectPrices: true,
    });

    const courses = await dbGetAll('courses');
    const priceOf = (subjectId: string) =>
      courses.find((c: { subjectId?: string }) => c.subjectId === subjectId)?.price;

    expect(priceOf('english')).toBe(250);
    expect(priceOf('math')).toBe(250);
    expect(priceOf('hesab')).toBe(200);
    expect(priceOf('quran')).toBe(200);
    expect(priceOf('arabic')).toBe(200);
    expect(report.groupsWithSubject).toBe(5);
    expect(report.groupsWithoutSubject).toHaveLength(0);
  });

  it('المجموعات بتتربط بمادتها والمدرس بياخد مواده', async () => {
    const parsed = await parseSheetBuffer(await subjectsSheet());
    await importSheetIntoDb(parsed, { actor: adminActor,
      courseStrategy: 'bySubject', coursePrice: 0, durationMonths: 1,
      phonePrefix: '0100000', maxStudents: 40, useSubjectPrices: true,
    });

    const groups = await dbGetAll<Group>('groups');
    expect(groups.map(g => g.subjectId).sort()).toEqual(
      ['arabic', 'english', 'hesab', 'math', 'quran']
    );

    const teachers = await dbGetAll('teachers');
    expect([...(teachers[0].subjectIds || [])].sort()).toEqual(
      ['arabic', 'english', 'hesab', 'math', 'quran']
    );
  });

  it('المجموعة اللي مش واضح مادتها بتاخد السعر الافتراضي وبتتسجل للمراجعة', async () => {
    const buf = await makeWorkbook([
      { name: 'محمد', rows: [['مجموعة 4 السبت من 4/5'], ['طالب أول']] },
    ]);
    const parsed = await parseSheetBuffer(buf);
    const report = await importSheetIntoDb(parsed, { actor: adminActor,
      courseStrategy: 'bySubject', coursePrice: 120, durationMonths: 1,
      phonePrefix: '0100000', maxStudents: 40, useSubjectPrices: true,
    });

    expect(report.groupsWithSubject).toBe(0);
    expect(report.groupsWithoutSubject).toHaveLength(1);
    const courses = await dbGetAll('courses');
    expect(courses[0].price).toBe(120);
    expect(courses[0].subjectId).toBeUndefined();
  });

  it('لو أسعار المواد متقفلة كله بياخد السعر الموحّد', async () => {
    const parsed = await parseSheetBuffer(await subjectsSheet());
    await importSheetIntoDb(parsed, { actor: adminActor,
      courseStrategy: 'bySubject', coursePrice: 175, durationMonths: 1,
      phonePrefix: '0100000', maxStudents: 40, useSubjectPrices: false,
    });

    const courses = await dbGetAll('courses');
    expect(courses.every((c: { price: number }) => c.price === 175)).toBe(true);
  });

  it('بيحترم أسعار المواد المخصّصة الممرّرة من الإعدادات', async () => {
    const parsed = await parseSheetBuffer(await subjectsSheet());
    await importSheetIntoDb(parsed, { actor: adminActor,
      courseStrategy: 'bySubject', coursePrice: 0, durationMonths: 1,
      phonePrefix: '0100000', maxStudents: 40, useSubjectPrices: true,
      subjectPrices: { math: 300 },
    });

    const courses = await dbGetAll('courses');
    expect(courses.find((c: { subjectId?: string }) => c.subjectId === 'math')?.price).toBe(300);
    expect(courses.find((c: { subjectId?: string }) => c.subjectId === 'quran')?.price).toBe(200);
  });
});
