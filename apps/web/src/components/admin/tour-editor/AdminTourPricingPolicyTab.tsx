'use client';

import {
  formatCancellationPolicySentences,
  formatMoney,
  t,
  type BuiltinLocale,
} from '@internationalota/i18n';
import {
  createMoney,
  isSupportedCurrency,
  parseFormattedMoneyInput,
  type CurrencyCode,
} from '@internationalota/money';
import { todayInTimeZone } from '@internationalota/time';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  createAdminPolicy,
  createAdminPriceList,
  fetchAdminPolicies,
  fetchAdminPriceLists,
  type AdminCancellationPolicyDto,
  type AdminCatalogProductDto,
  type AdminPriceListDto,
  type AdminReferenceDataDto,
  type CancellationRuleDto,
  type PriceListItemDto,
} from '@/lib/admin-catalog-api';

function sortRulesDescending(
  rules: readonly CancellationRuleDto[],
): readonly CancellationRuleDto[] {
  return [...rules].sort((a, b) => b.hoursBeforeStart - a.hoursBeforeStart);
}

export function AdminTourPricingPolicyTab({
  locale,
  product,
  refData,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly product: AdminCatalogProductDto;
  readonly refData: AdminReferenceDataDto | null;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [priceLists, setPriceLists] = useState<readonly AdminPriceListDto[]>([]);
  const [policies, setPolicies] = useState<readonly AdminCancellationPolicyDto[]>([]);
  const [loading, setLoading] = useState(true);

  const existingCurrency = priceLists[0]?.currency ?? 'VND';
  const [currency, setCurrency] = useState('VND');
  const [validFrom, setValidFrom] = useState(() => todayInTimeZone(product.timeZone));
  const [validTo, setValidTo] = useState('');
  const [adultAmount, setAdultAmount] = useState('890000');
  const [adultMinAge, setAdultMinAge] = useState('10');
  const [childEnabled, setChildEnabled] = useState(true);
  const [childAmount, setChildAmount] = useState('590000');
  const [childMinAge, setChildMinAge] = useState('5');
  const [childMaxAge, setChildMaxAge] = useState('9');
  const [infantEnabled, setInfantEnabled] = useState(true);
  const [infantAmount, setInfantAmount] = useState('0');
  const [infantMaxAge, setInfantMaxAge] = useState('4');
  const [priceSaving, setPriceSaving] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [priceSavedVersion, setPriceSavedVersion] = useState<number | null>(null);

  const [rules, setRules] = useState<readonly CancellationRuleDto[]>([
    { hoursBeforeStart: 48, refundPercent: 100 },
    { hoursBeforeStart: 24, refundPercent: 50 },
    { hoursBeforeStart: 0, refundPercent: 0 },
  ]);
  const [weatherClause, setWeatherClause] = useState('');
  const [policySaving, setPolicySaving] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policySavedVersion, setPolicySavedVersion] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [plRes, polRes] = await Promise.all([
      fetchAdminPriceLists(product.id, fetchFn),
      fetchAdminPolicies(product.id, fetchFn),
    ]);
    if (plRes.ok) {
      setPriceLists(plRes.data.items);
      if (plRes.data.items[0]?.currency) {
        setCurrency(plRes.data.items[0].currency);
      }
    }
    if (polRes.ok) {
      setPolicies(polRes.data.items);
      const latest = polRes.data.items[0];
      if (latest && latest.rules.length > 0) {
        setRules(sortRulesDescending(latest.rules));
        setWeatherClause(latest.weatherClause ?? '');
      }
    }
    setLoading(false);
  }, [fetchFn, product.id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleSavePriceList(e: FormEvent): Promise<void> {
    e.preventDefault();
    setPriceError(null);
    setPriceSavedVersion(null);

    const activeCurrency = priceLists.length > 0 ? existingCurrency : currency;
    if (!isSupportedCurrency(activeCurrency)) {
      setPriceError(t(locale, 'admin.tours.pricing.invalidMoney', { currency: activeCurrency }));
      return;
    }

    const paxInputs: Array<{
      readonly enabled: boolean;
      readonly paxType: 'adult' | 'child' | 'infant';
      readonly rawAmount: string;
      readonly minAge: number;
      readonly maxAge: number | null;
      readonly occupiesSeat: boolean;
    }> = [
      {
        enabled: true,
        paxType: 'adult',
        rawAmount: adultAmount,
        minAge: Number.parseInt(adultMinAge, 10) || 10,
        maxAge: null,
        occupiesSeat: true,
      },
      {
        enabled: childEnabled,
        paxType: 'child',
        rawAmount: childAmount,
        minAge: Number.parseInt(childMinAge, 10) || 5,
        maxAge: Number.parseInt(childMaxAge, 10) || 9,
        occupiesSeat: true,
      },
      {
        enabled: infantEnabled,
        paxType: 'infant',
        rawAmount: infantAmount,
        minAge: 0,
        maxAge: Number.parseInt(infantMaxAge, 10) || 4,
        occupiesSeat: false,
      },
    ];

    const items: PriceListItemDto[] = [];
    for (const pax of paxInputs) {
      if (!pax.enabled) continue;
      const parsed = parseFormattedMoneyInput(pax.rawAmount, activeCurrency);
      if (!parsed.ok) {
        setPriceError(t(locale, 'admin.tours.pricing.invalidMoney', { currency: activeCurrency }));
        return;
      }
      items.push({
        paxType: pax.paxType,
        amountMinor: parsed.amountMinor.toString(),
        minAge: pax.minAge,
        maxAge: pax.maxAge,
        occupiesSeat: pax.occupiesSeat,
      });
    }

    setPriceSaving(true);
    const res = await createAdminPriceList(
      product.id,
      {
        currency: activeCurrency,
        validFrom: validFrom.trim(),
        validTo: validTo.trim() || null,
        items,
      },
      fetchFn,
    );
    setPriceSaving(false);
    if (!res.ok) {
      setPriceError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setPriceSavedVersion(res.data.version);
    await loadAll();
  }

  async function handleSavePolicy(e: FormEvent): Promise<void> {
    e.preventDefault();
    setPolicyError(null);
    setPolicySavedVersion(null);
    setPolicySaving(true);

    const sorted = sortRulesDescending(rules);
    const res = await createAdminPolicy(
      product.id,
      {
        rules: sorted,
        weatherClause: weatherClause.trim() || null,
      },
      fetchFn,
    );
    setPolicySaving(false);
    if (!res.ok) {
      setPolicyError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setRules(sorted);
    setPolicySavedVersion(res.data.version);
    await loadAll();
  }

  const livePolicySentences = formatCancellationPolicySentences(
    {
      rules: sortRulesDescending(rules),
      weatherClause: weatherClause.trim() || null,
    },
    locale,
  );
  const currencyOptions = refData?.currencies.map((c) => c.code) ?? ['VND', 'USD'];

  return (
    <div className="adminSplitGrid" data-testid="tour-tab-pricing-policy">
      <section className="widgetCard">
        <h2 className="sectionHeading">{t(locale, 'admin.tours.pricing.heading')}</h2>
        {loading ? <p className="resultMeta">{t(locale, 'admin.common.loading')}</p> : null}

        <div className="adminStack">
          <h3 className="resultMeta">{t(locale, 'admin.tours.pricing.newHeading')}</h3>
          {priceSavedVersion !== null ? (
            <div className="successBox" role="status">
              {t(locale, 'admin.tours.pricing.savedToast', { version: priceSavedVersion })}
            </div>
          ) : null}
          {priceError ? (
            <div className="errorBox" role="alert" data-testid="price-form-error">
              {priceError}
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSavePriceList(e)} className="adminStack">
            <div className="adminFormGrid">
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.pricing.currencyLabel')}</span>
                <select
                  className="adminInput"
                  value={priceLists.length > 0 ? existingCurrency : currency}
                  disabled={priceLists.length > 0}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  {currencyOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.pricing.validFromLabel')}</span>
                <input
                  type="date"
                  className="adminInput"
                  value={validFrom}
                  onChange={(e) => setValidFrom(e.target.value)}
                  required
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.pricing.validToLabel')}</span>
                <input
                  type="date"
                  className="adminInput"
                  value={validTo}
                  onChange={(e) => setValidTo(e.target.value)}
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.pricing.adultAmountLabel')}</span>
                <input
                  type="text"
                  className="adminInput"
                  value={adultAmount}
                  onChange={(e) => setAdultAmount(e.target.value)}
                  required
                  data-testid="price-adult-amount"
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.pricing.minAgeLabel')}</span>
                <input
                  type="number"
                  min={0}
                  className="adminInput"
                  value={adultMinAge}
                  onChange={(e) => setAdultMinAge(e.target.value)}
                  required
                />
              </label>
            </div>

            <label className="adminCheckRow">
              <input
                type="checkbox"
                checked={childEnabled}
                onChange={(e) => setChildEnabled(e.target.checked)}
              />
              <span>{t(locale, 'admin.tours.pricing.childEnabled')}</span>
            </label>
            {childEnabled ? (
              <div className="adminFormGrid">
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.pricing.childAmountLabel')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    value={childAmount}
                    onChange={(e) => setChildAmount(e.target.value)}
                    data-testid="price-child-amount"
                  />
                </label>
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.pricing.minAgeLabel')}</span>
                  <input
                    type="number"
                    min={0}
                    className="adminInput"
                    value={childMinAge}
                    onChange={(e) => setChildMinAge(e.target.value)}
                  />
                </label>
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.pricing.maxAgeLabel')}</span>
                  <input
                    type="number"
                    min={0}
                    className="adminInput"
                    value={childMaxAge}
                    onChange={(e) => setChildMaxAge(e.target.value)}
                  />
                </label>
              </div>
            ) : null}

            <label className="adminCheckRow">
              <input
                type="checkbox"
                checked={infantEnabled}
                onChange={(e) => setInfantEnabled(e.target.checked)}
              />
              <span>{t(locale, 'admin.tours.pricing.infantEnabled')}</span>
            </label>
            {infantEnabled ? (
              <div className="adminFormGrid">
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.pricing.infantAmountLabel')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    value={infantAmount}
                    onChange={(e) => setInfantAmount(e.target.value)}
                    data-testid="price-infant-amount"
                  />
                </label>
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.tours.pricing.maxAgeLabel')}</span>
                  <input
                    type="number"
                    min={0}
                    className="adminInput"
                    value={infantMaxAge}
                    onChange={(e) => setInfantMaxAge(e.target.value)}
                  />
                </label>
              </div>
            ) : null}

            <div className="adminActionRow">
              <button
                type="submit"
                className="primaryButton"
                disabled={priceSaving}
                data-testid="save-price-list-btn"
              >
                {priceSaving
                  ? t(locale, 'admin.common.loading')
                  : t(locale, 'admin.tours.pricing.saveButton')}
              </button>
            </div>
          </form>

          <h3 className="resultMeta">{t(locale, 'admin.tours.pricing.historyHeading')}</h3>
          {priceLists.map((pl) => {
            const cur: CurrencyCode = isSupportedCurrency(pl.currency) ? pl.currency : 'VND';
            return (
              <article
                key={pl.id}
                className="widgetCard"
                data-testid={`price-history-${pl.version}`}
              >
                <strong>
                  {t(locale, 'admin.tours.pricing.versionMeta', {
                    version: pl.version,
                    currency: pl.currency,
                    validFrom: pl.validFrom,
                  })}
                </strong>
                <div className="resultMeta">
                  {pl.items
                    .map(
                      (it) =>
                        `${it.paxType}: ${formatMoney(createMoney(BigInt(it.amountMinor), cur), locale)}`,
                    )
                    .join(' · ')}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="widgetCard">
        <div className="bookingHeaderRow">
          <h2 className="sectionHeading">{t(locale, 'admin.tours.policy.heading')}</h2>
          <button
            type="button"
            className="secondaryButton"
            onClick={() =>
              setRules((prev) => [...prev, { hoursBeforeStart: 12, refundPercent: 25 }])
            }
            data-testid="policy-add-rule-btn"
          >
            {t(locale, 'admin.tours.policy.addRuleButton')}
          </button>
        </div>

        {policySavedVersion !== null ? (
          <div className="successBox" role="status">
            {t(locale, 'admin.tours.policy.savedToast', { version: policySavedVersion })}
          </div>
        ) : null}
        {policyError ? (
          <div className="errorBox" role="alert">
            {policyError}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSavePolicy(e)} className="adminStack">
          {rules.map((rule, idx) => (
            <div key={idx} className="adminListBuilderRow">
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.policy.hoursLabel')}</span>
                <input
                  type="number"
                  min={0}
                  className="adminInput"
                  value={rule.hoursBeforeStart}
                  onChange={(e) => {
                    const next = [...rules];
                    next[idx] = {
                      ...rule,
                      hoursBeforeStart: Number.parseInt(e.target.value || '0', 10) || 0,
                    };
                    setRules(next);
                  }}
                />
              </label>
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.tours.policy.percentLabel')}</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  className="adminInput"
                  value={rule.refundPercent}
                  onChange={(e) => {
                    const next = [...rules];
                    next[idx] = {
                      ...rule,
                      refundPercent: Number.parseInt(e.target.value || '0', 10) || 0,
                    };
                    setRules(next);
                  }}
                />
              </label>
              <button
                type="button"
                className="dangerButton"
                disabled={rules.length <= 1}
                onClick={() => setRules(rules.filter((_, i) => i !== idx))}
              >
                {t(locale, 'admin.tours.content.removeItem')}
              </button>
            </div>
          ))}

          <label className="adminFieldLabel">
            <span>{t(locale, 'admin.tours.policy.weatherClauseLabel')}</span>
            <textarea
              className="adminInput"
              rows={2}
              value={weatherClause}
              onChange={(e) => setWeatherClause(e.target.value)}
            />
          </label>

          <section className="cancelConfirmBox" data-testid="policy-live-preview">
            <h3 className="resultMeta">{t(locale, 'admin.tours.policy.previewHeading')}</h3>
            <ul>
              {livePolicySentences.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </section>

          <div className="adminActionRow">
            <button
              type="submit"
              className="primaryButton"
              disabled={policySaving}
              data-testid="save-policy-btn"
            >
              {policySaving
                ? t(locale, 'admin.common.loading')
                : t(locale, 'admin.tours.policy.saveButton')}
            </button>
          </div>
        </form>

        <h3 className="resultMeta">{t(locale, 'admin.tours.policy.historyHeading')}</h3>
        <div className="adminStack">
          {policies.map((pol) => (
            <article
              key={pol.id}
              className="widgetCard"
              data-testid={`policy-history-${pol.version}`}
            >
              <strong>{`v${pol.version}`}</strong>
              <p className="resultMeta">
                {formatCancellationPolicySentences(
                  { rules: pol.rules, weatherClause: pol.weatherClause },
                  locale,
                ).join(' · ')}
              </p>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
