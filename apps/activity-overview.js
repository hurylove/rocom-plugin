import { BaseApp, log } from '../components/index.js'
import { getActivityOverview } from '../models/activity-overview.js'
import { updateActivityData, getLocalActivityOverview } from '../models/activity-crawler.js'
import { getActivityCalendar, calendarSegment } from '../models/activity-calendar.js'

/** 发送官网活动日历图；失败返回 false，由调用方决定是否退回 Wiki 卡片。 */
async function sendCalendar(e, options = {}) {
  let result
  try {
    result = await getActivityCalendar(options)
  } catch (error) {
    log.w('[rocom] 活动日历读取异常：', error?.message || error)
    return false
  }
  if (!result?.ok) {
    log.w('[rocom] 官网活动日历获取失败：' + (result?.reason || '未知原因'))
    return false
  }
  const image = calendarSegment(result)
  if (!image) return false
  await e.reply(image)
  if (result.stale) await e.reply('（官网日历图获取失败，当前展示的是上次缓存的版本，可能不是最新。）')
  return true
}

export class RocomActivityOverview extends BaseApp {
  constructor() {
    super({
      name: 'activity-overview', dsc: '官网活动日历时间轴与Wiki活动登记', priority: 5000,
      rule: [{ reg: '^#?活动$', fnc: 'overview' }, { reg: '^#?(更新|刷新)活动$', fnc: 'refresh', permission: 'master' }],
      task: [{ cron: '0 0 1 * * *', name: '活动档案缓存更新', log: false, fnc: () => this.sync() }]
    })
    this.checkInitialSync()
  }
  async checkInitialSync() {
    try {
      const local = getLocalActivityOverview()
      if (!local.available || local.cacheStale || local.schemaVersion !== 2 || local.source?.kind !== 'wiki-registry') updateActivityData().catch(error => log.e('首次更新活动登记失败：', error))
    } catch {}
  }
  async sync() { await updateActivityData() }
  async refresh(e) {
    if (!(await this.checkGroup(e))) return false
    await e.reply('正在获取官网活动日历与Wiki活动登记，请稍候...')
    const calendar = await getActivityCalendar({ force: true })
    if (calendar?.ok) {
      const image = calendarSegment(calendar)
      if (image) await e.reply(image)
      if (calendar.stale) await e.reply('官网日历图获取失败，上方为上次缓存版本。')
    } else {
      await e.reply('官网活动日历获取失败：' + (calendar?.reason || '未知原因'))
    }
    const data = await updateActivityData()
    if (!data) return e.reply('活动登记更新失败。' + getActivityOverview().notice)
    return e.reply([`Wiki登记资料已同步：进行中 ${data.totalActive} 项、14天内即将开启 ${data.totalUpcoming} 项、期限或参与条件待确认 ${data.totalPending} 项。`, `采集时间 ${data.collectedAtText}；登记资料版本 ${data.sourceVersionText}。`, data.notice].filter(Boolean).join("\n"))
  }
  async overview(e) {
    if (!(await this.checkGroup(e))) return false
    // 以官网活动日历时间轴为主；获取失败时退回 Wiki 登记文字，避免命令无响应。
    if (await sendCalendar(e)) return true
    const activity = getActivityOverview()
    log.i(`官网日历不可用，退回Wiki活动登记：进行中 ${activity.totalActive}、即将开启 ${activity.totalUpcoming}、待确认 ${activity.totalPending}`)
    const chars = Array.from(this.textFallback(activity))
    for (let offset = 0; offset < chars.length; offset += 1800) await e.reply(chars.slice(offset, offset + 1800).join(''))
    return true
  }
  textFallback(activity) {
    const lines = [`Wiki活动登记 · 采集 ${activity.collectedAtText} · 登记资料版本 ${activity.sourceVersionText}`, activity.notice, `已登记进行中（${activity.totalActive}项）：`]
    const itemText = item => {
      lines.push(`· ${item.title}（${item.category}）· 开始 ${item.start || '未登记'} · 截止 ${item.end || '未登记，以游戏内为准'}`)
      if (item.rewards) lines.push('  奖励：' + item.rewards)
      if (item.conditions) lines.push('  参与规则与资格：' + item.conditions)
    }
    activity.active.forEach(itemText)
    lines.push(`已登记14天内即将开启（${activity.totalUpcoming}项）：`)
    activity.upcoming.forEach(itemText)
    lines.push(`期限/参与条件待确认（${activity.totalPending}项；不代表当前可参加、不发到期提醒）：`)
    activity.pending.forEach(itemText)
    return lines.filter(Boolean).join("\n")
  }
}
