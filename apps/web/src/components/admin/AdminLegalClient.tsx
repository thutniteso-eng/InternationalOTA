'use client';

import { t, type BuiltinLocale } from '@internationalota/i18n';
import { ALLOWED_LEGAL_PLACEHOLDERS, type LegalDocType } from '@internationalota/shared';
import { useCallback, useEffect, useState } from 'react';
import { fetchBrowserSession } from '@/lib/auth-client';
import {
  createAdminLegalDraft,
  fetchAdminLegalDetail,
  fetchAdminLegalOverview,
  formatLegalDate,
  previewAdminLegalDocument,
  publishAdminLegalVersion,
  updateAdminLegalLawyerReview,
  type AdminLegalDetailResponse,
  type AdminLegalDocOverviewItemDto,
  type AdminLegalPreviewResponse,
} from '@/lib/legal-api';

const PLACEHOLDER_TOKEN_LIST = ALLOWED_LEGAL_PLACEHOLDERS.map((k) => `{{${k}}}`).join(', ');
const EFFECTIVE_FROM_EXAMPLE = '2026-12-31T17:00:00Z';

export function AdminLegalClient({
  locale,
  fetchFn = fetch,
}: {
  readonly locale: BuiltinLocale;
  readonly fetchFn?: typeof fetch;
}): React.JSX.Element {
  const [docLocale, setDocLocale] = useState<BuiltinLocale>(locale);
  const [selectedDocType, setSelectedDocType] = useState<LegalDocType>('privacy');
  const [overview, setOverview] = useState<readonly AdminLegalDocOverviewItemDto[]>([]);
  const [detail, setDetail] = useState<AdminLegalDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [isAdminUser, setIsAdminUser] = useState(false);

  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [reason, setReason] = useState('');
  const [effectiveFromInput, setEffectiveFromInput] = useState('');
  const [preview, setPreview] = useState<AdminLegalPreviewResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDetailAndPreview = useCallback(
    async (targetDocType: LegalDocType, targetLocale: BuiltinLocale): Promise<void> => {
      const detailRes = await fetchAdminLegalDetail(targetDocType, targetLocale, fetchFn);
      if (!detailRes.ok) {
        setError(detailRes.message ?? t(locale, 'admin.common.actionError'));
        return;
      }
      setDetail(detailRes.data);

      const latest = detailRes.data.versions[0];
      const current = detailRes.data.versions.find((v) => v.isCurrent) ?? latest;
      const seedVersion = latest ?? current;
      if (seedVersion) {
        setDraftTitle(seedVersion.title);
        setDraftBody(seedVersion.bodyMarkdown);
        const previewRes = await previewAdminLegalDocument(
          targetDocType,
          targetLocale,
          { title: seedVersion.title, bodyMarkdown: seedVersion.bodyMarkdown },
          fetchFn,
        );
        if (previewRes.ok) {
          setPreview(previewRes.data);
        }
      }
    },
    [fetchFn, locale],
  );

  const loadOverview = useCallback(
    async (targetLocale: BuiltinLocale, docToLoad: LegalDocType): Promise<void> => {
      setLoading(true);
      setError(null);
      const ovRes = await fetchAdminLegalOverview(targetLocale, fetchFn);
      if (!ovRes.ok) {
        setError(ovRes.message ?? t(locale, 'admin.common.actionError'));
        setLoading(false);
        return;
      }
      setOverview(ovRes.data.documents);
      await loadDetailAndPreview(docToLoad, targetLocale);
      setLoading(false);
    },
    [fetchFn, loadDetailAndPreview, locale],
  );

  useEffect(() => {
    void fetchBrowserSession(fetchFn).then((sess) => {
      setIsAdminUser(sess?.user.role === 'admin');
    });
  }, [fetchFn]);

  useEffect(() => {
    void loadOverview(docLocale, selectedDocType);
  }, [docLocale, loadOverview, selectedDocType]);

  async function handlePreview(): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await previewAdminLegalDocument(
      selectedDocType,
      docLocale,
      { title: draftTitle, bodyMarkdown: draftBody },
      fetchFn,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setPreview(res.data);
  }

  async function handleSaveDraft(): Promise<void> {
    const cleanTitle = draftTitle.trim();
    const cleanBody = draftBody.trim();
    if (!cleanTitle || !cleanBody) {
      setError(t(locale, 'admin.common.actionError'));
      return;
    }
    setBusy(true);
    setError(null);
    setToast(null);
    const res = await createAdminLegalDraft(
      selectedDocType,
      docLocale,
      {
        title: cleanTitle,
        bodyMarkdown: cleanBody,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      },
      undefined,
      fetchFn,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setToast(t(locale, 'admin.legal.savedDraftToast', { version: res.data.version }));
    await loadOverview(docLocale, selectedDocType);
  }

  async function handlePublish(version: number): Promise<void> {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError(t(locale, 'admin.common.reasonRequiredError'));
      return;
    }
    let effectiveFromIso: string | null = null;
    if (effectiveFromInput.trim().length > 0) {
      const parsed = new Date(effectiveFromInput.trim());
      if (Number.isNaN(parsed.getTime())) {
        setError(t(locale, 'admin.common.actionError'));
        return;
      }
      effectiveFromIso = parsed.toISOString();
    }

    setBusy(true);
    setError(null);
    setToast(null);
    const res = await publishAdminLegalVersion(
      selectedDocType,
      docLocale,
      version,
      {
        effectiveFrom: effectiveFromIso,
        reason: cleanReason,
      },
      undefined,
      fetchFn,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setEffectiveFromInput('');
    setToast(t(locale, 'admin.legal.publishedToast', { version: res.data.version }));
    await loadOverview(docLocale, selectedDocType);
  }

  async function handleLawyerReview(version: number, isLawyerReviewed: boolean): Promise<void> {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError(t(locale, 'admin.common.reasonRequiredError'));
      return;
    }
    setBusy(true);
    setError(null);
    setToast(null);
    const res = await updateAdminLegalLawyerReview(
      selectedDocType,
      docLocale,
      version,
      {
        isLawyerReviewed,
        reason: cleanReason,
      },
      undefined,
      fetchFn,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.message ?? t(locale, 'admin.common.actionError'));
      return;
    }
    setToast(t(locale, 'admin.legal.reviewUpdatedToast', { version: res.data.version }));
    await loadOverview(docLocale, selectedDocType);
  }

  return (
    <div className="adminStack" data-testid="admin-legal-console">
      <header className="adminSectionHeader">
        <div>
          <h1 className="pageTitle">{t(locale, 'admin.legal.title')}</h1>
          <p className="pageSubtitle">{t(locale, 'admin.legal.subtitle')}</p>
        </div>

        <div className="adminTabBar" role="group" aria-label={t(locale, 'admin.legal.localeLabel')}>
          {(['vi', 'en'] as const).map((loc) => (
            <button
              key={loc}
              type="button"
              className={
                docLocale === loc ? 'adminTabButton adminTabButtonActive' : 'adminTabButton'
              }
              onClick={() => {
                setDocLocale(loc);
              }}
            >
              {t(locale, `common.languageName.${loc}`)}
            </button>
          ))}
        </div>
      </header>

      {error ? (
        <div className="errorBox" role="alert">
          {error}
        </div>
      ) : null}

      {toast ? (
        <div className="infoBox" role="status">
          {toast}
        </div>
      ) : null}

      <section className="widgetCard" aria-labelledby="legal-registry-heading">
        <h2 id="legal-registry-heading" className="sectionHeading">
          {t(locale, 'admin.legal.listHeading')}
        </h2>
        <div className="adminTabBar">
          {overview.map((item) => {
            const active = item.docType === selectedDocType;
            return (
              <button
                key={item.docType}
                type="button"
                data-testid={`admin-legal-select-${item.docType}`}
                className={active ? 'adminTabButton adminTabButtonActive' : 'adminTabButton'}
                onClick={() => {
                  setSelectedDocType(item.docType);
                  setToast(null);
                }}
              >
                <span>{t(locale, `legal.docTypes.${item.docType}`)}</span>
                {' · '}
                <span>
                  {item.currentVersion
                    ? t(locale, 'admin.legal.currentBadge', { version: item.currentVersion })
                    : t(locale, 'admin.legal.latestBadge', { version: item.latestVersion })}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {loading ? (
        <p className="resultMeta">{t(locale, 'admin.common.loading')}</p>
      ) : (
        <>
          <div className="adminSplitGrid">
            <section className="widgetCard" aria-labelledby="legal-editor-heading">
              <h2 id="legal-editor-heading" className="sectionHeading">
                {t(locale, 'admin.legal.editorHeading')}
              </h2>

              <div className="adminFormStack">
                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.legal.titleLabel')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    value={draftTitle}
                    onChange={(e) => {
                      setDraftTitle(e.target.value);
                    }}
                  />
                </label>

                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.legal.bodyLabel')}</span>
                  <textarea
                    rows={10}
                    className="adminInput adminTextareaMono"
                    data-testid="admin-legal-markdown-input"
                    value={draftBody}
                    onChange={(e) => {
                      setDraftBody(e.target.value);
                    }}
                  />
                </label>

                <p className="fieldHint">
                  {t(locale, 'admin.legal.placeholdersHint', { tokens: PLACEHOLDER_TOKEN_LIST })}
                </p>

                <label className="adminFieldLabel">
                  <span>{t(locale, 'admin.legal.reasonLabel')}</span>
                  <input
                    type="text"
                    className="adminInput"
                    placeholder={t(locale, 'admin.legal.reasonPlaceholder')}
                    data-testid="admin-legal-reason-input"
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                    }}
                  />
                </label>

                <div className="panelActions">
                  <button
                    type="button"
                    className="secondaryButton"
                    data-testid="admin-legal-preview-btn"
                    disabled={busy}
                    onClick={() => {
                      void handlePreview();
                    }}
                  >
                    {t(locale, 'admin.legal.previewButton')}
                  </button>
                  <button
                    type="button"
                    className="primaryButton"
                    data-testid="admin-legal-save-draft-btn"
                    disabled={busy}
                    onClick={() => {
                      void handleSaveDraft();
                    }}
                  >
                    {t(locale, 'admin.legal.saveDraftButton')}
                  </button>
                </div>
              </div>
            </section>

            <section className="widgetCard" aria-labelledby="legal-preview-heading">
              <h2 id="legal-preview-heading" className="sectionHeading">
                {t(locale, 'admin.legal.previewHeading')}
              </h2>

              {preview && preview.unknownPlaceholders.length > 0 ? (
                <div className="errorBox" role="alert">
                  {t(locale, 'admin.legal.unknownPlaceholdersWarning', {
                    tokens: preview.unknownPlaceholders.join(', '),
                  })}
                </div>
              ) : null}

              {preview ? (
                <div
                  className="legalPreviewPane"
                  data-testid="admin-legal-preview-html"
                  dangerouslySetInnerHTML={{ __html: preview.renderedHtml }}
                />
              ) : null}

              <h3 className="subsectionHeading">{t(locale, 'admin.legal.diffHeading')}</h3>
              {preview && preview.diffFromCurrent.some((d) => d.kind !== 'unchanged') ? (
                <pre className="adminDiffList" data-testid="admin-legal-diff-pane">
                  {preview.diffFromCurrent.map((entry, idx) => (
                    <div
                      key={`${idx}-${entry.kind}`}
                      className={
                        entry.kind === 'added'
                          ? 'adminDiffLine adminDiffAdded'
                          : entry.kind === 'removed'
                            ? 'adminDiffLine adminDiffRemoved'
                            : 'adminDiffLine'
                      }
                    >
                      <span>
                        {entry.kind === 'added' ? '+' : entry.kind === 'removed' ? '-' : ' '}
                      </span>{' '}
                      <span>{entry.text}</span>
                    </div>
                  ))}
                </pre>
              ) : (
                <p className="resultMeta" data-testid="admin-legal-diff-empty">
                  {t(locale, 'admin.legal.noDiffHint')}
                </p>
              )}
            </section>
          </div>

          <section className="widgetCard adminTableCard" aria-labelledby="legal-versions-heading">
            <h2 id="legal-versions-heading" className="sectionHeading">
              {t(locale, 'admin.legal.versionsHeading')}
            </h2>

            {!isAdminUser ? (
              <p className="fieldHint">{t(locale, 'admin.legal.adminOnlyHint')}</p>
            ) : null}

            <div className="adminFormStack">
              <label className="adminFieldLabel">
                <span>{t(locale, 'admin.legal.effectiveFromLabel')}</span>
                <input
                  type="text"
                  className="adminInput"
                  placeholder={EFFECTIVE_FROM_EXAMPLE}
                  value={effectiveFromInput}
                  onChange={(e) => {
                    setEffectiveFromInput(e.target.value);
                  }}
                />
              </label>
            </div>

            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>{t(locale, 'admin.legal.titleLabel')}</th>
                    <th>{t(locale, 'admin.legal.versionsHeading')}</th>
                    <th>{t(locale, 'admin.legal.effectiveFromLabel')}</th>
                    <th>{t(locale, 'admin.legal.reviewedBadge')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail?.versions ?? []).map((ver) => (
                    <tr key={ver.id}>
                      <td>
                        <strong>{ver.title}</strong>
                      </td>
                      <td>
                        <code>
                          {t(locale, 'admin.bookingDetail.legalConsentVersion', {
                            version: ver.version,
                          })}
                        </code>
                        {' · '}
                        <span
                          className={
                            ver.status === 'published'
                              ? 'statusChip statusChipPaid'
                              : 'statusChip statusChipMuted'
                          }
                        >
                          {ver.status === 'published'
                            ? t(locale, 'admin.legal.versionStatusPublished')
                            : t(locale, 'admin.legal.versionStatusDraft')}
                        </span>
                        {ver.isCurrent ? (
                          <>
                            {' '}
                            <span className="statusChip statusChipPaid">
                              {t(locale, 'legal.page.currentBadge')}
                            </span>
                          </>
                        ) : null}
                      </td>
                      <td>{formatLegalDate(ver.effectiveFrom, locale)}</td>
                      <td>
                        <div className="panelActions">
                          <span
                            className={
                              ver.isLawyerReviewed
                                ? 'statusChip statusChipPaid'
                                : 'statusChip statusChipWarn'
                            }
                          >
                            {ver.isLawyerReviewed
                              ? t(locale, 'admin.legal.reviewedBadge')
                              : t(locale, 'admin.legal.unreviewedBadge')}
                          </span>
                          {ver.status === 'draft' && isAdminUser ? (
                            <button
                              type="button"
                              className="primaryButton"
                              disabled={busy}
                              onClick={() => {
                                void handlePublish(ver.version);
                              }}
                            >
                              {t(locale, 'admin.legal.publishButton', { version: ver.version })}
                            </button>
                          ) : null}
                          {ver.status === 'published' && isAdminUser ? (
                            <button
                              type="button"
                              className="secondaryButton"
                              disabled={busy}
                              onClick={() => {
                                void handleLawyerReview(ver.version, !ver.isLawyerReviewed);
                              }}
                            >
                              {ver.isLawyerReviewed
                                ? t(locale, 'admin.legal.markUnreviewedButton')
                                : t(locale, 'admin.legal.markReviewedButton')}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
