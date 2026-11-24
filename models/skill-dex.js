import { readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { WIKI_USER_AGENT, wikiRequestUrl, wikiResponseHtml } from './wiki.js'

const WIKI_BASE = 'https://wiki.biligame.com'
const CATALOG_URL = WIKI_BASE + '/nrc/' + encodeURIComponent('技能图鉴')
const TTL = 7 * 86400000
const DETAIL_SCHEMA_VERSION = 2
const DEFAULT_CACHE = fileURLToPath(new URL('../data/skill_dex/', import.meta.url))
const SNAPSHOT = new URL('./skill-dex-data.json', import.meta.url)
const inflight = new Map()
const fetcherIds = new WeakMap()
let nextFetcherId = 0
let bundled

function decode(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·' }
  return String(value ?? '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? whole
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�'
  })
}
const clean = value => decode(value).replace(/\s+/g, ' ').trim()
const norm = value => clean(value).normalize('NFKC').toLowerCase()
const unique = (items, key) => [...new Map(items.map(item => [key(item), item])).values()]

function tree(html) {
  const root = { tag: '', attrs: {}, children: [] }
  const stack = [root]
  const source = String(html ?? '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  const voids = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
  const tokens = /<\/?[a-zA-Z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>|<![^>]*>|[^<]+|</g
  for (const match of source.matchAll(tokens)) {
    const token = match[0]
    if (token.startsWith('<!')) continue
    const closing = token.match(/^<\/\s*([\w:-]+)/)
    if (closing) {
      const index = stack.findLastIndex(node => node.tag === closing[1].toLowerCase())
      if (index > 0) { stack[index].closed = true; stack.length = index }
      continue
    }
    const opening = token.match(/^<([\w:-]+)/)
    if (!opening) { stack.at(-1).children.push(token); continue }
    const tag = opening[1].toLowerCase()
    const attrs = {}
    const body = token.slice(opening[0].length, token.endsWith('/>') ? -2 : -1)
    for (const attr of body.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[attr[1].toLowerCase()] = decode(attr[2] ?? attr[3] ?? attr[4] ?? '')
    }
    const node = { tag, attrs, children: [], closed: voids.has(tag) || token.endsWith('/>') }
    stack.at(-1).children.push(node)
    if (tag === 'br') node.children.push(' ')
    if (!voids.has(tag) && !token.endsWith('/>')) stack.push(node)
  }
  return root
}
function select(root, predicate) {
  const result = []
  function walk(node) {
    if (!node || typeof node === 'string') return
    if (predicate(node)) result.push(node)
    for (const child of node.children) walk(child)
  }
  walk(root)
  return result
}
const hasClass = (node, name) => (node.attrs.class || '').split(/\s+/).includes(name)
const all = (node, name) => select(node, child => hasClass(child, name))
const first = (node, name) => all(node, name)[0]
const byTag = (node, tag) => select(node, child => child.tag === tag)
function text(node) {
  if (!node) return ''
  if (typeof node === 'string') return node
  return node.children.map(text).join('')
}
const label = node => clean(text(node))
function absolute(value, base = WIKI_BASE) {
  try {
    if (!value) return ''
    const url = new URL(decode(value), base)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return ''
    url.hash = ''
    return url.href
  } catch { return '' }
}
const link = (node, base) => absolute(byTag(node, 'a')[0]?.attrs.href, base)
const icon = (node, base) => {
  const img = byTag(node, 'img')[0]
  return absolute(img?.attrs['data-src'] || img?.attrs.src, base)
}
const typeText = node => (label(node) || clean(node?.attrs['aria-label'] || node?.attrs.title || byTag(node, 'img')[0]?.attrs.alt)).replace(/系$/, '')
function pageUrl(root, fallback) {
  const meta = byTag(root, 'meta').find(node => node.attrs.property === 'og:url')
  const canonical = byTag(root, 'link').find(node => node.attrs.rel === 'canonical')
  return absolute(canonical?.attrs.href || meta?.attrs.content || fallback, WIKI_BASE)
}
function skillFields(skill = {}) {
  const fields = ['id', 'name', 'type', 'category', 'power', 'energy', 'description', 'season', 'icon', 'url']
  return { ...Object.fromEntries(fields.map(key => [key, String(skill[key] ?? '')])), tags: Array.isArray(skill.tags) ? skill.tags.map(String) : [] }
}
function person(name, formLabel = '') {
  name = clean(name)
  formLabel = clean(formLabel)
  const match = name.match(/^(.*?)（([^（）]+)）$/)
  if (match && !formLabel) { name = match[1]; formLabel = match[2] }
  return { name, formLabel, displayName: formLabel ? name + '（' + formLabel + '）' : name }
}
function stats(root, card = false) {
  const values = {}
  for (const node of all(root, card ? 'nrc-skill-card-stat' : 'nrc-skill-stat')) {
    const key = card ? label(node).match(/威力|耗能/)?.[0] : label(first(node, 'nrc-skill-stat-label'))
    const value = card ? label(byTag(node, 'span').at(-1)) : label(first(node, 'nrc-skill-stat-value'))
    if (key) values[key] = value
  }
  return { power: values['威力'] ?? '', energy: values['耗能'] ?? '' }
}

export function parseSkillCatalog(html, options = {}) {
  const root = tree(html)
  const base = options.baseUrl || pageUrl(root, CATALOG_URL)
  const cards = all(root, 'nrc-skill-catalog-card')
  const section = first(root, 'nrc-skill-catalog')
  if ((section && !section.closed) || cards.some(card => !card.closed)) throw new Error('Incomplete skill catalog markup')
  const skills = cards.map(card => ({
    id: card.attrs['data-skill-catalog-id'] || '',
    name: label(first(card, 'nrc-skill-catalog-card-name')),
    type: clean(card.attrs['data-skill-catalog-type']).replace(/系$/, ''),
    category: clean(card.attrs['data-skill-catalog-category']),
    ...stats(card, true),
    description: label(first(card, 'nrc-skill-card-description')),
    season: clean(card.attrs['data-skill-catalog-season']),
    tags: [...new Set((card.attrs['data-skill-catalog-tags'] || '').split('|').map(clean).filter(Boolean))],
    icon: icon(first(card, 'nrc-skill-catalog-card-icon'), base),
    url: link(first(card, 'nrc-skill-catalog-card-link'), base)
  }))
  const result = unique(skills, skill => skill.url || skill.id || skill.name)
  const declared = first(root, 'nrc-skill-catalog-result-count')
  if (declared) {
    const counts = label(declared).match(/(\d+)\s*\/\s*(\d+)/)
    if (!counts || Number(counts[1]) !== result.length || Number(counts[2]) !== result.length) throw new Error('Incomplete skill catalog count')
  }
  if (result.some(skill => !validSkill(skill))) throw new Error('Incomplete skill catalog card')
  return result
}

function parseModernSkill(root, skill, options, base) {
  const section = first(root, 'sd-s-page')
  const summary = first(section, 'sd-s-summary')
  const learning = first(section, 'sd-s-learners')
  const stones = first(section, 'sd-s-stones')
  if (!summary || [section, summary, learning, stones].some(node => node && !node.closed)) throw new Error('Incomplete skill detail markup')
  const effect = first(summary, 'sd-s-description-text')
  const values = new Map(all(summary, 'sd-s-stat').map(node => [label(first(node, 'sd-s-stat-label')), label(first(node, 'sd-s-stat-value'))]))
  const sourceMap = { native: 'default', blood: 'blood', stone: 'stone', legendary: 'legendary' }
  const parsed = {
    ...skillFields(skill),
    id: clean(section.attrs['data-sd-key']) || String(skill.id ?? ''),
    name: label(first(summary, 'sd-s-name')),
    type: typeText(first(first(summary, 'sd-s-tags'), 'sd-type')) || clean(section.attrs['data-sd-element']).replace(/系$/, ''),
    category: typeText(first(summary, 'sd-s-category')),
    power: values.get('威力') ?? '',
    energy: values.get('能耗') ?? values.get('耗能') ?? '',
    description: label(effect),
    icon: icon(first(summary, 'sd-s-art'), base) || skill.icon || '',
    url: absolute(skill.url || base, base),
    relatedMechanics: unique(byTag(effect, 'a').map(node => {
      const href = node.attrs.href || ''
      const target = href.startsWith('#') ? select(section, item => item.attrs.id === href.slice(1))[0] : null
      const url = target ? link(target, base) : href.startsWith('#') ? '' : absolute(href, base)
      if (!label(node) || !url) throw new Error('Incomplete skill mechanic link')
      return { name: label(node), url }
    }), item => item.url),
    stoneSources: [],
    learners: { default: [], blood: [], stone: [] },
    learningAvailable: !!learning,
    learnerTotal: null,
    fetchedAt: new Date(clock(options)).toISOString(),
    schemaVersion: DETAIL_SCHEMA_VERSION,
    stale: false
  }
  for (const row of all(stones, 'sd-s-stone')) {
    const pet = first(row, 'sd-s-source-name')
    const entry = { ...person(label(pet)), url: link(pet, base), icon: icon(first(row, 'sd-s-source-avatar'), base), condition: label(first(row, 'sd-s-source-topic')) }
    if (!row.closed || !entry.name || !entry.url || !entry.condition) throw new Error('Incomplete skill stone source')
    parsed.stoneSources.push(entry)
  }
  parsed.stoneSources = unique(parsed.stoneSources, item => item.url + '\0' + item.displayName + '\0' + item.condition)
  if (learning) {
    const forms = []
    const filters = new Map(all(learning, 'sd-s-filter').map(node => [node.attrs['data-sd-s-method'], label(first(node, 'sd-s-filter-count'))]))
    for (const method of filters.keys()) {
      if (method === 'all') continue
      if (!Object.hasOwn(sourceMap, method)) throw new Error('Incomplete skill learning source')
      parsed.learners[sourceMap[method]] ||= []
    }
    for (const card of all(learning, 'sd-s-learner')) {
      const methods = [...new Set(clean(card.attrs['data-sd-s-methods']).split(/[|,\s]+/).filter(Boolean))]
      const pet = first(card, 'sd-s-learner-name')
      const entry = {
        ...person(label(pet), label(first(card, 'sd-s-learner-form'))),
        number: label(first(card, 'sd-s-learner-number')).replace(/^NO\.?\s*/i, ''),
        url: link(pet, base),
        icon: icon(first(card, 'sd-s-avatar'), base),
        types: [...new Set(all(first(card, 'sd-s-learner-types'), 'sd-s-type-icon').map(typeText).filter(Boolean))]
      }
      if (!card.closed || !entry.name || !entry.url || !methods.length) throw new Error('Incomplete skill learner')
      forms.push(entry)
      for (const method of methods) {
        if (!Object.hasOwn(sourceMap, method) || !filters.has(method)) throw new Error('Incomplete skill learning source')
        const source = sourceMap[method]
        const methodLabel = all(card, 'sd-s-method-label').find(node => node.attrs['data-sd-s-label'] === method)
        const level = label(methodLabel).match(/^(?:Lv\.?\s*)?(\d+)(?:\s*级)?$/i)?.[1] || ''
        parsed.learners[source] ||= []
        parsed.learners[source].push({ ...entry, level, source })
      }
    }
    for (const source of Object.keys(parsed.learners)) parsed.learners[source] = unique(parsed.learners[source], item => item.url + '\0' + item.displayName + '\0' + item.source)
    parsed.learnerTotal = unique(forms, item => item.url + '\0' + item.displayName).length
    const result = label(first(learning, 'sd-s-result')).match(/(\d+)\s*\/\s*(\d+)/)
    const note = label(first(learning, 'sd-s-section-note')).match(/^(\d+)\s*个形态$/)
    if (!/^\d+$/.test(filters.get('all') || '') || Number(filters.get('all')) !== parsed.learnerTotal ||
      !result || Number(result[1]) !== parsed.learnerTotal || Number(result[2]) !== parsed.learnerTotal ||
      (note && Number(note[1]) !== parsed.learnerTotal) ||
      Object.keys(sourceMap).filter(method => Object.hasOwn(parsed.learners, sourceMap[method])).some(method =>
        !/^\d+$/.test(filters.get(method) || '') || Number(filters.get(method)) !== parsed.learners[sourceMap[method]].length)) {
      throw new Error('Incomplete skill learner counts')
    }
  }
  if (!validSkill(parsed) || (skill.name && norm(parsed.name) !== norm(skill.name))) throw new Error('Invalid or empty skill detail')
  return parsed
}
export function parseSkillDetail(html, skill = {}, options = {}) {
  const root = tree(html)
  const base = options.baseUrl || pageUrl(root, skill.url || CATALOG_URL)
  if (first(root, 'sd-s-page')) return parseModernSkill(root, skill, options, base)
  const detailSection = first(root, 'nrc-skill-detail')
  const learningSection = first(root, 'nrc-skill-learners')
  const sourceSection = first(root, 'nrc-skill-source-section')
  const summary = first(root, 'nrc-skill-summary') || detailSection || root
  if ([detailSection, learningSection, sourceSection, summary === root ? null : summary].some(node => node && !node.closed)) throw new Error('Incomplete skill detail markup')
  const effect = first(summary, 'nrc-skill-effect-text')
  const parsed = {
    ...skillFields(skill),
    name: label(first(summary, 'nrc-skill-name')),
    type: typeText(first(summary, 'nrc-skill-type-chip')),
    category: label(first(summary, 'nrc-skill-category-chip')) || clean(byTag(first(summary, 'nrc-skill-category-chip'), 'img')[0]?.attrs.alt),
    ...stats(summary),
    description: label(effect),
    icon: icon(first(summary, 'nrc-skill-icon'), base) || skill.icon || '',
    url: absolute(skill.url || base, base),
    relatedMechanics: unique(byTag(effect, 'a').map(node => ({ name: label(node), url: absolute(node.attrs.href, base) })).filter(item => item.name && item.url), item => item.url),
    stoneSources: [],
    learners: { default: [], blood: [], stone: [] },
    learningAvailable: !!learningSection,
    schemaVersion: DETAIL_SCHEMA_VERSION,
    fetchedAt: new Date(clock(options)).toISOString(),
    stale: false
  }
  for (const row of all(first(root, 'nrc-skill-source-section'), 'nrc-skill-source-row')) {
    const pet = first(row, 'nrc-skill-source-pet')
    const entry = {
      ...person(label(pet), label(first(row, 'nrc-skill-source-subtitle'))),
      url: link(pet, base),
      icon: icon(first(row, 'nrc-skill-source-avatar'), base),
      condition: label(first(row, 'nrc-skill-source-topic'))
    }
    if (!row.closed || !entry.name || !entry.url || !entry.condition) throw new Error('Incomplete skill stone source')
    parsed.stoneSources.push(entry)
  }
  parsed.stoneSources = unique(parsed.stoneSources, item => item.url + '\0' + item.condition)
  for (const card of all(root, 'nrc-skill-pet-card')) {
    const source = card.attrs['data-skill-source']
    if (!card.closed || !Object.hasOwn(parsed.learners, source)) throw new Error('Incomplete skill learning source')
    const level = label(first(card, 'nrc-skill-pet-level')).match(/^(?:Lv\.?\s*)?(\d+)(?:\s*级)?$/i)?.[1] || ''
    const entry = {
      ...person(label(first(card, 'nrc-skill-pet-name')), label(first(card, 'nrc-skill-pet-subtitle'))),
      number: label(first(card, 'nrc-skill-pet-number')).replace(/^NO\.?\s*/i, ''),
      url: link(first(card, 'nrc-skill-pet-link'), base),
      icon: icon(first(card, 'nrc-skill-pet-avatar'), base),
      types: [...new Set(all(first(card, 'nrc-skill-pet-types'), 'nrc-skill-type-chip').map(typeText).filter(Boolean))],
      level,
      source
    }
    if (!entry.name || !entry.url) throw new Error('Incomplete skill learner')
    parsed.learners[source].push(entry)
  }
  for (const source of Object.keys(parsed.learners)) parsed.learners[source] = unique(parsed.learners[source], item => item.url + '\0' + item.displayName + '\0' + item.source)
  parsed.learnerTotal = learningSection ? unique(Object.values(parsed.learners).flat(), item => item.url + '\0' + item.displayName).length : null
  const total = first(root, 'nrc-skill-total')
  const filters = all(root, 'nrc-skill-source-filter')
  if (total || filters.length) {
    const totalMatch = label(total).match(/(?:^|\D)(\d+)(?:\D|$)/)
    const declared = new Map(filters.map(filter => [filter.attrs['data-skill-filter'], label(first(filter, 'nrc-skill-filter-count'))]))
    if (!learningSection || !totalMatch || Number(totalMatch[1]) !== Object.values(parsed.learners).flat().length ||
      Object.entries(parsed.learners).some(([source, entries]) => !/^\d+$/.test(declared.get(source) || '') || Number(declared.get(source)) !== entries.length)) {
      throw new Error('Incomplete skill learner counts')
    }
  }
  if (!validSkill(parsed) || (skill.name && norm(parsed.name) !== norm(skill.name))) throw new Error('Invalid or empty skill detail')
  return parsed
}

function snapshot() {
  if (!bundled) bundled = JSON.parse(readFileSync(SNAPSHOT, 'utf8'))
  return bundled
}
export function searchSkills(keyword, skills = snapshot().skills) {
  const query = norm(keyword)
  if (!query) return []
  return skills.filter(skill => [skill.name, skill.description, ...(skill.tags || [])].some(value => norm(value).includes(query)))
    .sort((a, b) => Number(norm(b.name) === query) - Number(norm(a.name) === query))
}
export function findSkill(keyword, skills = snapshot().skills) {
  const query = norm(keyword)
  if (!query) return { skill: null, candidates: [] }
  const exact = skills.filter(skill => norm(skill.name) === query)
  const candidates = exact.length ? exact : skills.filter(skill => norm(skill.name).includes(query))
  return candidates.length === 1 ? { skill: candidates[0], candidates: [] } : { skill: null, candidates }
}
function clock(options) {
  const now = typeof options.now === 'function' ? options.now() : options.now ?? Date.now()
  const value = now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : Number(now)
  if (!Number.isFinite(value)) throw new Error('Invalid now option')
  return value
}
const cacheRoot = options => path.resolve(options.cacheDir || DEFAULT_CACHE)
const digest = value => createHash('sha256').update(value).digest('hex')
const validSkill = skill => !!skill && ['id', 'name', 'type', 'category', 'power', 'energy', 'description', 'season', 'icon', 'url'].every(key => typeof skill[key] === 'string') && ['name', 'type', 'category', 'power', 'energy', 'description', 'url'].every(key => skill[key].trim()) && Array.isArray(skill.tags) && skill.tags.every(tag => typeof tag === 'string')
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const validCatalog = data => !!data && validTime(data.fetchedAt) && Array.isArray(data.skills) && data.skills.length > 0 && data.skills.every(validSkill)
function validDetail(data, skill) {
  if (!(validSkill(data) && validTime(data.fetchedAt) && data.url === skill.url && (!skill.name || norm(data.name) === norm(skill.name)) &&
    typeof data.learningAvailable === 'boolean' && Array.isArray(data.relatedMechanics) && Array.isArray(data.stoneSources) &&
    ['default', 'blood', 'stone'].every(source => Array.isArray(data.learners?.[source])) &&
    Object.entries(data.learners).every(([source, entries]) => ['default', 'blood', 'stone', 'legendary'].includes(source) && Array.isArray(entries) && entries.every(item => item && item.source === source && typeof item.url === 'string' && item.url && typeof item.displayName === 'string' && typeof item.level === 'string')))) return false
  if (data.schemaVersion !== DETAIL_SCHEMA_VERSION && data.learnerTotal == null) return true
  const forms = unique(Object.values(data.learners).flat(), item => item.url + '\0' + item.displayName)
  if (!data.learningAvailable) return Object.hasOwn(data, 'learnerTotal') && data.learnerTotal === null && forms.length === 0
  return Number.isInteger(data.learnerTotal) && data.learnerTotal >= 0 && forms.length === data.learnerTotal
}
function fresh(data, now) {
  const age = now - Date.parse(data.fetchedAt)
  return age >= 0 && age < TTL
}
async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}
async function atomicWrite(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try { await fs.writeFile(tmp, data); await fs.rename(tmp, file) }
  finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
}
function fetcherId(fetcher) {
  if (typeof fetcher !== 'function') throw new Error('Fetch is unavailable')
  if (!fetcherIds.has(fetcher)) fetcherIds.set(fetcher, ++nextFetcherId)
  return fetcherIds.get(fetcher)
}
function merged(key, task) {
  if (inflight.has(key)) return inflight.get(key)
  const pending = Promise.resolve().then(task).finally(() => inflight.delete(key))
  inflight.set(key, pending)
  return pending
}
function trustedPage(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'wiki.biligame.com' && !url.port && !url.username && !url.password && url.pathname.startsWith('/nrc/')
  } catch { return false }
}
function trustedImage(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'patchwiki.biligame.com' && !url.port && !url.username && !url.password && url.pathname.startsWith('/images/nrc/') && /\.(?:png|jpe?g|gif|webp)$/i.test(url.pathname)
  } catch { return false }
}
async function readBody(response, limit, binary) {
  if (Number(response.headers?.get?.('content-length')) > limit) throw new Error('Response is too large')
  if (response.body?.getReader) {
    const reader = response.body.getReader()
    const parts = []
    let length = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > limit) { await reader.cancel().catch(() => {}); throw new Error('Response is too large') }
        parts.push(Buffer.from(value))
      }
    } finally { reader.releaseLock() }
    const buffer = Buffer.concat(parts)
    return binary ? buffer : buffer.toString('utf8')
  }
  const data = binary ? Buffer.from(await response.arrayBuffer()) : await response.text()
  if (Buffer.byteLength(data) > limit) throw new Error('Response is too large')
  return data
}
async function request(url, options, binary = false) {
  const fetcher = options.fetcher || globalThis.fetch
  const controller = new AbortController()
  const requestedTimeout = Number(options.timeoutMs ?? (binary ? 10000 : 15000))
  const timeout = Number.isFinite(requestedTimeout) ? Math.max(1, Math.min(requestedTimeout, 30000)) : 15000
  let timer
  const expired = new Promise((resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('Skill request timed out')) }, timeout)
  })
  const work = async () => {
    const response = await fetcher(binary ? url : wikiRequestUrl(url), { signal: controller.signal, redirect: 'error', headers: { 'User-Agent': binary ? 'rocom-plugin skill-dex' : WIKI_USER_AGENT, Accept: binary ? 'image/png,image/jpeg,image/gif,image/webp' : 'application/json' } })
    if (!response?.ok) throw new Error('HTTP ' + (response?.status ?? 'error'))
    const validate = binary ? trustedImage : trustedPage
    if (response.redirected || (response.url && !validate(response.url))) throw new Error('Untrusted response URL')
    if (binary) {
      const type = response.headers?.get?.('content-type')?.split(';')[0].trim().toLowerCase()
      if (type && !['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream'].includes(type)) throw new Error('Unsupported image type')
    }
    const body = await readBody(response, binary ? 5 * 1024 * 1024 : 10 * 1024 * 1024, binary)
    return binary ? body : wikiResponseHtml(body, url)
  }
  try { return await Promise.race([work(), expired]) }
  finally { clearTimeout(timer); controller.abort() }
}

