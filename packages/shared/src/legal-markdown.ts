export const LEGAL_DOC_TYPES = [
  'terms',
  'privacy',
  'cancellation_refund',
  'payment',
  'complaints',
  'operating_rules',
] as const;

export type LegalDocType = (typeof LEGAL_DOC_TYPES)[number];

export type LegalConsentDocType = LegalDocType | 'tour_cancellation_policy';

export const ALLOWED_LEGAL_PLACEHOLDERS = [
  'company.legal_name',
  'company.tax_code',
  'company.address',
  'company.email',
  'company.phone',
  'company.website',
  'company.travel_licence_no',
  'company.ecommerce_registration_no',
] as const;

export type AllowedLegalPlaceholder = (typeof ALLOWED_LEGAL_PLACEHOLDERS)[number];

export interface LegalCompanyPlaceholderProfile {
  readonly legalName: string;
  readonly taxCode: string;
  readonly address: string;
  readonly email: string;
  readonly phone: string;
  readonly website: string;
  readonly travelLicenceNo: string | null;
  readonly ecommerceRegistrationNo: string | null;
}

const PLACEHOLDER_REGEX = /\{\{\s*([^}\r\n]+?)\s*\}\}/g;
const ALLOWED_PLACEHOLDER_SET: ReadonlySet<string> = new Set(ALLOWED_LEGAL_PLACEHOLDERS);

export function isValidLegalDocType(value: string): value is LegalDocType {
  return (LEGAL_DOC_TYPES as readonly string[]).includes(value);
}

/**
 * Extracts all `{{...}}` placeholder tokens in order of appearance.
 */
export function extractLegalPlaceholders(markdown: string): string[] {
  const found: string[] = [];
  for (const match of markdown.matchAll(PLACEHOLDER_REGEX)) {
    const token = match[1]?.trim();
    if (token) {
      found.push(token);
    }
  }
  return found;
}

/**
 * Returns deduplicated unknown placeholder names so publish can fail with HTTP 422.
 */
export function findUnknownLegalPlaceholders(markdown: string): string[] {
  const unknown = new Set<string>();
  for (const token of extractLegalPlaceholders(markdown)) {
    if (!ALLOWED_PLACEHOLDER_SET.has(token)) {
      unknown.add(token);
    }
  }
  return [...unknown];
}

/**
 * Resolves allowed `{{company.*}}` placeholders from the R-1 company profile.
 */
