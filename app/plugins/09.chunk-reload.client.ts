/**
 * A stale tab asks for a chunk the latest deploy no longer serves. Nuxt's
 * built-in reload only runs when the router reports that exact error object;
 * when it doesn't, the business shell stays up without the page that was
 * opening. Reload the route they asked for so the new build paints the page.
 */
import { chunkReloadPath } from '~/lib/chunkReload'

export default defineNuxtPlugin({
  name: 'chunk-reload',
  setup(nuxtApp) {
    const router = useRouter()
    let pending: string | null = null
    router.beforeEach((to) => {
      pending = to.fullPath
    })
    nuxtApp.hook('app:chunkError', () => {
      const path = chunkReloadPath(useRuntimeConfig().app.baseURL, pending, router.currentRoute.value.fullPath)
      reloadNuxtApp({ path, persistState: false })
    })
  },
})
