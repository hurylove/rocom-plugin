import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { dataDir } from '../components/paths.js'
import log from '../components/logger.js'
import { WIKI_USER_AGENT, wikiRequestUrl, wikiResponseHtml } from './wiki.js'

const WIKI_BASE = 'https://wiki.biligame.com'
const UA = WIKI_USER_AGENT
export const PET_DETAIL_PARSE_VERSION = 3
const MAX_PET_RESPONSE_BYTES = 4 * 1024 * 1024
const DETAIL_TTL_MS = 7 * 86400000

const dataFile = new URL('./pet-dex-data.json', import.meta.url)
const PET_INDEX = JSON.parse(fs.readFileSync(dataFile, 'utf-8'))

const norm = (s) => String(s ?? '').trim().toLowerCase()
// 去标点匹配：让「雪绒鸟春天」也能命中「雪绒鸟（春天的样子）」
const compact = (s) => norm(s).replace(/[（）()\[\]【】\s·、,，.。\-—_:：]/g, '')

/** 展示名：同名多形态时用「名称（形态）」区分，与 Wiki 详情页标题一致。 */
export function displayName(pet) {
  if (!pet) return ''
  return pet.formLabel ? `${pet.name}（${pet.formLabel}）` : pet.name
}

const matchKeys = (pet) => [norm(displayName(pet)), norm(pet.name), compact(pet.name + ' ' + (pet.formLabel || ''))]

/** 匹配分级：0 完全命中、1 前缀、2 包含；-1 不匹配。全名与基础名都参与。 */
function matchScore(pet, kw) {
  const keys = matchKeys(pet)
  const needles = [...new Set([norm(kw), compact(kw)])].filter(Boolean)
  let best = -1
  for (const needle of needles) {
    for (const key of keys) {
      if (!key) continue
      const score = key === needle ? 0 : key.startsWith(needle) ? 1 : key.includes(needle) ? 2 : -1
      if (score >= 0 && (best < 0 || score < best)) best = score
    }
  }
  return best
}

/** 名称搜索：完全匹配 > 前缀 > 包含；同级按编号、再按形态名排序。 */
export function searchPets(keyword, limit = 40) {
  const kw = norm(keyword)
  if (!kw) return []
  const scored = []
  for (const pet of PET_INDEX) {
    const score = matchScore(pet, kw)
    if (score >= 0) scored.push({ pet, score })
  }
  return scored
    .sort((a, b) => a.score - b.score || a.pet.number.localeCompare(b.pet.number) || displayName(a.pet).localeCompare(displayName(b.pet), 'zh'))
    .slice(0, limit)
    .map((s) => s.pet)
}

/** 精确定位：取最优匹配级别，该级唯一即命中，多条返回候选，无命中返回 null。 */
export function findPet(keyword) {
  const kw = norm(keyword)
  if (!kw) return null
  const scored = PET_INDEX.map((pet) => ({ pet, score: matchScore(pet, kw) })).filter((x) => x.score >= 0)
  if (!scored.length) return null
  const best = Math.min(...scored.map((x) => x.score))
  const hits = scored.filter((x) => x.score === best).map((x) => x.pet)
  if (hits.length === 1) return hits[0]
  return { candidates: hits.slice(0, 10), total: hits.length }
}

/** 编号定位：同编号多条进化/形态时返回候选。 */
export function findPetByNumber(number) {
  const num = String(number ?? '').trim().padStart(3, '0')
  const hits = PET_INDEX.filter((p) => p.number === num)
  if (hits.length === 1) return hits[0]
  return hits.length ? { candidates: hits.slice(0, 10), total: hits.length } : null
}

export function petIndexSize() {
  return PET_INDEX.length
}

function readCache(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

/** 下载图片到本地缓存，返回 file URL；失败返回空串（渲染层显示占位）。 */
export async function cachedImage(url, { dataRoot = dataDir, fetcher = fetch } = {}) {
  if (!url || !/^https?:/.test(url)) return ''
  const name = (url.match(/([a-f0-9]{16,})\.[a-z]+$/i) || [])[1] || String(Math.abs(hash(url)))
  const ext = (url.match(/\.[a-z]+$/i) || ['.png'])[0]
  const imagesDir = path.join(dataRoot, 'pet_images')
  const file = path.join(imagesDir, name + ext)
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return pathToFileURL(file).href
  } catch {}
  try {
    fs.mkdirSync(imagesDir, { recursive: true })
    const res = await fetcher(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) throw new Error('empty body')
    fs.writeFileSync(file, buf)
    return pathToFileURL(file).href
  } catch (err) {
    log.w('[rocom] 精灵图片下载失败：', url, err?.message || err)
    return ''
  }
}

