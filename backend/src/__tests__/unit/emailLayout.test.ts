import { renderBrandedEmail, renderStoreEmail, EMAIL_LOGO_URL } from '../../services/email/layout';

const base = { title: 'Hello', paragraphs: ['One'], reason: 'you are on CodAdmin' };

describe('renderBrandedEmail', () => {
  it('uses the PNG logo with alt text, never inline svg, and tables with inline styles', () => {
    const { html } = renderBrandedEmail(base);
    expect(html).toContain(`<img src="${EMAIL_LOGO_URL}" width="32" height="32" alt="CodAdmin"`);
    expect(EMAIL_LOGO_URL).toBe('https://app.codadminpro.com/email/logo-mark.png');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<style');
    expect(html).toContain('role="presentation"');
  });

  it('escapes every dynamic value', () => {
    const evil = '<script>alert(1)</script>';
    const { html, text } = renderBrandedEmail({
      title: evil, greeting: evil, paragraphs: [evil], details: [{ label: evil, value: evil }],
      button: { label: evil, url: 'https://x.test/?a="><img src=x>' }, note: evil, tag: evil, reason: evil,
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(text).toContain(evil); // plain text is not HTML
  });

  it('makes **words** bold only inside paragraphs', () => {
    const { html, text } = renderBrandedEmail({ ...base, paragraphs: ['Join **Kofi Store** now'] });
    expect(html).toContain('Join <b>Kofi Store</b> now');
    expect(text).toContain('Join Kofi Store now');
  });

  it('leaves out the tag, details, button, note, link line and settings link when not given', () => {
    const { html, text } = renderBrandedEmail(base);
    expect(html).not.toContain('Action needed');
    expect(html).not.toContain('Button not working');
    expect(html).not.toContain('Email settings');
    expect(html).not.toContain('background:#5266eb;border-radius:10px');
    expect(text).not.toContain('Email settings');
    expect(html).toContain('Thanks,<br><b>The CodAdmin Team</b>');
  });

  it('adds every optional part when given', () => {
    const { html, text } = renderBrandedEmail({
      ...base, greeting: 'Hi Ama,', tag: 'Action needed', details: [{ label: 'Store', value: 'Kofi' }],
      button: { label: 'Go', url: 'https://app.codadminpro.com/x' }, note: 'Small note', showSettingsLink: true,
    });
    expect(html).toContain('Action needed');
    expect(html).toContain('Hi Ama,');
    expect(html).toContain('Store</span>');
    expect(html).toContain('background:#5266eb');
    expect(html).toContain('Button not working? Copy this link');
    expect(html).toContain('Email settings');
    expect(text).toContain('Go: https://app.codadminpro.com/x');
    expect(text).toContain('Store: Kofi');
    expect(text).toContain('Small note');
    expect(text).toMatch(/Email settings: .*\/inbox\?view=settings/);
  });

  it('can hide the link line under the button', () => {
    const { html } = renderBrandedEmail({ ...base, button: { label: 'Go', url: 'https://x.test' }, linkFallback: false });
    expect(html).not.toContain('Button not working');
  });

  it('has the footer: reason, Help, Terms, Privacy, company line with the current year', () => {
    const { html, text } = renderBrandedEmail(base);
    expect(html).toContain('You got this email because you are on CodAdmin.');
    for (const url of ['https://codadminpro.com/contact', 'https://codadminpro.com/terms', 'https://codadminpro.com/privacy']) {
      expect(html).toContain(`href="${url}"`);
      expect(text).toContain(url);
    }
    expect(html).toContain(`CodAdmin is a product of Manny Dynamics Limited. &copy; ${new Date().getFullYear()}`);
  });

  it('returns a plain-text part with the title, paragraphs and sign-off', () => {
    const { text } = renderBrandedEmail({ ...base, greeting: 'Hi Ama,' });
    expect(text.split('\n').slice(0, 5)).toEqual(['Hello', '', 'Hi Ama,', '', 'One']);
    expect(text).toContain('Thanks,\nThe CodAdmin Team');
  });
});

describe('renderStoreEmail', () => {
  const store = { storeName: 'Magic Groove', contentHtml: '<p>Hi Ama,</p><p>Your <a href="https://x.test/o">order</a> is in.</p>', relation: 'ordered' as const };

  it('shows the store name as text, escaped, and the Sent with CodAdmin line', () => {
    const { html } = renderStoreEmail({ ...store, storeName: '<b>Evil</b> & Co' });
    expect(html).toContain('&lt;b&gt;Evil&lt;/b&gt; &amp; Co');
    expect(html).not.toContain('<b>Evil</b>');
    expect(html).toContain('You got this email because you ordered from &lt;b&gt;Evil&lt;/b&gt; &amp; Co.');
    expect(html).toContain('Sent with <a href="https://codadminpro.com"');
    expect(html).not.toContain('target=');
  });

  it('shows an img for an absolute http(s) logo and text for anything else', () => {
    const withLogo = renderStoreEmail({ ...store, logoUrl: 'https://cdn.test/l.png?a="x' }).html;
    expect(withLogo).toContain('<img src="https://cdn.test/l.png?a=&quot;x" alt="Magic Groove"');
    expect(withLogo).toContain('max-height:40px');
    const rel = renderStoreEmail({ ...store, logoUrl: '/uploads/l.png' }).html;
    expect(rel).not.toContain('<img');
    expect(rel).toContain('letter-spacing:-.2px;">Magic Groove</td>');
  });

  it('shows Unsubscribe only when a URL is given, and "bought from" for bought', () => {
    expect(renderStoreEmail(store).html).not.toContain('Unsubscribe');
    const c = renderStoreEmail({ ...store, relation: 'bought', unsubscribeUrl: 'https://x.test/u?a=1&b=2' });
    expect(c.html).toContain('<a href="https://x.test/u?a=1&amp;b=2" style="color:#535461;">Unsubscribe</a>');
    expect(c.html).toContain('because you bought from Magic Groove.');
    expect(c.text).toContain('Unsubscribe: https://x.test/u?a=1&b=2');
  });

  it('gives a plain-text alternative', () => {
    const { text } = renderStoreEmail(store);
    expect(text).toContain('Magic Groove');
    expect(text).toContain('Hi Ama,');
    expect(text).toContain('order (https://x.test/o) is in.');
    expect(text).toContain('Sent with CodAdmin: https://codadminpro.com');
    expect(text).not.toContain('<');
  });
});
