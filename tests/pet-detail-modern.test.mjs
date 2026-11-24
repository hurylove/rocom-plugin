import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { register } from 'node:module'
import { channel } from 'node:diagnostics_channel'
import { parsePetDetail, findPet, findPetByNumber, searchPets, petIndexSize, getPetDetail, buildPetDexData, cachedImage, skillLearningLabel, PET_DETAIL_PARSE_VERSION } from '../models/pet-dex.js'
import { wikiRequestUrl, WIKI_USER_AGENT } from '../models/wiki.js'

const cases = [{"name":"迪莫","file":"pet-modern-dimo.html","skillHash":"af695000d39d83dd3f81dec220a1b3c5077a3a4a0720f950d91f0dca0ebb020f","branchHash":"74e5f250acf321690e83bbc88707168edd63ee942a3b703d53af41ece6951105","stats":[{"name":"生命","value":120},{"name":"物攻","value":80},{"name":"魔攻","value":80},{"name":"物防","value":105},{"name":"魔防","value":105},{"name":"速度","value":92}],"pills":[{"key":"身高","value":"0.54~0.78M"},{"key":"体重","value":"5.5~7KG"},{"key":"星光值","value":"80"},{"key":"回顾","value":"6000"},{"key":"蛋组","value":"未发现"}],"skills":53,"sourceCounts":{"level":19,"machine":16,"blood":18},"bytes":43698},{"name":"雪绒鸟（本来的样子）","file":"pet-modern-snow-original.html","skillHash":"18781e6905f02b82b57ccf176727b928f4ee2c493f29e260885da6f7f857236e","branchHash":"1688e155966d9f89e770e07ebabcce469324bd9e11dfa51c9693946cf6a98797","stats":[{"name":"生命","value":54},{"name":"物攻","value":77},{"name":"魔攻","value":33},{"name":"物防","value":65},{"name":"魔防","value":44},{"name":"速度","value":69}],"pills":[{"key":"身高","value":"0.38~0.51M"},{"key":"体重","value":"2.77~4.5KG"},{"key":"星光值","value":"16"},{"key":"回顾","value":"1200"},{"key":"蛋组","value":"天空组"}],"skills":48,"sourceCounts":{"level":13,"machine":17,"blood":18},"bytes":38296},{"name":"雪绒鸟（春天的样子）","file":"pet-modern-snow-spring.html","skillHash":"29f787ad0054f582a2544c61af1c02e475cc0a826d4e0c345df2c68abf476181","branchHash":"1688e155966d9f89e770e07ebabcce469324bd9e11dfa51c9693946cf6a98797","stats":[{"name":"生命","value":56},{"name":"物攻","value":77},{"name":"魔攻","value":26},{"name":"物防","value":58},{"name":"魔防","value":49},{"name":"速度","value":69}],"pills":[{"key":"身高","value":"0.38~0.51M"},{"key":"体重","value":"2.77~4.5KG"},{"key":"星光值","value":"16"},{"key":"回顾","value":"1200"},{"key":"蛋组","value":"天空组"}],"skills":48,"sourceCounts":{"level":13,"machine":17,"blood":18},"bytes":38693},{"name":"西瓜虫","file":"pet-modern-watermelon.html","skillHash":"c8b27c5c830a8f25621efb020b453c03f919f86b7633819ab8dcff993768e6dc","branchHash":"ac59066bc551ba54c4168e0c91bdfdb45b5e497df434acc6c4aed9a436da9f2c","stats":[{"name":"生命","value":86},{"name":"物攻","value":50},{"name":"魔攻","value":100},{"name":"物防","value":61},{"name":"魔防","value":103},{"name":"速度","value":64}],"pills":[{"key":"身高","value":"0.21~0.33M"},{"key":"体重","value":"0.6~1.5KG"},{"key":"蛋组","value":"昆虫组 / 植物组"}],"skills":44,"sourceCounts":{"level":13,"machine":13,"blood":18},"bytes":34498}]
const fixtures = new Map(cases.map(item => [item.name, fs.readFileSync(new URL('./fixtures/' + item.file, import.meta.url), 'utf8')]))
const dimo = fixtures.get('迪莫')
const pet = findPet('迪莫')
const canonical = 'https://wiki.biligame.com' + pet.page
const legacy = fs.readFileSync(new URL('./fixtures/pet-dimo.html', import.meta.url), 'utf8')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-pet-modern-test-'))
const nativeFetch = globalThis.fetch
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl+9wAAAABJRU5ErkJggg==', 'base64')
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const keys = ['name', 'type', 'cat', 'power', 'source', 'cost', 'level', 'desc']
const dataURL = source => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
const appURL = new URL('../apps/pet-dex.js', import.meta.url).href
const modelURL = new URL('../models/pet-dex.js?modern-isolated-app', import.meta.url).href
const state = { renders: [], image: { type: 'image', data: 'isolated-render' } }
globalThis.__petDetailModernState = state
const appRoot = path.join(root, 'app')
const bindings = {
  [modelURL]: { '../components/paths.js': dataURL('export const dataDir = ' + JSON.stringify(appRoot)), '../components/logger.js': dataURL('export default { w() {} };') },
  [appURL]: { '../models/pet-dex.js': modelURL, '../components/index.js': dataURL("export class BaseApp { constructor(options) { Object.assign(this, options) } async checkGroup() { return true } args(e, prefix) { return String(e.msg || \"\").replace(prefix, \"\").trim().split(/\\s+/).filter(Boolean) } } export const log = { w() {} };"), '../render/pet-dex-renderer.js': dataURL("export async function renderPetDex(data) { const state = globalThis.__petDetailModernState; state.renders.push(data); return state.image; }") }
}
register(dataURL('const bindings = ' + JSON.stringify(bindings) + '; export function resolve(specifier, context, nextResolve) { const url = bindings[context.parentURL]?.[specifier]; return url ? { url, shortCircuit: true } : nextResolve(specifier, context); }'), import.meta.url)
const { RocomPetDex } = await import(appURL)
after(() => { globalThis.fetch = nativeFetch; delete globalThis.__petDetailModernState; fs.rmSync(root, { recursive: true, force: true }) })
async function withFetch(fetcher, action) { const previous = globalThis.fetch; globalThis.fetch = fetcher; try { return await action() } finally { globalThis.fetch = previous } }
const cacheFile = (dataRoot, item = pet) => path.join(dataRoot, 'pet_dex_pages', item.id + '.json')
function writeCache(dataRoot, value, item = pet) { const file = cacheFile(dataRoot, item); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); return file }
function api(html = dimo, title = '迪莫') { return JSON.stringify({ parse: { title, text: { '*': html } } }) }
function apiResponse(headers = {}) {
  const response = new Response(api(), { headers: { 'content-type': 'application/json', ...headers } })
  Object.defineProperty(response, 'url', { value: wikiRequestUrl(canonical) })
  return response
}


