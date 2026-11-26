import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { dataDir } from '../components/paths.js'
import log from '../components/logger.js'

/** 官网活动日历：首页 part-4 区块的静态时间轴图，随版本更新而换文件名。 */
export const OFFICIAL_HOME = 'https://rocom.qq.com/'
const CACHE_DIR = 'activity_calendar'
const CACHE_TTL_MS = 12 * 3600 * 1000
const MAX_HTML_BYTES = 4 * 1024 * 1024
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const imageSignal = /(?:\/|https:\/\/[^"'\s]*?\/)images\/rocom\/act\/[^"'\s]+\/part4\/[^"'\s]*?\.(?:png|webp|avif)/gi

/** 从官网 HTML 中提取活动日历图片地址；优先 png，避免 webp/avif 兼容问题。 */
export function parseCalendarImageUrl(html) {
  if (typeof html !== 'string' || !html.trim()) throw new Error('官网页面为空')
  const found = [...html.matchAll(imageSignal)].map((match) => match[0])
  if (!found.length) throw new Error('官网未找到活动日历图片')
  const absolute = found.map((value) => {
    if (value.startsWith('https://')) return value
    const pathOnly = value.startsWith('/') ? value : '/' + value
    return 'https://game.gtimg.cn' + pathOnly
  })
  const pick = absolute.find((url) => /\.png$/i.test(url)) || absolute.find((url) => /\.webp$/i.test(url)) || absolute[0]
  const url = new URL(pick, OFFICIAL_HOME)
  if (url.protocol !== 'https:' || !/(^|\.)gtimg\.cn$|(^|\.)qq\.com$/.test(url.hostname)) throw new Error('活动日历图片地址不可信')
  return url.href
}

function isImage(buffer) {
  return buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
    (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP')
}

async function request(url, { fetcher = globalThis.fetch, timeoutMs = 20000, limit = MAX_HTML_BYTES, binary = false } = {}) {
  if (typeof fetcher !== 'function') throw new Error('网络不可用')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('活动日历请求超时')), timeoutMs)
  try {
    const response = await fetcher(url, { headers: { 'User-Agent': UA, Accept: binary ? 'image/*' : 'text/html' }, redirect: 'error', signal: controller.signal })
    if (!response?.ok) throw new Error('HTTP ' + (response?.status ?? 'error'))
    if (response.redirected) throw new Error('活动日历请求被重定向')
    const length = Number(response.headers?.get?.('content-length'))
    if (Number.isFinite(length) && length > limit) throw new Error('响应超过大小限制')
    const buffer = binary ? Buffer.from(await response.arrayBuffer()) : Buffer.from(await response.text())
    if (!buffer.length || buffer.length > limit) throw new Error('响应超过大小限制')
    return binary ? buffer : buffer.toString('utf8')
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

function cacheFile(root) {
  return path.join(path.resolve(root), CACHE_DIR, 'calendar.json')
}

function readCached(file, io) {
  try {
    if (!io.existsSync(file)) return null
    const saved = JSON.parse(io.readFileSync(file, 'utf8'))
    if (!saved || typeof saved.path !== 'string' || typeof saved.imageUrl !== 'string' || !Number.isFinite(Date.parse(saved.fetchedAt))) return null
    if (!io.existsSync(saved.path)) return null
    return saved
  } catch { return null }
}

/**
 * 取官网活动日历图片的本地路径。命中缓存（12 小时内且文件仍存在）直接返回，
 * 否则重新定位图片并下载；失败且有过期缓存时回退旧图并标记 stale。
 */
export async function getActivityCalendar({ dataRoot = dataDir, now = new Date(), fetcher = null, force = false, fsImpl = fs } = {}) {
  const io = fsImpl
  const root = path.resolve(dataRoot)
  const file = cacheFile(root)
  const cached = readCached(file, io)
  const age = now.getTime() - Date.parse(cached?.fetchedAt ?? '')
  if (cached && !force && age >= 0 && age < CACHE_TTL_MS) return { ok: true, path: cached.path, imageUrl: cached.imageUrl, fetchedAt: cached.fetchedAt, stale: false }

  try {
    const html = await request(OFFICIAL_HOME, { fetcher: fetcher || globalThis.fetch, limit: MAX_HTML_BYTES })
    const imageUrl = parseCalendarImageUrl(html)
    const buffer = await request(imageUrl, { fetcher: fetcher || globalThis.fetch, limit: MAX_IMAGE_BYTES, binary: true })
    if (!isImage(buffer)) throw new Error('活动日历返回的不是图片')
    const dir = path.dirname(file)
    io.mkdirSync(dir, { recursive: true })
    const ext = /.webp$/i.test(imageUrl) ? '.webp' : '.png'
    const target = path.join(dir, crypto.createHash('sha256').update(imageUrl).digest('hex').slice(0, 16) + ext)
    if (!io.existsSync(target) || io.statSync(target).size !== buffer.length) {
      const temporary = target + '.' + crypto.randomUUID() + '.tmp'
      try {
        io.writeFileSync(temporary, buffer, { flag: 'wx' })
        io.renameSync(temporary, target)
      } finally {
        try { io.rmSync(temporary, { force: true }) } catch {}
      }
    }
    const record = { imageUrl, path: target, fetchedAt: new Date(now).toISOString() }
    const temporary = file + '.' + crypto.randomUUID() + '.tmp'
    try {
      io.writeFileSync(temporary, JSON.stringify(record), { encoding: 'utf8', flag: 'wx' })
      io.renameSync(temporary, file)
    } finally {
      try { io.rmSync(temporary, { force: true }) } catch {}
    }
    return { ok: true, path: target, imageUrl, fetchedAt: record.fetchedAt, stale: false }
  } catch (error) {
    const reason = String(error?.message || error).slice(0, 200)
    try { log.w('[rocom] 官网活动日历获取失败：' + reason) } catch {}
    if (cached) return { ok: true, path: cached.path, imageUrl: cached.imageUrl, fetchedAt: cached.fetchedAt, stale: true, reason }
    return { ok: false, reason }
  }
}

/** 转成 Bot 可直接发送的图片段；失败返回 null。 */
export function calendarSegment(result) {
  if (!result?.ok || !result.path) return null
  try {
    return globalThis.segment.image(pathToFileURL(result.path).href)
  } catch { return null }
}
