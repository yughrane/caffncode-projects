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
