import { notFound } from 'next/navigation';
import {
  AdminTourEditorClient,
  type TourEditorTab,
} from '@/components/admin/AdminTourEditorClient';
import { isSupportedWebLocale } from '@/i18n/config';

export const dynamic = 'force-dynamic';

const VALID_TABS: readonly TourEditorTab[] = [
  'general',
  'content',
  'images',
  'pricingPolicy',
  'departures',
  'publish',
];

export default async function AdminTourEditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ tab?: string }>;
}): Promise<React.JSX.Element> {
  const { locale, id } = await params;
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }
  const sp = await searchParams;
  const initialTab: TourEditorTab =
    sp.tab && (VALID_TABS as readonly string[]).includes(sp.tab)
      ? (sp.tab as TourEditorTab)
      : 'general';

  return <AdminTourEditorClient locale={locale} productId={id} initialTab={initialTab} />;
}
