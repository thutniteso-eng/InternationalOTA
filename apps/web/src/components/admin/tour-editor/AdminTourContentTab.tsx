'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { useState, type FormEvent } from 'react';
import {
  fetchAdminSlugify,
  upsertAdminTranslation,
  type AdminCatalogProductDto,
  type ProductTranslationDto,
} from '@/lib/admin-catalog-api';

interface TranslationPaneState {
  readonly title: string;
  readonly slug: string;
  readonly summary: string;
  readonly description: string;
  readonly highlights: readonly string[];
  readonly inclusions: readonly string[];
  readonly exclusions: readonly string[];
  readonly reason: string;
  readonly slugAvailable: boolean | null;
}

function initialPaneState(tr: ProductTranslationDto | undefined): TranslationPaneState {
  return {
    title: tr?.title ?? '',
    slug: tr?.slug ?? '',
    summary: tr?.summary ?? '',
    description: tr?.description ?? '',
    highlights: tr?.highlights ?? [],
    inclusions: tr?.inclusions ?? [],
    exclusions: tr?.exclusions ?? [],
    reason: '',
    slugAvailable: tr?.slug ? true : null,
  };
}

function TranslationListBuilder({
  uiLocale,
  label,
  items,
  onChange,
}: {
  readonly uiLocale: BuiltinLocale;
  readonly label: string;
  readonly items: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}): React.JSX.Element {
  function move(idx: number, delta: -1 | 1): void {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    const copy = [...items];
    const tmp = copy[idx]!;
    copy[idx] = copy[nextIdx]!;
    copy[nextIdx] = tmp;
    onChange(copy);
  }

  return (
    <div className="adminStack">
      <div className="bookingHeaderRow">
        <span className="adminFieldLabel">{label}</span>
        <button type="button" className="secondaryButton" onClick={() => onChange([...items, ''])}>
          {t(uiLocale, 'admin.tours.content.addItemButton')}
        </button>
      </div>
      {items.map((item, idx) => (
        <div key={idx} className="adminListBuilderRow">
          <input
            type="text"
            className="adminInput"
            value={item}
            placeholder={t(uiLocale, 'admin.tours.content.itemPlaceholder')}
            onChange={(e) => {
              const next = [...items];
              next[idx] = e.target.value;
              onChange(next);
            }}
          />
          <button
            type="button"
            className="secondaryButton"
            disabled={idx === 0}
            onClick={() => move(idx, -1)}
          >
            {t(uiLocale, 'admin.tours.content.moveUp')}
          </button>
          <button
            type="button"
            className="secondaryButton"
            disabled={idx === items.length - 1}
            onClick={() => move(idx, 1)}
          >
            {t(uiLocale, 'admin.tours.content.moveDown')}
          </button>
          <button
            type="button"
            className="dangerButton"
            onClick={() => onChange(items.filter((_, i) => i !== idx))}
          >
            {t(uiLocale, 'admin.tours.content.removeItem')}
          </button>
        </div>
      ))}
    </div>
  );
}

