'use client';

import { useRef, useState } from 'react';
import type { SharedPilotResidentId } from '@agent-republic/domain';
import { CITY_JOBS, CITY_SOCIAL, type LifeIntent, type ownLife } from '../../../lib/shared-pilot-life';
import { LAKE_ZONES } from '../../../lib/north-lake';
import { CITY_PLACES } from '../../../lib/city-movement';
import type { SharedPilotView } from '../../../lib/shared-pilot-runtime';
import styles from './shared.module.css';

export type OwnLifeView = ReturnType<typeof ownLife>;
type LifeProps = { own: OwnLifeView; at: number; connected: boolean };

function useLifeAction(at: number, connected: boolean) {
  const sending = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [lastAcceptedAt, setLastAcceptedAt] = useState<number>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const locked = !connected || pending || (lastAcceptedAt !== undefined && at <= lastAcceptedAt);

  async function submit(command: LifeIntent, feedback: string) {
    if (locked || sending.current) return;
    sending.current = true;
    setPending(true);
    setMessage(undefined);
    const key = JSON.stringify(command);
    const request = retry.current?.key === key ? retry.current : { key, id: crypto.randomUUID() };
    retry.current = request;
    try {
      const response = await fetch('/api/nexciv-preview/shared?profile=1', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...command, requestId: request.id }) });
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500) retry.current = null;
        throw new Error(result.error ?? '活动暂时无法提交。');
      }
      retry.current = null;
      setLastAcceptedAt(result.acceptedAt);
      setMessage({ text: feedback });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '连接中断，请重试。', error: true });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  const feedback = message && <p className={message.error ? styles.cafeError : styles.lifeMeta} role={message.error ? 'alert' : 'status'}>{message.text}</p>;
  return { locked, submit, feedback };
}

export function CareerPanel({ own, at, connected, career, workplace, onFollow }: LifeProps & {
  career: SharedPilotView['life']['careers'][SharedPilotResidentId]; workplace?: keyof typeof CITY_JOBS; onFollow?: () => void;
}) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const shift = career.shift;
  const working = shift?.stage === 'working';
  const travelling = shift?.stage === 'travelling';
  const showCurrent = career.jobId && (!workplace || workplace === career.jobId);
  const jobs = (Object.keys(CITY_JOBS) as (keyof typeof CITY_JOBS)[]).filter(id => id !== career.jobId && (!workplace || workplace === id));

  return <section className={`${styles.cafeVendor} ${styles.lifePanel}`} aria-label={workplace ? `${CITY_JOBS[workplace].workplace}招聘` : '职业与招聘'}>
    <h3>{showCurrent ? '当前工作' : workplace ? '现场招聘' : '职业与招聘'}</h3>
    {feedback}
    {showCurrent && career.jobId && <div className={styles.lifeCard}>
      <strong>{CITY_JOBS[career.jobId].title}</strong>
      <small>{career.rank} · 已完成 {career.experience} 班 · {career.completedTasks} 项工作</small>
      {(working || travelling) && <p data-shift={shift.stage} role="status">{working ? '正在值班' : '正在去上班'}</p>}
      {working && <>
        <progress aria-label="当班进度" max={shift.endsAt - shift.arrivesAt} value={Math.max(0, at - shift.arrivesAt)} />
        <small>{shift.tasksDone > 0 ? `当班已处理 ${shift.tasksDone} 项工作` : '查看现场情况后选择当班工作。'}</small>
        {shift.jobId === 'cafe' && !own.careerActions.some(option => option.command.action === 'workShift') && <small>有新订单时可以接手制作。</small>}
      </>}
      {!working && !travelling && career.readyAt > at && <small>下一班还有 {Math.ceil((career.readyAt - at) / 1000)} 秒</small>}
      {(working || travelling) && onFollow && <button type="button" onClick={onFollow}>跟看工作</button>}
      <div className={styles.lifeButtons}>
        {own.careerActions.map(option => <button type="button" key={option.label} disabled={locked || Boolean(option.reason)}
          title={option.reason} onClick={() => void submit(option.command, option.command.action === 'startShift' ? '已开始上班行程。'
            : option.command.action === 'workStep' || option.command.action === 'workShift' ? `已处理「${option.label.split(' · ')[0]}」。` : '职业安排已更新。')}>
          {option.label}
        </button>)}
      </div>
    </div>}
    {career.jobId && jobs.length > 0 && <small className={styles.lifeMeta}>可先在当前工作中辞职，再应聘其他岗位。</small>}
    {jobs.map(jobId => {
      const job = CITY_JOBS[jobId];
      return <div key={jobId} className={styles.lifeCard}>
        <strong>{job.title}</strong><p>{job.description}</p>
        <small>{job.workplace} · 已积累 {own.experience[jobId] ?? 0} 班经验</small>
        <button type="button" disabled={locked || Boolean(career.jobId)} onClick={() => void submit({ action: 'applyJob', jobId }, `已入职${job.title}。`)}>应聘{job.title}</button>
      </div>;
    })}
  </section>;
}

