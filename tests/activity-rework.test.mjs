import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ACTIVITY_MODULES, projectActivityOverview, readActivityRegistry } from '../models/activity-wiki.js'
import { readActivityReminderCache } from '../models/activity-reminder.js'
import { updateActivityData, getLocalActivityOverview } from '../models/activity-crawler.js'
import { collectStatus } from '../models/status.js'

const now = new Date('2026-11-24T08:00:00Z')
const future = new Date(+now + 86400000).toISOString()
const validRecord = () => ({ id: 'activity_ok', title: '真实期限', category: '测试', startAt: new Date(+now - 3600000).toISOString(), endAt: future, start: '', end: '', timingUnknown: false })
const cache = records => ({ schemaVersion: 2, updatedAt: now.toISOString(), active: [], upcoming: [], pending: [], source: { kind: 'wiki-registry', registeredCount: records.length, indexCount: records.length, visibleCount: records.length, dataVersionAt: now.toISOString() }, records })
const badRecord = () => ({ id: 'activity_bad', title: '损坏日期样例', category: '测试', startAt: 'not-a-date', endAt: future, start: '', end: '', timingUnknown: false })
const contents = [fs.readFileSync(new URL('./fixtures/activity-catalog.lua', import.meta.url), 'utf8'), fs.readFileSync(new URL('./fixtures/activity-index.lua', import.meta.url), 'utf8'), 'return {}']
const payload = { query: { pages: ACTIVITY_MODULES.map((title,i) => ({ title, revisions: [{ revid: 20015+i, timestamp: '2026-10-30T08:41:02Z', slots: { main: { contentmodel: 'Scribunto', content: contents[i] } } }] })) } }
const goodFetch = async () => new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } })
function temp(t) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rocom-activity-rework-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir }
function write(dir,data) { const file=path.join(dir,'activity_cache.json');fs.writeFileSync(file,JSON.stringify(data));return file }
async function observe(promise,limit=120) { let timer;const started=Date.now();try{return await Promise.race([promise.then(value=>({state:'resolved',value,elapsedMs:Date.now()-started}),error=>({state:'rejected',error,elapsedMs:Date.now()-started})),new Promise(resolve=>{timer=setTimeout(()=>resolve({state:'still-pending-after-deadline'}),limit)})]);}finally{clearTimeout(timer);} }
function hangingReader(counters) { return {ok:true,status:200,headers:new Headers({'content-type':'application/json'}),body:{getReader(){return{read:()=>new Promise(()=>{}),cancel:()=>{counters.cancel++;return new Promise(()=>{})},releaseLock(){counters.release++}}}}} }

