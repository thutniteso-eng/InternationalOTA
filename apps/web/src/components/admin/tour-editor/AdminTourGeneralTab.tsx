'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useState, type FormEvent } from 'react';
import {
  updateAdminProduct,
  type AdminCatalogProductDto,
  type AdminReferenceDataDto,
  type ProductKind,
} from '@/lib/admin-catalog-api';

const FALLBACK_TIME_ZONES = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'UTC'];

export function AdminTourGeneralTab({
  locale,
  product,
  refData,
  hasDepartures,
  onSaved,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly product: AdminCatalogProductDto;
  readonly refData: AdminReferenceDataDto | null;
  readonly hasDepartures: boolean;
  readonly onSaved: (updated: AdminCatalogProductDto) => void;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [kind, setKind] = useState<ProductKind>(product.kind);
  const [countryAlpha2, setCountryAlpha2] = useState(product.countryAlpha2);
  const [region, setRegion] = useState(product.region);
  const [latStr, setLatStr] = useState(product.location ? String(product.location.lat) : '');
  const [lngStr, setLngStr] = useState(product.location ? String(product.location.lng) : '');
  const [timeZone, setTimeZone] = useState(product.timeZone);
  const [durationHours, setDurationHours] = useState(
    product.durationMinutes !== null ? String(Math.floor(product.durationMinutes / 60)) : '',
  );
  const [durationMinutesPart, setDurationMinutesPart] = useState(
    product.durationMinutes !== null ? String(product.durationMinutes % 60) : '',
  );
  const [meetingPointNote, setMeetingPointNote] = useState(product.meetingPointNote ?? '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedToast(false);

    const hasLat = latStr.trim().length > 0;
    const hasLng = lngStr.trim().length > 0;
    const location =
      hasLat && hasLng ? { lat: Number(latStr.trim()), lng: Number(lngStr.trim()) } : null;

    const hrsRaw = durationHours.trim();
    const minsRaw = durationMinutesPart.trim();
    const durationMinutes =
      hrsRaw.length > 0 || minsRaw.length > 0
        ? (Number.parseInt(hrsRaw || '0', 10) || 0) * 60 +
          (Number.parseInt(minsRaw || '0', 10) || 0)
        : null;

    const res = await updateAdminProduct(
      product.id,
      {
        kind,
        countryAlpha2: countryAlpha2.trim().toUpperCase(),
        region: region.trim(),
        location,
        ...(hasDepartures ? {} : { timeZone }),
        durationMinutes,
        meetingPointNote: meetingPointNote.trim() || null,
        reason: reason.trim() || null,
      },
      fetchFn,
    );

    setSaving(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setSavedToast(true);
    setReason('');
    onSaved(res.data);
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
    <section className="widgetCard" data-testid="tour-tab-general">
      {savedToast ? (
        <div className="successBox" role="status">
          {t(locale, 'admin.tours.general.savedToast')}
        </div>
      ) : null}
      {error ? (
        <div className="errorBox" role="alert">
          {error}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} className="adminStack">
        <div className="adminFormGrid">
          <div className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.general.supplierLabel')}</span>
            <strong>{product.supplierName ?? product.supplierId}</strong>
          </div>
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
              disabled={hasDepartures}
              onChange={(e) => setTimeZone(e.target.value)}
            >
              {timeZoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
            {hasDepartures ? (
              <span className="resultMeta">
                {t(locale, 'admin.tours.general.timeZoneLockedHint')}
              </span>
            ) : null}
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
              data-testid="general-osm-link"
            >
              {t(locale, 'admin.tours.general.osmLink')}
            </a>
          </div>
        ) : null}

        <div className="adminActionRow">
          <button
            type="submit"
            className="primaryButton"
            disabled={saving}
            data-testid="general-save-btn"
          >
            {saving
              ? t(locale, 'admin.common.loading')
              : t(locale, 'admin.tours.general.saveButton')}
          </button>
        </div>
      </form>
    </section>
  );
}
