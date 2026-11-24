import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { dataDir } from '../components/paths.js'
import log from '../components/logger.js'
import { readActivityRegistry, classifyActivityRecords, projectActivityOverview, resolveActivityCoverUrls, requestActivityImage, isActivityImageBuffer, isTrustedActivityImageUrl } from './activity-wiki.js'

const CATEGORY = { gifts: '签到与福利', pets: '精灵与探索', challenge: '对战与试炼', fashion: '时装与摄影', events: '节庆与日常' }
const updates = new Map()
const failures = new Map()
const report = (level, ...args) => { if (typeof globalThis.logger !== 'undefined') { try { log[level]?.(...args) } catch {} } }
const currentTime = value => new Date(typeof value === 'function' ? value() : value ?? Date.now())
const message = error => String(error?.message || error).replace(new RegExp("\\s+", "g"), " ").slice(0,300)
const cachePaths = root => ({ cache: path.join(path.resolve(root || dataDir), 'activity_cache.json'), covers: path.join(path.resolve(root || dataDir), 'activity_covers') })

function atomicJson(file, data, io) {
  const serialized = JSON.stringify(data, null, 2)
  if (Buffer.byteLength(serialized) > 8 * 1024 * 1024) throw new Error('活动缓存超过大小限制')
  io.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    io.writeFileSync(temporary, serialized, { encoding: 'utf8', flag: 'wx' })
    io.renameSync(temporary, file)
  } finally { if (io.existsSync(temporary)) io.unlinkSync(temporary) }
}
function readCache(file, io, limit = 8 * 1024 * 1024) {
  if (!io.existsSync(file)) return { data: null, reason: 'missing' }
  try {
    if (io.statSync(file).size > limit) throw new Error('缓存超过大小限制')
    return { data: JSON.parse(io.readFileSync(file, 'utf8')), reason: 'ok' }
  } catch { return { data: null, reason: 'corrupt' } }
}
function cachedCover(value, covers, io) {
  if (typeof value !== 'string') return ''
  if (!value.startsWith('file:')) return isTrustedActivityImageUrl(value) ? value : ''
  try {
    const url = new URL(value)
    if (url.hostname && url.hostname !== 'localhost' || url.search || url.hash) return ''
    const file = io.realpathSync(fileURLToPath(url)), root = io.realpathSync(covers), relative = path.relative(root, file)
    if (path.isAbsolute(relative) || relative.startsWith('..' + path.sep) || !io.statSync(file).isFile()) return ''
    return pathToFileURL(file).href
  } catch { return '' }
}
export function getLocalActivityOverview({ dataRoot = dataDir, now = new Date(), cacheMaxAgeHours = 48, fsImpl = fs } = {}) {
  const paths = cachePaths(dataRoot), cached = readCache(paths.cache, fsImpl)
  const view = projectActivityOverview(cached.data, { now: currentTime(now), cacheMaxAgeHours, reason: cached.reason, lastError: failures.get(paths.cache) })
  for (const row of [...view.active, ...view.upcoming, ...view.pending]) row.cover = cachedCover(row.cover, paths.covers, fsImpl) || (isTrustedActivityImageUrl(row.coverUrl) ? row.coverUrl : '')
  return view
}
export function updateActivityData(options = {}) {
  const paths = cachePaths(options.dataRoot)
  if (updates.has(paths.cache)) return updates.get(paths.cache)
  const task = Promise.resolve().then(() => performUpdate(options, paths)).finally(() => updates.delete(paths.cache))
  updates.set(paths.cache, task)
  return task
}
async function performUpdate(options, paths) {
  const io = options.fsImpl || fs
  report('i', '[rocom] 正在获取Wiki活动登记资料...')
  try {
    const source = await readActivityRegistry({ ...options, now: currentTime(options.now) })
    const selected = [...source.active, ...source.upcoming, ...source.pending]
    const warnings = [], old = readCache(paths.cache, io).data
    const previousView = projectActivityOverview(old, { now: currentTime(options.now) })
    const previous = new Map((previousView.available ? [...previousView.active, ...previousView.upcoming, ...previousView.pending] : []).map(row => [row.id, row]))
    let urls = new Map()
    try { urls = await resolveActivityCoverUrls(selected, options) } catch (error) { warnings.push('封面文件查询失败：' + message(error) + '；活动资料仍可查看。') }
    let imageCount = 0
    const queue = [...selected]
    async function downloadNext() {
      while (queue.length) {
        const row = queue.shift(), url = urls.get(row.coverFile)
        if (!url) {
          const earlier = previous.get(row.id)
          if (earlier?.coverFile === row.coverFile) { row.cover = cachedCover(earlier.cover, paths.covers, io); row.coverUrl = isTrustedActivityImageUrl(earlier.coverUrl) ? earlier.coverUrl : '' }
          continue
        }
        row.coverUrl = url; row.cover = url
        const urlExt = path.extname(new URL(url).pathname)
        const ext = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(urlExt.toLowerCase()) ? urlExt : path.extname(row.coverFile)
        const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0,16)
        const file = path.join(paths.covers, row.id + '_' + hash + ext)
        let temporary
        try {
          if (io.existsSync(file) && io.statSync(file).size >= 32 && io.statSync(file).size <= (options.maxImageBytes || 8 * 1024 * 1024) && isActivityImageBuffer(io.readFileSync(file))) { row.cover = pathToFileURL(file).href; imageCount++; continue }
          const image = await requestActivityImage(url, { ...options, timeoutMs: options.imageTimeoutMs || 15000, maxResponseBytes: options.maxImageBytes || 8 * 1024 * 1024 })
          io.mkdirSync(paths.covers, { recursive: true })
          temporary = file + '.' + crypto.randomUUID() + '.tmp'
          io.writeFileSync(temporary, image, { flag: 'wx' }); io.renameSync(temporary, file)
          row.cover = pathToFileURL(file).href; imageCount++
        } catch (error) {
          if (message(error).includes('不可信')) { row.cover = ''; row.coverUrl = ''; warnings.push('封面下载安全校验失败：' + row.title + '，已禁用该图片。') }
          else warnings.push('封面下载失败：' + row.title + '（' + message(error) + '），保留可信网络图片。')
        }
        finally { if (temporary && io.existsSync(temporary)) io.unlinkSync(temporary) }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, downloadNext))
    const now = currentTime(options.now), classified = classifyActivityRecords(source.records, now)
    const cache = { schemaVersion: 2, updatedAt: now.toISOString(), source: source.source, records: source.records, ...classified, warnings, imageCount }
    atomicJson(paths.cache, cache, io)
    failures.delete(paths.cache)
    const view = projectActivityOverview(cache, { now, cacheMaxAgeHours: options.cacheMaxAgeHours })
    report('i', `[rocom] Wiki登记${source.source.registeredCount}条：进行中${view.totalActive}，即将开启${view.totalUpcoming}，待确认${view.totalPending}；本地封面${imageCount}`)
    return view
  } catch (error) {
    failures.set(paths.cache, message(error))
    report('e', '[rocom] 活动登记更新失败：', message(error))
    return null
  }
}

