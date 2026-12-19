import { ReactNode } from 'react';
import { useApp } from '../../contexts/AppContext';
import Header from './Header';
import Sidebar from './Sidebar';

interface LayoutProps {
  children: ReactNode;
  title: string;
}

export default function Layout({ children, title }: LayoutProps) {
  const { sidebarOpen } = useApp();

  return (
    <div className="min-h-screen bg-gray-50 flex" dir="rtl">
      <Sidebar />
      <div
        className="kz-shell-main flex-1 min-w-0 flex flex-col transition-all duration-300"
        style={{ marginRight: sidebarOpen ? '256px' : '64px' }}
      >
        <Header title={title} />
        <main className="flex-1 min-w-0 px-3 sm:px-6 lg:px-8 pt-24 pb-10 mt-0">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
