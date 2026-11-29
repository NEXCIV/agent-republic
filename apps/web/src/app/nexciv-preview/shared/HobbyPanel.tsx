'use client';

import { useRef, useState } from 'react';
import type { HobbyCommand, OwnHobbyView } from '../../../lib/shared-pilot-hobbies';
import styles from './shared.module.css';

type HobbyIntent = Omit<Extract<HobbyCommand, { action: 'setHobby' }>, 'requestId'> | OwnHobbyView['options'][number]['command'];
type HobbyKind = NonNullable<OwnHobbyView['preference']>;

const interestLabels = { photo: '城市摄影', run: '城市跑步' } satisfies Record<HobbyKind, string>;
const interestChoices = Object.keys(interestLabels) as HobbyKind[];
const companion = '阿榆';
const recordTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function runSummary(metres?: number, durationMs?: number) {
  const distance = metres === undefined ? undefined : metres >= 1000 ? `${(metres / 1000).toFixed(2)} 公里` : `${Math.round(metres)} 米`;
  const seconds = durationMs === undefined ? undefined : Math.round(durationMs / 1000);
  const duration = seconds === undefined ? undefined : seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return [distance, duration].filter(Boolean).join(' · ');
}

export function HobbyPanel({ hobby, at, connected, onFollow }: { hobby: OwnHobbyView; at: number; connected: boolean; onFollow?: () => void }) {
  const sending = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [lastAcceptedAt, setLastAcceptedAt] = useState<number>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const locked = !connected || pending || (lastAcceptedAt !== undefined && at <= lastAcceptedAt);
  const { activity, preference, bond, lastReply } = hobby;
  const eligibleOptions = hobby.options.filter(option => option.command.hobby === preference);
  const blockedReason = eligibleOptions.find(option => option.reason)?.reason;
  const startsAt = activity?.stage === 'travelling' ? activity.startsAt : activity?.arrivesAt;
  const endsAt = activity?.stage === 'travelling' ? activity.arrivesAt : activity?.endsAt;
  const progress = startsAt !== undefined && endsAt !== undefined && endsAt > startsAt
    ? { value: Math.min(endsAt - startsAt, Math.max(0, at - startsAt)), max: endsAt - startsAt }
    : undefined;

  async function submit(command: HobbyIntent) {
    if (locked || sending.current) return;
    sending.current = true;
    setPending(true);
    setMessage(undefined);
    const key = JSON.stringify(command);
    const request = retry.current?.key === key ? retry.current : { key, id: crypto.randomUUID() };
    retry.current = request;
    try {
      const response = await fetch('/api/nexciv-preview/shared?profile=1', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...command, requestId: request.id }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500) retry.current = null;
        throw new Error(result.error ?? '活动暂时无法安排。');
      }
      retry.current = null;
      setLastAcceptedAt(result.acceptedAt);
      setMessage({ text: command.action === 'setHobby' ? '兴趣设置已保存。' : command.withNpc ? '已发出邀请。' : '已安排活动。' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '连接中断，请重试。', error: true });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return <section className={`${styles.cafeVendor} ${styles.lifePanel} ${styles.hobbyPanel}`} aria-label="兴趣与活动">
    <h3>兴趣与活动</h3>
    <div className={styles.hobbyPreferences} role="group" aria-label="选择兴趣">
      {interestChoices.map(kind => <button key={kind} type="button" aria-pressed={preference === kind}
        disabled={locked || preference === kind} onClick={() => void submit({ action: 'setHobby', hobby: kind, auto: hobby.auto })}>
        {interestLabels[kind]}
      </button>)}
    </div>
    {preference && <button type="button" className={styles.hobbyToggle} aria-pressed={hobby.auto} disabled={locked}
      onClick={() => void submit({ action: 'setHobby', hobby: preference, auto: !hobby.auto })}>
      自主安排 <span>{hobby.auto ? '已开启' : '已关闭'}</span>
    </button>}
    {message && <p className={message.error ? styles.cafeError : styles.lifeMeta} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    {activity
      ? <div className={styles.lifeCard} data-hobby-stage={activity.stage}>
        <strong>{activity.label}</strong>
        <p role="status">{activity.stage === 'inviting' ? `等待${companion}回应` : activity.stage === 'travelling' ? '正在前往活动地点'
          : activity.hobby === 'photo' ? '正在取景' : '正在完成路线'}</p>
        {activity.npc && activity.stage !== 'inviting' && <small>同行 · {companion}</small>}
        {progress && <progress aria-label="活动进度" {...progress} />}
        {onFollow && activity.stage !== 'inviting' && <button type="button" onClick={onFollow}>跟看活动</button>}
      </div>
      : preference && <div className={styles.hobbyActions}>
        {(hobby.busy || hobby.readyAt > at) && <p className={styles.lifeMeta}>
          {hobby.busy ? '当前有其他安排。' : `下一次活动还需 ${Math.ceil((hobby.readyAt - at) / 1000)} 秒。`}
        </p>}
        {eligibleOptions.map(option => <button type="button" key={option.label}
          disabled={locked || hobby.busy || hobby.readyAt > at || Boolean(option.reason)}
          title={option.reason} onClick={() => void submit(option.command)}>{option.label}</button>)}
        {blockedReason && !hobby.busy && hobby.readyAt <= at && <p className={styles.lifeMeta}>{blockedReason}</p>}
      </div>}
    {lastReply && activity?.stage !== 'inviting' && <div className={styles.hobbyReply} role="status">
      <strong>{companion}{lastReply.decision === 'accepted' ? '接受了邀请' : '婉拒了邀请'}</strong>
      {lastReply.detail && <p>{lastReply.detail}</p>}
    </div>}
    {bond.meetings > 0 && <p className={styles.hobbyBond}>与{companion}同行 {bond.meetings} 次 · 熟悉度 {bond.familiarity}</p>}
    {hobby.records.length > 0 && <div className={styles.hobbyArchive}>
      <h4>活动成果</h4>
      <ol>
        {[...hobby.records].sort((first, second) => second.completedAt - first.completedAt).map(record => <li key={record.id}>
          <strong>{record.label}</strong>
          <small>{[
            record.hobby === 'photo' ? '取景纪念卡' : runSummary(record.metres, record.durationMs) || '跑步记录',
            record.npc ? `与${companion}同行` : '独自完成',
          ].join(' · ')}</small>
          <time dateTime={new Date(record.completedAt).toISOString()}>{recordTime.format(record.completedAt)}</time>
        </li>)}
      </ol>
    </div>}
  </section>;
}
