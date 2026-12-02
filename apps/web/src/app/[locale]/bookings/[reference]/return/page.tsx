import { notFound } from 'next/navigation';
import { ReturnStatusClient } from '@/components/ReturnStatusClient';
import { SiteHeader } from '@/components/SiteHeader';
import { isSupportedWebLocale } from '@/i18n/config';

export const dynamic = 'force-dynamic';

export default async function BookingReturnPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; reference: string }>;
  searchParams: Promise<{ vnp_ResponseCode?: string; vnp_TransactionStatus?: string }>;
}): Promise<React.JSX.Element> {
  const [{ locale, reference }, resolvedSearch] = await Promise.all([params, searchParams]);
  if (!isSupportedWebLocale(locale)) {
    notFound();
  }

  const encodedRef = encodeURIComponent(reference);
  const vnpResponseCode =
    typeof resolvedSearch?.vnp_ResponseCode === 'string'
      ? resolvedSearch.vnp_ResponseCode.trim()
      : undefined;

  return (
    <>
      <SiteHeader
        locale={locale}
        alternateHrefs={{
          vi: `/vi/bookings/${encodedRef}/return`,
          en: `/en/bookings/${encodedRef}/return`,
        }}
      />
      <main className="pageMain">
        <ReturnStatusClient
          locale={locale}
          reference={reference}
          vnpResponseCode={vnpResponseCode}
        />
      </main>
    </>
  );
}
