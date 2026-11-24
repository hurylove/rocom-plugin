import { WIKI_USER_AGENT } from './wiki.js'
import { parseActivityTime, formatChinaDateTime, validateActivityCacheRecords } from './activity-reminder.js'

export const ACTIVITY_MODULES = ['模块:Activities/data/Catalog', '模块:Activities/data/Index', '模块:ContentVisibility/Config']
const API_URL = 'https://wiki.biligame.com/nrc/api.php'
const DAY = 86400000
const CATEGORY = { gifts: '签到与福利', pets: '精灵与探索', challenge: '对战与试炼', fashion: '时装与摄影', events: '节庆与日常' }
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const normalizeTitle = value => String(value ?? '').replace(/_/g, ' ').trim().replace(/^Module:/, '模块:').replace(/^File:/, '文件:')
const cleanError = value => String(value?.message || value || "").replace(new RegExp("[\\r\\n\\x00-\\x1f]", "g"), " ").slice(0,300)

export function parseLuaTable(source, { maxBytes = 4 * 1024 * 1024, maxNodes = 200000, maxDepth = 64, maxString = 65536 } = {}) {
  if (![maxBytes, maxNodes, maxDepth, maxString].every(value => Number.isSafeInteger(value) && value > 0) || maxBytes > 4 * 1024 * 1024 || maxNodes > 200000 || maxDepth > 64 || maxString > 65536) throw new Error('静态Lua解析限制无效')
  if (typeof source !== 'string' || Buffer.byteLength(source) > maxBytes) throw new Error('Lua资料超过大小限制')
  let pos = 0, nodes = 0
  const fail = message => { throw new Error(`静态Lua资料 ${message}（位置 ${pos}）`) }
  function longString() {
    const match = source.slice(pos).match(new RegExp("^\\[(=*)\\["))
    if (!match) return null
    pos += match[0].length
    const closing = ']' + match[1] + ']'
    const end = source.indexOf(closing, pos)
    if (end < 0) fail('长字符串未闭合')
    let value = source.slice(pos, end)
    pos = end + closing.length
    if (value.startsWith('\r\n')) value = value.slice(2)
    else if (value.startsWith('\n')) value = value.slice(1)
    if (value.length > maxString) fail('字符串超过限制')
    return value
  }
  function skip() {
    for (;;) {
      while (new RegExp("\\s").test(source[pos] || "") && pos < source.length) pos++
      if (source.slice(pos, pos + 2) !== '--') return
      pos += 2
      if (new RegExp("^\\[(=*)\\[").test(source.slice(pos))) longString()
      else while (pos < source.length && source[pos] !== '\n') pos++
    }
  }
  function quoted() {
    const quote = source[pos++]
    let result = ''
    const escapes = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\x0b' }
    while (pos < source.length) {
      let char = source[pos++]
      if (char === quote) return result
      if (char === "\\") {
        char = source[pos++]
        if (Object.hasOwn(escapes, char)) char = escapes[char]
        else if (char === "z") { while (new RegExp("\\s").test(source[pos] || "") && pos < source.length) pos++; continue }
        else if (char === 'x') {
          const hex = source.slice(pos, pos + 2)
          if (!new RegExp("^[\\da-f]{2}$", "i").test(hex)) fail("无效转义")
          pos += 2; char = String.fromCharCode(parseInt(hex, 16))
        } else if (new RegExp("\\d").test(char || "")) {
          let digits = char
          while (digits.length < 3 && new RegExp("\\d").test(source[pos] || "")) digits += source[pos++]
          if (Number(digits) > 255) fail('无效转义')
          char = String.fromCharCode(Number(digits))
        } else if (char === '\r') { if (source[pos] === '\n') pos++; char = '\n' }
        else if (!["'", "\"", "\\", "\n"].includes(char)) fail("无效转义")
      }
      result += char
      if (result.length > maxString) fail('字符串超过限制')
    }
    fail('字符串未闭合')
  }
  function value(depth = 0) {
    skip()
    if (++nodes > maxNodes || depth > maxDepth) fail('解析规模超过限制')
    const char = source[pos]
    if (char === '{') return table(depth + 1)
    if (char === '"' || char === "'") return quoted()
    if (char === '[') { const result = longString(); if (result !== null) return result }
    const number = source.slice(pos).match(new RegExp("^[+-]?(?:0[xX][\\da-fA-F]+|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)"))
    if (number) {
      pos += number[0].length
      const result = Number(number[0])
      if (!Number.isFinite(result)) fail('无效数字')
      return result
    }
    const identifier = source.slice(pos).match(new RegExp("^[A-Za-z_][\\w]*"))
    if (identifier) {
      pos += identifier[0].length
      if (identifier[0] === 'true') return true
      if (identifier[0] === 'false') return false
      if (identifier[0] === 'nil') return null
    }
    fail('拒绝代码表达式')
  }
  function table(depth) {
    pos++
    const result = Object.create(null)
    let index = 1
    for (;;) {
      skip()
      if (source[pos] === '}') { pos++; return result }
      let key, child
      if (source[pos] === "[" && !new RegExp("^\\[(=*)\\[").test(source.slice(pos))) {
        pos++; key = value(depth); skip()
        if (source[pos++] !== ']') fail('无效键')
        skip(); if (source[pos++] !== '=') fail('缺少键值分隔')
        child = value(depth)
      } else {
        const start = pos
        const identifier = source.slice(pos).match(new RegExp("^[A-Za-z_][\\w]*"))
        if (identifier) {
          pos += identifier[0].length; skip()
          if (source[pos] === '=') { if (['and','break','do','else','elseif','end','false','for','function','if','in','local','nil','not','or','repeat','return','then','true','until','while'].includes(identifier[0])) fail('保留字不能作裸键'); pos++; key = identifier[0]; child = value(depth) }
          else { pos = start; key = index++; child = value(depth) }
        } else { key = index++; child = value(depth) }
      }
      if (!['string', 'number'].includes(typeof key) || ['__proto__', 'prototype', 'constructor'].includes(String(key))) fail('不安全键')
      if (Object.hasOwn(result, key)) fail('重复键')
      result[key] = child
      skip()
      if (source[pos] === ',' || source[pos] === ';') { pos++; continue }
      if (source[pos] !== '}') fail('无效字段分隔')
    }
  }
  skip()
  if (source.slice(pos, pos + 6) !== "return" || new RegExp("\\w").test(source[pos + 6] || "")) fail("只接受return字面量表")
  pos += 6
  const result = value()
  skip(); if (source[pos] === ';') { pos++; skip() }
  if (pos !== source.length || !object(result)) fail('拒绝附加代码或非表')
  return result
}

