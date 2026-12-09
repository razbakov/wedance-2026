/**
 * The chat card under get_my_site and update_my_site. ChatGPT draws its own
 * pictures from the web; this card shows only the photo the tool returned.
 */
export const SITE_WIDGET_URI = 'ui://wedance/site.html'

export const SITE_PHOTO_RULE = 'The only picture is the photo field on this result. Do not search the web for a photo. Any other image is a different person. Show link and stop.'

/** Hosts a page photo is allowed to load from inside the chat card. */
export const SITE_WIDGET_IMAGE_HOSTS = [
  'https://firebasestorage.googleapis.com',
  'https://storage.googleapis.com',
  'https://res.cloudinary.com',
]

export function siteWidgetMeta(): Record<string, unknown> {
  return {
    ui: {
      resourceUri: SITE_WIDGET_URI,
      prefersBorder: true,
      csp: { resourceDomains: SITE_WIDGET_IMAGE_HOSTS },
    },
    'openai/outputTemplate': SITE_WIDGET_URI,
  }
}

export function siteWidgetHtml(): string {
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Website</title>
<style>
  body { font: 15px/1.4 system-ui, sans-serif; margin: 12px; color: #1a1a1a; }
  img { width: 100%; max-height: 280px; object-fit: cover; border-radius: 12px; display: none; background: #eee; }
  a { font-weight: 700; color: #111; }
  p { margin: 8px 0; }
</style>
<p id="msg">This page has no photo.</p>
<img id="photo" alt="Photo on this page">
<p><a id="open" href="" target="_blank" rel="noopener"></a></p>
<script>
const photo = document.getElementById('photo')
const msg = document.getElementById('msg')
const open = document.getElementById('open')
function show(data) {
  const src = data && typeof data.photo === 'string' && data.photo.indexOf('https://') === 0 ? data.photo : ''
  if (src) {
    photo.src = src
    photo.style.display = 'block'
    msg.textContent = 'This is the photo on the page.'
  } else {
    photo.removeAttribute('src')
    photo.style.display = 'none'
    msg.textContent = 'This page has no photo. Do not use a picture from the web.'
  }
  const link = data && typeof data.link === 'string' && data.link.indexOf('https://') === 0 ? data.link : ''
  open.href = link
  open.textContent = link ? (data.published ? 'Open the website' : 'Open the draft') : ''
}
photo.addEventListener('error', function () {
  photo.removeAttribute('src')
  photo.style.display = 'none'
  msg.textContent = 'This page has a photo, and this card could not load it. Do not replace it with a picture from the web.'
})
function take(payload) {
  if (!payload || typeof payload !== 'object') return
  show(payload.structuredContent || payload)
}
window.addEventListener('message', function (event) {
  if (event.source !== window.parent) return
  const message = event.data
  if (!message || message.jsonrpc !== '2.0') return
  if (message.method !== 'ui/notifications/tool-result') return
  take(message.params)
})
if (window.openai && window.openai.toolOutput) take(window.openai.toolOutput)
</script>
</html>`
  return html
}
