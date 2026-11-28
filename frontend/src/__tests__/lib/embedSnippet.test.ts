import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildEmbedSnippet, buildWidgetSnippet, formUrl, publicOrigin } from '../../lib/embedSnippet';

describe('formUrl', () => {
  it('joins origin and slug', () => {
    expect(formUrl('magic-groove', 'https://app.example.com')).toBe(
      'https://app.example.com/form/magic-groove'
    );
  });
});

describe('public host (F-410)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is the host the app runs on when nothing is configured', () => {
    vi.stubEnv('VITE_PUBLIC_CHECKOUT_URL', '');
    expect(publicOrigin()).toBe(window.location.origin);
    expect(formUrl('magic-groove')).toBe(`${window.location.origin}/form/magic-groove`);
  });

  it('is VITE_PUBLIC_CHECKOUT_URL when set, without a trailing slash, in links and in the embed code', () => {
    vi.stubEnv('VITE_PUBLIC_CHECKOUT_URL', 'https://pay.example.com/');
    expect(publicOrigin()).toBe('https://pay.example.com');
    expect(formUrl('magic-groove')).toBe('https://pay.example.com/form/magic-groove');
    expect(buildWidgetSnippet({ slug: 'magic-groove' })).toContain('src="https://pay.example.com/embed.js"');
    expect(buildEmbedSnippet({ slug: 'magic-groove' })).toContain('https://pay.example.com/form/magic-groove');
  });
});

describe('buildEmbedSnippet', () => {
  const origin = 'https://app.example.com';

  it('includes the form URL and slug-derived container ID', () => {
    const out = buildEmbedSnippet({ slug: 'magic-groove' }, origin);
    expect(out).toContain('https://app.example.com/form/magic-groove');
    expect(out).toContain('id="checkout-form-magic-groove"');
    expect(out).toContain("getElementById('checkout-form-magic-groove')");
  });

  it('wires the auto-resize message listener to the origin', () => {
    const out = buildEmbedSnippet({ slug: 's' }, 'https://app.example.com');
    expect(out).toContain("e.origin === 'https://app.example.com'");
    expect(out).toContain("e.data.type === 'checkout-resize'");
  });

  it('uses 100% width and auto-grow height (no tenant customization)', () => {
    const out = buildEmbedSnippet({ slug: 's' }, origin);
    expect(out).toContain("iframe.style.width = '100%'");
    expect(out).toContain("iframe.style.minHeight = '800px'");
    expect(out).toContain("iframe.style.height = e.data.height + 'px'");
  });

  it('HTML-escapes slugs to prevent script breakout in the container div', () => {
    const out = buildEmbedSnippet({ slug: 'a"><script>x</script>' }, origin);
    expect(out).not.toMatch(/<div id="checkout-form-a"><script>/);
    expect(out).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('JS-escapes `<` so a slug containing </script> cannot terminate the script block', () => {
    const out = buildEmbedSnippet({ slug: 'foo</script><script>alert(1)//' }, origin);
    // The literal characters `</script>` must NOT appear inside the JS string
    // assignment to iframe.src — they would close the surrounding script tag.
    const iframeSrcLine = out.split('\n').find((l) => l.includes('iframe.src =')) || '';
    expect(iframeSrcLine).not.toContain('</script>');
    expect(iframeSrcLine).toContain('\\u003c');
  });

  it('JS-escapes single quotes in slugs', () => {
    const out = buildEmbedSnippet({ slug: "it's" }, origin);
    expect(out).toContain("/form/it\\'s");
  });

  it('uses the form name as iframe title when provided', () => {
    const out = buildEmbedSnippet({ slug: 's', name: 'My Form' }, origin);
    expect(out).toContain("iframe.title = 'My Form'");
  });

  it('falls back to slug for title when name is missing', () => {
    const out = buildEmbedSnippet({ slug: 'magic-groove' }, origin);
    expect(out).toContain("iframe.title = 'magic-groove'");
  });
});

describe('buildEmbedSnippet host ad data (M8b)', () => {
  const origin = 'https://app.example.com';

  // Runs the snippet in jsdom the way a host page would, and returns the iframe it made.
  const runOnHost = (hostUrl: string, cookies: string[]) => {
    document.body.innerHTML = '';
    window.history.replaceState({}, '', hostUrl);
    for (const c of cookies) document.cookie = c;
    const out = buildEmbedSnippet({ slug: 'magic-groove' }, origin);
    document.body.insertAdjacentHTML('beforeend', out.split('<script>')[0]);
    new Function(out.split('<script>')[1].split('</script>')[0])();
    const iframe = document.querySelector('#checkout-form-magic-groove iframe') as HTMLIFrameElement;
    return new URL(iframe.getAttribute('src') as string);
  };

  afterEach(() => {
    for (const n of ['_fbp', '_fbc']) document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    window.history.replaceState({}, '', '/');
  });

  it('passes the host fbclid, utm_*, page URL and _fbp / _fbc cookies into the iframe src', () => {
    const src = runOnHost('/lp?fbclid=CLICK1&utm_source=meta&utm_medium=paid&utm_campaign=111111&utm_term=222222&utm_content=333333&other=x', [
      '_fbp=fb.1.1.2',
      '_fbc=fb.1.1.AB%3DCD',
    ]);
    expect(src.origin + src.pathname).toBe('https://app.example.com/form/magic-groove');
    expect(Object.fromEntries(src.searchParams)).toEqual({
      fbclid: 'CLICK1', utm_source: 'meta', utm_medium: 'paid', utm_campaign: '111111', utm_term: '222222', utm_content: '333333',
      src_url: window.location.href,
      _fbp: 'fb.1.1.2', _fbc: 'fb.1.1.AB=CD',
    });
  });

  it('sends only the page URL when the host page has no ad data', () => {
    const src = runOnHost('/lp', []);
    expect(Object.fromEntries(src.searchParams)).toEqual({ src_url: window.location.href });
  });

  it('keeps the slug escaping: the form path stays JS-escaped', () => {
    const out = buildEmbedSnippet({ slug: "it's" }, origin);
    expect(out).toContain("/form/it\\'s");
  });
});

describe('buildWidgetSnippet', () => {
  const origin = 'https://app.example.com';

  it('renders the Mode A container + embed.js script tag', () => {
    const out = buildWidgetSnippet({ slug: 'magic-groove' }, origin);
    expect(out).toContain('data-codadmin-checkout data-slug="magic-groove"');
    expect(out).toContain('<script src="https://app.example.com/embed.js" defer></script>');
  });

  it('omits package-lock attributes when no package id is given', () => {
    const out = buildWidgetSnippet({ slug: 's' }, origin);
    expect(out).not.toContain('data-package');
    expect(out).not.toContain('data-lock');
  });

  it('adds data-package + data-lock when a package id is given', () => {
    const out = buildWidgetSnippet({ slug: 's' }, origin, 12);
    expect(out).toContain('data-package="12" data-lock="1"');
  });

  it('ignores a non-positive package id', () => {
    const out = buildWidgetSnippet({ slug: 's' }, origin, 0);
    expect(out).not.toContain('data-package');
  });

  it('HTML-escapes the slug in the container attribute', () => {
    const out = buildWidgetSnippet({ slug: 'a"><script>x</script>' }, origin);
    expect(out).not.toContain('data-slug="a"><script>');
    expect(out).toContain('&quot;&gt;&lt;script&gt;');
  });
});