function sequence(value) {
  if (value == null) return []
  if (Array.isArray(value)) return value
  if (!object(value)) throw new Error('登记数组格式不符')
  const keys = Object.keys(value)
  if (keys.some(key => !new RegExp("^[1-9]\\d*$").test(key))) throw new Error("登记数组格式不符")
  for (let i = 1; i <= keys.length; i++) if (!Object.hasOwn(value, i)) throw new Error('登记数组不连续')
  return keys.map((_, i) => value[i + 1])
}
function text(value, label = '文字', limit = 65536) {
  if (value == null) return ''
  if (typeof value !== "string" || value.length > limit || value.includes(String.fromCharCode(0))) throw new Error(`${label}格式不符`)
  return value.trim()
}
function date(value) {
  if (value == null || value === '') return null
  const result = parseActivityTime(value)
  if (!result) throw new Error('登记时间格式不符')
  return result
}
function nowDate(value) {
  const result = new Date(typeof value === 'function' ? value() : value ?? Date.now())
  if (!Number.isFinite(result.getTime())) throw new Error('无效当前时间')
  return result
}
export function activityRegistryRequestUrl() {
  const url = new URL(API_URL)
  url.search = new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content|timestamp|ids', rvslots: 'main', format: 'json', formatversion: '2', titles: ACTIVITY_MODULES.join('|') }).toString()
  return url.href
}
function trustedUrl(value, image = false) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw new Error('不可信请求地址')
  if (image ? url.hostname !== 'patchwiki.biligame.com' || !url.pathname.startsWith('/images/nrc/') : url.hostname !== 'wiki.biligame.com' || url.pathname !== '/nrc/api.php') throw new Error('不可信请求地址')
  return url
}
export function isTrustedActivityImageUrl(value) {
  try { trustedUrl(value, true); return true } catch { return false }
}
function cancelWithoutWaiting(target) {
  try {
    const result = target?.cancel?.()
    Promise.resolve(result).catch(() => {})
  } catch {}
}
function releaseReader(reader) {
  cancelWithoutWaiting(reader)
  try { reader.releaseLock() } catch {}
}
async function requestBytes(value, { fetcher = globalThis.fetch, timeoutMs = 30000, maxResponseBytes = 8 * 1024 * 1024, image = false } = {}) {
  if (typeof fetcher !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) throw new Error('请求限制无效')
  let url = trustedUrl(value, image)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Wiki请求超时')), timeoutMs)
  let abortHandler, reader, response
  const aborted = new Promise((_, reject) => { abortHandler = () => reject(controller.signal.reason); controller.signal.addEventListener('abort', abortHandler, { once: true }) })
  const wait = promise => Promise.race([promise, aborted])
  try {
    for (let redirect = 0; redirect <= 3; redirect++) {
      response = await wait(fetcher(url.href, { headers: { 'User-Agent': WIKI_USER_AGENT, Referer: 'https://wiki.biligame.com/', Accept: image ? 'image/*' : 'application/json' }, signal: controller.signal, redirect: 'manual' }))
      if (response.url) trustedUrl(response.url, image)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (redirect === 3 || !response.headers?.get('location')) throw new Error('Wiki重定向超过限制')
        url = trustedUrl(new URL(response.headers.get('location'), url).href, image)
        cancelWithoutWaiting(response.body)
        response = undefined
        continue
      }
      if (!response.ok) throw new Error(`Wiki请求HTTP ${response.status}`)
      const length = Number(response.headers?.get('content-length'))
      if (Number.isFinite(length) && length > maxResponseBytes) throw new Error('Wiki响应超过大小限制')
      const type = response.headers?.get('content-type') || ''
      if (image ? !new RegExp("^image/(png|jpeg|gif|webp|bmp)", "i").test(type) : !new RegExp("application/json", "i").test(type)) throw new Error("Wiki响应类型不符或网络验证页面")
      let buffer
      if (response.body?.getReader) {
        reader = response.body.getReader()
        const chunks = []; let size = 0
        for (;;) {
          const item = await wait(reader.read())
          if (item.done) break
          size += item.value.byteLength
          if (size > maxResponseBytes) throw new Error('Wiki响应超过大小限制')
          chunks.push(Buffer.from(item.value))
        }
        buffer = Buffer.concat(chunks)
      } else buffer = image ? Buffer.from(await wait(response.arrayBuffer())) : Buffer.from(await wait(response.text()))
      if (buffer.length > maxResponseBytes) throw new Error('Wiki响应超过大小限制')
      return buffer
    }
  } finally {
    clearTimeout(timer); controller.signal.removeEventListener('abort', abortHandler)
    controller.abort()
    if (reader) releaseReader(reader)
    else cancelWithoutWaiting(response?.body)
  }
}
async function requestJson(url, options) {
  const buffer = await requestBytes(url, options)
  let payload
  try { payload = JSON.parse(buffer.toString('utf8')) } catch { throw new Error('Wiki API不是有效JSON') }
  if (!object(payload) || payload.error) throw new Error('Wiki API错误：' + String(payload?.error?.code || '无效响应'))
  return payload
}
function rewardText(items, depth = 0) {
  if (depth > 20) throw new Error('奖励层级超过限制')
  const result = []
  for (const item of sequence(items)) {
    if (!object(item)) throw new Error('奖励格式不符')
    const name = text(item.name, '奖励名称', 512)
    let count = ''
    if (item.count != null) {
      if (!['string', 'number'].includes(typeof item.count) || (typeof item.count === 'number' && (!Number.isFinite(item.count) || item.count < 0))) throw new Error('奖励数量格式不符')
      count = ' ×' + String(item.count)
    }
    if (name) result.push(name + count)
    result.push(...rewardText(item.children, depth + 1))
  }
  return result
}
function rewards(row) {
  const overview = row.reward_overviews
  const free = overview && rewardText(overview.free)
  const paid = overview && rewardText(overview.paid)
  if (free?.length || paid?.length) return [free?.length ? '免费：' + free.join(' · ') : '', paid?.length ? '付费：' + paid.join(' · ') : ''].filter(Boolean).join('；')
  return [...new Set(sequence(row.stages).flatMap(stage => rewardText(stage.items)))].join(' · ')
}
function hidden(row, config) {
  const seasonHidden = value => { let code = String(value || "").trim().toUpperCase(); if (new RegExp("^\\d+$").test(code)) code = "S" + code; return config.hidden_seasons?.[code] === true }
  const title = normalizeTitle(row.page_title)
  if (config.withheld_titles?.[title] || seasonHidden(row.season) || seasonHidden(config.titles?.[title])) return true
  return Object.entries(config.prefixes || {}).some(([prefix, code]) => title.startsWith(prefix) && seasonHidden(code))
}
function coverFilename(visual) {
  const filename = text(visual?.poster || visual?.icon, '封面文件名', 240)
  if (filename && (new RegExp("[/\\\\:\\r\\n]").test(filename) || filename.includes("..") || !new RegExp("\\.(png|jpe?g|gif|webp|bmp)$", "i").test(filename))) throw new Error("不可信封面文件名")
  return filename
}
export function parseActivityRegistry(payload, { now = new Date(), maxRecords = 20000, luaLimits = {} } = {}) {
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 0 || maxRecords > 20000) throw new Error('登记数量限制无效')
  if (typeof payload === 'string') { if (Buffer.byteLength(payload) > 8 * 1024 * 1024) throw new Error('Wiki响应超过大小限制'); try { payload = JSON.parse(payload) } catch { throw new Error('Wiki API不是有效JSON') } }
  if (!object(payload) || payload.error || !Array.isArray(payload.query?.pages)) throw new Error('Wiki登记API格式不符或错误')
  const pages = new Map(), versions = []
  for (const page of payload.query.pages) {
    const title = normalizeTitle(page.title)
    if (!ACTIVITY_MODULES.includes(title) || pages.has(title) || page.missing || page.invalid) throw new Error('Wiki响应标题或页面不符')
    const revision = page.revisions?.[0], slot = revision?.slots?.main
    if (!revision || !Number.isSafeInteger(revision.revid) || revision.revid <= 0 || !new RegExp("^\\d{4}-\\d{2}-\\d{2}T.*(?:Z|[+-]\\d{2}:?\\d{2})$").test(revision.timestamp || "") || !parseActivityTime(revision.timestamp) || slot?.contentmodel !== "Scribunto") throw new Error("Wiki登记版本不完整")
    pages.set(title, parseLuaTable(slot.content, luaLimits))
    versions.push({ title, revisionId: revision.revid, timestamp: revision.timestamp })
  }
  if (pages.size !== ACTIVITY_MODULES.length) throw new Error('Wiki登记模块缺失')
  const catalog = pages.get(ACTIVITY_MODULES[0]), index = pages.get(ACTIVITY_MODULES[1]), visibility = pages.get(ACTIVITY_MODULES[2])
  if (!object(index.titles) || !Object.hasOwn(index, 'order') || (!object(index.order) && !Array.isArray(index.order))) throw new Error('活动标题登记缺失')
  const order = sequence(index.order), ids = Object.keys(catalog)
  if (ids.length > maxRecords || order.length !== ids.length || Object.keys(index.titles).length !== ids.length || new Set(order).size !== ids.length) throw new Error('Catalog与Index数量不符')
  const registeredTitles = Object.values(index.titles).map(value => normalizeTitle(text(value, '登记标题', 240)))
  if (registeredTitles.some(title => !title) || new Set(registeredTitles).size !== registeredTitles.length) throw new Error('登记标题不唯一')
  const records = [], allEnds = []
  for (const id of order) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(id) || !Object.hasOwn(catalog, id) || !Object.hasOwn(index.titles, id)) throw new Error('活动ID登记不符')
    const row = catalog[id]
    if (!object(row) || row.id !== id || !object(row.window) || !object(row.visual)) throw new Error('活动字段不完整')
    const title = text(row.name, '活动名称', 240), pageTitle = text(row.page_title, '活动页面', 240), category = text(row.category, '活动分类', 80)
    if (!title || !pageTitle || !category || normalizeTitle(index.titles[id]) !== normalizeTitle(pageTitle)) throw new Error('活动标题登记错配')
    if (row.window.timezone && !['UTC+8', '+08:00', 'Asia/Shanghai'].includes(row.window.timezone)) throw new Error('活动时区不符')
    const start = date(row.window.start), end = date(row.window.end)
    if (start && end && end <= start) throw new Error('活动起止顺序不符')
    if (end) allEnds.push(end.toISOString())
    if (hidden(row, visibility)) continue
    const prerequisite = text(row.prerequisite), description = text(row.description), note = text(row.window_note)
    const conditions = [...new Set([prerequisite, description, note, row.returning_player_only ? '仅回归玩家：参与资格以游戏内为准。' : ''].filter(Boolean))].join('\n')
    records.push({ id, title, pageTitle, categoryCode: category, category: CATEGORY[category] || text(row.kind_label) || category, start: start ? formatChinaDateTime(start) : '', end: end ? formatChinaDateTime(end) : '', startAt: start?.toISOString() || null, endAt: end?.toISOString() || null, timingUnknown: !start || !end, rewards: rewards(row), prerequisite, description, conditions, windowNote: note, coverFile: coverFilename(row.visual), coverUrl: '', cover: '', returningPlayerOnly: row.returning_player_only === true })
  }
  const dataVersionAt = versions.filter(version => version.title !== ACTIVITY_MODULES[2]).map(version => version.timestamp).sort((a,b) => Date.parse(a) - Date.parse(b)).at(-1)
  const source = { kind: 'wiki-registry', url: activityRegistryRequestUrl(), registeredCount: ids.length, indexCount: order.length, visibleCount: records.length, dataVersionAt, versions, latestFiniteEndAt: allEnds.sort().at(-1) || null }
  return { records, source, ...classifyActivityRecords(records, nowDate(now)) }
}
export async function readActivityRegistry(options = {}) {
  return parseActivityRegistry(await requestJson(activityRegistryRequestUrl(), options), options)
}
export function classifyActivityRecords(records, now = new Date()) {
  const current = nowDate(now), active = [], upcoming = [], pending = []
  for (const item of records) {
    const start = parseActivityTime(item.startAt) || parseActivityTime(item.start), end = parseActivityTime(item.endAt) || parseActivityTime(item.end)
    if (end && end <= current) continue
    if (item.timingUnknown || !start || !end) { if (!start || start - current <= 14 * DAY) pending.push(item); continue }
    if (end <= start) continue
    if (start <= current) active.push(item)
    else if (start - current <= 14 * DAY) upcoming.push(item)
  }
  active.sort((a,b) => new Date(a.endAt || a.end) - new Date(b.endAt || b.end))
  upcoming.sort((a,b) => new Date(a.startAt || a.start) - new Date(b.startAt || b.start))
  return { active, upcoming, pending, totalActive: active.length, totalUpcoming: upcoming.length, totalPending: pending.length }
}
export function projectActivityOverview(cache, { now = new Date(), cacheMaxAgeHours = 48, lastError = '', reason = 'missing' } = {}) {
  const current = nowDate(now)
  const unavailable = why => ({ available: false, reason: why, updatedAt: null, active: [], upcoming: [], pending: [], totalActive: 0, totalUpcoming: 0, totalPending: 0, cacheStale: true, dataStatus: 'unavailable', source: {}, sourceVersionText: '未记录', collectedAtText: '未找到', notice: `活动登记资料暂不可用（${({ missing: '未找到缓存', corrupt: '缓存损坏', future: '缓存时间异常' })[why] || '格式不符'}）。请使用 #更新活动 重试；不能据此判断游戏无活动。` + (lastError ? ' 最近抓取失败：' + cleanError(lastError) : '') })
  if (!cache) return unavailable(reason)
  const validated = cache.schemaVersion === 2 ? validateActivityCacheRecords(cache) : null
  if (validated && !validated.ok) return unavailable(validated.reason)
  if (!object(cache) || !Array.isArray(cache.active) || !Array.isArray(cache.upcoming) || (cache.pending != null && !Array.isArray(cache.pending)) || (cache.records != null && !Array.isArray(cache.records))) return unavailable('corrupt')
  const updated = parseActivityTime(cache.updatedAt)
  if (!updated || !new RegExp("T.*(?:Z|[+-]\\d{2}:?\\d{2})$").test(cache.updatedAt || "")) return unavailable("corrupt")
  if (updated > current) return unavailable('future')
  const rows = validated ? validated.records : cache.records || [...cache.active, ...cache.upcoming, ...(cache.pending || [])]
  if (rows.length > 20000) return unavailable('corrupt')
  const unique = new Map(); let ignored = 0
  for (const row of rows) {
    if (!object(row) || !['string', 'number'].includes(typeof row.id) || !row.id || typeof row.title !== 'string' || !row.title.trim()) { ignored++; continue }
    const start = parseActivityTime(row.startAt) || parseActivityTime(row.start), end = parseActivityTime(row.endAt) || parseActivityTime(row.end)
    if ((row.start || row.startAt) && !start || (row.end || row.endAt) && !end || start && end && end <= start) { ignored++; continue }
    const item = { ...row, startAt: start?.toISOString() || null, endAt: end?.toISOString() || null, timingUnknown: row.timingUnknown === true || !start || !end }
    if (!unique.has(String(row.id))) unique.set(String(row.id), item)
  }
  const classified = classifyActivityRecords([...unique.values()], current)
  const maxAge = Number.isFinite(Number(cacheMaxAgeHours)) && Number(cacheMaxAgeHours) >= 1 && Number(cacheMaxAgeHours) <= 168 ? Number(cacheMaxAgeHours) : 48
  const ageHours = (current - updated) / 3600000, cacheStale = ageHours > maxAge
  const source = object(cache.source) ? cache.source : {}
  const sourceVersion = parseActivityTime(source.dataVersionAt)
  const messages = []
  if (lastError) messages.push('最近抓取失败：' + cleanError(lastError) + '；保留最后可信缓存并按当前时间筛选。')
  if (cacheStale) messages.push('缓存已过期，以下仅作参考；已剔除结束活动，到期提醒停用过期缓存。')
  if (cache.schemaVersion !== 2) messages.push('旧格式缓存仅按时间最佳努力筛选；不代表已同步当前游戏登记资料。')
  if (!classified.totalActive && !classified.totalUpcoming) messages.push('Wiki登记暂无可验证的当前或14天内有限期活动；这是资料覆盖缺口，不代表游戏无活动。')
  if (classified.totalPending) messages.push(`另有 ${classified.totalPending} 项期限或参与条件待确认，不计入进行中、即将开启或到期提醒；是否可参与以游戏内为准。`)
  if (ignored) messages.push(`忽略 ${ignored} 条格式异常的缓存条目。`)
  if (Array.isArray(cache.warnings)) messages.push(...cache.warnings.slice(0,10).map(cleanError))
  return { ...cache, ...classified, available: true, reason: 'ok', cacheStale, ageHours, dataStatus: classified.totalPending || !classified.totalActive && !classified.totalUpcoming ? 'partial' : 'ready', source, sourceVersionText: sourceVersion ? formatChinaDateTime(sourceVersion) : '未记录', collectedAtText: formatChinaDateTime(updated), notice: messages.join(' ') }
}
export async function resolveActivityCoverUrls(records, options = {}) {
  const filenames = [...new Set(records.map(row => row.coverFile).filter(Boolean))], result = new Map()
  for (let offset = 0; offset < filenames.length; offset += 50) {
    const batch = filenames.slice(offset, offset + 50), expected = new Map(batch.map(filename => [normalizeTitle('文件:' + filename), filename]))
    const url = new URL(API_URL)
    url.search = new URLSearchParams({ action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '1280', format: 'json', formatversion: '2', titles: batch.map(filename => 'File:' + filename).join('|') }).toString()
    const payload = await requestJson(url.href, options)
    if (!Array.isArray(payload.query?.pages)) throw new Error('封面文件API格式不符')
    const seen = new Set()
    for (const page of payload.query.pages) {
      const title = normalizeTitle(page.title)
      if (!expected.has(title) || seen.has(title)) throw new Error('封面文件响应标题错配')
      seen.add(title)
      const info = page.imageinfo?.[0], image = info?.thumburl || info?.url
      if (!page.missing && image) { trustedUrl(image, true); result.set(expected.get(title), image) }
    }
    if (seen.size !== expected.size) throw new Error('封面文件响应缺项')
  }
  return result
}
export function isActivityImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) return false
  const signature = buffer.subarray(0,12)
  return buffer.length >= 32 && (signature.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || signature[0] === 255 && signature[1] === 216 && signature[2] === 255 || /^GIF8[79]a/.test(signature.toString('ascii')) || signature.toString('ascii',0,4) === 'RIFF' && signature.toString('ascii',8,12) === 'WEBP' || signature.toString('ascii',0,2) === 'BM')
}
export async function requestActivityImage(url, options = {}) {
  const buffer = await requestBytes(url, { ...options, image: true, timeoutMs: options.timeoutMs ?? 15000 })
  if (!isActivityImageBuffer(buffer)) throw new Error('封面内容不是有效图片')
  return buffer
}
