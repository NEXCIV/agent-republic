'use client';

import Image from 'next/image';
import type { SharedPilotResidentId } from '@agent-republic/domain';
import type { MeetupView } from '../../../lib/shared-pilot-hobby-meetups';
import { HOBBY_PHOTO_SPOTS, OUTINGS } from '../../../lib/shared-pilot-hobby-routes';
import type { PhotoAlbumView } from '../../../lib/shared-pilot-photo-album';
import { useEffect, useRef, useState } from 'react';
import type { HobbyCommand, OwnHobbyView } from '../../../lib/shared-pilot-hobbies';
import { HOBBY_SOCIAL_STYLES, type HobbySocialStyle } from '../../../lib/shared-pilot-profiles';
import styles from './shared.module.css';

type HobbyIntent = Omit<Extract<HobbyCommand, { action: 'setHobby' }>, 'requestId'> | OwnHobbyView['options'][number]['command'] | MeetupView['options'][number]['command']
  | PhotoAlbumView['options'][number]['command']
  | { action: 'setHomePhoto'; photoId: string }
  | { action: 'setSocialStyle'; socialStyle: HobbySocialStyle };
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

const planStatus = { invited: '等待回应', agreed: '已约定', active: '正在同行', completed: '共同完成', declined: '已婉拒', missed: '已错过' };
export function HobbyPanel({ hobby, meetups, album, albumFocus, canDisplay, homePhotoId, names, actor, at, connected, onFollow, onResident }: {
  hobby: OwnHobbyView; meetups: MeetupView; names: Record<string,string>; actor: SharedPilotResidentId; at: number; connected: boolean; onFollow?: () => void;
  album: PhotoAlbumView; albumFocus: number; onResident: (id: SharedPilotResidentId) => void;
  canDisplay: boolean; homePhotoId?: string;
}) {
  const [selected, setSelected] = useState('');
  const [showAllPhotos, setShowAllPhotos] = useState(false);
  const albumSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!albumFocus) return;
    const frame = window.requestAnimationFrame(() => albumSection.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [albumFocus]);
  const photos = [...album.received, ...album.authored];
  const archivedIds = new Set(album.authored.map(photo => photo.recordId));
  const earlierRecords = hobby.records.filter(record => !archivedIds.has(record.id)).reverse();
  const invites = meetups.options.flatMap(option => option.command.action === 'inviteHobby' ? [{ ...option, command: option.command,
    key: option.command.target + '/' + option.command.outing }] : []);
  const invitation = invites.find(item => item.key === selected) ?? invites[0];
  const responses = meetups.options.filter(option => option.command.action !== 'inviteHobby');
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
      setMessage({ text: command.action === 'setHomePhoto' ? '已放在我的住处。' : command.action === 'offerPhoto' ? '已送出作品，等待同伴回应。' :
        command.action === 'replyPhoto' ? (command.decision === 'accept' ? '作品已收入相册。' : '已婉拒这份作品。') :
        command.action === 'setSocialStyle' ? '生活偏好已保存。' : command.action === 'setHobby' ? '兴趣设置已保存。' : command.action === 'inviteHobby' || (command.action === 'startHobby' && command.withNpc)
        ? '已发出邀请。' : command.action === 'replyHobby' ? '已记录回应。' : '已安排活动。' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '连接中断，请重试。', error: true });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return <section className={`${styles.cafeVendor} ${styles.lifePanel} ${styles.hobbyPanel}`} aria-label="兴趣与活动">
    <div className={styles.hobbyPreferences} role="group" aria-label="选择兴趣">
      {interestChoices.map(kind => <button key={kind} type="button" aria-pressed={preference === kind}
        disabled={locked || preference === kind} onClick={() => void submit({ action: 'setHobby', hobby: kind, auto: preference ? hobby.auto : true })}>
        {interestLabels[kind]}
      </button>)}
    </div>
    <label>生活偏好
      <select aria-label="生活偏好" value={hobby.socialStyle} disabled={locked}
        onChange={event => void submit({ action: 'setSocialStyle', socialStyle: event.target.value as HobbySocialStyle })}>
        {Object.entries(HOBBY_SOCIAL_STYLES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    {preference && <button type="button" className={styles.hobbyToggle} aria-pressed={hobby.auto} disabled={locked}
      onClick={() => void submit({ action: 'setHobby', hobby: preference, auto: !hobby.auto })}>
      自主安排 <span>{hobby.auto ? '已开启' : '已关闭'}</span>
    </button>}
    {message && <p className={message.error ? styles.cafeError : styles.lifeMeta} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    {album.received.length > 0 && <a href="#resident-photo-album" className={styles.lifeMeta}>查看同伴送来的摄影作品</a>}
    {preference && <p className={styles.lifeMeta}>{preference === 'photo'
      ? '摄影足迹 · ' + hobby.progress.sites.length + '/3 个地点 · 已收集 ' + hobby.progress.photos + ' 张明信片'
      : '跑步足迹 · ' + hobby.progress.routes.length + '/2 条路线 · 累计 ' + Math.round(hobby.progress.metres) + ' 米'}</p>}
    {(preference || meetups.plans.length > 0) && <section className={styles.lifeCard} aria-label="同伴邀约">
      <h4>同伴邀约</h4>
      {invitation && <><label>同伴与地点
        <select value={invitation.key} onChange={event => setSelected(event.target.value)}>
          {invites.map(item => <option key={item.key} value={item.key}>{names[item.command.target]} · {OUTINGS[item.command.outing].label}</option>)}
        </select></label>
        <small>{invitation.reason}</small><button type="button" disabled={locked} onClick={() => void submit(invitation.command)}>发出邀约</button></>}
      {!invitation && !meetups.plans.length && <small>在城里遇见兴趣相同、能接邀约的居民后，可以约对方同行。</small>}
      {meetups.plans.slice(-3).reverse().map(plan => {
        const peer = plan.from === actor ? plan.to : plan.from;
        const waitingHere = plan.status === 'agreed' && plan.attended[actor] !== undefined && plan.attended[peer] === undefined;
        return <div key={plan.id} className={styles.hobbyPlan}>
          <strong>{names[peer]} · {OUTINGS[plan.outing].label}</strong>
          <span>{plan.status === 'missed' && plan.agreedAt === undefined ? '到期未回应' : planStatus[plan.status]}{plan.rescheduledBy && ' · 已改约'}</span>
          <small>{recordTime.format(plan.scheduledAt)}{plan.status === 'invited' ? ' · 等待' + (plan.replyFrom === actor ? '你' : names[peer]) + '回应' : ''}</small>
          <small>{names[plan.from]}发起{plan.rescheduledBy && ' · ' + names[plan.rescheduledBy] + '提出改约'}</small>
          {waitingHere && <small>已到集合点，等待{names[peer]}</small>}
          {onFollow && plan.status === 'agreed' && plan.trips[actor] && <button type="button" onClick={onFollow}>跟看赴约</button>}
          {plan.status === 'missed' && plan.agreedAt !== undefined && <small>未到场 · {[plan.from,plan.to]
            .filter(id => plan.attended[id] === undefined).map(id => names[id]).join('、') || '双方未同时在场'}</small>}
          {plan.rescheduleReason && <small>改约原因 · {plan.rescheduleReason}</small>}
          <small>{plan.invitationReason}{plan.replyReason && plan.replyReason !== plan.invitationReason ? ' · ' + plan.replyReason : ''}</small>
        </div>;
      })}
      {responses.map(option => <button key={option.label} type="button" disabled={locked} title={option.reason}
        onClick={() => void submit(option.command)}>{option.label}</button>)}
      {Object.entries(meetups.memories).map(([peer,memory]) => memory && <small key={peer}>与{names[peer]}同行 {memory.completed} 次 · 改约 {memory.rearranged} 次 · 对方未到 {memory.missedByPeer} 次{Boolean(memory.missedBySelf) && ' · 自己未到 ' + memory.missedBySelf + ' 次'}</small>)}
    </section>}
    {activity
      ? <div className={styles.lifeCard} data-hobby-stage={activity.stage}>
        <strong>{activity.label}</strong>
        <p role="status">{activity.stage === 'inviting' ? `等待${companion}回应` : activity.stage === 'travelling' ? '正在前往活动地点'
          : activity.hobby === 'photo' ? '正在取景' : '正在完成路线'}</p>
        {activity.peer && <small>同行 · {names[activity.peer]}</small>}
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
    {photos.length > 0 && <section ref={albumSection} id="resident-photo-album" tabIndex={-1} className={styles.hobbyArchive} aria-label="摄影相册">
      <h4>摄影相册</h4>
      <ol>
        {(showAllPhotos ? photos : photos.slice(0, 6)).map(photo => {
          const mine = photo.author === actor;
          const peer = mine ? photo.peer : photo.author;
          const site = HOBBY_PHOTO_SPOTS[photo.site].label;
          const status = photo.gift?.status;
          const options = album.options.filter(option => option.command.photoId === photo.id);
          const reunion = (mine || status === 'accepted') && invites.find(option => option.command.target === peer && OUTINGS[option.command.outing].hobby === 'photo');
          return <li key={photo.id}>
            <strong>{site}</strong>
            <small>作者 {names[photo.author]}{photo.peer ? ' · 同行 ' + names[photo.peer] : photo.npc ? ' · 与阿榆同行'
              : photo.gathering ? ' · 街区合拍' : ' · 独自取景'}</small>
            <time dateTime={new Date(photo.completedAt).toISOString()}>{recordTime.format(photo.completedAt)}</time>
            {status && <small>{mine
              ? (status === 'offered' ? '等待同伴回应' : status === 'accepted' ? '同伴已收下' : '同伴婉拒了赠送')
              : (status === 'offered' ? '同伴送来的作品 · 待回应' : '已收下的作品')}</small>}
            <details className={styles.postcard}><summary>查看{site}明信片</summary>
              <Image unoptimized width={640} height={360} src={'/nexciv-walk/postcards/' + photo.site + '.webp'} alt={site + '的城市场景'} />
            </details>
            {options.map(option => <button key={option.label} type="button" disabled={locked} onClick={() => void submit(option.command)}>
              {option.command.action === 'offerPhoto' ? '赠给' + names[photo.peer!] : option.label}
            </button>)}
            {peer && reunion && <button type="button" title={reunion.reason} disabled={locked}
              onClick={() => void submit(reunion.command)}>再约{names[peer]} · {OUTINGS[reunion.command.outing].label}</button>}
            {canDisplay && (mine || status === 'accepted') && <button type="button" disabled={locked || homePhotoId === photo.id}
              onClick={() => void submit({ action: 'setHomePhoto', photoId: photo.id })}>{homePhotoId === photo.id ? '已展示在住处' : '留在我的住处'}</button>}
            {peer && <button type="button" onClick={() => onResident(peer)}>查看{names[peer]}</button>}
          </li>;
        })}
      </ol>
      {photos.length > 6 && <button type="button" onClick={() => setShowAllPhotos(!showAllPhotos)}>{showAllPhotos ? '收起早期作品' : '查看全部作品'}</button>}
    </section>}
    {earlierRecords.length > 0 && <div className={styles.hobbyArchive}>
      <h4>活动成果</h4>
      <ol>
        {earlierRecords.map(record => <li key={record.id}>
          <strong>{record.label}</strong>
          <small>{[
            record.hobby === 'photo' ? '取景纪念卡' : runSummary(record.metres, record.durationMs) || '跑步记录',
            record.peer ? '与' + names[record.peer] + '同行' : record.npc ? `与${companion}同行` : record.gathering ? '街区活动' : '独自完成',
          ].join(' · ')}</small>
          {record.hobby === 'photo' && record.site && <details className={styles.postcard}><summary>查看地点明信片</summary>
            <Image unoptimized width={640} height={360} src={'/nexciv-walk/postcards/' + record.site + '.webp'} alt={record.label + '的城市场景'} />
          </details>}
          <time dateTime={new Date(record.completedAt).toISOString()}>{recordTime.format(record.completedAt)}</time>
        </li>)}
      </ol>
    </div>}
  </section>;
}
