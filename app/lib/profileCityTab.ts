import { exactCity, type CityOption } from '#shared/utils/citySearch'

/** Phone tab for the cities section. A profile city that is one real page opens that page. */
export function profileCityTab(
  city: string | null | undefined,
  options: readonly CityOption[],
  ready: boolean,
): { to: string, label: string } {
  const directory = { to: '/cities', label: 'Cities' }
  if (!ready || !city?.trim()) return directory
  const match = exactCity(options, city)
  if (!match?.slug) return directory
  return { to: `/cities/${match.slug}`, label: match.name }
}
