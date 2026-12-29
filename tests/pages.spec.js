import { test, expect } from '@playwright/test';
import { testForms, testPage } from './forms.js';
import { openSite } from './site.js';

testPage('/');
testPage('/clipdrop/');
testForms('/', ['bug']);
testForms('/clipdrop/', ['contact', 'bug']);

for (const path of ['/', '/clipdrop/']) {
  test(`${path} credits CaffnCode in the footer`, async ({ page }) => {
    await openSite(page, path);
    const credit = page.locator('footer .cc-credit');
    await expect(credit).toHaveAttribute('aria-label', 'Designed by caffncode.com');
    await expect(credit).toHaveAttribute('href', 'https://verification.caffncode.com/?site=projects.caffncode.com');
    await expect(credit).toHaveAttribute('referrerpolicy', 'origin'); // the page checks which site was clicked
  });
}

for (const [name, address] of [['Aurevia Gifts', 'https://aureviagifts.store'], ['DocDrip', 'https://docdrip.caffncode.com'], ['PicBrew', 'https://picbrew.caffncode.com']]) {
  test(`/ lists ${name} and links to it`, async ({ page }) => {
    await openSite(page, '/');
    const card = page.locator('a.project-card', { hasText: name });
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('href', address);
  });
}

for (const path of ['/', '/clipdrop/', '/accessride/']) {
  test(`${path} loads no scripts from other sites and shows a notice as plain text`, async ({ page }) => {
    // These pages can read the admin sign-in cookie, so only our own code may run on them.
    const scripts = [];
    page.on('request', (r) => { if (r.resourceType() === 'script') scripts.push(new URL(r.url()).hostname); });
    const message = '<img src=x onerror="window.hacked=1">Back & soon';
    await openSite(page, path, {
      api: (request, url) => (url.pathname === '/rest/v1/notices' ? { json: [{ message, color: 'yellow' }] } : null),
    });
    await expect(page.locator('#notice-popup')).toContainText(message);
    expect(await page.evaluate(() => window.hacked)).toBeUndefined();
    expect(scripts.filter((host) => host !== 'site.test')).toEqual([]);
  });
}
