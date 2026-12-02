'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import {
  createAdminProduct,
  fetchAdminReferenceData,
  fetchAdminSuppliers,
  type AdminReferenceDataDto,
  type ProductKind,
  type SupplierRecord,
} from '@/lib/admin-catalog-api';

const FALLBACK_TIME_ZONES = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'UTC'];

export function AdminNewTourClient({
  locale,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const router = useRouter();
  const [suppliers, setSuppliers] = useState<readonly SupplierRecord[]>([]);
  const [refData, setRefData] = useState<AdminReferenceDataDto | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [kind, setKind] = useState<ProductKind>('tour');
  const [countryAlpha2, setCountryAlpha2] = useState('VN');
  const [region, setRegion] = useState('');
  const [latStr, setLatStr] = useState('10.22');
  const [lngStr, setLngStr] = useState('103.96');
  const [timeZone, setTimeZone] = useState('Asia/Ho_Chi_Minh');
  const [durationHours, setDurationHours] = useState('4');
  const [durationMinutesPart, setDurationMinutesPart] = useState('0');
  const [meetingPointNote, setMeetingPointNote] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchAdminSuppliers({ limit: 100 }, fetchFn),
      fetchAdminReferenceData(fetchFn),
    ]).then(([supRes, refRes]) => {
      if (!active) return;
      if (supRes.ok) {
        setSuppliers(supRes.data.items);
        const firstActive =
          supRes.data.items.find((s) => s.status === 'active') ?? supRes.data.items[0];
        if (firstActive) {
          setSupplierId((cur) => cur || firstActive.id);
        }
      }
      if (refRes.ok) {
        setRefData(refRes.data);
      }
    });
    return () => {
      active = false;
    };
  }, [fetchFn]);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    const hasLat = latStr.trim().length > 0;
    const hasLng = lngStr.trim().length > 0;
    const location =
      hasLat && hasLng ? { lat: Number(latStr.trim()), lng: Number(lngStr.trim()) } : null;

    const hrs = Number.parseInt(durationHours || '0', 10);
    const mins = Number.parseInt(durationMinutesPart || '0', 10);
    const totalMinutes =
      Number.isFinite(hrs) && Number.isFinite(mins) && (hrs > 0 || mins > 0)
        ? hrs * 60 + mins
        : null;

    const res = await createAdminProduct(
      {
        supplierId,
        kind,
        countryAlpha2: countryAlpha2.trim().toUpperCase(),
        region: region.trim(),
        location,
        timeZone,
        durationMinutes: totalMinutes,
        meetingPointNote: meetingPointNote.trim() || null,
        reason: reason.trim() || null,
      },
      fetchFn,
    );

    setSubmitting(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }

    router.push(`/${locale}/admin/tours/${encodeURIComponent(res.data.id)}`);
  }

  const timeZoneOptions = refData?.timeZones.map((tz) => tz.name) ?? FALLBACK_TIME_ZONES;
  const countries = refData?.countries ?? [{ alpha2: 'VN', nameEn: 'Vietnam' }];
  const latNum = Number(latStr);
  const lngNum = Number(lngStr);
  const hasValidCoords =
    latStr.trim().length > 0 &&
    lngStr.trim().length > 0 &&
    Number.isFinite(latNum) &&
    Number.isFinite(lngNum);

  return (
    <div className="adminStack">
      <section className="heroIntro">
        <div className="bookingHeaderRow">
          <h1 className="pageTitle">{t(locale, 'admin.tours.newTitle')}</h1>
          <Link href={`/${locale}/admin/tours`} className="secondaryButton">
            {t(locale, 'admin.tours.backToList')}
          </Link>
        </div>
        <p className="pageSubtitle">{t(locale, 'admin.tours.newSubtitle')}</p>
      </section>

      {error ? (
        <div className="errorBox" role="alert">
          {error}
        </div>
      ) : null}

      <section className="widgetCard">
        <form onSubmit={(e) => void handleSubmit(e)} className="adminStack">
          <div className="adminFormGrid">
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.supplierLabel')}</span>
              <select
                className="adminInput"
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                required
                data-testid="new-tour-supplier"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {`${s.name} (${t(locale, `admin.suppliers.status.${s.status}`)})`}
                  </option>
                ))}
              </select>
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.kindLabel')}</span>
              <select
                className="adminInput"
                value={kind}
                onChange={(e) => setKind(e.target.value as ProductKind)}
              >
                <option value="tour">{t(locale, 'admin.tours.kind.tour')}</option>
                <option value="activity">{t(locale, 'admin.tours.kind.activity')}</option>
                <option value="transfer">{t(locale, 'admin.tours.kind.transfer')}</option>
              </select>
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.countryLabel')}</span>
              <select
                className="adminInput"
                value={countryAlpha2}
                onChange={(e) => setCountryAlpha2(e.target.value)}
              >
                {countries.map((c) => (
                  <option key={c.alpha2} value={c.alpha2}>
                    {`${c.alpha2} — ${c.nameEn}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.regionLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                required
                data-testid="new-tour-region"
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.latLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={latStr}
                onChange={(e) => setLatStr(e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.lngLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={lngStr}
                onChange={(e) => setLngStr(e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.timeZoneLabel')}</span>
              <select
                className="adminInput"
                value={timeZone}
                onChange={(e) => setTimeZone(e.target.value)}
              >
                {timeZoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.durationHours')}</span>
              <input
                type="number"
                min={0}
                className="adminInput"
                value={durationHours}
                onChange={(e) => setDurationHours(e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.durationMinutes')}</span>
              <input
                type="number"
                min={0}
                max={59}
                className="adminInput"
                value={durationMinutesPart}
                onChange={(e) => setDurationMinutesPart(e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.tours.general.meetingPointLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={meetingPointNote}
                onChange={(e) => setMeetingPointNote(e.target.value)}
              />
            </label>
            <label className="adminFieldLabel">
              <span>{t(locale, 'admin.common.optionalReasonLabel')}</span>
              <input
                type="text"
                className="adminInput"
                value={reason}
                placeholder={t(locale, 'admin.common.reasonPlaceholder')}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          </div>

          {hasValidCoords ? (
            <div>
              <a
                href={`https://www.openstreetmap.org/?mlat=${latNum}&mlon=${lngNum}#map=14/${latNum}/${lngNum}`}
                target="_blank"
                rel="noreferrer"
                className="textLink"
              >
                {t(locale, 'admin.tours.general.osmLink')}
              </a>
            </div>
          ) : null}

          <div className="adminActionRow">
            <button
              type="submit"
              className="primaryButton"
              disabled={submitting || !supplierId}
              data-testid="new-tour-submit"
            >
              {submitting
                ? t(locale, 'admin.common.loading')
                : t(locale, 'admin.tours.createDraftButton')}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