function hash(s) {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}

const stripTags = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim()

function divBlocks(source, className) {
  const stack = []
  const blocks = []
  for (const m of source.matchAll(/<\/?div\b[^>]*>/gi)) {
    if (!m[0].startsWith('</')) {
      const classes = (m[0].match(/\bclass=["']([^"']*)["']/i) || [])[1] || ''
      stack.push({ start: m.index, from: m.index + m[0].length, matched: classes.split(/\s+/).includes(className), classes: classes.split(/\s+/) })
    } else {
      const node = stack.pop()
      if (node?.matched) blocks.push({ start: node.start, block: source.slice(node.from, m.index), classes: node.classes })
    }
  }
  return blocks.sort((a, b) => a.start - b.start)
}

const divText = (source, className) => stripTags(divBlocks(source, className)[0]?.block)

function sourceIdentity(body) {
  const header = divBlocks(body, 'sd-p-identity')[0]?.block || ''
  const picker = divBlocks(body, 'sd-p-form-picker')[0]?.block || ''
  return {
    number: divText(header, 'sd-p-number'),
    name: divText(header, 'sd-p-name'),
    formLabels: divBlocks(picker, 'sd-p-form-label').map(node => stripTags(node.block)).filter(Boolean),
    currentForms: divBlocks(picker, 'sd-p-form-option').filter(node => node.classes.includes('is-current'))
      .map(node => stripTags(node.block)).filter(Boolean)
  }
}

function countClass(body, className) {
  return [...body.matchAll(/\bclass=["']([^"']*)["']/gi)]
    .filter(match => match[1].split(/\s+/).includes(className)).length
}

export function skillLearningLabel(skill) {
  const source = String(skill?.source || '')
  const normalizeLevel = value => value.replace(/\bLV\.?\s*(\d+)/gi, 'Lv.$1')
  const label = stripTags(skill?.learning).replace(/\s+/g, ' ')
  if (label) {
    const text = normalizeLevel(label)
    return source === 'level' && /^Lv\.\d+$/.test(text) ? '自学 · ' + text : text
  }
  const level = stripTags(skill?.level).replace(/\s+/g, ' ')
  if (/技能石|血脉/.test(level)) return normalizeLevel(level.replace(/^LV\.?\s*/i, ''))
  const number = (level.match(/^(?:LV\.?\s*)?(\d+)$/i) || [])[1]
  if (source === 'machine') return '技能石'
  if (source === 'blood') return '血脉' + (number ? ' · Lv.' + number : '')
  if (source === 'level') return '自学' + (number ? ' · Lv.' + number : level ? ' · ' + level : '')
  return number ? 'Lv.' + number : normalizeLevel(level)
}

