import { expect } from '@playwright/test'
import { Then, When } from './fixtures'

When('I add a missing event {string} at {string}', async ({ page }, organizer: string, venue: string) => {
  await page.getByTestId('list-missing-event').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Organiser').fill(organizer)
  await dialog.getByLabel('Venue').fill(venue)
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  await dialog.getByLabel('Date').fill(day)
  await dialog.getByLabel('Doors').fill('20:00')
  await dialog.getByLabel('Ticket link').fill('https://www.eventbrite.com/e/cumbinacion-live')
  await dialog.getByTestId('list-event-submit').click()
  await expect(dialog.getByTestId('list-event-done')).toBeVisible()
})

Then('the night is listed and shows {string}', async ({ page }, text: string) => {
  await page.getByTestId('list-event-link').click()
  await page.getByRole('button', { name: /Book my spot/ }).click()
  await expect(page.getByText(text)).toBeVisible()
})