for (const item of cases) {
  test(item.name + ' modern fields, six stats, all skills and evolution stay exact', () => {
    const detail = parsePetDetail(fixtures.get(item.name), { pet: findPet(item.name) })
    assert.deepEqual(detail.stats, item.stats)
    assert.deepEqual(detail.pills, item.pills)
    assert.equal(detail.skills.length, item.skills)
    assert.equal(hash(detail.skills.map(skill => keys.map(key => skill[key]))), item.skillHash)
    assert.equal(hash(detail.branches), item.branchHash)
    for (const source of ['level', 'machine', 'blood']) assert.equal(detail.skills.filter(skill => skill.source === source).length, item.sourceCounts[source])
    assert.ok(detail.skills.every(skill => skill.learning))
    assert.equal(detail.parseVersion, PET_DETAIL_PARSE_VERSION)
    const app = new RocomPetDex()
    const text = app.detailText(findPet(item.name), detail)
    assert.ok(text.includes('自学 · Lv.1'))
    assert.ok(text.includes('技能石'))
    assert.ok(text.includes('普通血脉 · Lv.15'))
  })
}

test('modern base fields own their multi-class label/value despite reordering or absence', () => {
  const html = '<div class="sd-p-page"><div class="sd-p-section">' +
    '<div class="sd-p-facts"><div class="sd-p-fact extra"><div class="sd-p-value sd-p-value-icon"><span>6000</span></div><div class="sd-p-label other">回顾</div></div>' +
    '<div class="sd-p-fact"><div class="sd-p-label">星光值</div></div>' +
    '<div class="sd-p-fact sd-p-fact-wide"><div class="sd-p-label">蛋组</div><div class="sd-p-value">未发现</div></div></div>' +
    '<div class="sd-p-measures"><div class="sd-p-measure"><div class="sd-p-measure-value">0.54M</div><div class="sd-p-measure-label">身高</div></div></div></div>' +
    '<div class="sd-p-section"><div class="sd-p-fact"><div class="sd-p-label">能耗</div><div class="sd-p-value">999</div></div></div></div>'
  assert.deepEqual(parsePetDetail(html).pills, [{ key: '身高', value: '0.54M' }, { key: '回顾', value: '6000' }, { key: '蛋组', value: '未发现' }])
})