export function AdminTourContentTab({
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
  const trMap = new Map((product.translations ?? []).map((tr) => [tr.locale, tr]));
  const [viState, setViState] = useState<TranslationPaneState>(() =>
    initialPaneState(trMap.get('vi')),
  );
  const [enState, setEnState] = useState<TranslationPaneState>(() =>
    initialPaneState(trMap.get('en')),
  );
  const [savingLocale, setSavingLocale] = useState<BuiltinLocale | null>(null);
  const [toastLocale, setToastLocale] = useState<BuiltinLocale | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSuggestSlug(targetLocale: BuiltinLocale): Promise<void> {
    const state = targetLocale === 'vi' ? viState : enState;
    const setState = targetLocale === 'vi' ? setViState : setEnState;
    const sourceText = state.title.trim() || state.slug.trim();
    if (!sourceText) return;
    const res = await fetchAdminSlugify(sourceText, targetLocale, product.id, fetchFn);
    if (res.ok) {
      setState((prev) => ({
        ...prev,
        slug: res.data.slug,
        slugAvailable: res.data.available,
      }));
    }
  }

  async function handleCheckSlug(targetLocale: BuiltinLocale, rawSlug: string): Promise<void> {
    const setState = targetLocale === 'vi' ? setViState : setEnState;
    if (!rawSlug.trim()) {
      setState((prev) => ({ ...prev, slugAvailable: null }));
      return;
    }
    const res = await fetchAdminSlugify(rawSlug.trim(), targetLocale, product.id, fetchFn);
    if (res.ok) {
      setState((prev) => ({ ...prev, slugAvailable: res.data.available }));
    }
  }

  async function handleSave(e: FormEvent, targetLocale: BuiltinLocale): Promise<void> {
    e.preventDefault();
    const state = targetLocale === 'vi' ? viState : enState;
    setSavingLocale(targetLocale);
    setToastLocale(null);
    setError(null);

    const cleanList = (arr: readonly string[]) =>
      arr.map((s) => s.trim()).filter((s) => s.length > 0);

    const res = await upsertAdminTranslation(
      product.id,
      targetLocale,
      {
        title: state.title.trim(),
        slug: state.slug.trim(),
        summary: state.summary.trim(),
        description: state.description.trim(),
        highlights: cleanList(state.highlights),
        inclusions: cleanList(state.inclusions),
        exclusions: cleanList(state.exclusions),
        reason: state.reason.trim() || null,
      },
      fetchFn,
    );

    setSavingLocale(null);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setToastLocale(targetLocale);
    await onSaved();
  }

  function renderPane(
    targetLocale: BuiltinLocale,
    state: TranslationPaneState,
    setState: React.Dispatch<React.SetStateAction<TranslationPaneState>>,
  ): React.JSX.Element {
    return (
      <section className="widgetCard" data-testid={`content-pane-${targetLocale}`}>
        <h2 className="sectionHeading">
          {targetLocale === 'vi'
            ? t(locale, 'admin.tours.content.viHeading')
            : t(locale, 'admin.tours.content.enHeading')}
        </h2>
        <form onSubmit={(e) => void handleSave(e, targetLocale)} className="adminStack">
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.content.titleLabel')}</span>
            <input
              type="text"
              className="adminInput"
              value={state.title}
              onChange={(e) => setState((p) => ({ ...p, title: e.target.value }))}
              required
              data-testid={`content-title-${targetLocale}`}
            />
          </label>
          <div className="adminFieldLabel">
            <div className="bookingHeaderRow">
              <span>{t(locale, 'admin.tours.content.slugLabel')}</span>
              <button
                type="button"
                className="secondaryButton"
                onClick={() => void handleSuggestSlug(targetLocale)}
                data-testid={`suggest-slug-${targetLocale}`}
              >
                {t(locale, 'admin.tours.content.suggestSlug')}
              </button>
            </div>
            <input
              type="text"
              className="adminInput"
              value={state.slug}
              onChange={(e) => {
                const v = e.target.value;
                setState((p) => ({ ...p, slug: v, slugAvailable: null }));
              }}
              onBlur={(e) => void handleCheckSlug(targetLocale, e.target.value)}
              required
              data-testid={`content-slug-${targetLocale}`}
            />
            {state.slugAvailable !== null ? (
              <span
                className={`statusChip ${state.slugAvailable ? 'statusChipConfirmed' : 'statusChipCancelled'}`}
                data-testid={`slug-badge-${targetLocale}`}
              >
                {state.slugAvailable
                  ? t(locale, 'admin.tours.content.slugAvailable')
                  : t(locale, 'admin.tours.content.slugTaken')}
              </span>
            ) : null}
          </div>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.content.summaryLabel')}</span>
            <textarea
              className="adminInput"
              rows={2}
              value={state.summary}
              onChange={(e) => setState((p) => ({ ...p, summary: e.target.value }))}
              required
            />
          </label>
          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.content.descriptionLabel')}</span>
            <textarea
              className="adminInput"
              rows={4}
              value={state.description}
              onChange={(e) => setState((p) => ({ ...p, description: e.target.value }))}
              required
            />
          </label>

          <TranslationListBuilder
            uiLocale={locale}
            label={t(locale, 'admin.tours.content.highlightsLabel')}
            items={state.highlights}
            onChange={(next) => setState((p) => ({ ...p, highlights: next }))}
          />
          <TranslationListBuilder
            uiLocale={locale}
            label={t(locale, 'admin.tours.content.inclusionsLabel')}
            items={state.inclusions}
            onChange={(next) => setState((p) => ({ ...p, inclusions: next }))}
          />
          <TranslationListBuilder
            uiLocale={locale}
            label={t(locale, 'admin.tours.content.exclusionsLabel')}
            items={state.exclusions}
            onChange={(next) => setState((p) => ({ ...p, exclusions: next }))}
          />

          <div className="adminActionRow">
            <button
              type="submit"
              className="primaryButton"
              disabled={savingLocale === targetLocale}
              data-testid={`save-content-${targetLocale}`}
            >
              {savingLocale === targetLocale
                ? t(locale, 'admin.common.loading')
                : targetLocale === 'vi'
                  ? t(locale, 'admin.tours.content.saveViButton')
                  : t(locale, 'admin.tours.content.saveEnButton')}
            </button>
          </div>
        </form>
      </section>
    );
  }

  return (
    <div className="adminStack" data-testid="tour-tab-content">
      {toastLocale ? (
        <div className="successBox" role="status">
          {t(locale, 'admin.tours.content.savedToast', { locale: toastLocale })}
        </div>
      ) : null}
      {error ? (
        <div className="errorBox" role="alert">
          {error}
        </div>
      ) : null}
      <div className="adminSplitGrid">
        {renderPane('vi', viState, setViState)}
        {renderPane('en', enState, setEnState)}
      </div>
    </div>
  );
}
