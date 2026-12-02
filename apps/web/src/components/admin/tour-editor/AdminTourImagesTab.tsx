'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useState, type FormEvent } from 'react';
import {
  replaceAdminProductImages,
  type AdminCatalogProductDto,
  type ProductImageHeadCheckResult,
} from '@/lib/admin-catalog-api';

interface EditableImageRow {
  readonly url: string;
  readonly altVi: string;
  readonly altEn: string;
}

export function AdminTourImagesTab({
  locale,
  product,
  onSaved,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly product: AdminCatalogProductDto;
  readonly onSaved: () => Promise<void>;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [rows, setRows] = useState<readonly EditableImageRow[]>(() =>
    (product.images ?? []).map((img) => ({
      url: img.url,
      altVi: img.alt['vi'] ?? '',
      altEn: img.alt['en'] ?? '',
    })),
  );
  const [warnings, setWarnings] = useState<readonly ProductImageHeadCheckResult[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState<number | null>(null);

  function moveRow(idx: number, delta: -1 | 1): void {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= rows.length) return;
    const copy = [...rows];
    const tmp = copy[idx]!;
    copy[idx] = copy[nextIdx]!;
    copy[nextIdx] = tmp;
    setRows(copy);
  }

  async function handleSave(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedCount(null);

    const payload = rows
      .filter((r) => r.url.trim().length > 0)
      .map((r) => ({
        url: r.url.trim(),
        alt: {
          vi: r.altVi.trim(),
          en: r.altEn.trim(),
        },
      }));

    const res = await replaceAdminProductImages(product.id, payload, fetchFn);
    setSaving(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setWarnings(res.data.warnings);
    setSavedCount(res.data.images.length);
    await onSaved();
  }

  const warningByUrl = new Map(warnings.map((w) => [w.url, w]));

  return (
    <section className="widgetCard" data-testid="tour-tab-images">
      <div className="bookingHeaderRow">
        <h2 className="sectionHeading">{t(locale, 'admin.tours.tab.images')}</h2>
        <button
          type="button"
          className="secondaryButton"
          onClick={() => setRows((prev) => [...prev, { url: '', altVi: '', altEn: '' }])}
          data-testid="add-image-btn"
        >
          {t(locale, 'admin.tours.images.addImageButton')}
        </button>
      </div>

      {savedCount !== null ? (
        <div className="successBox" role="status">
          {t(locale, 'admin.tours.images.savedToast', { count: savedCount })}
        </div>
      ) : null}
      {error ? (
        <div className="errorBox" role="alert">
          {error}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="adminStack">
        {rows.length === 0 ? (
          <p className="resultMeta">{t(locale, 'admin.tours.images.noImages')}</p>
        ) : null}
        {rows.map((row, idx) => {
          const warning = warningByUrl.get(row.url.trim());
          return (
            <article key={idx} className="widgetCard">
              <div className="adminFormGrid">
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.images.urlLabel')}</span>
                  <input
                    type="url"
                    className="adminInput"
                    value={row.url}
                    onChange={(e) => {
                      const next = [...rows];
                      next[idx] = { ...row, url: e.target.value };
                      setRows(next);
                    }}
                    required
                  />
                </label>
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.images.altViLabel')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    value={row.altVi}
                    onChange={(e) => {
                      const next = [...rows];
                      next[idx] = { ...row, altVi: e.target.value };
                      setRows(next);
                    }}
                  />
                </label>
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.images.altEnLabel')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    value={row.altEn}
                    onChange={(e) => {
                      const next = [...rows];
                      next[idx] = { ...row, altEn: e.target.value };
                      setRows(next);
                    }}
                  />
                </label>
              </div>
              {warning && warning.warningCode ? (
                <div className="errorBox" data-testid={`image-warning-${idx}`}>
                  {`${t(locale, 'admin.tours.images.warningBadge', { code: warning.warningCode })}${warning.message ? ` — ${warning.message}` : ''}`}
                </div>
              ) : null}
              <div className="panelActions">
                <button
                  type="button"
                  className="secondaryButton"
                  disabled={idx === 0}
                  onClick={() => moveRow(idx, -1)}
                >
                  {t(locale, 'admin.tours.content.moveUp')}
                </button>
                <button
                  type="button"
                  className="secondaryButton"
                  disabled={idx === rows.length - 1}
                  onClick={() => moveRow(idx, 1)}
                >
                  {t(locale, 'admin.tours.content.moveDown')}
                </button>
                <button
                  type="button"
                  className="dangerButton"
                  onClick={() => setRows(rows.filter((_, i) => i !== idx))}
                >
                  {t(locale, 'admin.tours.content.removeItem')}
                </button>
              </div>
            </article>
          );
        })}

        <div className="adminActionRow">
          <button
            type="submit"
            className="primaryButton"
            disabled={saving}
            data-testid="save-images-btn"
          >
            {saving
              ? t(locale, 'admin.common.loading')
              : t(locale, 'admin.tours.images.saveButton')}
          </button>
        </div>
      </form>
    </section>
  );
}