test('no star or recall fields means legal absence, not zero or egg group remapping', () => {
  const detail = parsePetDetail(fixtures.get('西瓜虫'))
  assert.deepEqual(detail.pills.map(pill => pill.key), ['身高', '体重', '蛋组'])
  assert.ok(!detail.pills.some(pill => ['星光值', '回顾'].includes(pill.key)))
  assert.deepEqual(parsePetDetail('', null).stats, [])
})

test('legacy roco skills preserve labels without LV skill-stone or false self-learn', () => {
  const detail = parsePetDetail(legacy, { pet })
  assert.equal(detail.stats.length, 6)
  assert.ok(detail.skills.length >= 50)
  assert.equal(skillLearningLabel(detail.skills.find(skill => skill.name === '气泡')), '技能石')
  assert.equal(skillLearningLabel(detail.skills.find(skill => skill.name === '星星撞击')), '血脉·普通')
  assert.equal(skillLearningLabel({ source: 'machine', level: '技能石' }), '技能石')
  assert.equal(skillLearningLabel({ source: 'blood', level: 'LV血脉·草' }), '血脉·草')
  assert.equal(skillLearningLabel({ source: 'level', level: '8' }), '自学 · Lv.8')
  assert.equal(skillLearningLabel({ source: 'event', level: '8' }), 'Lv.8')
  assert.equal(skillLearningLabel({ source: 'event', learning: '任务奖励 · Lv.8', level: '8' }), '任务奖励 · Lv.8')
  assert.equal(skillLearningLabel({ source: 'machine', level: '' }), '技能石')
})

test('legacy cache with known bad pills upgrades once, then valid version hits TTL', async () => {
  const dataRoot = path.join(root, 'upgrade')
  const old = { ...parsePetDetail(dimo, { pet }), parseVersion: 1, pills: [{ key: '星光值', value: '未发现' }], fetchedAt: new Date().toISOString() }
  const file = writeCache(dataRoot, old)
  let requests = 0
  const fetcher = async url => { assert.equal(url, canonical); requests++; return api() }
  const detail = await getPetDetail(pet, { dataRoot, fetcher })
  assert.equal(requests, 1)
  assert.deepEqual(detail.pills, cases[0].pills)
  assert.equal(detail.sourceUrl, canonical)
  assert.equal(detail.parseVersion, PET_DETAIL_PARSE_VERSION)
  assert.equal(JSON.parse(fs.readFileSync(file)).parseVersion, PET_DETAIL_PARSE_VERSION)
  assert.deepEqual(await getPetDetail(pet, { dataRoot, fetcher: async () => { throw new Error('must hit cache') } }), detail)
  const expired = { ...detail, fetchedAt: new Date(Date.now() - 8 * 86400000).toISOString() }
  writeCache(dataRoot, expired)
  await getPetDetail(pet, { dataRoot, fetcher })
  await getPetDetail(pet, { dataRoot, fetcher, force: true })
  assert.equal(requests, 3)
})

test('old cache refresh failure stays unavailable and disk content is untouched', async () => {
  const dataRoot = path.join(root, 'upgrade-failure')
  const file = writeCache(dataRoot, { ...parsePetDetail(dimo, { pet }), parseVersion: 1, pills: [{ key: '星光值', value: '天空组' }] })
  const before = fs.readFileSync(file, 'utf8')
  await assert.rejects(getPetDetail(pet, { dataRoot, fetcher: async () => { throw new Error('HTTP 567') } }), error => error.code === 'PET_DETAIL_UPGRADE_REQUIRED' && error.message.includes('HTTP 567'))
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})

