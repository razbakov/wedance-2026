import { onSignOutElsewhere } from '~/lib/authChannel'

export default defineNuxtPlugin({
  name: 'auth',
  dependsOn: ['trpc'],
  async setup() {
    const { $authToken } = useNuxtApp()
    const { init, isSignedIn, clearSession } = useAuth()

    // Another tab signed out: drop this tab's session too. Listen before init()
    // so a tab still waiting for auth.me hears it, and clear whenever the tab
    // holds a token — it can have one before isSignedIn is true (auth.me
    // pending or failed on the network). Go home only from a signed-in page,
    // the same as the Sign out button does.
    onSignOutElsewhere(() => {
      const wasSignedIn = isSignedIn.value
      if (!wasSignedIn && !$authToken()) return
      clearSession()
      if (wasSignedIn) navigateTo('/')
    })

    await init()
  },
})