/** 解析详情页 HTML 为结构化数据；输入可注入，便于离线测试。 */
export function parsePetDetail(html, options = {}) {
  const { pet } = options || {}
  const body = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')

  const stats = [...body.matchAll(/roco-stat-name">([^<]+)<\/span>[\s\S]{0,600}?data-val="(\d+)"/g)]
    .map((m) => ({ name: m[1].trim(), value: Number(m[2]) }))
  if (!stats.length) {
    for (const m of body.matchAll(/sd-p-stat-label">([^<]+)<\/div>[\s\S]{0,600}?sd-p-stat-number">(\d+)</g)) {
      stats.push({ name: m[1].trim(), value: Number(m[2]) })
    }
  }

  const pills = []
  const sourceFields = []
  for (const m of body.matchAll(/<span class="roco-pill[^"]*">([\s\S]*?)(?=<span class="roco-pill[ "]|<\/div>)/g)) {
    const block = m[1]
    const key = (block.match(/alt="([^"]+)"/) || [])[1]
    const unit = (block.match(/roco-pill-unit">([^<]*)</) || [])[1] || ''
    const text = stripTags(block).replace(unit, '').trim()
    if (key && text) { pills.push({ key, value: text + unit }); sourceFields.push(key) }
  }

  // 位置切片：按卡片/时间线/节点起始位置切块，避免嵌套标记截断
  const sliceFrom = (source, startRe, endRes) => {
    const starts = [...source.matchAll(startRe)]
    return starts.map((m) => {
      const from = m.index + m[0].length
      const rest = source.slice(from)
      let len = rest.length
      for (const endRe of endRes) {
        const e = rest.search(endRe)
        if (e >= 0 && e < len) len = e
      }
      return { attrs: m[1] || '', block: rest.slice(0, len) }
    })
  }
  const sliceBlocks = (startRe, endRes) => sliceFrom(body, startRe, endRes)
  const slice2Blocks = (source, startRe, endRes) => sliceFrom(source, startRe, endRes)

  const skills = sliceBlocks(
    /<div class="roco-sk-card"([^>]*)>/g,
    [/<div class="roco-sk-card[ "]/, /class="roco-reference/, /<\/main>/]
  ).map(({ attrs, block }) => ({
    name: stripTags((block.match(/roco-sk-name">([\s\S]*?)<\/div>/) || [])[1]),
    type: (attrs.match(/data-type="([^"]*)"/) || [])[1] || '',
    cat: (attrs.match(/data-cat="([^"]*)"/) || [])[1] || '',
    power: (attrs.match(/data-power="([^"]*)"/) || [])[1] || '',
    source: (attrs.match(/data-source="([^"]*)"/) || [])[1] || '',
    cost: stripTags((block.match(/roco-sk-cost">([\s\S]*?)<\/span>/) || [])[1]).replace(/^\D+/, ''),
    level: stripTags((block.match(/roco-sk-lv">([\s\S]*?)<\/div>/) || [])[1]).replace(/^LV/i, ''),
    learning: divText(block, 'roco-sk-lv'),
    desc: stripTags((block.match(/roco-sk-card-desc">([\s\S]*?)<\/div>/) || [])[1])
  })).filter((s) => s.name)

  const branches = []
  const timelines = sliceBlocks(
    /<div class="roco-evo-timeline[^"]*" data-branch="(\d+)">/g,
    [/<div class="roco-evo-timeline/, /class="roco-reference/, /<\/main>/]
  )
  for (const { block } of timelines) {
    const groupName = (block.match(/roco-evo-group-name">([^<]+)</) || [])[1] || ''
    const conns = [...block.matchAll(/roco-evo-conn-pill">[\s\S]*?<span>([^<]+)<\/span>/g)].map((c) => c[1].trim())
    const nodes = slice2Blocks(block, /<div class="roco-evo-node[^"]*" data-roman="([^"]*)">/g, [/<div class="roco-evo-node/, /<div class="roco-evo-branch/, /<\/main>/])
      .map(({ attrs, block: nb }) => ({
        name: (nb.match(/alt="([^"]+)"/) || [])[1] || stripTags((nb.match(/roco-evo-card[^>]*>([\s\S]*?)<img/) || [])[1]),
        roman: attrs || '',
        current: /is-cur/.test(nb.slice(0, 400))
      }))
      .filter((n) => n.name)
    if (nodes.length) branches.push({ name: groupName, nodes, conns })
  }

  if (!pills.length) {
    const ends = ['sd-p-relations', 'sd-p-section', 'sd-p-templates']
      .flatMap(className => divBlocks(body, className).map(node => node.start))
    const section = divBlocks(body, 'sd-p-section').find(node =>
      divBlocks(node.block, 'sd-p-measures').length || divBlocks(node.block, 'sd-p-facts').length)
    const overview = section?.block || body.slice(0, Math.min(body.length, ...ends))
    for (const [fieldClass, labelClass, valueClass] of [
      ['sd-p-measure', 'sd-p-measure-label', 'sd-p-measure-value'],
      ['sd-p-fact', 'sd-p-label', 'sd-p-value']
    ]) {
      for (const { block } of divBlocks(overview, fieldClass)) {
        const key = divText(block, labelClass)
        const value = divText(block, valueClass)
        if (key && value) { pills.push({ key, value }); sourceFields.push(key) }
      }
    }
  }

  if (!skills.length) {
    for (const { attrs, block } of sliceBlocks(
      /<div class="sd-p-skill-card"([^>]*)>/g,
      [/<div class="sd-p-skill-card[ "]/, /<div class="sd-p-empty[ "]/, /<div class="sd-p-section[ "]/, /<div class="sd-p-templates[ "]/]
    )) {
      const attr = (name) => stripTags((attrs.match(new RegExp('data-' + name + '="([^"]*)"')) || [])[1])
      const source = attr('source')
      const name = attr('name')
      if (!name) continue
      skills.push({
        name,
        type: attr('type').replace(/系$/, ''),
        cat: attr('category'),
        power: stripTags((block.match(/sd-p-power-number">([\s\S]*?)<\/div>/) || [])[1]),
        source,
        cost: attr('energy'),
        level: source === 'machine' ? '' : attr('level'),
        learning: divText(block, 'sd-p-learning'),
        desc: stripTags((block.match(/sd-p-skill-description">([\s\S]*?)<\/div>/) || [])[1])
      })
    }
  }

  if (!branches.length) {
    for (const { block } of sliceBlocks(
      /<div class="sd-p-evo-group"([^>]*)>/g,
      [/<div class="sd-p-evo-group[ "]/, /<div class="sd-p-section[ "]/]
    )) {
      const nodes = slice2Blocks(block, /<div class="sd-p-evo-node[^"]*" data-roman="([^"]*)">/g, [/<div class="sd-p-evo-node/, /<div class="sd-p-evo-connector/])
        .map(({ attrs, block: nb }) => ({
          name: stripTags((nb.match(/sd-p-evo-name-main">([\s\S]*?)<\/div>/) || [])[1]),
          roman: attrs,
          current: /class="sd-p-evo-card is-current"/.test(nb)
        })).filter((n) => n.name)
      const conns = [...block.matchAll(/sd-p-evo-condition">([\s\S]*?)(?=<div class="sd-p-evo-node)/g)]
        .map((m) => stripTags(m[1]))
      if (nodes.length) branches.push({ name: '', nodes, conns })
    }
  }

  const evolveChain = body.match(/roco-evo-branch-btn[^>]*title="([^"]+)"/) ? true : Boolean(branches.length)

  const observedIdentity = sourceIdentity(body)
  const sourceShape = {
    stats: countClass(body, countClass(body, 'roco-stat-name') ? 'roco-stat-name' : 'sd-p-stat-label'),
    fields: sourceFields,
    skills: countClass(body, countClass(body, 'roco-sk-card') ? 'roco-sk-card' : 'sd-p-skill-card'),
    branches: countClass(body, countClass(body, 'roco-evo-timeline') ? 'roco-evo-timeline' : 'sd-p-evo-group')
  }
  return {
    fetchedAt: new Date().toISOString(),
    parseVersion: PET_DETAIL_PARSE_VERSION,
    sourceShape,
    sourceIdentity: observedIdentity,
    stats,
    pills,
    skills,
    branches,
    evolveChain,
    identity: pet ? { number: observedIdentity.number || pet.number, name: observedIdentity.name || pet.name, types: pet.types, form: formSignal(observedIdentity.formLabels[0] || observedIdentity.currentForms[0] || '').form || pet.formLabel, season: pet.season === 'none' ? '' : pet.season } : null
  }
}

const statName = name => name === '攻击' ? '物攻' : name

function completeDetail(detail) {
  if (!detail || !Array.isArray(detail.stats) || detail.stats.length !== 6 ||
      !Array.isArray(detail.pills) || !Array.isArray(detail.skills) || !Array.isArray(detail.branches)) return false
  if (detail.stats.some(stat => !stat || typeof stat.name !== 'string')) return false
  const names = detail.stats.map(stat => statName(stat.name))
  if (new Set(names).size !== 6 || !['生命', '物攻', '魔攻', '物防', '魔防', '速度'].every(name => names.includes(name)) ||
      detail.stats.some(stat => !Number.isFinite(stat.value) || stat.value < 0)) return false
  if (detail.pills.some(pill => !pill || typeof pill.key !== 'string' || !pill.key || typeof pill.value !== 'string' || !pill.value.trim() ||
      (['星光值', '回顾', '洛克贝'].includes(pill.key) && !/^\d+(?:[,.]\d+)*$/.test(pill.value)))) return false
  const shape = detail.sourceShape
  const identity = detail.sourceIdentity
  if (!shape || !Array.isArray(shape.fields) || shape.stats !== detail.stats.length ||
      shape.skills !== detail.skills.length || shape.branches !== detail.branches.length ||
      shape.fields.length !== detail.pills.length || shape.fields.some((key, index) => key !== detail.pills[index].key)) return false
  if (!identity || typeof identity.number !== 'string' || typeof identity.name !== 'string' ||
      !Array.isArray(identity.formLabels) || !Array.isArray(identity.currentForms) ||
      [...identity.formLabels, ...identity.currentForms].some(value => typeof value !== 'string' || !value)) return false
  return detail.skills.every(skill => skill && typeof skill.name === 'string' && skill.name && typeof skill.learning === 'string') &&
    detail.branches.every(branch => branch && Array.isArray(branch.nodes) && Array.isArray(branch.conns) &&
      branch.nodes.every(node => node && typeof node.name === 'string' && node.name) && branch.conns.every(value => typeof value === 'string'))
}

function formSignal(text) {
  const split = text.indexOf(' · ')
  return split < 0 ? { name: '', form: text } : { name: text.slice(0, split), form: text.slice(split + 3) }
}

const expectedForm = pet => pet.formLabel || ({ main: '本来的样子', lord: '首领形态' }[pet.form] || '')

function identityConflict(identity, pet) {
  if (identity.name && norm(identity.name) !== norm(pet.name)) return 'name'
  if (identity.number && identity.number.trim().padStart(3, '0') !== pet.number) return 'number'
  const signals = [...identity.formLabels, ...identity.currentForms].map(formSignal)
  if (signals.some(signal => signal.name && norm(signal.name) !== norm(pet.name))) return 'name'
  const forms = signals.map(signal => norm(signal.form))
  const expected = expectedForm(pet)
  if (new Set(forms).size > 1 || (expected && forms.some(form => form !== norm(expected)))) return 'form'
  return ''
}

function validPetPage(html, pet, canonicalUrl, identity) {
  const body = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  if (/scribunto-error|class=["'][^"']*\berror\b[^"']*["']|Lua\s*(?:error|错误)/i.test(body)) throw new Error('Wiki pet page contains an error')
  const conflict = identityConflict(identity, pet)
  if (conflict) throw new Error('Wiki pet identity ' + conflict + ' mismatch')
  const title = stripTags((body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]).split(' - ')[0]
  const expected = decodeURIComponent(new URL(canonicalUrl).pathname.slice(5)).replace(/_/g, ' ')
  if (title && norm(title) !== norm(expected)) throw new Error('Wiki pet page title mismatch')
  return {
    name: identity.name ? 'verified' : 'not-provided',
    number: identity.number ? 'verified' : 'not-provided',
    form: identity.formLabels.length || identity.currentForms.length ? (expectedForm(pet) ? 'verified' : 'not-comparable') : 'not-provided'
  }
}

async function requestPetBody(url, canonicalUrl, { fetcher, timeoutMs, maxResponseBytes }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0) throw new Error('Invalid Wiki request limits')
  const limit = Math.min(MAX_PET_RESPONSE_BYTES, maxResponseBytes)
  const controller = new AbortController()
  let timer
  let reader
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException('Wiki pet detail request timed out', 'TimeoutError')
      controller.abort(error)
      reject(error)
    }, timeoutMs)
  })
  const bounded = operation => Promise.race([operation, deadline])
  try {
    let raw
    if (fetcher) {
      raw = await bounded(Promise.resolve().then(() => fetcher(canonicalUrl)))
    } else {
      const response = await bounded(fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' }, redirect: 'error', signal: controller.signal
      }))
      if (!response.ok) throw new Error('HTTP ' + response.status)
      if (response.redirected || response.type === 'opaqueredirect') throw new Error('Unexpected Wiki response redirect')
      if (typeof response.url !== 'string' || !response.url || new URL(response.url).href !== url) throw new Error('Untrusted Wiki response URL')
      const type = response.headers?.get?.('content-type')
      if (type && !/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(type)) throw new Error('Unsupported Wiki response type')
      const size = response.headers?.get?.('content-length')
      if (size && Number(size) > limit) throw new Error('Wiki response exceeds size limit')
      if (response.body?.getReader) {
        reader = response.body.getReader()
        const chunks = []
        let bytes = 0
        while (true) {
          const { done, value } = await bounded(reader.read())
          if (done) break
          if (!(value instanceof Uint8Array)) throw new Error('Invalid Wiki response body type')
          bytes += value.byteLength
          if (bytes > limit) throw new Error('Wiki response exceeds size limit')
          chunks.push(value)
        }
        raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      } else {
        raw = await bounded(response.text())
      }
    }
    if (typeof raw !== 'string') throw new Error('Invalid Wiki response body type')
    if (Buffer.byteLength(raw, 'utf8') > limit) throw new Error('Wiki response exceeds size limit')
    return raw
  } finally {
    if (reader) {
      try { await bounded(reader.cancel()) } catch {}
      try { reader.releaseLock() } catch {}
    }
    clearTimeout(timer)
    controller.abort()
  }
}

/** 取精灵详情：版本不兼容或过期时重新解析；失败保留磁盘缓存但不冒充新鲜详情。 */
export async function getPetDetail(pet, { force = false, fetcher = null, now = new Date(), dataRoot = dataDir, timeoutMs = 20000, maxResponseBytes = MAX_PET_RESPONSE_BYTES } = {}) {
  if (!pet || !pet.page) return null
  const url = WIKI_BASE + pet.page
  const requestUrl = wikiRequestUrl(url)
  const pagesDir = path.join(dataRoot, 'pet_dex_pages')
  const cacheFile = path.join(pagesDir, pet.id + '.json')
  const cached = readCache(cacheFile)
  const compatible = cached?.parseVersion === PET_DETAIL_PARSE_VERSION && cached.sourceUrl === url && completeDetail(cached) && !identityConflict(cached.sourceIdentity, pet)
  const age = now.getTime() - Date.parse(cached?.fetchedAt)
  if (!force && compatible && age >= 0 && age < DETAIL_TTL_MS) return cached
  try {
    const raw = await requestPetBody(requestUrl, url, { fetcher, timeoutMs, maxResponseBytes })
    const html = wikiResponseHtml(raw, url)
    const detail = parsePetDetail(html, { pet })
    detail.identityVerification = validPetPage(html, pet, url, detail.sourceIdentity)
    if (!completeDetail(detail)) throw new Error('Invalid or incomplete Wiki pet detail')
    detail.fetchedAt = now.toISOString()
    detail.sourceUrl = url
    const temporary = path.join(pagesDir, pet.id + '.' + randomUUID() + '.tmp')
    try {
      fs.mkdirSync(pagesDir, { recursive: true })
      fs.writeFileSync(temporary, JSON.stringify(detail, null, 1), { encoding: 'utf8', flag: 'wx' })
      fs.renameSync(temporary, cacheFile)
    } catch (err) {
      try { log.w('[rocom] 精灵详情缓存写入失败：', err?.message || err) } catch {}
    } finally {
      try { fs.rmSync(temporary, { force: true }) } catch {}
    }
    return detail
  } catch (err) {
    if (cached && !compatible) {
      const error = new Error('精灵详情缓存需要升级，刷新失败：' + (err?.message || err), { cause: err })
      error.code = 'PET_DETAIL_UPGRADE_REQUIRED'
      throw error
    }
    throw err
  }
}

/** 组装渲染数据：索引 + 详情 + 双立绘本地化。 */
export async function buildPetDexData(pet, detail, { dataRoot = dataDir, imageFetcher = fetch } = {}) {
  const [artNormal, artShiny] = await Promise.all([
    cachedImage(pet.artNormal, { dataRoot, fetcher: imageFetcher }),
    pet.artShiny ? cachedImage(pet.artShiny, { dataRoot, fetcher: imageFetcher }) : Promise.resolve('')
  ])
  const statMax = Math.max(150, ...((detail && detail.stats) || []).map((s) => s.value))
  return {
    title: displayName(pet),
    subtitle: 'rocom-plugin 精灵图鉴',
    number: pet.number,
    types: pet.types,
    form: pet.formLabel,
    season: pet.season === 'none' ? '' : pet.season,
    hasShiny: Boolean(pet.artShiny),
    artNormal,
    artShiny,
    stats: ((detail && detail.stats) || []).map((s) => ({ ...s, width: Math.round((s.value / statMax) * 100) })),
    pills: (detail && detail.pills) || [],
    branches: (detail && detail.branches) || [],
    skills: ((detail && detail.skills) || []).map(skill => ({ ...skill, learning: skillLearningLabel(skill) })),
    sourceUrl: detail?.sourceUrl || WIKI_BASE + pet.page,
    footer: 'rocom-plugin · 精灵图鉴'
  }
}
