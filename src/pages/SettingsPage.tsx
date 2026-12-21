import BackupManager from '../components/BackupManager';
import Layout from '../components/layout/Layout';
import { useAuth } from '../contexts/AuthContext';
import AppearanceSettingsSection from '../features/settings/AppearanceSettingsSection';
import BillingSettingsSection from '../features/settings/BillingSettingsSection';
import CloudSettingsSection from '../features/settings/CloudSettingsSection';
import DataMaintenanceSection from '../features/settings/DataMaintenanceSection';
import GeneralSettingsSection from '../features/settings/GeneralSettingsSection';
import NotificationSettingsSection from '../features/settings/NotificationSettingsSection';
import PasswordSettingsSection from '../features/settings/PasswordSettingsSection';
import SubjectsSettingsSection from '../features/settings/SubjectsSettingsSection';
import { useSettingsDraft } from '../features/settings/useSettingsDraft';

export default function SettingsPage() {
  const editor = useSettingsDraft();
  const { can } = useAuth();
  // الإعدادات (بما فيها السحابة والمواد وأسعارها) للمسؤول بس — حارس صريح
  // في الصفحة فوق حارس المسار، والخدمات بتفرض نفس الصلاحية عند الكتابة.
  if (!can('settings', 'view')) {
    return (
      <Layout title="الإعدادات">
        <div className="max-w-3xl mx-auto bg-white rounded-2xl border border-gray-100 shadow-sm p-6 text-sm text-gray-600">
          ليس لديك صلاحية الوصول إلى الإعدادات.
        </div>
      </Layout>
    );
  }
  return (
    <Layout title="الإعدادات">
      <div className="max-w-3xl mx-auto space-y-6">
        <GeneralSettingsSection {...editor} />
        <SubjectsSettingsSection primaryColor={editor.primaryColor} />
        <BillingSettingsSection {...editor} />
        <AppearanceSettingsSection {...editor} />
        <NotificationSettingsSection {...editor} />
        <CloudSettingsSection primaryColor={editor.primaryColor} />
        <PasswordSettingsSection primaryColor={editor.primaryColor} />
        <DataMaintenanceSection primaryColor={editor.primaryColor} />
        <BackupManager />
      </div>
    </Layout>
  );
}
