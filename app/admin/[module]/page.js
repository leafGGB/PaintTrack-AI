import { notFound } from 'next/navigation';
import { AdminPendingPage } from '@/components/AdminShell';
import AdminAnalytics from '@/components/AdminAnalytics';
import AdminModels from '@/components/AdminModels';
import AdminProviders from '@/components/AdminProviders';
import AdminPricing from '@/components/AdminPricing';
import AdminTasks from '@/components/AdminTasks';
import AdminBilling from '@/components/AdminBilling';
import AdminAudit from '@/components/AdminAudit';
import AdminSettings from '@/components/AdminSettings';

const modules = ['models', 'providers', 'pricing', 'analytics', 'tasks', 'billing', 'audit', 'settings'];

export default async function AdminModulePage({ params }) {
  const { module } = await params;
  if (!modules.includes(module)) notFound();
  if (module === 'analytics') return <AdminAnalytics />;
  if (module === 'models') return <AdminModels />;
  if (module === 'providers') return <AdminProviders />;
  if (module === 'pricing') return <AdminPricing />;
  if (module === 'tasks') return <AdminTasks />;
  if (module === 'billing') return <AdminBilling />;
  if (module === 'audit') return <AdminAudit />;
  if (module === 'settings') return <AdminSettings />;
  return <AdminPendingPage module={module} />;
}
