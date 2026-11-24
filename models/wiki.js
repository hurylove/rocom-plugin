export const WIKI_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'

const normalizeTitle = value => String(value ?? '').replace(/_/g, ' ').trim()

function pageTitle(pageUrl) {
  let url
  try { url = new URL(pageUrl) } catch { throw new Error('Untrusted Wiki page URL') }
  if (url.protocol !== 'https:' || url.hostname !== 'wiki.biligame.com' ||
    url.port || url.username || url.password || !url.pathname.startsWith('/nrc/')) {
    throw new Error('Untrusted Wiki page URL')
  }
  const path = url.pathname.slice(5)
  let title
  try { title = path === 'index.php' ? url.searchParams.get('title') : decodeURIComponent(path) }
  catch { throw new Error('Invalid Wiki page title') }
  if (!title || path === 'api.php' || !normalizeTitle(title)) throw new Error('Invalid Wiki page title')
  return normalizeTitle(title)
}

export { pageTitle as wikiPageTitle }

export function wikiRequestUrl(pageUrl) {
  const url = new URL('https://wiki.biligame.com/nrc/api.php')
  url.search = new URLSearchParams({ action: 'parse', prop: 'text', format: 'json', page: pageTitle(pageUrl) }).toString()
  return url.href
}

export function wikiResponseHtml(body, pageUrl) {
  const expectedTitle = pageTitle(pageUrl)
  if (typeof body !== 'string') throw new Error('Invalid Wiki response body')
  if (!body.trimStart().startsWith('{')) return body
  let payload
  try { payload = JSON.parse(body) } catch { throw new Error('Invalid Wiki API response') }
  if (payload.error) throw new Error('Wiki API ' + String(payload.error.code || 'error') + ': ' + expectedTitle)
  if (normalizeTitle(payload.parse?.title) !== expectedTitle) throw new Error('Wiki response title mismatch')
  const html = typeof payload.parse?.text === 'string' ? payload.parse.text : payload.parse?.text?.['*']
  if (typeof html !== 'string' || !html.trim()) throw new Error('Invalid or empty Wiki page HTML')
  return html
}
