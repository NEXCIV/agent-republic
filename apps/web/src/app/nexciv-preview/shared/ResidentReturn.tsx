'use client';

import type { SharedPilotResidentId } from '@agent-republic/domain';
import { HOBBY_PHOTO_SPOTS, OUTINGS } from '../../../lib/shared-pilot-hobby-routes';
import { useReturnWindow, type OwnLifeView } from './CityLifePanel';
import styles from './shared.module.css';

export function ResidentReturn({ actor, residentKey, own, at, names, onAlbum, onHobbies, onResident }: {
  actor: SharedPilotResidentId; residentKey: string; own: OwnLifeView; at: number; names: Record<string, string>;
  onAlbum: (trigger: HTMLButtonElement) => void; onHobbies: (trigger: HTMLButtonElement) => void;
  onResident: (id: SharedPilotResidentId) => void;
}) {
  const { window, markRead } = useReturnWindow('nexciv:resident-return:' + residentKey, at);
  if (!window) return null;
  const during = (time: number) => time > window.from && time <= window.through;
  const gift = own.photoAlbum.received.find(photo => photo.gift && during(photo.gift.offeredAt));
  const plan = [...own.hobbyMeetups.plans].reverse().find(row =>
    (row.status === 'invited' && row.replyFrom === actor && during(row.createdAt))
    || (row.closedAt !== undefined && row.status !== 'completed' && during(row.closedAt)));
  const latest = [...own.hobby.records].reverse().find(record => during(record.completedAt));
  const photo = own.photoAlbum.authored.find(record => during(record.completedAt));
  const result = own.welcome?.result && during(own.welcome.result.completedAt) ? own.welcome.result : latest;
  if (!gift && !plan && !result && !photo) return null;

  let notification: string;
  let peer: SharedPilotResidentId | undefined;
  let opensAlbum = false;
  if (gift) {
    peer = gift.author;
    notification = names[peer] + '送来了「' + HOBBY_PHOTO_SPOTS[gift.site].label + '」的明信片';
    opensAlbum = true;
  } else if (plan) {
    peer = plan.from === actor ? plan.to : plan.from;
    const label = OUTINGS[plan.outing].label;
    notification = plan.status === 'invited' ? names[peer] + '在等你回应「' + label + '」的邀约'
      : '和' + names[peer] + '的「' + label + '」邀约' + (plan.status === 'declined' ? '已婉拒' : '已错过');
  } else if (result) {
    peer = result.peer;
    const companion = peer ? '和' + names[peer] + '一起' : result.npc ? '和阿榆一起' : '';
    notification = companion + (result.hobby === 'photo' ? '在「' + result.label + '」拍了一张明信片' : '完成了「' + result.label + '」');
    opensAlbum = result.hobby === 'photo';
  } else if (photo) {
    peer = photo.peer;
    notification = '带回一张「' + HOBBY_PHOTO_SPOTS[photo.site].label + '」的明信片';
    opensAlbum = true;
  } else return null;

  return <section className={styles.lifeCard} aria-label="回城后续">
    <strong>离开期间</strong>
    <p>{notification}</p>
    <div className={styles.cameraActions}>
      <button type="button" onClick={event => {
        if (opensAlbum) onAlbum(event.currentTarget);
        else onHobbies(event.currentTarget);
      }}>{opensAlbum ? '查看摄影相册' : '查看兴趣与活动'}</button>
      {peer && <button type="button" onClick={() => onResident(peer)}>查看{names[peer]}</button>}
      <button type="button" onClick={markRead}>标记已读</button>
    </div>
  </section>;
}