test('exact rejected schema2 record is unavailable consistently in GUI, reminder and status',t=>{
  const dataRoot=temp(t),data=cache([badRecord()]),file=write(dataRoot,data)
  const gui=projectActivityOverview(data,{now}),reminder=readActivityReminderCache({cachePath:file,now})
  assert.equal(gui.available,false);assert.equal(gui.reason,'corrupt');assert.equal(gui.cacheStale,true)
  assert.ok(gui.notice.includes('缓存损坏'));assert.ok(!gui.notice.includes('资料覆盖缺口'))
  assert.equal(reminder.ok,false);assert.equal(reminder.reason,'corrupt');assert.equal(reminder.activities.length,0)
  const status=collectStatus({dataRoot,root:dataRoot,now,git:()=>({short:'test',branch:'test'}),proc:{}})
  assert.ok(status.sections.find(s=>s.name==='数据缓存').items.find(i=>i.k==='活动资料范围').v.includes('缓存损坏'))
})
test('illegal canonical dates cannot fall back to display dates or become unknown',t=>{
  const dir=temp(t),variants=[{startAt:'not-a-date',start:'2026-11-24 04:00'}, {endAt:'bad',end:'2026-11-25 04:00'}, {startAt:''}, {startAt:null}, {timingUnknown:true}, {id:'../escape'}, {title:{}}, {title:'   '}, {endAt:new Date(+now-7200000).toISOString()}]
  for(const variant of variants){const data=cache([{...validRecord(),...variant}]),file=write(dir,data);assert.equal(projectActivityOverview(data,{now}).available,false);assert.equal(readActivityReminderCache({cachePath:file,now}).ok,false)}
})
test('valid canonical dates govern display while ten legitimate unknown rows remain pending only',t=>{
  const dir=temp(t),known=cache([validRecord()]);let file=write(dir,known)
  const gui=projectActivityOverview(known,{now});assert.equal(gui.totalActive,1);assert.equal(gui.active[0].start,'2026-11-24 15:00')
  assert.equal(readActivityReminderCache({cachePath:file,now}).finiteActiveCount,1)
  const rows=Array.from({length:10},(_,i)=>({...validRecord(),id:'activity_unknown_'+i,title:'期限未登记'+i,startAt:i<4?new Date(+now-86400000).toISOString():null,endAt:null,timingUnknown:true,end:'2026-12-31 23:59',conditions:'资格日期不作截止'}))
  const data=cache(rows);file=write(dir,data);const pending=projectActivityOverview(data,{now}),reminder=readActivityReminderCache({cachePath:file,now})
  assert.equal(pending.available,true);assert.equal(pending.totalPending,10);assert.equal(pending.totalActive,0);assert.ok(pending.pending.every(r=>r.end===''&&r.endAt===null))
  assert.equal(reminder.ok,true);assert.equal(reminder.pendingCount,10);assert.equal(reminder.activities.length,0)
})
test('real empty schema2 stays valid and legacy cache remains best-effort but explicitly old',t=>{
  const dir=temp(t),empty=cache([]),emptyPath=write(dir,empty)
  assert.equal(projectActivityOverview(empty,{now}).available,true);assert.equal(readActivityReminderCache({cachePath:emptyPath,now}).ok,true)
  const legacy={updatedAt:now.toISOString(),source:{kind:'wiki-registry',dataVersionAt:now.toISOString()},active:[{id:'legacy',title:'旧格式有效项',start:'2026-11-24 04:00',end:'2026-11-25 04:00'},null],upcoming:[]}
  const file=write(dir,legacy),view=projectActivityOverview(legacy,{now}),reminder=readActivityReminderCache({cachePath:file,now})
  assert.equal(view.available,true);assert.equal(view.totalActive,1);assert.ok(view.notice.includes('旧格式'));assert.equal(reminder.ok,true);assert.equal(reminder.legacy,true)
})
test('trusted new fixture replaces corrupt/null/non-array old caches without using them for covers',async t=>{
  const dir=temp(t),variants=[cache([null]),{...cache([]),records:'bad'},null,{...cache([]),active:42},cache([badRecord()])]
  for(const old of variants){write(dir,old);const updated=await updateActivityData({dataRoot:dir,now,fetcher:goodFetch});assert.ok(updated);assert.equal(updated.source.registeredCount,2);assert.equal(getLocalActivityOverview({dataRoot:dir,now}).available,true);assert.ok(!updated.notice.includes('Cannot read'));assert.ok(updated.records.every(r=>!r.cover&&!r.coverUrl))}
})
test('source and atomic failures still preserve every byte of an already corrupt old cache',async t=>{
  const dir=temp(t),file=write(dir,cache([null])),before=fs.readFileSync(file,'utf8')
  assert.equal(await updateActivityData({dataRoot:dir,now,fetcher:async()=>new Response('bad',{status:567})}),null);assert.equal(fs.readFileSync(file,'utf8'),before)
  const io={...fs,renameSync(from,to){if(to===file)throw Error('atomic failure');return fs.renameSync(from,to)}}
  assert.equal(await updateActivityData({dataRoot:dir,now,fetcher:goodFetch,fsImpl:io}),null);assert.equal(fs.readFileSync(file,'utf8'),before)
  assert.equal(getLocalActivityOverview({dataRoot:dir,now}).available,false);assert.ok(!fs.readdirSync(dir).some(name=>name.endsWith('.tmp')))
})
test('reader cancel promise cannot hold a 10ms timeout hostage and releaseLock is attempted',async()=>{
  const counters={cancel:0,release:0},result=await observe(readActivityRegistry({timeoutMs:10,fetcher:async()=>hangingReader(counters)}))
  assert.equal(result.state,'rejected');assert.ok(result.error.message.includes('超时'));assert.ok(result.elapsedMs<120);assert.equal(counters.cancel,1);assert.equal(counters.release,1)
})
test('completed reader also returns despite a never-resolving cancel promise',async()=>{
  let reads=0,cancels=0,releases=0;const bytes=Buffer.from(JSON.stringify(payload))
  const result=await observe(readActivityRegistry({timeoutMs:10,fetcher:async()=>({ok:true,status:200,headers:new Headers({'content-type':'application/json'}),body:{getReader(){return{read:async()=>reads++?{done:true}:{done:false,value:bytes},cancel:()=>{cancels++;return new Promise(()=>{})},releaseLock(){releases++}}}}})}))
  assert.equal(result.state,'resolved');assert.equal(result.value.source.registeredCount,2);assert.equal(cancels,1);assert.equal(releases,1)
})
test('redirect body cancellation cannot block following a trusted redirect',async()=>{
  let calls=0,cancels=0;const fetcher=async()=>calls++===0?{ok:false,status:302,headers:new Headers({location:'https://wiki.biligame.com/nrc/api.php?next=fixture'}),body:{cancel(){cancels++;return new Promise(()=>{})}}}:goodFetch()
  const result=await observe(readActivityRegistry({timeoutMs:20,fetcher}));assert.equal(result.state,'resolved');assert.equal(result.value.source.registeredCount,2);assert.equal(calls,2);assert.equal(cancels,1)
})
test('hanging redirect cancellation cannot delay the deadline while the next fetch hangs',async()=>{
  let calls=0,cancels=0;const fetcher=()=>calls++===0?Promise.resolve({ok:false,status:302,headers:new Headers({location:'https://wiki.biligame.com/nrc/api.php?next=fixture'}),body:{cancel(){cancels++;return new Promise(()=>{})}}}):new Promise(()=>{})
  const result=await observe(readActivityRegistry({timeoutMs:10,fetcher}));assert.equal(result.state,'rejected');assert.ok(result.error.message.includes('超时'));assert.ok(result.elapsedMs<120);assert.equal(calls,2);assert.equal(cancels,1)
})
test('timed-out update releases its deduplication lock so a good source can refresh next',async t=>{
  const dir=temp(t),counters={cancel:0,release:0};const failed=updateActivityData({dataRoot:dir,now,timeoutMs:10,fetcher:async()=>hangingReader(counters)})
  const result=await observe(failed);assert.equal(result.state,'resolved');assert.equal(result.value,null);assert.equal(counters.release,1)
  const next=updateActivityData({dataRoot:dir,now,fetcher:goodFetch});assert.notEqual(next,failed);assert.ok(await next);assert.equal(getLocalActivityOverview({dataRoot:dir,now}).available,true)
})