test('future, expired, corrupted, missing-learning and wrongly mapped caches are refreshed', async () => {
  const good = { ...parsePetDetail(dimo, { pet }), sourceUrl: canonical, fetchedAt: new Date().toISOString() }
  const variants = [
    { ...good, fetchedAt: new Date(Date.now() + 86400000).toISOString() },
    { ...good, pills: [{ key: '星光值', value: '未发现' }] },
    { ...good, skills: good.skills.map(({ learning, ...skill }) => skill) },
    { ...good, stats: [null, null, null, null, null, null] },
    { ...good, skills: [null] },
    { ...good, pills: [null] },
    { ...good, branches: [null] },
    { ...good, sourceUrl: 'https://wiki.biligame.com/nrc/wrong' }
  ]
  for (const [index, cached] of variants.entries()) {
    const dataRoot = path.join(root, 'invalid-cache-' + index)
    writeCache(dataRoot, cached)
    let requests = 0
    const result = await getPetDetail(pet, { dataRoot, fetcher: async () => { requests++; return api() } })
    assert.equal(requests, 1)
    assert.deepEqual(result.pills, cases[0].pills)
  }
})

test('invalid JSON, API error, wrong page, Lua and challenge HTML do not create cache', async () => {
  const bodies = [
    '{not json',
    JSON.stringify({ error: { code: 'missingtitle' } }),
    api(dimo, '西瓜虫'),
    api('', '迪莫'),
    fixtures.get('西瓜虫'),
    '<title>西瓜虫</title>' + dimo,
    dimo + '<div class="error">Lua error in module</div>',
    '<html><title></title><script>challenge()</script></html>',
    '<html>generic page</html>'
  ]
  for (const [index, body] of bodies.entries()) {
    const dataRoot = path.join(root, 'bad-page-' + index)
    await assert.rejects(getPetDetail(pet, { dataRoot, fetcher: async () => body }))
    assert.ok(!fs.existsSync(cacheFile(dataRoot)))
  }
})

test('default request uses frozen standard API with canonical source and abort signal', async () => {
  const dataRoot = path.join(root, 'default-request')
  await withFetch(async (url, options) => {
    assert.equal(String(url), wikiRequestUrl(canonical))
    assert.equal(options.headers['User-Agent'], WIKI_USER_AGENT)
    assert.ok(options.signal instanceof AbortSignal)
    return apiResponse()
  }, async () => {
    const result = await getPetDetail(pet, { dataRoot })
    assert.equal(result.sourceUrl, canonical)
    assert.deepEqual(result.pills, cases[0].pills)
  })
})

test('HTTP 567 and timeout reject without writing or replacing an expired cache', async () => {
  const dataRoot = path.join(root, 'http-failure')
  await withFetch(async () => new Response('<script>challenge()</script>', { status: 567 }), async () => assert.rejects(getPetDetail(pet, { dataRoot }), /HTTP 567/))
  assert.ok(!fs.existsSync(cacheFile(dataRoot)))
  const file = writeCache(dataRoot, { ...parsePetDetail(dimo, { pet }), sourceUrl: canonical, fetchedAt: new Date(Date.now() - 8 * 86400000).toISOString() })
  const before = fs.readFileSync(file, 'utf8')
  await withFetch((url, { signal }) => new Promise((resolve, reject) => {
    const keepAlive = setTimeout(() => reject(new Error('abort signal did not fire')), 1000)
    signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason) }, { once: true })
  }), async () => assert.rejects(getPetDetail(pet, { dataRoot, timeoutMs: 5 }), error => error.name === 'TimeoutError'))
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})

