import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {getActivityOverview} from '../models/activity-overview.js'

const empty={available:true,cacheStale:false,schemaVersion:2,source:{kind:'wiki-registry'},totalActive:0,totalUpcoming:0,totalPending:1,active:[],upcoming:[],pending:[{title:'期限未知',category:'福利',start:'2026-01-01 04:00',end:'',rewards:'国王球',conditions:'2026年5月21日之前注册'}],notice:'资料缺口，不代表游戏无活动',sourceVersionText:'2026-10-30 16:41',collectedAtText:'2026-11-24 16:00'}
let sequence=0
async function app(view=empty){
  const replies=[],calls={updates:0};class BaseApp{constructor(options){this.rule=options.rule;this.task=options.task}async checkGroup(){return true}}
  globalThis.__activityTestDeps={BaseApp,log:{i(){},w(){},e(){}},getActivityOverview:()=>view,getLocalActivityOverview:()=>view,updateActivityData:async()=>{calls.updates++;return view},getActivityCalendar:async()=>({ok:false,reason:'test-offline'}),calendarSegment:()=>null}
  const source=fs.readFileSync(new URL('../apps/activity-overview.js',import.meta.url),'utf8').split("\n").filter(line=>!line.startsWith('import ')).join("\n")
  const body='const {BaseApp,log,getActivityOverview,getLocalActivityOverview,updateActivityData,getActivityCalendar,calendarSegment}=globalThis.__activityTestDeps;'+source+'// '+sequence++
  const {RocomActivityOverview}=await import('data:text/javascript;base64,'+Buffer.from(body).toString('base64'))
  return {instance:new RocomActivityOverview(),calls,event:{reply:async text=>{replies.push(text);return true}},replies}
}
test('empty verified registry does not repeatedly trigger initial sync, commands and 01:00 cron are preserved',async()=>{
  const {instance,calls}=await app();assert.equal(calls.updates,0)
  assert.equal(instance.task[0].cron,'0 0 1 * * *')
  assert.equal(instance.rule[0].reg,'^#?活动$');assert.equal(instance.rule[1].reg,'^#?(更新|刷新)活动$')
})
test('copy and text fallback explicitly distinguish collection, registry version and unknown qualification',async()=>{
  const {instance,event,replies}=await app();const text=instance.textFallback(empty)
  assert.ok(text.includes('登记资料版本'));assert.ok(text.includes('不代表游戏无活动'));assert.ok(text.includes('不发到期提醒'));assert.ok(text.includes('2026年5月21日之前注册'))
  await instance.refresh(event);assert.ok(replies.join('').includes('期限或参与条件待确认 1 项'))
  await instance.overview(event);assert.ok(replies.join('').includes('期限未知'))
})
test('getActivityOverview has no static fallback and does not write missing cache directories',t=>{
  const dataRoot=fs.mkdtempSync(path.join(os.tmpdir(),'rocom-activity-view-'));t.after(()=>fs.rmSync(dataRoot,{recursive:true,force:true}))
  const result=getActivityOverview({dataRoot});assert.equal(result.available,false);assert.equal(result.totalActive,0);assert.equal(result.totalUpcoming,0)
  assert.equal(fs.readdirSync(dataRoot).length,0)
})
test('overview/reminder CSS and frozen Wiki helper remain byte-for-byte unchanged',()=>{
  const hashes={'activity-overview.html':'517b9e23495886ad47c758bd818f6d3ad34ba78bfaf3a3502f30c6fda07b120c','activity-reminder.html':'66f164b233a59a36a11d8e62223924ffbfd585e096271f7ca327c9841936e14b'}
  for(const[file,expected]of Object.entries(hashes)){const html=fs.readFileSync(new URL('../resources/'+file,import.meta.url),'utf8'),css=html.split('<style>')[1].split('</style>')[0];assert.equal(crypto.createHash('sha256').update(css).digest('hex'),expected)}
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL('../models/wiki.js',import.meta.url),'utf8').replace(/\r\n/g,'\n')).digest('hex'),'5a815b13a238a7a7fea9cd165a8bbaf2be8a0cc9ac2758cc2622cfbef1e65fe9')
  const html=fs.readFileSync(new URL('../resources/activity-overview.html',import.meta.url),'utf8');assert.ok(html.includes('activity.notice'));assert.ok(html.includes('activity.pending'));assert.ok(html.includes('不表示永久开放'))
})
