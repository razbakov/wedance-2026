import { describe, expect, it } from 'vitest'
import { chunkReloadPath } from './chunkReload'

describe('chunkReloadPath', () => {
  it('reloads the page the navigation was opening', () => {
    expect(chunkReloadPath('/', '/business/network', '/business/events/1#whos-coming'))
      .toBe('/business/network')
  })

  it('reloads the page already open when no navigation is in flight', () => {
    expect(chunkReloadPath('/', null, '/business/network'))
      .toBe('/business/network')
  })

  it('keeps the query and hash, and honours a non-root base', () => {
    expect(chunkReloadPath('/app/', '/business/network?tab=1#people', '/'))
      .toBe('/app/business/network?tab=1#people')
  })
})
