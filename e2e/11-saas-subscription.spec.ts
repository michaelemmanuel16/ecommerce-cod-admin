import { test, expect } from '@playwright/test';

/**
 * Test Suite: SaaS subscription funnel (MAN-61)
 *
 * Covers the public, no-auth surface of the pricing-first funnel using API route
 * interception (no live backend / Paystack keys required):
 *   - /pricing shows the approved plans (NGN); each paid plan starts the 7-day trial
 *   - on a phone the same table fits the screen: no sideways scroll, and no text under 14px
 *   - registering posts planName, goes to onboarding and never starts a Paystack checkout
 *
 * The signed-in Billing states are covered by SettingsBilling.test.tsx.
 */

// SaaS signup is off by default (F-123). Run these with VITE_SAAS_SIGNUP_ENABLED=true on the frontend and E2E_SAAS_SIGNUP=true.
test.skip(process.env.E2E_SAAS_SIGNUP !== 'true', 'SaaS signup pages are off by default');

const PAID = [
  { name: 'starter', label: 'Starter', price: '₦15,000' },
  { name: 'growth', label: 'Growth', price: '₦30,000' },
  { name: 'scale', label: 'Scale', price: '₦65,000' },
];

test.describe('Pricing page (public)', () => {
  test('shows the approved plans, each with a trial button', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/pricing');
    const table = page.getByRole('table');
    for (const p of PAID) {
      await expect(table.getByText(p.price, { exact: false }).first()).toBeVisible();
      await expect(table.getByRole('link', { name: `Start free trial of ${p.label}` })).toHaveAttribute('href', `/register?plan=${p.name}`);
    }
    await expect(table.getByRole('link', { name: 'Contact sales' })).toBeVisible();
    await expect(page.getByText('We never block an order', { exact: false })).toBeVisible();
  });

  for (const width of [375, 360]) {
    test(`fits a ${width}px phone with no sideways scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/pricing');
      const box = page.getByRole('region', { name: 'Compare plans' });
      await expect(box).toBeVisible();
      for (const el of [page.locator('html'), box]) {
        expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
      }
      // Every plan name, price, value and button is inside the screen, and no visible text is under 14px
      const bad = await page.locator('.pricing').evaluate((root) => {
        const found: string[] = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const parent = walker.currentNode.parentElement!;
          if (!walker.currentNode.textContent!.trim() || parent.closest('.sr-only') || !parent.getClientRects().length) continue;
          const range = document.createRange();
          range.selectNodeContents(walker.currentNode);
          const { left, right } = range.getBoundingClientRect();
          if (left < 0 || right > document.documentElement.clientWidth || parseFloat(getComputedStyle(parent).fontSize) < 14) {
            found.push(walker.currentNode.textContent!);
          }
        }
        return found;
      });
      expect(bad).toEqual([]);
      // The plan names stay in view above the values
      await page.getByRole('rowheader', { name: 'Stock', exact: true }).evaluate((e) => e.scrollIntoView({ block: 'start' }));
      const names = box.locator('.prnames td');
      await expect(names).toHaveText(['Starter', 'Growth', 'Scale', 'Enterprise']);
      const onTop = await names.evaluateAll((cells) => cells.map((cell) => {
        const { left, top, width, height } = cell.getBoundingClientRect();
        return document.elementFromPoint(left + width / 2, top + height / 2) === cell;
      }));
      expect(onTop).toEqual([true, true, true, true]);
    });
  }
});

test.describe('Trial signup', () => {
  test('registering with ?plan=growth posts planName, opens onboarding and starts no checkout', async ({ page }) => {
    let planName: string | undefined;
    let startCalled = false;
    await page.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.route('**/api/billing/start-subscription', async (route) => {
      startCalled = true;
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/auth/register-tenant', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      planName = body.planName;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 1, email: body.adminEmail, firstName: 'Test', lastName: 'User', role: 'super_admin', tenantId: 'T1', preferences: { onboardingCompleted: false } },
          tokens: { accessToken: 'a', refreshToken: 'r' },
          tenant: { id: 'T1', name: body.companyName, slug: 'test-co' },
        }),
      });
    });

    await page.goto('/register?plan=growth');
    await page.getByLabel('Company name').fill('Test Co');
    await page.getByLabel('Your full name').fill('Test User');
    await page.getByLabel('Email').fill('owner@test.co');
    await page.getByLabel('Password', { exact: true }).fill('Password123!');
    await page.getByRole('button', { name: 'Start free trial' }).click();

    await page.waitForURL('**/onboarding');
    expect(planName).toBe('growth');
    expect(startCalled).toBe(false);
  });
});
