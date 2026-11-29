import { notFound } from 'next/navigation';
import { AdminCompanyClient } from '@/components/admin/AdminCompanyClient';
import { isSupportedWebLocale } from '@/i18n/config';

export const dynamic = 'force-dynamic';

export default async function AdminCompanySettingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }

  return <AdminCompanyClient locale={locale} />;
}
