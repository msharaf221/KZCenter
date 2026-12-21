/**
 * @deprecated سجل مراسلات قديم (legacy): الإرسال الآلي وبوابة ولي الأمر
 * اتشالوا، والجدول ده ما عادش بيتزامن مع السحابة ولا بيتنشئ له صفوف
 * جديدة. النوع باقي لقراءة البيانات المحلية/النسخ القديمة بس، والتواصل
 * الحالي روابط wa.me يدوية بيفتحها المستخدم بنفسه.
 */
export interface MessageLog {
  id: string;
  studentId?: string;
  studentName?: string;
  phone?: string;
  /** سبب/نوع الرسالة */
  kind: 'late_payment' | 'upcoming_due' | 'absence' | 'exam_result' | 'general' | 'renewal';
  channel: 'whatsapp' | 'sms' | 'call' | 'email';
  text: string;
  /** اتبعتت فعلاً ولا مجرد تحضير */
  sent: boolean;
  date: string;
  userId?: string;
  username?: string;
  notes?: string;
  createdAt: string;
}

/** @deprecated قالب رسالة قديم (legacy) — لا يُزامَن ولا يُستخدم في إرسال آلي */
export interface MessageTemplate {
  id: string;
  name: string;
  kind: MessageLog['kind'];
  /** النص مع متغيرات: {student} {group} {amount} {dueDate} {center} {teacher} */
  body: string;
  createdAt: string;
  updatedAt: string;
  deleted?: boolean;
}

/** قائمة انتظار مجموعة مكتملة */
export interface WaitlistEntry {
  id: string;
  groupId: string;
  studentId: string;
  addedAt: string;
  /** أولوية (أصغر = أقدم/أهم) */
  priority: number;
  notes?: string;
  status: 'waiting' | 'enrolled' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  deleted?: boolean;
}
