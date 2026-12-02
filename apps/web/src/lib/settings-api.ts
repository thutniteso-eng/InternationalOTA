import { getApiInternalBaseUrl } from './catalog-api';

export interface PublicCompanyDto {
  readonly legalName: string;
  readonly tradeName: string;
  readonly taxCode: string;
  readonly businessRegistrationNo: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  readonly representativeName: string;
  readonly travelLicenceNo: string | null;
  readonly ecommerceRegistrationNo: string | null;
  readonly isPlaceholder: boolean;
}

export interface PublicEnabledPaymentProviderDto {
  readonly provider: 'mock' | 'vnpay';
  readonly displayOrder: number;
  readonly environment: 'sandbox' | 'production';
  readonly config: Readonly<Record<string, unknown>>;
}

export async function fetchPublicCompany(
  fetchFn: typeof fetch = fetch,
): Promise<PublicCompanyDto | null> {
  try {
    const res = await fetchFn(`${getApiInternalBaseUrl()}/public/company`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as PublicCompanyDto;
  } catch {
    return null;
  }
}

export async function fetchBrowserPublicPaymentProviders(
  currency?: string,
  fetchFn: typeof fetch = fetch,
): Promise<readonly PublicEnabledPaymentProviderDto[]> {
  try {
    const query = currency ? `?currency=${encodeURIComponent(currency)}` : '';
    const res = await fetchFn(`/api/public/payment-providers${query}`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      return [];
    }
    const body = (await res.json()) as { items?: PublicEnabledPaymentProviderDto[] };
    return Array.isArray(body.items) ? body.items : [];
  } catch {
    return [];
  }
}
