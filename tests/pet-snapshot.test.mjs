import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { findPet, findPetByNumber, searchPets, petIndexSize, getPetDetail } from '../models/pet-dex.js'
import { getSeasonData } from '../models/season-shiny.js'
import { WIKI_USER_AGENT, wikiRequestUrl, wikiResponseHtml, wikiPageTitle } from '../models/wiki.js'

const sourceCapture = {"canonical":"https://wiki.biligame.com/nrc/%E7%B2%BE%E7%81%B5%E5%9B%BE%E9%89%B4","request":"https://wiki.biligame.com/nrc/api.php?action=parse&prop=text&format=json&page=%E7%B2%BE%E7%81%B5%E5%9B%BE%E9%89%B4","title":"精灵图鉴","capturedAt":"2026-11-24T10:26:00.913Z","htmlSha256":"f852c49338bdd1134b08a80562a6aaecd4807a02778f3e7b7f17334c3d3aa0a1","cards":665,"numbers":496,"shiny":243,"old662Sha256":"cdc3ebfd647b2295063fe3fd7cb8eead241abfc429e150ce6fee41f5072d6427"}
const expectedNew = [{"id":"pet_000711","number":"494","form":"main","shiny":true,"season":"S5","types":["萌","草"],"name":"呆呆铃","formLabel":"","artNormal":"https://patchwiki.biligame.com/images/nrc/d/d4/m2paulx7gda9n7uy684bqzeytzcjvcc.png","artShiny":"https://patchwiki.biligame.com/images/nrc/1/13/ada5n1mcihx7foh8ibq4g15i7ngm51d.png","page":"/nrc/%E5%91%86%E5%91%86%E9%93%83"},{"id":"pet_000712","number":"495","form":"main","shiny":true,"season":"S5","types":["萌","草"],"name":"跳跳铃","formLabel":"","artNormal":"https://patchwiki.biligame.com/images/nrc/6/64/m48t5963ucbot1wi7j5c1hut4e3te21.png","artShiny":"https://patchwiki.biligame.com/images/nrc/6/64/caeygpmx97tvasmot2730icy4hu941t.png","page":"/nrc/%E8%B7%B3%E8%B7%B3%E9%93%83"},{"id":"pet_000713","number":"496","form":"main","shiny":true,"season":"S5","types":["萌","草"],"name":"铃兰夫人","formLabel":"","artNormal":"https://patchwiki.biligame.com/images/nrc/a/a2/he7y3g2xfazw684toaylew2edehmm4b.png","artShiny":"https://patchwiki.biligame.com/images/nrc/b/b0/hdovcxv5pq8nyylnwy3n9g9d1081qco.png","page":"/nrc/%E9%93%83%E5%85%B0%E5%A4%AB%E4%BA%BA"}]
const sourceS5Positions = [{"id":"pet_000060","season":"S5","shiny":true,"stage":"1","position":"initial|final"},{"id":"pet_000401","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000402","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000188","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000331","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000555","season":"S5","shiny":true,"stage":"","position":""},{"id":"pet_000186","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000187","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000327","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000328","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000705","season":"S5","shiny":false,"stage":"","position":""},{"id":"pet_000074","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000075","season":"S5","shiny":true,"stage":"2","position":""},{"id":"pet_000076","season":"S5","shiny":true,"stage":"3","position":"final"},{"id":"pet_000706","season":"S5","shiny":false,"stage":"","position":""},{"id":"pet_000308","season":"S5","shiny":true,"stage":"1","position":"initial|final"},{"id":"pet_000390","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000391","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000590","season":"S5","shiny":true,"stage":"","position":""},{"id":"pet_000638","season":"S5","shiny":false,"stage":"1","position":"initial|"},{"id":"pet_000639","season":"S5","shiny":false,"stage":"2","position":"final"},{"id":"pet_000640","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000641","season":"S5","shiny":true,"stage":"2","position":""},{"id":"pet_000642","season":"S5","shiny":true,"stage":"3","position":"final"},{"id":"pet_000643","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000644","season":"S5","shiny":true,"stage":"2","position":""},{"id":"pet_000645","season":"S5","shiny":true,"stage":"3","position":"final"},{"id":"pet_000646","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000647","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000648","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000649","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000650","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000651","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000652","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000653","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000654","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000655","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000656","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000657","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000658","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000659","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000660","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000661","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000662","season":"S5","shiny":true,"stage":"2","position":"final"},{"id":"pet_000710","season":"S5","shiny":false,"stage":"1","position":"initial|final"},{"id":"pet_000714","season":"S5","shiny":false,"stage":"","position":""},{"id":"pet_000711","season":"S5","shiny":true,"stage":"1","position":"initial|"},{"id":"pet_000712","season":"S5","shiny":true,"stage":"2","position":""},{"id":"pet_000713","season":"S5","shiny":true,"stage":"3","position":"final"}]
const expectedNewDetails = [{"name":"铃兰夫人","number":"496","stats":[{"name":"生命","value":136},{"name":"物攻","value":46},{"name":"魔攻","value":110},{"name":"物防","value":81},{"name":"魔防","value":115},{"name":"速度","value":60}],"pills":[{"key":"身高","value":"1.75~2.6M"},{"key":"体重","value":"50~70KG"},{"key":"蛋组","value":"植物组 / 拟人组"}],"skills":44},{"name":"跳跳铃","number":"495","stats":[{"name":"生命","value":109},{"name":"物攻","value":37},{"name":"魔攻","value":88},{"name":"物防","value":65},{"name":"魔防","value":92},{"name":"速度","value":48}],"pills":[{"key":"身高","value":"0.72~1.25M"},{"key":"体重","value":"21~35.8KG"},{"key":"蛋组","value":"植物组 / 拟人组"}],"skills":44},{"name":"呆呆铃","number":"494","stats":[{"name":"生命","value":82},{"name":"物攻","value":27},{"name":"魔攻","value":66},{"name":"物防","value":49},{"name":"魔防","value":69},{"name":"速度","value":36}],"pills":[{"key":"身高","value":"0.4~0.56M"},{"key":"体重","value":"1.9~3.83KG"},{"key":"蛋组","value":"植物组 / 拟人组"}],"skills":44}]
const fields = ['id', 'number', 'form', 'shiny', 'season', 'types', 'name', 'formLabel', 'artNormal', 'artShiny', 'page']
const pets = JSON.parse(fs.readFileSync(new URL('../models/pet-dex-data.json', import.meta.url), 'utf8'))
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
const newIds = new Set(expectedNew.map(pet => pet.id))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-pet-snapshot-test-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))

