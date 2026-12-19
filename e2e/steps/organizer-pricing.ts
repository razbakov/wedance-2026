import { expect } from '@playwright/test'
import { Then, When } from './fixtures'

When('I follow {string} in the footer', async ({ page }, label: string) => {
  await page.getByRole('contentinfo').getByRole('link', { name: label, exact: true }).click()
})

Then('I do not see {string}', async ({ page }, text: string) => {
  await expect(page.getByText(text, { exact: false })).toHaveCount(0)
})

Then('the page links to {string}', async ({ page }, href: string) => {
  await expect(page.locator(`a[href="${href}"]`).first()).toBeVisible()
})
