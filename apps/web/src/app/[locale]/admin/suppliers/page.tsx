import { notFound } from 'next/navigation';
import { AdminSuppliersClient } from '@/components/admin/AdminSuppliersClient';
import { isSupportedWebLocale } from '@/i18n/config';

export const dynamic = 'force-dynamic';

export default async function AdminSuppliersPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }

  return <AdminSuppliersClient locale={locale} />;
}