function syncDecode(value){return String(value||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&nbsp;/g,' ').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n)));}
function syncTree(html){const stack=[],nodes=[];for(const match of html.matchAll(/<\/?div\b[^>]*>/gi)){if(!match[0].startsWith('</')){const attrs=Object.fromEntries([...match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m=>[m[1],syncDecode(m[2]??m[3])]));const node={attrs,classes:(attrs.class||'').split(/\s+/),start:match.index,from:match.index+match[0].length,end:html.length};stack.push(node);nodes.push(node);}else{const node=stack.pop();if(node)node.end=match.index;}}const has=(node,c)=>node.classes.includes(c);const inside=(node,c)=>nodes.find(other=>other.start>=node.from&&other.end<=node.end&&has(other,c));const text=node=>node?syncDecode(html.slice(node.from,node.end).replace(/<[^>]+>/g,'')).trim():'';return{nodes,has,inside,text};}
function parseCatalog(html) {
  const body = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  const dom = syncTree(body)
  const cards = dom.nodes.filter(node => dom.has(node, 'npc-card'))
  return cards.map(node => {
    const raw = body.slice(node.from, node.end)
    const image = className => { const child = dom.inside(node, className); return child ? syncDecode(body.slice(child.from, child.end).match(/<img\b[^>]*\bsrc="([^"]+)"/i)?.[1] || '') : '' }
    const page = syncDecode(raw.match(/<span class="npc-card-target">[\s\S]*?<a[^>]*href="([^"]+)"/)?.[1] || '')
    const pet = { id: node.attrs['data-id'], number: node.attrs['data-number'], form: node.attrs['data-form'], shiny: node.attrs['data-shiny'] === 'yes', season: node.attrs['data-season'], types: (node.attrs['data-type'] || '').split('|').filter(Boolean), name: dom.text(dom.inside(node, 'npc-name')), formLabel: dom.text(dom.inside(node, 'npc-form')), artNormal: image('npc-art-normal'), artShiny: image('npc-art-shiny'), page }
    assert.ok(pet.id && pet.number && pet.name && pet.name !== '???' && pet.page && pet.artNormal && pet.types.length)
    assert.ok(!pet.shiny || pet.artShiny)
    return { pet, stage: node.attrs['data-stage'], position: node.attrs['data-position'] }
  })
}
const initialShiny = rows => rows.filter(row => row.season === 'S5' && row.shiny && row.position.split('|').includes('initial'))

test('snapshot keeps direct array root and exact original eleven-field schema', () => {
  assert.ok(Array.isArray(pets))
  assert.equal(pets.length, sourceCapture.cards)
  assert.equal(new Set(pets.map(pet => pet.number)).size, sourceCapture.numbers)
  assert.equal(pets.filter(pet => pet.shiny).length, sourceCapture.shiny)
  assert.equal(petIndexSize(), 665)
  assert.ok(pets.every(pet => JSON.stringify(Object.keys(pet)) === JSON.stringify(fields)))
  assert.equal(new Set(pets.map(pet => pet.id)).size, pets.length)
  assert.equal(new Set(pets.map(pet => pet.page)).size, pets.length)
})

test('all original 662 identities, ordering and every field retain their hash', () => {
  const existing = pets.filter(pet => !newIds.has(pet.id))
  assert.equal(existing.length, 662)
  assert.equal(hash(existing), sourceCapture.old662Sha256)
  assert.deepEqual(pets.slice(-3), expectedNew)
})

test('three new exact names IDs numbers types forms pages and both images resolve in fresh process', () => {
  for (const expected of expectedNew) {
    const pet = findPet(expected.name)
    assert.deepEqual(pet, expected)
    assert.equal(findPetByNumber(expected.number).id, expected.id)
    assert.deepEqual(searchPets(expected.name).map(pet => pet.id), [expected.id])
    assert.equal(wikiPageTitle('https://wiki.biligame.com' + pet.page), expected.name)
    assert.equal(pet.form, 'main')
    assert.equal(pet.formLabel, '')
    assert.deepEqual(pet.types, ['萌', '草'])
    assert.ok(pet.shiny && pet.artNormal && pet.artShiny && pet.artNormal !== pet.artShiny)
  }
})

test('S5 is the uniform source season/shiny/initial selection, stage confirms only new494', () => {
  const selected = initialShiny(sourceS5Positions)
  assert.equal(selected.length, 19)
  assert.ok(selected.every(row => row.stage === '1'))
  const expected = selected.map(row => { const pet = pets.find(pet => pet.id === row.id); return { number: pet.number, name: wikiPageTitle('https://wiki.biligame.com' + pet.page), types: pet.types, img: pet.artShiny } })
  assert.deepEqual(getSeasonData('S5').pets, expected)
  assert.deepEqual(selected.filter(row => newIds.has(row.id)).map(row => row.id), ['pet_000711'])
  assert.ok(!getSeasonData('S5').pets.some(pet => ['跳跳铃', '铃兰夫人'].includes(pet.name)))
})

test('source capture records real canonical title time and content hash outside array data', () => {
  assert.equal(sourceCapture.title, '精灵图鉴')
  assert.equal(wikiPageTitle(sourceCapture.canonical), sourceCapture.title)
  assert.equal(wikiRequestUrl(sourceCapture.canonical), sourceCapture.request)
  assert.ok(Number.isFinite(Date.parse(sourceCapture.capturedAt)))
  assert.match(sourceCapture.htmlSha256, /^[a-f0-9]{64}$/)
})

test('live current catalog matches every stored card and S5 uniform selection', { skip: process.env.ROCOM_PET_SNAPSHOT_LIVE !== '1' }, async context => {
  const response = await fetch(wikiRequestUrl(sourceCapture.canonical), { headers: { 'User-Agent': WIKI_USER_AGENT, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000) })
  assert.equal(response.status, 200)
  const raw = await response.text()
  const payload = JSON.parse(raw)
  assert.equal(payload.parse.title, '精灵图鉴')
  const html = wikiResponseHtml(raw, sourceCapture.canonical)
  const rows = parseCatalog(html)
  assert.deepEqual(rows.map(row => row.pet), pets)
  const selected = rows.filter(row => row.pet.season === 'S5' && row.pet.shiny && row.position.split('|').includes('initial'))
  assert.ok(selected.every(row => row.stage === '1'))
  assert.deepEqual(selected.map(row => ({ number: row.pet.number, name: wikiPageTitle('https://wiki.biligame.com' + row.pet.page), types: row.pet.types, img: row.pet.artShiny })), getSeasonData('S5').pets)
  context.diagnostic(JSON.stringify({ http: response.status, title: payload.parse.title, capturedAt: new Date().toISOString(), htmlSha256: hash(html), cards: rows.length, S5Initial: selected.length }))
})

test('live new three default getPetDetail requests have exact identities and parameters with only temporary I/O', { skip: process.env.ROCOM_PET_SNAPSHOT_LIVE !== '1' }, async context => {
  const requests = []
  const statuses = []
  const requestChannel = channel('undici:request:create')
  const responseChannel = channel('undici:request:headers')
  const onRequest = ({ request }) => requests.push(String(request.origin) + request.path)
  const onHeaders = ({ request, response }) => statuses.push({ url: String(request.origin) + request.path, http: response.statusCode })
  requestChannel.subscribe(onRequest)
  responseChannel.subscribe(onHeaders)
  try {
    await Promise.all(expectedNewDetails.map(async expected => {
      const pet = findPet(expected.name)
      const detail = await getPetDetail(pet, { dataRoot: path.join(root, 'new-default') })
      assert.equal(detail.sourceIdentity.name, expected.name)
      assert.equal(detail.sourceIdentity.number, expected.number)
      assert.equal(detail.identityVerification.name, 'verified')
      assert.equal(detail.identityVerification.number, 'verified')
      assert.deepEqual(detail.stats, expected.stats)
      assert.deepEqual(detail.pills, expected.pills)
      assert.equal(detail.skills.length, expected.skills)
      assert.equal(detail.sourceUrl, 'https://wiki.biligame.com' + pet.page)
      assert.ok(fs.existsSync(path.join(root, 'new-default', 'pet_dex_pages', pet.id + '.json')))
      assert.ok(requests.includes(wikiRequestUrl(detail.sourceUrl)))
      context.diagnostic(JSON.stringify({ name: expected.name, sourceUrl: detail.sourceUrl, fetchedAt: detail.fetchedAt, identity: detail.sourceIdentity, pills: detail.pills, stats: detail.stats, skills: detail.skills.length }))
    }))
    assert.equal(statuses.length, 3)
    assert.ok(statuses.every(result => result.http === 200))
    context.diagnostic(JSON.stringify({ requests, statuses, defaultGlobalFetch: true }))
  } finally { requestChannel.unsubscribe(onRequest); responseChannel.unsubscribe(onHeaders) }
})
