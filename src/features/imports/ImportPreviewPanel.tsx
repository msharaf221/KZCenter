import { AlertTriangle } from 'lucide-react';
import type { ImportPreview } from '../../domain/imports/types';

/**
 * معاينة فروق الاستيراد قبل التنفيذ: إيه هيتنشئ، إيه موجود، إيه غامض
 * هيتوقف لمراجعة، وإيه صلاحيات ناقصة هتمنع التنفيذ.
 */
export default function ImportPreviewPanel({
  preview,
  confirmRevive,
  onConfirmReviveChange,
}: {
  preview: ImportPreview | null;
  confirmRevive: boolean;
  onConfirmReviveChange: (value: boolean) => void;
}) {
  if (!preview) return null;
  return (
    <div className="border border-gray-100 rounded-xl p-3 space-y-2 text-xs text-gray-700">
      <div className="font-bold text-gray-800">معاينة قبل التنفيذ</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
        <span>مدرسين جدد: {preview.teachersToCreate.length}</span>
        <span>كورسات جديدة: {preview.coursesToCreate.length}</span>
        <span>مجموعات جديدة: {preview.groupsToCreate.length}</span>
        <span>طلاب جدد: {preview.studentsToCreate.length}</span>
        <span>طلاب موجودون: {preview.studentsExisting}</span>
        <span>تسجيلات هتتعمل: {preview.enrollmentsToCreate}</span>
      </div>
      {preview.alreadyImported && (
        <div className="flex items-start gap-2 text-amber-800">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>نفس الملف ده اتستورد قبل كده — إعادة تشغيله هتكمّل الناقص بس، ومش هتحيي منسحب من غير تأكيد.</span>
        </div>
      )}
      {preview.ambiguousStudents.length > 0 && (
        <div className="flex items-start gap-2 text-amber-800">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>
            هوية غامضة هتتوقف لمراجعة يدوية ومش هتتسجل: {preview.ambiguousStudents.slice(0, 8).join('، ')}
          </span>
        </div>
      )}
      {preview.groupConflicts.length > 0 && (
        <div className="flex items-start gap-2 text-amber-800">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>مجموعات غامضة المطابقة هتتوقف تسجيلاتها: {preview.groupConflicts.slice(0, 8).join('، ')}</span>
        </div>
      )}
      {(preview.revivalSkipped.length > 0 || confirmRevive) && (
        <label className="flex items-start gap-2 text-amber-800 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmRevive}
            onChange={e => onConfirmReviveChange(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            إعادة تسجيل طلاب منسحبين/منتهين ({preview.revivalSkipped.slice(0, 4).join('، ') || 'مؤكدة'})
            — علّم هنا لو متأكد إنك عايز تعيد تسجيلهم فعلاً.
          </span>
        </label>
      )}
      {preview.missingPermissions.length > 0 && (
        <div className="flex items-start gap-2 text-red-700 font-medium">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>صلاحيتك لا تسمح بتنفيذ هذا الاستيراد — ينقصك: {preview.missingPermissions.join('، ')}</span>
        </div>
      )}
    </div>
  );
}
