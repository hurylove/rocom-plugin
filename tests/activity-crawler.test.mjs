import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {ACTIVITY_MODULES} from '../models/activity-wiki.js'
import {updateActivityData,getLocalActivityOverview} from '../models/activity-crawler.js'

const catalog=fs.readFileSync(new URL('./fixtures/activity-catalog.lua',import.meta.url),'utf8')
const index=fs.readFileSync(new URL('./fixtures/activity-index.lua',import.meta.url),'utf8')
const now=new Date('2026-05-01T00:00:00Z')
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=','base64')
const json=v=>new Response(JSON.stringify(v),{headers:{'content-type':'application/json'}})
const payload=(c=catalog,i=index)=>({query:{pages:ACTIVITY_MODULES.map((title,n)=>({title,revisions:[{revid:20015+n,timestamp:'2026-04-30T08:00:00Z',slots:{main:{contentmodel:'Scribunto',content:[c,i,'return {}'][n]}}}]}))}})
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rocom-activity-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
function transport(p=payload(),counter={revisions:0}){return async value=>{const url=new URL(value);if(url.searchParams.get('prop')==='revisions'){counter.revisions++;return json(p)}if(url.searchParams.get('prop')==='imageinfo')return json({query:{pages:url.searchParams.get('titles').split('|').map(title=>({title,imageinfo:[{url:'https://patchwiki.biligame.com/images/nrc/'+encodeURIComponent(title.slice(5))+'.png'}]}))}});return new Response(png,{headers:{'content-type':'image/png'}})}}