test('image I/O and renderer payload are isolated and retain labels and both arts', async () => {
  const dataRoot = path.join(root, 'images')
  const item = findPet('西瓜虫')
  let requests = 0
  const imageFetcher = async url => { assert.ok([item.artNormal, item.artShiny].includes(String(url))); requests++; return new Response(png) }
  const detail = parsePetDetail(fixtures.get('西瓜虫'), { pet: item })
  const data = await buildPetDexData(item, detail, { dataRoot, imageFetcher })
  assert.ok(data.artNormal.startsWith('file:') && data.artShiny.startsWith('file:'))
  assert.notEqual(data.artNormal, data.artShiny)
  assert.equal(data.stats.length, 6)
  assert.equal(data.skills.length, 44)
  assert.equal(data.skills.find(skill => skill.source === 'level').learning, '自学 · Lv.1')
  assert.equal(data.skills.find(skill => skill.source === 'machine').learning, '技能石')
  assert.equal(data.skills.find(skill => skill.source === 'blood').learning, '普通血脉 · Lv.15')
  assert.ok(data.branches[0].conns.includes('Lv.33'))
  await cachedImage(item.artNormal, { dataRoot, fetcher: imageFetcher })
  assert.equal(requests, 2)
  assert.equal(fs.readdirSync(path.join(dataRoot, 'pet_images')).length, 2)
})

test('app picture and text carry real learning labels; stale-upgrade failure is explicit', async () => {
  const app = new RocomPetDex()
  const replies = []
  const event = { reply: async value => { replies.push(value); return true } }
  await withFetch(async url => {
    if (String(url) === wikiRequestUrl(canonical)) return apiResponse()
    if (String(url) === pet.artNormal) return new Response(png)
    throw new Error('Unexpected request ' + url)
  }, async () => {
    await app.renderDetail(event, pet)
    assert.deepEqual(replies, [state.image])
    assert.ok(state.renders.at(-1).skills.some(skill => skill.learning === '技能石'))
    state.image = null
    await app.renderDetail(event, pet)
    assert.ok(replies.at(-1).includes('普通血脉 · Lv.15'))
    assert.ok(replies.at(-1).includes('气泡（技能石）'))
  })
  writeCache(appRoot, { ...parsePetDetail(dimo, { pet }), parseVersion: 1, pills: [{ key: '星光值', value: '未发现' }] })
  await withFetch(async () => { throw new Error('HTTP 567') }, async () => { await app.renderDetail(event, pet); assert.ok(replies.at(-1).includes('暂不可提供校正后的详情')) })
})

test('template CSS and current 665 snapshot lookup contracts stay frozen', () => {
  const template = fs.readFileSync(new URL('../resources/pet-dex.html', import.meta.url), 'utf8')
  const css = template.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\r\n/g, '\n')
  assert.equal(createHash("sha256").update(css).digest("hex"), "8cc9cc8ac51222fc5e1d11921b8adbdce8c686740638f2633f102add05fad272")
  assert.ok(template.includes('<span class="lv">{{s.learning}}</span>'))
  assert.ok(!template.includes('LV{{s.level}}'))
  assert.equal(petIndexSize(), 665)
  assert.equal(searchPets('雪绒鸟').length, 4)
  assert.equal(findPetByNumber('018').total, 4)
  assert.equal(findPet('雪绒鸟春天').formLabel, '春天的样子')
  for (const [number, name, id] of [["494","呆呆铃","pet_000711"],["495","跳跳铃","pet_000712"],["496","铃兰夫人","pet_000713"]]) {
    const pet = findPetByNumber(number)
    assert.equal(pet?.id, id)
    assert.equal(pet.name, name)
    assert.equal(findPet(name)?.id, id)
    assert.deepEqual(searchPets(name).map(hit => hit.id), [id])
  }
})

test('A declared source fields and card counts detect emptied current cache', async context => {
  const dataRoot = path.join(root, 'A-truncated')
  let requests = 0
  const fetcher = async () => { requests++; return dimo }
  await getPetDetail(pet, { dataRoot, fetcher })
  const file = cacheFile(dataRoot)
  const cached = JSON.parse(fs.readFileSync(file, 'utf8'))
  cached.pills = []
  cached.skills = []
  fs.writeFileSync(file, JSON.stringify(cached))
  requests = 0
  const detail = await getPetDetail(pet, { dataRoot, fetcher })
  context.diagnostic(JSON.stringify({ case: 'A', afterPills: detail.pills.length, afterSkills: detail.skills.length, refetchCalls: requests }))
  assert.equal(requests, 1)
  assert.equal(detail.pills.length, 5)
  assert.equal(detail.skills.length, 53)
  assert.deepEqual(detail.sourceShape.fields, ['身高', '体重', '星光值', '回顾', '蛋组'])
  assert.equal(detail.sourceShape.skills, 53)
  for (const mutate of [value => { delete value.sourceShape }, value => { delete value.sourceShape.fields }, value => { value.branches = [] }]) {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    mutate(value)
    fs.writeFileSync(file, JSON.stringify(value))
    requests = 0
    await getPetDetail(pet, { dataRoot, fetcher })
    assert.equal(requests, 1)
  }
})

