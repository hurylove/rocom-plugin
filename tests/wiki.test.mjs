import test from 'node:test'
import assert from 'node:assert/strict'
import { WIKI_USER_AGENT, wikiRequestUrl, wikiResponseHtml, wikiPageTitle } from '../models/wiki.js'

const page = title => 'https://wiki.biligame.com/nrc/' + encodeURIComponent(title)
const html = '<div class="mw-parser-output"><div class="sd-page">正文</div></div>'
const body = (title, text = html) => JSON.stringify({ parse: { title, text: { '*': text } } })

test('canonical Wiki page requests use the public parse API and the original title', () => {
  const url = new URL(wikiRequestUrl(page('技能图鉴') + '#内容'))
  assert.equal(url.origin + url.pathname, 'https://wiki.biligame.com/nrc/api.php')
  assert.equal(url.searchParams.get('action'), 'parse')
  assert.equal(url.searchParams.get('prop'), 'text')
  assert.equal(url.searchParams.get('format'), 'json')
  assert.equal(url.searchParams.get('page'), '技能图鉴')
  assert.equal(url.hash, '')
})

test('index.php titles and underscore-normalized MediaWiki titles are supported', () => {
  const url = new URL(wikiRequestUrl('https://wiki.biligame.com/nrc/index.php?title=' + encodeURIComponent('雪绒鸟（春天的样子）')))
  assert.equal(url.searchParams.get('page'), '雪绒鸟（春天的样子）')
  assert.equal(new URL(wikiRequestUrl(page('主_系'))).searchParams.get('page'), '主 系')
  assert.equal(wikiResponseHtml(body('主 系'), page('主_系')), html)
})

test('page URL allowlist rejects external hosts, credentials, ports and API self-requests', () => {
  for (const url of [
    'http://wiki.biligame.com/nrc/技能图鉴',
    'https://evil.test/nrc/技能图鉴',
    'https://wiki.biligame.com.evil.test/nrc/技能图鉴',
    'https://user:password@wiki.biligame.com/nrc/技能图鉴',
    'https://wiki.biligame.com:8443/nrc/技能图鉴',
    'https://wiki.biligame.com/other/技能图鉴',
    'https://wiki.biligame.com/nrc/api.php?action=parse',
    'https://wiki.biligame.com/nrc/index.php',
    'https://wiki.biligame.com/nrc/',
    'not a URL'
  ]) assert.throws(() => wikiRequestUrl(url), /Wiki/)
})

test('the shared User-Agent matches the verified public Wiki API client', () => {
  assert.equal(WIKI_USER_AGENT, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
})

test('valid MediaWiki parse JSON exposes the page HTML without the JSON wrapper', () => {
  assert.equal(wikiResponseHtml(body('迪莫'), page('迪莫')), html)
  assert.equal(wikiResponseHtml(JSON.stringify({ parse: { title: '迪莫', text: html } }), page('迪莫')), html)
})

test('legacy HTML fetcher fixtures remain compatible without changing consumer validation', () => {
  assert.equal(wikiResponseHtml(html, page('迪莫')), html)
  assert.equal(wikiResponseHtml('<html>empty shell</html>', page('迪莫')), '<html>empty shell</html>')
})

test('API missingtitle and other errors are not passed to page parsers', () => {
  assert.throws(() => wikiResponseHtml(JSON.stringify({ error: { code: 'missingtitle' } }), page('活动档案')), /missingtitle/)
})

test('wrong titles, malformed API data and empty page bodies are rejected', () => {
  assert.throws(() => wikiResponseHtml(body('抓挠'), page('打喷嚏')), /title mismatch/)
  for (const value of [body('迪莫', ''), body('迪莫', ' '), JSON.stringify({ parse: { title: '迪莫' } })]) {
    assert.throws(() => wikiResponseHtml(value, page('迪莫')), /empty Wiki/)
  }
  assert.throws(() => wikiResponseHtml('{}', page('迪莫')), /title mismatch/)
  assert.throws(() => wikiResponseHtml('{broken', page('迪莫')), /Invalid Wiki API/)
  assert.throws(() => wikiResponseHtml(null, page('迪莫')), /response body/)
})

test('canonical Wiki page titles distinguish same-name trait entries', () => {
  assert.equal(wikiPageTitle(page('游戏的本质（滴溜豚）')), '游戏的本质（滴溜豚）')
  assert.equal(wikiPageTitle(page('游戏的本质（滴廿豚）')), '游戏的本质（滴廿豚）')
})

test('canonical title extraction keeps MediaWiki normalization and ignores section anchors', () => {
  assert.equal(wikiPageTitle(page('主_系') + '#效果'), '主 系')
  assert.equal(wikiPageTitle('https://wiki.biligame.com/nrc/index.php?title=' + encodeURIComponent('游戏的本质（滴溜豚）')), '游戏的本质（滴溜豚）')
})

test('canonical title extraction retains the shared page URL allowlist', () => {
  assert.throws(() => wikiPageTitle('https://evil.test/nrc/游戏的本质'), /Untrusted/)
  assert.throws(() => wikiPageTitle('https://wiki.biligame.com/nrc/api.php?action=parse'), /Invalid/)
})