test('temporary-root default pipeline atomically persists validated source, counts, rewards and covers',async t=>{
  const dataRoot=temp(t),view=await updateActivityData({dataRoot,fetcher:transport(),now})
  assert.equal(view.totalActive,1);assert.equal(view.totalUpcoming,0);assert.equal(view.totalPending,1)
  assert.equal(view.source.registeredCount,2);assert.equal(view.sourceVersionText,'2026-04-30 16:00')
  assert.equal(view.updatedAt,now.toISOString());assert.equal(view.imageCount,2)
  assert.ok(view.active[0].cover.startsWith('file:'));assert.ok(view.pending[0].conditions.includes('2026年5月21日'))
  const reread=getLocalActivityOverview({dataRoot,now});assert.equal(reread.totalActive,1)
  assert.ok(reread.pending[0].cover.startsWith('file:'))
  assert.ok(!fs.readdirSync(dataRoot).some(f=>f.endsWith('.tmp')))
})
test('concurrent refresh deduplicates a cache target',async t=>{
  const dataRoot=temp(t),counter={revisions:0},options={dataRoot,fetcher:transport(payload(),counter),now}
  const one=updateActivityData(options),two=updateActivityData(options);assert.equal(one,two)
  await Promise.all([one,two]);assert.equal(counter.revisions,1)
})
test('API/567/mismatched/evil Lua errors preserve last cache byte for byte with visible warning',async t=>{
  const dataRoot=temp(t);await updateActivityData({dataRoot,fetcher:transport(),now})
  const file=path.join(dataRoot,'activity_cache.json'),before=fs.readFileSync(file,'utf8')
  const wrong=payload();wrong.query.pages[0].title='模块:Wrong'
  const invalids=[()=>new Response('challenge',{status:567}),()=>json({error:{code:'missingtitle'}}),()=>json(wrong),()=>json(payload('return os.execute("no")')),()=>json(payload(catalog,index.replace('心意织礼','wrong')))]
  for(const fetcher of invalids){assert.equal(await updateActivityData({dataRoot,fetcher:async()=>fetcher(),now}),null);assert.equal(fs.readFileSync(file,'utf8'),before);assert.ok(getLocalActivityOverview({dataRoot,now}).notice.includes('最近抓取失败'))}
})
test('no cache/malformed/oversized/future cache never creates a static snapshot',async t=>{
  const dataRoot=temp(t),file=path.join(dataRoot,'activity_cache.json')
  assert.equal(getLocalActivityOverview({dataRoot,now}).available,false);assert.equal(fs.existsSync(path.join(dataRoot,'activity_covers')),false)
  fs.writeFileSync(file,'broken');assert.equal(getLocalActivityOverview({dataRoot,now}).reason,'corrupt')
  fs.writeFileSync(file,' '.repeat(8*1024*1024+1));assert.equal(getLocalActivityOverview({dataRoot,now}).reason,'corrupt')
  fs.writeFileSync(file,JSON.stringify({updatedAt:'2027-01-01T00:00:00Z',active:[],upcoming:[]}));assert.equal(getLocalActivityOverview({dataRoot,now}).reason,'future')
})
test('upcoming-only/empty caches remain valid and stale cache filters expired items',async t=>{
  const dataRoot=temp(t),file=path.join(dataRoot,'activity_cache.json')
  const row={id:'future',title:'未来',category:'活动',start:'2026-05-02 08:00',end:'2026-05-03 08:00'}
  fs.writeFileSync(file,JSON.stringify({updatedAt:now.toISOString(),active:[],upcoming:[row]}))
  const upcoming=getLocalActivityOverview({dataRoot,now});assert.equal(upcoming.totalActive,0);assert.equal(upcoming.totalUpcoming,1)
  fs.writeFileSync(file,JSON.stringify({updatedAt:now.toISOString(),active:[],upcoming:[]}));assert.equal(getLocalActivityOverview({dataRoot,now}).available,true)
  await updateActivityData({dataRoot,fetcher:transport(),now})
  const expired=getLocalActivityOverview({dataRoot,now:new Date('2026-07-01T00:00:00Z')});assert.equal(expired.totalActive,0);assert.equal(expired.cacheStale,true);assert.ok(expired.notice.includes('缓存已过期'))
})
test('atomic write failure retains trusted cache and removes temporary JSON',async t=>{
  const dataRoot=temp(t);await updateActivityData({dataRoot,fetcher:transport(),now})
  const file=path.join(dataRoot,'activity_cache.json'),before=fs.readFileSync(file,'utf8')
  const io={...fs,renameSync:(from,to)=>{if(to===file)throw Error('atomic fail');return fs.renameSync(from,to)}}
  assert.equal(await updateActivityData({dataRoot,fetcher:transport(),now,fsImpl:io}),null)
  assert.equal(fs.readFileSync(file,'utf8'),before);assert.ok(!fs.readdirSync(dataRoot).some(f=>f.endsWith('.tmp')))
})
test('failed imageinfo/download safely degrades and local covers cannot escape cache root',async t=>{
  const dataRoot=temp(t);const normal=transport();const fetcher=async url=>new URL(url).searchParams.get('prop')==='revisions'?normal(url):new Response('bad',{status:567})
  const view=await updateActivityData({dataRoot,fetcher,now});assert.equal(view.totalActive,1);assert.ok(view.warnings.length)
  await updateActivityData({dataRoot,fetcher:transport(),now})
  const file=path.join(dataRoot,'activity_cache.json'),raw=JSON.parse(fs.readFileSync(file,'utf8')),outside=path.join(dataRoot,'outside.png');fs.writeFileSync(outside,png)
  raw.records[0].cover=pathToFileURL(outside).href;fs.writeFileSync(file,JSON.stringify(raw))
  assert.notEqual(getLocalActivityOverview({dataRoot,now}).active[0].cover,pathToFileURL(outside).href)
})
test('unsafe redirects disable remote image fallback rather than bypassing URL validation',async t=>{
  const dataRoot=temp(t),normal=transport();const fetcher=async url=>new URL(url).hostname==='patchwiki.biligame.com'?new Response('',{status:302,headers:{location:'https://example.com/unsafe.png'}}):normal(url)
  const data=await updateActivityData({dataRoot,fetcher,now});assert.equal(data.totalActive,1)
  assert.equal(data.active[0].cover,'');assert.equal(data.active[0].coverUrl,'');assert.ok(data.warnings.some(w=>w.includes('安全校验')))
})
test('schema2 corrupt record counts are unavailable rather than trusting cached labels',async t=>{
  const dataRoot=temp(t);await updateActivityData({dataRoot,fetcher:transport(),now})
  const file=path.join(dataRoot,'activity_cache.json'),raw=JSON.parse(fs.readFileSync(file,'utf8'));raw.records=[];fs.writeFileSync(file,JSON.stringify(raw))
  assert.equal(getLocalActivityOverview({dataRoot,now}).available,false)
})
