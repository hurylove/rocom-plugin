import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ACTIVITY_MODULES, parseLuaTable, parseActivityRegistry, readActivityRegistry, projectActivityOverview, resolveActivityCoverUrls, requestActivityImage } from '../models/activity-wiki.js'

const catalogText = fs.readFileSync(new URL('./fixtures/activity-catalog.lua', import.meta.url), 'utf8')
const indexText = fs.readFileSync(new URL('./fixtures/activity-index.lua', import.meta.url), 'utf8')
const encode = value => value == null ? 'nil' : typeof value === 'string' ? JSON.stringify(value) : typeof value !== 'object' ? String(value) : '{' + (Array.isArray(value) ? value.map(encode) : Object.entries(value).map(([k,v]) => '[' + JSON.stringify(k) + ']=' + encode(v))).join(',') + '}'
const now = new Date('2026-11-24T06:00:00Z')
function payload(catalog = catalogText, index = indexText, visibility = 'return {hidden_seasons={S5=false}}') {
  return { query: { pages: ACTIVITY_MODULES.map((title,i) => ({ title, revisions: [{ revid: 20015+i, timestamp: i === 2 ? '2026-11-18T18:09:40Z' : '2026-10-30T08:41:02Z', slots: { main: { contentmodel: 'Scribunto', content: [catalog,index,visibility][i] } } }] })) } }
}
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
function withWindow(start,end) { const raw = parseLuaTable(catalogText); raw.activity_15.window.start=start; raw.activity_15.window.end=end; return payload('return ' + encode(raw)) }

