import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseCalendarImageUrl, getActivityCalendar } from '../models/activity-calendar.js'

const PAGE = '<section class="part-4"><source srcset="https://game.gtimg.cn/images/rocom/act/a20260706preview/web/part4/20261026/card.avif" type="image/avif"><img class="picture-inner" src="https://game.gtimg.cn/images/rocom/act/a20260706preview/web/part4/20261026/card.png" alt="part4-title"></section>'
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64, 1)])

const reply = (body, status = 200, type = 'text/html') => new Response(body, { status, headers: { 'content-type': type } })

test('从官网首页优先解析出活动日历 png 地址', () => {
  assert.equal(
    parseCalendarImageUrl(PAGE),
    'https://game.gtimg.cn/images/rocom/act/a20260706preview/web/part4/20261026/card.png'
  )
  // 只有相对路径时补齐到 gtimg
  assert.equal(
    parseCalendarImageUrl('<img src="/images/rocom/act/x/web/part4/20261101/card.png">'),
    'https://game.gtimg.cn/images/rocom/act/x/web/part4/20261101/card.png'
  )
})

test('页面缺少日历图或为空时明确报错', () => {
  assert.throws(() => parseCalendarImageUrl('<html><body>维护中</body></html>'), /未找到活动日历图片/)
  assert.throws(() => parseCalendarImageUrl(''), /官网页面为空/)
  assert.throws(() => parseCalendarImageUrl(null), /官网页面为空/)
})

test('不可信的图片域名被拒绝', () => {
  assert.throws(() => parseCalendarImageUrl('<img src="https://evil.test/images/rocom/act/x/part4/card.png">'), /不可信/)
})

test('成功下载后写入缓存，12 小时内不再请求网络', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-calendar-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let calls = 0
  const fetcher = async url => { calls++; return String(url).endsWith('.png') ? reply(PNG, 200, 'image/png') : reply(PAGE) }

  const first = await getActivityCalendar({ dataRoot: root, fetcher })
  assert.equal(first.ok, true)
  assert.equal(first.stale, false)
  assert.equal(calls, 2)
  assert.equal(fs.statSync(first.path).size, PNG.length)
  assert.ok(first.imageUrl.endsWith('/card.png'))

  const second = await getActivityCalendar({ dataRoot: root, fetcher })
  assert.equal(second.ok, true)
  assert.equal(second.path, first.path)
  assert.equal(calls, 2)
})

test('官网改版换了图片地址后会被重新解析', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-calendar-move-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const oldPage = PAGE
  const newPage = PAGE.replaceAll('20261026', '20261120')
  let page = oldPage
  const fetcher = async url => { return String(url).endsWith('.png') ? reply(PNG, 200, 'image/png') : reply(page) }

  const first = await getActivityCalendar({ dataRoot: root, fetcher })
  assert.ok(first.imageUrl.includes('20261026'))

  page = newPage
  const second = await getActivityCalendar({ dataRoot: root, fetcher, force: true })
  assert.ok(second.imageUrl.includes('20261120'))
  assert.notEqual(second.path, first.path)
})

test('刷新失败时回退上次缓存的图并标记 stale', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-calendar-stale-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const good = async url => (String(url).endsWith('.png') ? reply(PNG, 200, 'image/png') : reply(PAGE))
  const first = await getActivityCalendar({ dataRoot: root, fetcher: good })

  const offline = async () => { throw new Error('network down') }
  const stale = await getActivityCalendar({ dataRoot: root, fetcher: offline, force: true })
  assert.equal(stale.ok, true)
  assert.equal(stale.stale, true)
  assert.equal(stale.path, first.path)
  assert.match(stale.reason, /network down/)
})

test('无缓存且网络失败时不返回图片', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-calendar-empty-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const result = await getActivityCalendar({ dataRoot: root, fetcher: async () => { throw new Error('offline') } })
  assert.equal(result.ok, false)
  assert.match(result.reason, /offline/)
  assert.equal(fs.existsSync(path.join(root, 'activity_calendar')), false)
})

test('返回内容不是图片时不写入缓存', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-calendar-bad-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const fetcher = async url => (String(url).endsWith('.png') ? reply('<html>验证页</html>', 200, 'image/png') : reply(PAGE))
  const result = await getActivityCalendar({ dataRoot: root, fetcher })
  assert.equal(result.ok, false)
  assert.match(result.reason, /不是图片/)
})

test('HTTP 错误与超限响应都不覆盖已有缓存', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocom-calendar-guard-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const good = async url => (String(url).endsWith('.png') ? reply(PNG, 200, 'image/png') : reply(PAGE))
  const first = await getActivityCalendar({ dataRoot: root, fetcher: good })

  for (const bad of [
    async url => (String(url).endsWith('.png') ? reply('', 500) : reply(PAGE)),
    async url => (String(url).endsWith('.png') ? reply(PNG, 200, 'image/png') : reply('', 503))
  ]) {
    const result = await getActivityCalendar({ dataRoot: root, fetcher: bad, force: true })
    assert.equal(result.ok, true)
    assert.equal(result.stale, true)
    assert.equal(result.path, first.path)
  }
})