export function resolveLegalPlaceholders(
  markdown: string,
  company: LegalCompanyPlaceholderProfile,
  unsetFallback = '—',
): string {
  const lookup: Record<AllowedLegalPlaceholder, string> = {
    'company.legal_name': company.legalName,
    'company.tax_code': company.taxCode,
    'company.address': company.address,
    'company.email': company.email,
    'company.phone': company.phone,
    'company.website': company.website,
    'company.travel_licence_no': company.travelLicenceNo?.trim() || unsetFallback,
    'company.ecommerce_registration_no': company.ecommerceRegistrationNo?.trim() || unsetFallback,
  };

  return markdown.replace(PLACEHOLDER_REGEX, (fullMatch, rawToken: string) => {
    const token = rawToken.trim();
    if (Object.prototype.hasOwnProperty.call(lookup, token)) {
      return lookup[token as AllowedLegalPlaceholder];
    }
    return fullMatch;
  });
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeAllowedLinkHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (trimmed.length === 0) {
    return null;
  }
  // Reject whitespace, quotes, angle brackets, backslashes, backticks, and control chars
  if (/[\s\x00-\x1f\x7f"'<>\\`]/.test(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('https://')) {
    const rest = trimmed.slice('https://'.length);
    const slashIdx = rest.search(/[/?#]/);
    const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    // Reject credentials in authority and require valid hostname[:port]
    if (
      authority.length === 0 ||
      authority.includes('@') ||
      !/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(authority) ||
      authority.startsWith('.') ||
      authority.endsWith('.') ||
      authority.includes('..')
    ) {
      return null;
    }
    return trimmed;
  }
  if (lower.startsWith('mailto:')) {
    const addr = trimmed.slice('mailto:'.length);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
      return null;
    }
    return trimmed;
  }
  return null;
}

function renderInlineNoLinks(text: string): string {
  // Handle inline code `...`, bold **...**, italic *...* cleanly with full HTML escaping
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        out += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    if (ch === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        out += `<strong>${renderInlineNoLinks(text.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }
    if (ch === '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1) {
        out += `<em>${renderInlineNoLinks(text.slice(i + 1, end))}</em>`;
        i = end + 1;
        continue;
      }
    }
    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

function renderInlineMarkdown(text: string): string {
  // Scan `[label](href)` first while rejecting nested links or unsafe protocols
  let out = '';
  let idx = 0;
  while (idx < text.length) {
    const openBracket = text.indexOf('[', idx);
    if (openBracket < 0) {
      out += renderInlineNoLinks(text.slice(idx));
      break;
    }
    const closeBracket = text.indexOf(']', openBracket + 1);
    if (closeBracket < 0 || text[closeBracket + 1] !== '(') {
      out += renderInlineNoLinks(text.slice(idx, openBracket + 1));
      idx = openBracket + 1;
      continue;
    }
    const closeParen = text.indexOf(')', closeBracket + 2);
    if (closeParen < 0) {
      out += renderInlineNoLinks(text.slice(idx, openBracket + 1));
      idx = openBracket + 1;
      continue;
    }

    const label = text.slice(openBracket + 1, closeBracket);
    const rawHref = text.slice(closeBracket + 2, closeParen);

    // If label itself contains `[` (nested link obfuscation attempt), advance safely past `[`
    if (label.includes('[')) {
      out += renderInlineNoLinks(text.slice(idx, openBracket + 1));
      idx = openBracket + 1;
      continue;
    }

    out += renderInlineNoLinks(text.slice(idx, openBracket));
    const safeHref = sanitizeAllowedLinkHref(rawHref);
    if (safeHref) {
      out += `<a href="${escapeHtml(safeHref)}" rel="noopener nofollow">${renderInlineNoLinks(label)}</a>`;
    } else {
      out += renderInlineNoLinks(text.slice(openBracket, closeParen + 1));
    }
    idx = closeParen + 1;
  }
  return out;
}

/**
 * In-repo, zero-dependency, XSS-safe Markdown-to-HTML renderer.
 * Supports headings (#..####), blockquotes (>), unordered (-/*) & ordered (1.) lists,
 * paragraphs, bold (**), italic (*), inline code (`), and https/mailto links with rel="noopener nofollow".
 * Escapes ALL HTML with zero raw HTML passthrough.
 */
export function renderSafeMarkdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const htmlBlocks: string[] = [];

  let paragraphLines: string[] = [];
  let quoteLines: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      const joined = paragraphLines.map((l) => renderInlineMarkdown(l)).join('<br />');
      htmlBlocks.push(`<p>${joined}</p>`);
      paragraphLines = [];
    }
  };

  const flushQuote = () => {
    if (quoteLines.length > 0) {
      const joined = quoteLines.map((l) => renderInlineMarkdown(l)).join('<br />');
      htmlBlocks.push(`<blockquote><p>${joined}</p></blockquote>`);
      quoteLines = [];
    }
  };

  const flushList = () => {
    if (listType && listItems.length > 0) {
      const itemsHtml = listItems.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('');
      htmlBlocks.push(`<${listType}>${itemsHtml}</${listType}>`);
      listType = null;
      listItems = [];
    }
  };

  const flushAll = () => {
    flushParagraph();
    flushQuote();
    flushList();
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      flushAll();
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushAll();
      const level = headingMatch[1]!.length;
      htmlBlocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2]!)}</h${level}>`);
      continue;
    }

    const quoteMatch = /^>\s*(.+)$/.exec(trimmed);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      quoteLines.push(quoteMatch[1]!);
      continue;
    }

    const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      flushQuote();
      if (listType !== 'ul') {
        flushList();
        listType = 'ul';
      }
      listItems.push(ulMatch[1]!);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      flushQuote();
      if (listType !== 'ol') {
        flushList();
        listType = 'ol';
      }
      listItems.push(olMatch[1]!);
      continue;
    }

    flushQuote();
    flushList();
    paragraphLines.push(trimmed);
  }

  flushAll();
  return htmlBlocks.join('\n');
}
