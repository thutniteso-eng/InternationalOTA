import { describe, expect, it } from 'vitest';
import {
  computeLineDiff,
  extractLegalPlaceholders,
  findUnknownLegalPlaceholders,
  renderSafeMarkdownToHtml,
  resolveLegalPlaceholders,
} from './index.js';

describe('legal markdown renderer, XSS corpus, placeholders & line diff', () => {
  it('renders supported markdown structures with safe https/mailto links and rel attributes', () => {
    const md = [
      '# Tiêu đề chính',
      '',
      '> Bản nháp — chờ luật sư xem xét',
      '',
      'Đoạn văn có **in đậm**, *in nghiêng*, `mã`.',
      '',
      '- Mục [Liên kết HTTPS](https://example.com/terms?a=1&b=2)',
      '- Email [Hỗ trợ](mailto:support@example.com)',
      '',
      '1. Bước một',
      '2. Bước hai',
    ].join('\n');

    const html = renderSafeMarkdownToHtml(md);
    expect(html).toContain('<h1>Tiêu đề chính</h1>');
    expect(html).toContain('<blockquote><p>Bản nháp — chờ luật sư xem xét</p></blockquote>');
    expect(html).toContain('<strong>in đậm</strong>');
    expect(html).toContain('<em>in nghiêng</em>');
    expect(html).toContain('<code>mã</code>');
    expect(html).toContain(
      '<a href="https://example.com/terms?a=1&amp;b=2" rel="noopener nofollow">Liên kết HTTPS</a>',
    );
    expect(html).toContain(
      '<a href="mailto:support@example.com" rel="noopener nofollow">Hỗ trợ</a>',
    );
    expect(html).toContain('<ol><li>Bước một</li><li>Bước hai</li></ol>');
  });

  it('AC2 & Mutation (a): escapes entire XSS corpus with zero executable HTML or dangerous URIs', () => {
    const xssCorpus = [
      '<script>alert(1)</script>',
      '<img src="x" onerror="alert(1)" />',
      '<svg onload=alert(1)>',
      '<iframe src="https://evil.test"></iframe>',
      '**<img src=x onerror=alert(1)>**',
      '*<script>alert(2)</script>*',
      '`<script>alert(3)</script>`',
      '[click](javascript:alert(1))',
      '[click](JAVASCRIPT:alert(1))',
      '[click](java\tscript:alert(1))',
      '[click](&#106;avascript:alert(1))',
      '[click](data:text/html,<script>alert(1)</script>)',
      '[click](vbscript:msgbox(1))',
      '[click](http://insecure.example.com)',
      '[click](https://example.com/" onclick="alert(1))',
      '[<script>alert(4)</script>](https://example.com/safe)',
      '[[nested](javascript:alert(1))](https://example.com/ok)',
    ];

    const outputs = xssCorpus.map((payload) => renderSafeMarkdownToHtml(payload));
    for (const html of outputs) {
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/<img/i);
      expect(html).not.toMatch(/<svg/i);
      expect(html).not.toMatch(/<iframe/i);
      expect(html).not.toMatch(/<[^>]+\son(?:error|load|click)\s*=/i);
      expect(html).not.toMatch(/href\s*=\s*"?(?:javascript|data|vbscript|http:)/i);
      const tags = html.match(/<\/?[a-z][^>]*>/gi) ?? [];
      for (const tag of tags) {
        expect(tag).toMatch(
          /^(?:<\/?(?:p|strong|em|code|h[1-4]|ul|ol|li|blockquote)>|<br \/>|<\/a>|<a href="https:\/\/[^"]+" rel="noopener nofollow">)$/i,
        );
      }
    }

    expect(outputs).toMatchInlineSnapshot(`
      [
        "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>",
        "<p>&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot; /&gt;</p>",
        "<p>&lt;svg onload=alert(1)&gt;</p>",
        "<p>&lt;iframe src=&quot;https://evil.test&quot;&gt;&lt;/iframe&gt;</p>",
        "<p><strong>&lt;img src=x onerror=alert(1)&gt;</strong></p>",
        "<p><em>&lt;script&gt;alert(2)&lt;/script&gt;</em></p>",
        "<p><code>&lt;script&gt;alert(3)&lt;/script&gt;</code></p>",
        "<p>[click](javascript:alert(1))</p>",
        "<p>[click](JAVASCRIPT:alert(1))</p>",
        "<p>[click](java\tscript:alert(1))</p>",
        "<p>[click](&amp;#106;avascript:alert(1))</p>",
        "<p>[click](data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;)</p>",
        "<p>[click](vbscript:msgbox(1))</p>",
        "<p>[click](http://insecure.example.com)</p>",
        "<p>[click](https://example.com/&quot; onclick=&quot;alert(1))</p>",
        "<p><a href="https://example.com/safe" rel="noopener nofollow">&lt;script&gt;alert(4)&lt;/script&gt;</a></p>",
        "<p>[[nested](javascript:alert(1))](https://example.com/ok)</p>",
      ]
    `);
  });

  it('AC3: extracts/validates placeholders and resolves from company profile with HTML escaping on render', () => {
    const template =
      'Đơn vị: {{company.legal_name}}, MST {{company.tax_code}}, GP {{company.travel_licence_no}}, Unknown {{company.fake_field}}';
    expect(extractLegalPlaceholders(template)).toEqual([
      'company.legal_name',
      'company.tax_code',
      'company.travel_licence_no',
      'company.fake_field',
    ]);
    expect(findUnknownLegalPlaceholders(template)).toEqual(['company.fake_field']);

    const cleanTemplate =
      'Chủ quản: {{company.legal_name}} ({{company.tax_code}}) - {{company.email}} - GP {{company.travel_licence_no}} / TMĐT {{company.ecommerce_registration_no}}';
    expect(findUnknownLegalPlaceholders(cleanTemplate)).toEqual([]);

    const resolved = resolveLegalPlaceholders(
      cleanTemplate,
      {
        legalName: 'Công ty <Script> Test',
        taxCode: '0312345678',
        address: 'Phú Quốc',
        email: 'legal@example.com',
        phone: '+84 297 123 4567',
        website: 'https://example.com',
        travelLicenceNo: null,
        ecommerceRegistrationNo: 'TMDT-999',
      },
      '[chưa cập nhật]',
    );
    expect(resolved).toContain('[chưa cập nhật]');
    expect(resolved).toContain('TMDT-999');
    const html = renderSafeMarkdownToHtml(resolved);
    expect(html).toContain('&lt;Script&gt;');
    expect(html).not.toContain('<Script>');
  });

  it('computes deterministic line diff for admin legal diff view', () => {
    const diff = computeLineDiff('line1\nline2\nline3', 'line1\nline2-updated\nline3\nline4');
    expect(diff).toEqual([
      { kind: 'unchanged', text: 'line1' },
      { kind: 'removed', text: 'line2' },
      { kind: 'added', text: 'line2-updated' },
      { kind: 'unchanged', text: 'line3' },
      { kind: 'added', text: 'line4' },
    ]);
  });
});
