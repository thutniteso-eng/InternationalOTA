import { notFound } from 'next/navigation';
import { AdminNewTourClient } from '@/components/admin/AdminNewTourClient';
import { isSupportedWebLocale } from '@/i18n/config';

export const dynamic = 'force-dynamic';

export default async function AdminNewTourPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }

  return <AdminNewTourClient locale={locale} />;
}
