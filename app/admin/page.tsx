import type { Metadata } from 'next';

import { AdminDashboard } from '@/app/admin/admin-dashboard';

export const metadata: Metadata = {
  title: '数据后台 · 慕语',
  description: '慕语站点数据管理后台',
  robots: { index: false, follow: false },
};

export default function AdminPage() {
  return <AdminDashboard />;
}
