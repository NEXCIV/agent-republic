'use client';

import { useRef, useState } from 'react';
import type { SharedPilotResidentId } from '@agent-republic/domain';
import { CITY_JOBS, CITY_SOCIAL, type LifeIntent, type ownLife } from '../../../lib/shared-pilot-life';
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
  const jobs = (Object.keys(CITY_JOBS) as (keyof typeof CITY_JOBS)[]).filter(id => !workplace || workplace === id);

  return <section className={`${styles.cafeVendor} ${styles.lifePanel}`} aria-label={workplace ? `${CITY_JOBS[workplace].workplace}招聘` : '职业与招聘'}>
    <h3>{workplace ? '现场招聘' : '职业与招聘'}</h3>
    {career.jobId && <div className={styles.lifeCard}>
      <strong>{CITY_JOBS[career.jobId].title}</strong>
      <small>{career.rank} · 已完成 {career.experience} 班 · {career.completedTasks} 项工作</small>
      {(working || travelling) && <p data-shift={shift.stage} role="status">{working ? '正在值班' : '正在去上班'}</p>}
      {working && <progress aria-label="当班进度" max={shift.endsAt - shift.arrivesAt} value={Math.max(0, at - shift.arrivesAt)} />}
      {!working && !travelling && career.readyAt > at && <small>下一班还有 {Math.ceil((career.readyAt - at) / 1000)} 秒</small>}
      {(working || travelling) && onFollow && <button type="button" onClick={onFollow}>跟看工作</button>}
      <div className={styles.lifeButtons}>
        {own.careerActions.map(option => <button type="button" key={option.label} disabled={locked || Boolean(option.reason)}
          title={option.reason} onClick={() => void submit(option.command, option.command.action === 'startShift' ? '已开始上班行程。'
            : option.command.action === 'workStep' ? `已登记「${option.label}」。` : '职业安排已更新。')}>
          {option.label}
        </button>)}
      </div>
    </div>}
    {!career.jobId && jobs.map(jobId => {
      const job = CITY_JOBS[jobId];
      return <div key={jobId} className={styles.lifeCard}>
        <strong>{job.title}</strong><p>{job.description}</p>
        <small>{job.workplace} · 已积累 {own.experience[jobId]} 班经验</small>
        <button type="button" disabled={locked} onClick={() => void submit({ action: 'applyJob', jobId }, `已入职${job.title}。`)}>应聘{job.title}</button>
      </div>;
    })}
    {feedback}
  </section>;
}

const offerStatus = { pending: '等待对方回应', declined: '对方婉拒', expired: '已过期', accepted: '对方已接受', meeting: '双方赴约中' } as const;

export function ResidentSocialPanel({ own, at, connected, peerName, inboxOnly = false }: LifeProps & { peerName: string; inboxOnly?: boolean }) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const { familiarity, trust, tension } = own.relationship;
  const relation = tension >= 16 ? '有些紧张' : trust >= 16 ? '朋友' : familiarity >= 3 ? '认识' : '陌生';

  if (inboxOnly && !own.inbox.length) return null;
  return <section className={`${styles.cafeVendor} ${styles.lifePanel}`} aria-label={inboxOnly ? '社交收件' : '居民社交'}>
    <h3>{inboxOnly ? '社交收件' : `与${peerName}互动`}</h3>
    {!inboxOnly && <>
      <div className={styles.lifeCard}>
        <strong>关系 · {relation}</strong>
        <small>熟悉 {familiarity} · 信任 {trust}{tension > 0 ? ` · 摩擦 ${tension}` : ''}</small>
      </div>
      <div className={styles.lifeSocialOptions}>
        {own.socialActions.map(option => <div key={option.label}>
          <button type="button" disabled={locked || Boolean(option.reason)} title={option.reason}
            onClick={() => void submit(option.command, ['greet', 'disagree'].includes(option.command.verb) ? '互动已记录。' : '已发送，等待对方回应。')}>
            {option.label}
          </button>
          {option.reason && <small>{option.reason}</small>}
        </div>)}
      </div>
      {own.outbox[0] && <p className={styles.lifeMeta}>{CITY_SOCIAL[own.outbox.at(-1)!.verb]} · {offerStatus[own.outbox.at(-1)!.status]}</p>}
    </>}
    {own.inbox.map(offer => <div key={offer.id} className={styles.lifeCard}>
      <strong>{peerName}发来「{CITY_SOCIAL[offer.verb]}」</strong>
      <small>{offer.canAccept ? `还可回应 ${Math.max(0, Math.ceil((offer.deadline - at) / 1000))} 秒` : '在相关地点空闲时可接受。'}</small>
      <div className={styles.lifeButtons}>
        <button type="button" disabled={locked || !offer.canAccept} onClick={() => void submit({ action: 'socialReply', offerId: offer.id, decision: 'accept' }, '已接受。')}>接受</button>
        <button type="button" disabled={locked} onClick={() => void submit({ action: 'socialReply', offerId: offer.id, decision: 'decline' }, '已婉拒。')}>婉拒</button>
      </div>
    </div>)}
    {feedback}
  </section>;
}