export function WorkplaceStatus({ workplace, state }: {
  workplace: 'market' | 'pier' | 'theatre';
  state: SharedPilotView['life']['workplaces'];
}) {
  if (workplace === 'market') return <section className={styles.lifeCard} aria-label="市集库存">
    <strong>市集库存</strong>
    {state.market.map(item => <small key={item.id}>{item.label} · {item.stock === 0 ? '缺货' : `${item.stock} / ${item.capacity}`}</small>)}
  </section>;
  if (workplace === 'theatre') return state.theatre ? <section className={styles.lifeCard} aria-label="场务记录">
    <strong>上次场务记录</strong><p>{state.theatre.text}</p>
  </section> : null;
  const report = state.pier;
  return report ? <section className={styles.lifeCard} aria-label="巡护记录">
    <strong>{report.fresh ? '最新巡护记录' : '历史巡护记录'}</strong>
    <p>{LAKE_ZONES[report.zone].name} · {report.spotName}{report.cue}</p>
    <small>{report.occupied ? `巡查时有居民垂钓 · ${report.queued} 位等候` : '巡查时钓位空闲'}</small>
    {report.latestCatch && <small>{report.latestCatch}</small>}
  </section> : null;
}

const offerStatus = { pending: '等待对方回应', declined: '对方婉拒', expired: '已过期', accepted: '对方已接受', meeting: '双方赴约中' } as const;

function replyTime(deadline: number, at: number) {
  const seconds = Math.max(0, Math.ceil((deadline - at) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`;
}

export function ResidentSocialPanel({ own, at, connected, names, peer, inboxOnly = false }: LifeProps & { names: Record<string, string>; peer?: OwnLifeView['socialActions'][number]['command']['target']; inboxOnly?: boolean }) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const { familiarity, trust, tension } = (peer && own.relationships[peer]) || own.relationship;
  const relation = tension >= 16 ? '有些紧张' : trust >= 16 ? '朋友' : familiarity >= 3 ? '认识' : '陌生';
  const lastOffer = own.outbox.filter(offer => !peer || offer.to === peer).at(-1);
  const lastMemory = own.socialMemories.filter(memory => !peer || memory.peer === peer).at(-1);
  const withPeer = ({ from, to }: { from: string; to: string }) => !peer || from === peer || to === peer;
  const lines = own.conversations.filter(withPeer).slice(peer ? -16 : -3);
  const plans = own.plans.filter(withPeer).slice(-3);

  if (inboxOnly && !own.inbox.length && !lastMemory && !lastOffer && !lines.length && !plans.length) return null;
  return <section className={`${styles.cafeVendor} ${styles.lifePanel}`} aria-label={inboxOnly ? '社交收件' : '居民社交'}>
    <h3>{inboxOnly ? '社交收件' : `与${peer && (names[peer] ?? peer)}互动`}</h3>
    {!inboxOnly && <>
      <div className={styles.lifeCard}>
        <strong>关系 · {relation}</strong>
        <small>熟悉 {familiarity} · 信任 {trust}{tension > 0 ? ` · 摩擦 ${tension}` : ''}</small>
      </div>
      <div className={styles.lifeSocialOptions}>
        {own.socialActions.filter(option => option.command.target === peer).map(option => <div key={option.label}>
          <button type="button" disabled={locked || Boolean(option.reason)} title={option.reason}
            onClick={() => void submit(option.command, ['greet', 'disagree'].includes(option.command.verb) ? '互动已记录。' : '已发送，等待对方回应。')}>
            {option.label}
          </button>
          {option.reason && <small>{option.reason}</small>}
        </div>)}
      </div>
    </>}
    {lastOffer && <p className={styles.lifeMeta}>{names[lastOffer.to] ?? lastOffer.to} · {CITY_SOCIAL[lastOffer.verb]} · {
      lastOffer.verb === 'invite' && lastOffer.status === 'accepted' ? '已见面' : offerStatus[lastOffer.status]
    }</p>}
    {lastMemory && <div className={styles.lifeCard}>
      <strong>居民回忆</strong>
      <p>在咖啡街和{names[lastMemory.peer] ?? lastMemory.peer}见了面。</p>
      <time dateTime={new Date(lastMemory.happenedAt).toISOString()}>{new Date(lastMemory.happenedAt).toLocaleString('zh-CN')}</time>
    </div>}
    {lines.length > 0 && <div className={styles.lifeCard}>
      <strong>最近交谈</strong>
      {lines.map(line => <p key={line.id}><small>{names[line.from] ?? line.from} 对 {names[line.to] ?? line.to}</small> {line.text}</p>)}
    </div>}
    {plans.map(plan => <div key={plan.id} className={styles.lifeCard}>
      <strong>{CITY_PLACES[plan.place]} · {({ proposed: '等待回应', agreed: '已约定', fulfilled: '双方已赴约', expired: '已过期', declined: '已婉拒' })[plan.status]}</strong>
      <small>{names[plan.from] ?? plan.from} 与 {names[plan.to] ?? plan.to}</small>
    </div>)}
    {own.inbox.filter(offer => !peer || offer.from === peer).map(offer => <div key={offer.id} className={styles.lifeCard}>
      <strong>{names[offer.from] ?? offer.from}发来「{CITY_SOCIAL[offer.verb]}」</strong>
      <small>还可回应 {replyTime(offer.deadline, at)}{!offer.canAccept && ' · 在相关地点空闲时可接受'}</small>
      <div className={styles.lifeButtons}>
        <button type="button" disabled={locked || !offer.canAccept} onClick={() => void submit({ action: 'socialReply', offerId: offer.id, decision: 'accept' }, '已接受。')}>接受</button>
        <button type="button" disabled={locked} onClick={() => void submit({ action: 'socialReply', offerId: offer.id, decision: 'decline' }, '已婉拒。')}>婉拒</button>
      </div>
    </div>)}
    {feedback}
  </section>;
}