test('A genuine source absence stays cacheable without inventing missing fields', async () => {
  const html = dimo.split("\n").filter(line => !line.startsWith('<div class="sd-p-measures"') && !line.startsWith('<div class="sd-p-facts"') && !line.startsWith('<div class="sd-p-skill-card"')).join("\n")
  const dataRoot = path.join(root, 'A-source-empty')
  const detail = await getPetDetail(pet, { dataRoot, fetcher: async () => html })
  assert.deepEqual(detail.pills, [])
  assert.deepEqual(detail.skills, [])
  assert.deepEqual(detail.sourceShape.fields, [])
  assert.equal(detail.sourceShape.skills, 0)
  assert.deepEqual(await getPetDetail(pet, { dataRoot, fetcher: async () => { throw new Error('legal empty cache should hit') } }), detail)
})

test('B matching API title cannot hide explicit conflicting body form', async context => {
  const summer = findPet('雪绒鸟（夏天的样子）')
  const spring = fixtures.get('雪绒鸟（春天的样子）')
  const dataRoot = path.join(root, 'B-conflict')
  let result, error
  try { result = await getPetDetail(summer, { dataRoot, fetcher: async () => api(spring, '雪绒鸟（夏天的样子）') }) } catch (caught) { error = caught }
  context.diagnostic(JSON.stringify({ case: 'B', accepted: Boolean(result), error: error?.message }))
  assert.ok(error?.message.includes('form'))
  assert.ok(!fs.existsSync(cacheFile(dataRoot, summer)))
})

test('B number, form label and active option are explicit identity signals', async () => {
  for (const name of ['雪绒鸟（本来的样子）', '雪绒鸟（春天的样子）']) {
    const item = findPet(name)
    const detail = await getPetDetail(item, { dataRoot: path.join(root, 'B-valid-' + item.id), fetcher: async () => api(fixtures.get(name), decodeURIComponent(item.page.slice(5))) })
    assert.equal(detail.sourceIdentity.number, '018')
    assert.equal(detail.sourceIdentity.name, '雪绒鸟')
    assert.deepEqual(detail.sourceIdentity.formLabels, [item.formLabel])
    assert.deepEqual(detail.sourceIdentity.currentForms, [item.formLabel])
    assert.equal(detail.identityVerification.form, 'verified')
  }
  const spring = fixtures.get('雪绒鸟（春天的样子）')
  const target = findPet('雪绒鸟（春天的样子）')
  const wrongOption = spring.replace('sd-p-form-option is-current">春天的样子', 'sd-p-form-option is-current">夏天的样子')
  await assert.rejects(getPetDetail(target, { dataRoot: path.join(root, 'B-option'), fetcher: async () => api(wrongOption, '雪绒鸟（春天的样子）') }), /form/)
  await assert.rejects(getPetDetail(pet, { dataRoot: path.join(root, 'B-number'), fetcher: async () => api(dimo.replace('sd-p-number">001', 'sd-p-number">018')) }), /number/)
  const withoutPicker = spring.split("\n").filter(line => !line.startsWith('<div class="sd-p-form-picker"')).join("\n")
  const unmarked = await getPetDetail(target, { dataRoot: path.join(root, 'B-unmarked'), fetcher: async () => api(withoutPicker, '雪绒鸟（春天的样子）') })
  assert.equal(unmarked.identityVerification.form, 'not-provided')
  assert.deepEqual(unmarked.sourceIdentity.formLabels, [])
  const old = await getPetDetail(pet, { dataRoot: path.join(root, 'B-legacy'), fetcher: async () => legacy })
  assert.equal(old.identityVerification.form, 'not-provided')
})

