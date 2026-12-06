import { renderBrandedEmail, EMAIL_LOGO_URL } from '../../services/email/layout';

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
