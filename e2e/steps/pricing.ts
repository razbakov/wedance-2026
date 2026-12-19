import { expect } from '@playwright/test'
import { Then, When } from './fixtures'

function plan(page: import('@playwright/test').Page, name: string) {
  return page.getByRole('article', { name, exact: true })
}

When('I open Pricing from the footer', async ({ page }) => {
  await page.locator('footer').getByRole('link', { name: 'Pricing', exact: true }).click()
  await page.waitForLoadState('networkidle')
})

Then('the pricing headline is {string}', async ({ page }, headline: string) => {
  await expect(page.getByRole('heading', { level: 1, name: headline, exact: true })).toBeVisible()
})

Then('the {string} plan shows {string}', async ({ page }, name: string, text: string) => {
  await expect(plan(page, name)).toContainText(text)
})

Then('the {string} waitlist emails hello@wedance.vip', async ({ page }, name: string) => {
  const link = plan(page, name).getByRole('link', { name: 'Join the waitlist' })
  await expect(link).toHaveAttribute('href', /^mailto:hello@wedance\.vip\?/)
  const href = await link.getAttribute('href')
  expect(href?.toLowerCase()).not.toMatch(/stripe|checkout/)
})

When('I choose yearly billing', async ({ page }) => {
  await page.getByRole('button', { name: 'Yearly', exact: true }).click()
})

When('I choose the {string} pricing role', async ({ page }, label: string) => {
  await page.getByRole('tab', { name: label, exact: true }).click()
})

When('I set the ticket price to {string}', async ({ page }, value: string) => {
  await page.getByLabel('Ticket price in euros').fill(value)
})

Then('the standard ticket fee is {string}', async ({ page }, amount: string) => {
  const calc = page.getByRole('group', { name: 'Ticket fee calculator' })
  await expect(calc.getByText('Fee on Free, Creator and Event Pass', { exact: true }).locator('xpath=..')).toContainText(amount)
})

Then('the Pro ticket fee is {string}', async ({ page }, amount: string) => {
  const calc = page.getByRole('group', { name: 'Ticket fee calculator' })
  await expect(calc.getByText('Fee on Organizer Pro and Venue & Studio', { exact: true }).locator('xpath=..')).toContainText(amount)
})

When('I open the pricing question {string}', async ({ page }, question: string) => {
  await page.getByText(question, { exact: true }).click()
})

Then('I see the pricing answer {string}', async ({ page }, text: string) => {
  await expect(page.getByText(text, { exact: false }).first()).toBeVisible()
})