test('B explicit name-prefixed main/lord labels compare declared form kind', async () => {
  const detail = await getPetDetail(pet, { dataRoot: path.join(root, 'B-named-main'), fetcher: async () => api() })
  assert.deepEqual(detail.sourceIdentity.formLabels, ['迪莫 · 本来的样子'])
  assert.equal(detail.identity.form, '本来的样子')
  assert.equal(detail.identityVerification.form, 'verified')
  for (const wrong of ['圣光迪莫 · 本来的样子', '迪莫 · 首领形态']) {
    await assert.rejects(getPetDetail(pet, { dataRoot: path.join(root, 'B-named-wrong-' + wrong), fetcher: async () => api(dimo.replaceAll('迪莫 · 本来的样子', wrong)) }))
  }
})

test('B source-only unsupported form kinds remain explicit rather than falsely verified', async () => {
  const target = { ...pet, form: 'regional', formLabel: '' }
  const detail = await getPetDetail(target, { dataRoot: path.join(root, 'B-source-only'), fetcher: async () => api() })
  assert.deepEqual(detail.sourceIdentity.formLabels, ['迪莫 · 本来的样子'])
  assert.equal(detail.identityVerification.name, 'verified')
  assert.equal(detail.identityVerification.number, 'verified')
  assert.equal(detail.identityVerification.form, 'not-comparable')
})

test('C failed partial writes preserve old bytes, clear tmp, and tolerate absent logger', async context => {
  const dataRoot = path.join(root, 'C-atomic')
  await getPetDetail(pet, { dataRoot, fetcher: async () => dimo })
  const file = cacheFile(dataRoot)
  const before = fs.readFileSync(file)
  const pages = path.dirname(file)
  const originalWrite = fs.writeFileSync
  const previousLogger = globalThis.logger
  delete globalThis.logger
  let result, error
  fs.writeFileSync = (target, ...args) => {
    if (path.dirname(String(target)) === pages) { originalWrite(target, ''); throw new Error('disk full') }
    return originalWrite(target, ...args)
  }
  try { result = await getPetDetail(pet, { dataRoot, fetcher: async () => dimo, force: true }) } catch (caught) { error = caught }
  finally { fs.writeFileSync = originalWrite; if (previousLogger === undefined) delete globalThis.logger; else globalThis.logger = previousLogger }
  const preserved = fs.readFileSync(file).equals(before)
  const temporary = fs.readdirSync(pages).filter(name => name.endsWith('.tmp'))
  context.diagnostic(JSON.stringify({ case: 'C', returnedValid: Boolean(result), oldBytesPreserved: preserved, afterBytes: fs.statSync(file).size, tmpFiles: temporary.length, error: error?.message }))
  assert.ifError(error)
  assert.equal(result.pills.length, 5)
  assert.ok(preserved)
  assert.deepEqual(temporary, [])
})

test('C atomic replacement failure also leaves old bytes and no temp files', async () => {
  const dataRoot = path.join(root, 'C-rename')
  await getPetDetail(pet, { dataRoot, fetcher: async () => dimo })
  const file = cacheFile(dataRoot)
  const before = fs.readFileSync(file)
  const originalRename = fs.renameSync
  let renameCalls = 0
  fs.renameSync = (source, target) => { if (String(target) === file) { renameCalls++; throw new Error('rename denied') } return originalRename(source, target) }
  try { await getPetDetail(pet, { dataRoot, fetcher: async () => dimo, force: true }) } finally { fs.renameSync = originalRename }
  assert.equal(renameCalls, 1)
  assert.ok(fs.readFileSync(file).equals(before))
  assert.ok(!fs.readdirSync(path.dirname(file)).some(name => name.endsWith('.tmp')))
})

test('D rejects redirected/untrusted final URLs before body or cache', async context => {
  const dataRoot = path.join(root, 'D-redirect')
  let init, result, error, bodyReads = 0
  await withFetch(async (url, options) => { init = options; return { ok: true, status: 200, redirected: true, url: 'https://evil.test/api', text: async () => { bodyReads++; return api() } } }, async () => {
    try { result = await getPetDetail(pet, { dataRoot }) } catch (caught) { error = caught }
  })
  context.diagnostic(JSON.stringify({ case: 'D', accepted: Boolean(result), redirect: init?.redirect || null, bodyReads, error: error?.message }))
  assert.ok(error)
  assert.equal(init.redirect, 'error')
  assert.equal(bodyReads, 0)
  assert.ok(!fs.existsSync(cacheFile(dataRoot)))
  for (const url of ['', null, 'https://evil.test/api', 'http://wiki.biligame.com/nrc/api.php', 'https://wiki.biligame.com/other/api.php']) {
    await withFetch(async () => ({ ok: true, status: 200, redirected: false, url, text: async () => api() }), async () => assert.rejects(getPetDetail(pet, { dataRoot })))
  }
})