export function parseActivitiesFromHtml(html, now = new Date()) {
  const attr = (s, n) => (s.match(new RegExp('(?:^|\\s)' + n + '="([^"]*)"')) || [])[1] || ''
  const cardRe = /<div class="nrc-activity-card"([^>]*)>([\s\S]*?)(?=<div class="nrc-activity-card"|<div class="nrc-activities-end|<script|$)/g

  const rows = []
  let m
  while ((m = cardRe.exec(html))) {
    const attrs = m[1]
    const body = m[2]
    const start = attr(attrs, 'data-window-start')
    const end = attr(attrs, 'data-window-end')
    if (!start || !end) continue

    const startDate = new Date(start.replace(' ', 'T') + '+08:00')
    const endDate = new Date(end.replace(' ', 'T') + '+08:00')
    if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) || endDate <= startDate || now >= endDate) continue

    // 优先提取 1280px / 960px 高清图，若无则使用常规 cover
    let cover = ''
    const srcsetMatch = body.match(/srcset="([^"]+)"/)
    if (srcsetMatch) {
      const srcset = srcsetMatch[1]
      const highRes = srcset.match(/(\S+)\s+2x/) || srcset.match(/(\S+)\s+1\.5x/)
      if (highRes) cover = highRes[1]
    }
    if (!cover) {
      cover = (body.match(/<div class="nrc-activity-cover-primary">\s*<img[^>]+src="([^"]+)"/) || [])[1] ||
              (body.match(/<div class="nrc-activity-cover-fallback">\s*<img[^>]+src="([^"]+)"/) || [])[1] || ''
    }

    const rewards = (body.match(/<div class="nrc-activity-card-rewards">([\s\S]*?)<\/div>/) || [])[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || ''
    const title = (body.match(/<div class="nrc-activity-title-2"[^>]*>\s*<a[^>]*>([^<]+)<\/a>/) || [])[1]?.trim() || ''
    if (!title || !cover) continue

    const code = attr(attrs, 'data-category') || 'events'
    rows.push({
      id: attr(attrs, 'data-activity-id'),
      title,
      category: CATEGORY[code] || code,
      start: start.slice(0, 16),
      end: end.slice(0, 16),
      startAt: startDate.toISOString(),
      endAt: endDate.toISOString(),
      status: now < startDate ? 'upcoming' : 'active',
      rewards,
      coverUrl: cover
    })
  }

  // 排序：进行中活动按截止时间从早到晚，即将开启活动按开启时间从早到晚（14天内）
  const activeList = rows
    .filter(a => a.status === 'active')
    .sort((a, b) => new Date(a.endAt) - new Date(b.endAt))

  const upcomingList = rows
    .filter(a => a.status === 'upcoming' && (new Date(a.startAt) - now <= 14 * 86400000))
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt))

  return {
    totalActive: activeList.length,
    totalUpcoming: upcomingList.length,
    active: activeList,
    upcoming: upcomingList
  }
}
