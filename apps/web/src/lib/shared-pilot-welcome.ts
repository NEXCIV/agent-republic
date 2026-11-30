import { z } from 'zod';
import type { OwnHobbyView } from './shared-pilot-hobbies';

export const WISH_LIMIT = 120;
export const welcomeWishSchema = z.string().trim().min(1).max(WISH_LIMIT)
  .refine(text => !/[\p{Cc}\p{Cf}]/u.test(text));

export function wishInterest(text: string) {
  if (/摄影|拍照|拍下|取景|相机/.test(text)) return 'photo';
  if (/跑步|约跑|慢跑|晨跑|夜跑/.test(text)) return 'run';
}

export const wantsCompany = (text: string) => /交(?:个|些|几个|新)?朋友|(?:认识|结识)(?:[^，。！？,.!?]*)(?:人|朋友|跑友|同伴|居民)|同行|找[^，。！？,.!?]*(?:搭档|跑友)|结伴|一起.{0,5}(?:跑步|摄影|拍照|取景)/.test(text);

type Result = Pick<OwnHobbyView['records'][number], 'id' | 'hobby' | 'label' | 'completedAt' | 'peer' | 'npc'>;
export type WelcomeWish = { wish: string; at: number; result?: Result };

export function settleWelcome(welcome: WelcomeWish | undefined, record: Result) {
  if (!welcome || welcome.result || welcome.at > record.completedAt) return;
  const interest = wishInterest(welcome.wish);
  if (!(interest || wantsCompany(welcome.wish)) || (interest && record.hobby !== interest)) return;
  if (!interest && !(record.peer || record.npc)) return;
  const { id, hobby, label, completedAt, peer, npc } = record;
  welcome.result = { id, hobby, label, completedAt, peer, npc };
}

export function welcomeOuting(welcome: WelcomeWish | undefined, hobby: OwnHobbyView) {
  if (!welcome || welcome.result || !hobby.auto || hobby.busy) return;
  const interest = wishInterest(welcome.wish);
  const company = wantsCompany(welcome.wish);
  if ((!interest && !company) || (interest && hobby.preference !== interest)) return;
  const lakeside = /湖|北岸|滨水|码头/.test(welcome.wish);
  const town = /广场/.test(welcome.wish);
  const cafe = /咖啡/.test(welcome.wish);
  const options = hobby.options.filter(option => !option.reason);
  const place = (command: typeof options[number]['command']) => command.hobby === 'photo'
    ? (lakeside ? command.site === 'pier' : town ? command.site === 'plaza' : cafe ? command.site === 'cafe' : command.site === 'pier')
    : command.route === (lakeside ? 'shore' : 'plaza');
  const companions = company && hobby.socialStyle !== 'solo';
  const allowed = options.filter(option => interest || option.command.withNpc);
  const choice = allowed.find(({ command }) => command.withNpc === companions && place(command))
    ?? allowed.find(({ command }) => command.withNpc === companions);
  if (choice) return { ...choice, reason: '想试试入城时给自己定下的愿望' };
}