test('D missing final URL is not assumed trustworthy, even for a native Response test double', async () => {
  const dataRoot = path.join(root, 'D-missing-url')
  await withFetch(async () => new Response(api(), { headers: { 'content-type': 'application/json' } }), async () => assert.rejects(getPetDetail(pet, { dataRoot }), /Untrusted Wiki response URL/))
  assert.ok(!fs.existsSync(cacheFile(dataRoot)))
})

test('D bounded header/stream/text size and body type reject without cache', async () => {
  const scenarios = [
    { response: () => apiResponse({ 'content-length': '999999' }), limit: 128 },
    { response: () => apiResponse(), limit: 128 },
    { response: () => ({ ok: true, status: 200, redirected: false, url: wikiRequestUrl(canonical), headers: new Headers({ 'content-type': 'application/json' }), text: async () => api() }), limit: 128 },
    { response: () => apiResponse({ 'content-type': 'text/html' }), limit: 4000000 },
    { response: () => ({ ok: true, status: 200, url: wikiRequestUrl(canonical), text: async () => ({ wrong: 'body type' }) }), limit: 4000000 }
  ]
  for (const [index, scenario] of scenarios.entries()) {
    const dataRoot = path.join(root, 'D-size-' + index)
    await withFetch(async () => scenario.response(), async () => assert.rejects(getPetDetail(pet, { dataRoot, maxResponseBytes: scenario.limit })))
    assert.ok(!fs.existsSync(cacheFile(dataRoot)))
  }
})

test('D whole fetch/body deadline covers providers that ignore abort', async () => {
  for (const kind of ['fetch', 'text', 'stream', 'custom-fetcher']) {
    const dataRoot = path.join(root, 'D-timeout-' + kind)
    let cancelled = false
    const response = { ok: true, status: 200, redirected: false, url: wikiRequestUrl(canonical), headers: new Headers({ 'content-type': 'application/json' }), text: () => new Promise(() => {}) }
    if (kind === 'stream') response.body = new ReadableStream({ pull() { return new Promise(() => {}) }, cancel() { cancelled = true } })
    const started = Date.now()
    await withFetch(() => kind === 'fetch' ? new Promise(() => {}) : Promise.resolve(response), async () => assert.rejects(getPetDetail(pet, { dataRoot, timeoutMs: 10, ...(kind === 'custom-fetcher' ? { fetcher: () => new Promise(() => {}) } : {}) }), error => error.name === 'TimeoutError'))
    assert.ok(Date.now() - started < 1000)
    if (kind === 'stream') assert.ok(cancelled)
    assert.ok(!fs.existsSync(cacheFile(dataRoot)))
  }
})

test('live default global fetch getPetDetail uses only temporary dataRoot', { skip: process.env.ROCOM_PET_LIVE !== '1' }, async context => {
  assert.equal(globalThis.fetch, nativeFetch)
  const requests = []
  const statuses = []
  const onRequest = ({ request }) => requests.push(String(request.origin) + request.path)
  const onHeaders = ({ response }) => statuses.push(response.statusCode)
  const requestChannel = channel('undici:request:create')
  const responseChannel = channel('undici:request:headers')
  requestChannel.subscribe(onRequest)
  responseChannel.subscribe(onHeaders)
  try {
    const detail = await getPetDetail(pet, { dataRoot: path.join(root, 'live-default') })
    assert.deepEqual(detail.pills, cases[0].pills)
    assert.equal(detail.stats.length, 6)
    assert.equal(detail.skills.length, 53)
    assert.equal(detail.sourceUrl, canonical)
    assert.ok(requests.some(url => url === wikiRequestUrl(canonical)))
    assert.ok(statuses.includes(200))
    context.diagnostic(JSON.stringify({ requests, statuses, sourceUrl: detail.sourceUrl, pills: detail.pills, parseVersion: detail.parseVersion }))
  } finally { requestChannel.unsubscribe(onRequest); responseChannel.unsubscribe(onHeaders) }
})
