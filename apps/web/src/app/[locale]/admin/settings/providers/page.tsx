import { notFound } from 'next/navigation';
import { AdminProvidersClient } from '@/components/admin/AdminProvidersClient';
import { isSupportedWebLocale } from '@/i18n/config';

export const dynamic = 'force-dynamic';

export default async function AdminProvidersSettingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }

  return <AdminProvidersClient locale={locale} />;
}
