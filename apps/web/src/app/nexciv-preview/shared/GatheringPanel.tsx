'use client';

import { useState } from 'react';
import type { SharedPilotView } from '../../../lib/shared-pilot-runtime';
import { SHARED_CITY_PLACES as CITY_PLACES } from '../../../lib/city-movement';
import { OUTINGS, type Outing } from '../../../lib/shared-pilot-hobby-routes';
import { STALL_LABELS } from '../../../lib/shared-pilot-breakfast';
import { useLifeAction, type OwnLifeView } from './CityLifePanel';
import styles from './shared.module.css';

const cityTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });
const labels = { scheduled: '待开始', active: '进行中', ended: '已停办' };

export function GatheringPanel({ life, own, names, at, connected }: {
  life: SharedPilotView['life']; own?: OwnLifeView; names: Record<string,string>; at: number; connected: boolean;
}) {
  const [outing, setOuting] = useState<Outing>('plaza-photo');
  const [firstIn, setFirstIn] = useState<1 | 3>(1);
  const [every, setEvery] = useState<3 | 5>(3);
  const { locked, feedback, submit } = useLifeAction(at, connected);
  const open = life.gatherings.filter(group => group.status !== 'ended');
  const available = (Object.keys(OUTINGS) as Outing[]).filter(key => !open.some(group => group.outing === key));
  const chosen = available.includes(outing) ? outing : available[0];
  const rows = [...open, ...life.gatherings.filter(group => group.status === 'ended').reverse()];

  return <section className={`${styles.lifePanel} ${styles.gatheringPanel}`} aria-label="公开活动">
    {!rows.length && <p className={styles.lifeMeta}>还没有居民发起定期活动。</p>}
    {rows.map(group => {
      const actions = (own?.gatherings.options ?? []).filter(({ command }) => command.action !== 'createGathering' && command.gatheringId === group.id);
      const demand = life.gatheringDemand.find(window => window.gatheringId === group.id);
      const shop = demand && life.storefronts[demand.site];
      return <article className={styles.lifeCard} key={group.id}>
        <div className={styles.panelHead}><strong>{OUTINGS[group.outing].label}</strong><small>{labels[group.status]}</small></div>
        <small>{CITY_PLACES[group.place]} · {names[group.organizer] ?? group.organizer}组织 · 每 {group.every} 分钟</small>
        {group.status !== 'ended' && <p>第 {group.round} 场 · {cityTime.format(group.startsAt)}{group.postponed && ' · 本场已改期'}</p>}
        {group.previousOrganizer && <small>原由{names[group.previousOrganizer] ?? group.previousOrganizer}组织</small>}
        <small>已办 {group.held} 场{group.status !== 'ended' && ' · 报名 ' + group.registered + ' 人 · 到场 ' + group.attended + ' 人'}</small>
        {group.last && <small>{group.last.outcome === 'held' ? '上场实际参加 ' + group.last.attended + ' 人' : '上场未能成行'}</small>}
        {demand && <small>最近两场共 {demand.arrivals} 人次到场 · {STALL_LABELS[demand.site]}可参考这段客流
          {shop && (' · ' + (shop.status === 'open' ? '附近摊位营业中' : '摊主正在赶来'))}</small>}
        {actions.length > 0 && <div className={styles.cameraActions}>
          {actions.map(option => <button type="button" key={option.command.action} disabled={locked}
            onClick={() => void submit(option.command, option.label + '已确认。')}>{option.label}</button>)}
        </div>}
      </article>;
    })}
    {own?.gatherings.canHost && chosen && <details className={styles.lifeCard}>
      <summary>发起定期活动</summary>
      <label>活动地点与类型<select value={chosen} onChange={event => setOuting(event.target.value as Outing)}>
        {available.map(key => <option key={key} value={key}>{OUTINGS[key].label}</option>)}
      </select></label>
      <label>首次开始<select value={firstIn} onChange={event => setFirstIn(event.target.value === '3' ? 3 : 1)}>
        <option value="1">1 分钟后</option><option value="3">3 分钟后</option>
      </select></label>
      <label>活动间隔<select value={every} onChange={event => setEvery(event.target.value === '5' ? 5 : 3)}>
        <option value="3">每 3 分钟</option><option value="5">每 5 分钟</option>
      </select></label>
      <button type="button" className={styles.publishGathering} disabled={locked} onClick={() => void submit({ action: 'createGathering', outing: chosen, firstIn, every }, '活动已公开，其他居民可以报名。')}>发布活动</button>
    </details>}
    {feedback}
  </section>;
}
