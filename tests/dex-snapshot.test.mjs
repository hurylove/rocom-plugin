import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseSkillCatalog, searchSkills, findSkill, getSkillCatalog } from '../models/skill-dex.js'
import { parseTraitCatalog, searchTraits, findTrait, getTraitCatalog } from '../models/trait-dex.js'
import { wikiPageTitle, wikiRequestUrl } from '../models/wiki.js'

const [skillText, traitText, oldSkillHtml, oldTraitHtml, currentSkillHtml, currentTraitHtml] = await Promise.all([
  fs.readFile(new URL('../models/skill-dex-data.json', import.meta.url), 'utf8'),
  fs.readFile(new URL('../models/trait-dex-data.json', import.meta.url), 'utf8'),
  fs.readFile(new URL('./fixtures/skill-catalog.html', import.meta.url), 'utf8'),
  fs.readFile(new URL('./fixtures/trait-catalog.html', import.meta.url), 'utf8'),
  fs.readFile(new URL('./fixtures/skill-current-catalog.html', import.meta.url), 'utf8'),
  fs.readFile(new URL('./fixtures/trait-current-catalog.html', import.meta.url), 'utf8')
])
const skillSnapshot = JSON.parse(skillText)
const traitSnapshot = JSON.parse(traitText)
const oldSkills = parseSkillCatalog(oldSkillHtml)
const oldTraits = parseTraitCatalog(oldTraitHtml)

test('synced snapshot wrappers record public API capture provenance and preserve field types', () => {
  for (const [snapshot, field, count, title] of [[skillSnapshot, 'skills', 608, '技能图鉴'], [traitSnapshot, 'traits', 260, '特性图鉴']]) {
    assert.deepEqual(Object.keys(snapshot).sort(), ['source', 'fetchedAt', 'provenance', field].sort())
    assert.equal(wikiPageTitle(snapshot.source), title)
    assert.ok(snapshot.provenance.includes(wikiRequestUrl(snapshot.source)))
    assert.ok(snapshot.provenance.includes('HTTP 200')); assert.ok(snapshot.provenance.includes('title=' + title))
    assert.match(snapshot.provenance, /parse HTML SHA-256=[a-f0-9]{64}/)
    assert.ok(Number.isFinite(Date.parse(snapshot.fetchedAt))); assert.ok(Date.parse(snapshot.fetchedAt) <= Date.now())
    assert.equal(snapshot[field].length, count); assert.equal(new Set(snapshot[field].map(item => item.url)).size, count)
    for (const item of snapshot[field]) {
      for (const [key, value] of Object.entries(item)) {
        if (key === 'tags') assert.ok(Array.isArray(value) && value.every(tag => typeof tag === 'string'))
        else assert.equal(typeof value, 'string', field + '.' + key)
      }
    }
  }
})

test('synced complete data matches current catalog fixtures while preserving every legacy URI', () => {
  assert.deepEqual(skillSnapshot.skills, parseSkillCatalog(currentSkillHtml))
  assert.deepEqual(traitSnapshot.traits, parseTraitCatalog(currentTraitHtml))
  assert.equal(oldSkills.length, 579); assert.equal(oldTraits.length, 243)
  for (const [old, current, added] of [[oldSkills, skillSnapshot.skills, 29], [oldTraits, traitSnapshot.traits, 17]]) {
    const oldUrls = new Set(old.map(item => item.url)); const currentUrls = new Set(current.map(item => item.url))
    assert.ok(old.every(item => currentUrls.has(item.url)), 'no legacy URI is dropped')
    assert.equal(current.filter(item => !oldUrls.has(item.url)).length, added)
  }
})

test('new skill and trait names are available from bundled offline search and lookup', () => {
  const beforeSkills = JSON.stringify(skillSnapshot.skills); const beforeTraits = JSON.stringify(traitSnapshot.traits)
  assert.equal(searchSkills('外附传播').length, 1); assert.equal(findSkill('外附传播').skill.name, '外附传播')
  assert.equal(searchTraits('深层侵蚀').length, 1); assert.equal(findTrait('深层侵蚀').trait.name, '深层侵蚀')
  assert.equal(searchSkills('外附传播', oldSkills).length, 0); assert.equal(searchTraits('深层侵蚀', oldTraits).length, 0)
  assert.equal(JSON.stringify(skillSnapshot.skills), beforeSkills); assert.equal(JSON.stringify(traitSnapshot.traits), beforeTraits)
})

test('same-name traits keep real base names and select each full Wiki page name exactly', () => {
  const matches = searchTraits('游戏的本质')
  assert.equal(matches.length, 2); assert.equal(new Set(matches.map(item => item.url)).size, 2)
  assert.ok(matches.every(item => item.name === '游戏的本质' && item.type === '毒' && item.secondaryType === '幻'))
  const base = findTrait('游戏的本质'); assert.equal(base.trait, null); assert.equal(base.candidates.length, 2)
  for (const item of matches) {
    const title = wikiPageTitle(item.url)
    assert.match(title, /^游戏的本质（滴(?:溜|廿)豚）$/)
    assert.equal(findTrait(title).trait.url, item.url)
    assert.equal(findTrait(title.replace(/（/g, '(').replace(/）/g, ')')).trait.url, item.url)
    assert.equal(findTrait(title).trait.description, item.description)
  }
  assert.ok(matches.some(item => item.description.includes('1~6')))
  assert.ok(matches.some(item => item.description.includes('1~20')))
})

test('fresh bundled catalogs need no fetch while explicit legacy disk caches retain their older counts', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'rocom-dex-snapshot-test-'))
  t.after(async () => { await fs.rm(temp, { recursive: true, force: true }); await assert.rejects(fs.access(temp)) })
  for (const [snapshot, field, old, getter] of [[skillSnapshot, 'skills', oldSkills, getSkillCatalog], [traitSnapshot, 'traits', oldTraits, getTraitCatalog]]) {
    const now = Date.parse(snapshot.fetchedAt) + 1000
    const emptyDir = path.join(temp, field, 'empty'); const oldDir = path.join(temp, field, 'old')
    await fs.mkdir(emptyDir, { recursive: true }); await fs.mkdir(oldDir, { recursive: true })
    let calls = 0
    const offline = async () => { calls++; return new Response('blocked', { status: 567 }) }
    const fresh = await getter({ cacheDir: emptyDir, now, fetcher: offline })
    assert.equal(fresh[field].length, snapshot[field].length); assert.equal(fresh.stale, false); assert.equal(calls, 0)
    const fallback = await getter({ cacheDir: emptyDir, now, forceRefresh: true, fetcher: offline })
    assert.equal(fallback[field].length, snapshot[field].length); assert.equal(fallback.stale, true)
    assert.deepEqual(await fs.readdir(emptyDir), [])
    const oldFile = path.join(oldDir, 'catalog.json')
    const stored = JSON.stringify({ source: snapshot.source, fetchedAt: snapshot.fetchedAt, [field]: old }); await fs.writeFile(oldFile, stored)
    const cached = await getter({ cacheDir: oldDir, now, fetcher: offline })
    assert.equal(cached[field].length, old.length); assert.equal(cached.stale, false)
    const oldFallback = await getter({ cacheDir: oldDir, now, forceRefresh: true, fetcher: offline })
    assert.equal(oldFallback[field].length, old.length); assert.equal(oldFallback.stale, true)
    assert.equal(await fs.readFile(oldFile, 'utf8'), stored)
  }
})