export async function getSkillCatalog(options = {}) {
  const file = path.join(cacheRoot(options), 'catalog.json')
  const now = clock(options)
  const saved = await readJson(file)
  const old = validCatalog(saved) ? saved : snapshot()
  if (!validCatalog(old)) throw new Error('Invalid bundled skill catalog')
  if (!options.forceRefresh && !options.refresh && fresh(old, now)) return structuredClone({ skills: old.skills, fetchedAt: old.fetchedAt, stale: false })
  const fetcher = options.fetcher || globalThis.fetch
  const key = 'catalog:' + file + ':' + fetcherId(fetcher)
  const result = await merged(key, async () => {
    try {
      const html = await request(CATALOG_URL, options)
      const skills = parseSkillCatalog(html)
      const data = { source: CATALOG_URL, fetchedAt: new Date(clock(options)).toISOString(), skills }
      if (!validCatalog(data)) throw new Error('Invalid or empty skill catalog')
      await atomicWrite(file, JSON.stringify(data))
      return { skills: data.skills, fetchedAt: data.fetchedAt, stale: false }
    } catch { return { skills: old.skills, fetchedAt: old.fetchedAt, stale: true } }
  })
  return structuredClone(result)
}
export async function getSkillDetail(skill, options = {}) {
  if (typeof skill === 'string') skill = findSkill(skill).skill
  if (!skill?.url || !trustedPage(skill.url)) throw new Error('Invalid skill URL')
  skill = { ...skill, url: absolute(skill.url) }
  const file = path.join(cacheRoot(options), 'details', digest(skill.url) + '.json')
  const saved = await readJson(file)
  const old = validDetail(saved, skill) ? saved : null
  if (old?.schemaVersion === DETAIL_SCHEMA_VERSION && !options.forceRefresh && !options.refresh && fresh(old, clock(options))) return { ...old, stale: false }
  const fetcher = options.fetcher || globalThis.fetch
  const key = 'detail:' + file + ':' + fetcherId(fetcher)
  const result = await merged(key, async () => {
    try {
      const html = await request(skill.url, options)
      const data = parseSkillDetail(html, skill, options)
      if (!validDetail(data, skill)) throw new Error('Invalid skill detail')
      await atomicWrite(file, JSON.stringify(data))
      return data
    } catch (error) {
      if (old) return { ...old, stale: true }
      throw error
    }
  })
  return structuredClone(result)
}
function imageExtension(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png'
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return '.jpg'
  if (/^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))) return '.gif'
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return '.webp'
  return ''
}
export async function cachedSkillImage(url, options = {}) {
  if (!trustedImage(url)) return ''
  url = new URL(url).href
  const prefix = path.join(cacheRoot(options), 'images', digest(url))
  try {
    for (const ext of ['.png', '.jpg', '.gif', '.webp']) {
      try {
        const buffer = await fs.readFile(prefix + ext)
        if (buffer.length <= 5 * 1024 * 1024 && imageExtension(buffer) === ext) return pathToFileURL(prefix + ext).href
      } catch {}
    }
    const fetcher = options.fetcher || globalThis.fetch
    return await merged('image:' + prefix + ':' + fetcherId(fetcher), async () => {
      try {
        const buffer = await request(url, options, true)
        const ext = imageExtension(buffer)
        if (!ext) return ''
        const file = prefix + ext
        await atomicWrite(file, buffer)
        return pathToFileURL(file).href
      } catch { return '' }
    })
  } catch { return '' }
}