test('real structure validates records rather than scanning every window and retains nil/qualification', () => {
  const data = parseActivityRegistry(payload(), { now })
  assert.equal(data.source.registeredCount, 2); assert.equal(data.source.indexCount, 2)
  assert.equal(data.totalActive,0); assert.equal(data.totalUpcoming,0); assert.equal(data.totalPending,1)
  assert.equal(data.pending[0].title,'心意织礼'); assert.equal(data.pending[0].endAt,null)
  assert.ok(data.pending[0].conditions.includes('2026年5月21日4:00'))
  assert.ok(data.pending[0].rewards.includes('壁炉边伙伴兑换券 ×1'))
  assert.ok(data.pending[0].rewards.includes('包挂饰-神秘饼干 ×1'))
  assert.equal(data.source.dataVersionAt,'2026-10-30T08:41:02Z')
})
test('UTC+8 start/end, active expiry and exact 14-day upcoming boundary', () => {
  const time = new Date('2026-05-01T00:00:00+08:00')
  const active = parseActivityRegistry(withWindow('2026-04-30 04:00:00','2026-05-01 00:00:01'), { now: time })
  assert.equal(active.totalActive,1); assert.equal(active.active[0].startAt,'2026-04-29T20:00:00.000Z')
  assert.equal(parseActivityRegistry(withWindow('2026-04-30 04:00:00','2026-05-01 00:00:00'), { now: time }).totalActive,0)
  assert.equal(parseActivityRegistry(withWindow('2026-05-15 00:00:00','2026-05-16 00:00:00'), { now: time }).totalUpcoming,1)
  assert.equal(parseActivityRegistry(withWindow('2026-05-15 00:00:01','2026-05-16 00:00:00'), { now: time }).totalUpcoming,0)
})
test('unknown player activation time is pending, never permanent/active or invented from reward days', () => {
  const raw=parseLuaTable(catalogText); raw.activity_15.window={start:null,end:null,timezone:'UTC+8'}
  const data=parseActivityRegistry(payload('return ' + encode(raw)),{now})
  assert.equal(data.totalPending,2); assert.equal(data.totalActive,0)
  assert.ok(data.pending.every(r=>r.timingUnknown && r.endAt===null))
})
test('overview reward children and free/paid labels are preserved without double-counting stages', () => {
  const raw=parseLuaTable(catalogText)
  raw.activity_15.reward_overviews={free:[{name:'礼包',count:1,children:[{name:'国王球',count:3}]}],paid:[{name:'许愿星',count:6}]}
  const data=parseActivityRegistry(payload('return ' + encode(raw)),{now:new Date('2026-05-01T00:00:00Z')})
  assert.equal(data.active[0].rewards,'免费：礼包 ×1 · 国王球 ×3；付费：许愿星 ×6')
})
test('visibility filters registered rows but cannot create new time windows', () => {
  const result=parseActivityRegistry(payload(catalogText,indexText,'return {withheld_titles={["心意织礼"]=true}}'),{now})
  assert.equal(result.source.registeredCount,2); assert.equal(result.source.visibleCount,1); assert.equal(result.totalPending,0)
})
test('empty registry is legitimate and different from an API failure', async () => {
  const data=await readActivityRegistry({fetcher:async()=>json(payload('return {}','return {titles={},order={}}')),now})
  assert.equal(data.source.registeredCount,0); assert.equal(data.totalActive,0)
  const view=projectActivityOverview({updatedAt:now.toISOString(),source:data.source,records:[],active:[],upcoming:[]},{now})
  assert.equal(view.available,true); assert.ok(view.notice.includes('不代表游戏无活动'))
})
test('mismatched Index/title, missing module and invalid date fail closed', () => {
  assert.throws(()=>parseActivityRegistry(payload(catalogText,indexText.replace('心意织礼','错误名称'))),/错配/)
  const p=payload(); p.query.pages[0].title='模块:Wrong'; assert.throws(()=>parseActivityRegistry(p),/标题/)
  const absent=payload(); absent.query.pages.pop(); assert.throws(()=>parseActivityRegistry(absent),/缺失/)
  assert.throws(()=>parseActivityRegistry(withWindow('2026-02-30 00:00:00','2026-06-01 00:00:00')),/时间/)
  assert.throws(()=>parseActivityRegistry(withWindow('2026-06-01 00:00:00','2026-05-01 00:00:00')),/顺序/)
  assert.throws(()=>parseActivityRegistry(payload(catalogText,'return {titles={},order={}}')),/数量/)
})
test('static Lua grammar rejects expressions, trailing code, duplicate keys and prototype pollution', () => {
  for(const bad of ['return require("evil")','return {x=os.time()}','return {}; os.execute("evil")','return {x=1,x=2}','return {["__proto__"]={polluted=true}}','return {x=1+2}','return {x=function() end}']) assert.throws(()=>parseLuaTable(bad))
  assert.equal(parseLuaTable('return {note=[=[require is quoted data]=]}').note,'require is quoted data')
  assert.equal({}.polluted,undefined)
  assert.throws(()=>parseLuaTable('return {x="long"}',{maxString:3}),/字符串/)
  assert.throws(()=>parseLuaTable('return {{{{1}}}}',{maxDepth:2}),/规模/)
  assert.throws(()=>parseLuaTable('return {1,2,3}',{maxNodes:2}),/规模/)
  assert.throws(()=>parseLuaTable('return {}',{maxBytes:4}),/大小/)
})
test('API 567, JSON errors, untrusted redirects, oversized/slow streams never yield a registry', async () => {
  await assert.rejects(readActivityRegistry({fetcher:async()=>new Response('challenge',{status:567})}),/567/)
  await assert.rejects(readActivityRegistry({fetcher:async()=>json({error:{code:'missingtitle'}})}),/missingtitle/)
  await assert.rejects(readActivityRegistry({fetcher:async()=>new Response('',{status:302,headers:{location:'https://example.com/'}})}),/可信/)
  await assert.rejects(readActivityRegistry({fetcher:async()=>new Response('large',{headers:{'content-type':'application/json','content-length':'9000000'}})}),/大小/)
  await assert.rejects(readActivityRegistry({fetcher:async()=>json(payload()),maxResponseBytes:40}),/大小/)
  await assert.rejects(readActivityRegistry({fetcher:()=>new Promise(()=>{}),timeoutMs:5}),/超时/)
  const stream=new ReadableStream({pull(){}})
  await assert.rejects(readActivityRegistry({fetcher:async()=>new Response(stream,{headers:{'content-type':'application/json'}}),timeoutMs:5}),/超时/)
})
test('file URLs come only from checked imageinfo responses and binary type/signature is checked', async () => {
  const rows=[{coverFile:'Activity_Image_d30226ea70f6900c.png'}]
  const result=await resolveActivityCoverUrls(rows,{fetcher:async()=>json({query:{pages:[{title:'文件:Activity Image d30226ea70f6900c.png',imageinfo:[{url:'https://patchwiki.biligame.com/images/nrc/mock.png'}]}]}})})
  assert.equal(result.get(rows[0].coverFile),'https://patchwiki.biligame.com/images/nrc/mock.png')
  await assert.rejects(resolveActivityCoverUrls(rows,{fetcher:async()=>json({query:{pages:[{title:'文件:Other.png'}]}})}),/错配/)
  await assert.rejects(resolveActivityCoverUrls(rows,{fetcher:async()=>json({query:{pages:[{title:'文件:Activity Image d30226ea70f6900c.png',imageinfo:[{url:'https://example.com/a.png'}]}]}})}),/可信/)
  await assert.rejects(requestActivityImage('https://patchwiki.biligame.com/images/nrc/mock.png',{fetcher:async()=>new Response('not really an image but sufficiently long!',{headers:{'content-type':'image/png'}})}),/图片/)
})
test('invalid parsing limits cannot disable bounded static parsing',()=>{
  for(const key of ['maxBytes','maxNodes','maxDepth','maxString']) assert.throws(()=>parseLuaTable('return {}',{[key]:Infinity}),/限制/)
})
test('explicit ISO calendar rollover is rejected rather than creating a fake deadline',()=>{
  assert.throws(()=>parseActivityRegistry(withWindow('2026-02-30T04:00:00+08:00','2026-06-01 04:00:00')),/时间/)
  const p=payload();p.query.pages[0].revisions[0].timestamp='2026-02-30T04:00:00Z';assert.throws(()=>parseActivityRegistry(p),/版本/)
})
test('title identity must remain one-to-one and Lua reserved keys are not data syntax',()=>{
  const raw=parseLuaTable(catalogText),idx=parseLuaTable(indexText);raw.activity_15.page_title='心意织礼';idx.titles.activity_15='心意织礼'
  assert.throws(()=>parseActivityRegistry(payload('return '+encode(raw),'return '+encode(idx))),/不唯一/)
  assert.throws(()=>parseLuaTable('return {end=1}'),/保留字/)
  assert.throws(()=>parseActivityRegistry(payload(),{maxRecords:Infinity}),/限制/)
})
test('missing required Index.order is not misclassified as a legitimate empty registry',()=>{
  assert.throws(()=>parseActivityRegistry(payload('return {}','return {titles={}}')),/缺失/)
})
