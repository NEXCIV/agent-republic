import { SHARED_PILOT_PLACE_IDS, sharedPilotMoveRequestSchema, sharedPilotSpeechSchema, type SharedPilotResidentId as Resident, type SharedPilotPlaceId as Place } from '@agent-republic/domain';
import { z } from 'zod';
import { SHARED_SIMULATION_RESIDENT_IDS } from './shared-pilot-city-npc';
import { safePilotSpeech } from './shared-pilot-exploration';

export const peerText = sharedPilotSpeechSchema.refine(text => safePilotSpeech(text) && !/nxc_(?:return|shared)_/i.test(text));
export const peerTalkSchema = z.object({
  action: z.literal('peerTalk'), requestId: sharedPilotMoveRequestSchema.shape.requestId,
  target: z.custom<Resident>(v => SHARED_SIMULATION_RESIDENT_IDS.some(id => id === v)), text: peerText,
  replyTo: z.string().uuid().optional(), planPlace: z.enum(SHARED_PILOT_PLACE_IDS).optional(),
  planDecision: z.enum(['accept', 'decline']).optional(),
}).strict();
type Talk = z.infer<typeof peerTalkSchema>;
type Line = { id: string; from: Resident; to: Resident; at: number; text: string; replyTo?: string };
type Plan = { id: string; from: Resident; to: Resident; place: Place; proposedAt: number; expiresAt: number;
  status: 'proposed' | 'agreed' | 'declined' | 'expired' | 'fulfilled'; agreedAt?: number; fulfilledAt?: number };
export type Dialogue = { lines: Line[]; plans: Plan[] };
export type CityDialogues = Record<string, Dialogue>;
const DAY = 86_400_000;
export const dialogueKey = (a: Resident, b: Resident) => [a, b].sort().join('/');
const open = (p: Plan) => p.status === 'proposed' || p.status === 'agreed';

export function dialogueView(all: CityDialogues = {}, actor: Resident, nearby: Resident[], now: number) {
  const own = Object.values(all).filter(d => d.lines.some(l => l.to === actor || l.from === actor));
  const conversations = own.flatMap(d => d.lines).sort((a,b) => a.at - b.at);
  const plans = own.flatMap(d => d.plans).sort((a,b) => a.proposedAt - b.proposedAt);
  const dialogueActions = nearby.flatMap(target => {
    const history = all[dialogueKey(actor, target)];
    const last = history?.lines.at(-1);
    if (last?.from === actor && now - last.at < 120_000) return [];
    const proposal = history?.plans.find(p => p.status === 'proposed' && p.to === actor);
    return [{ target, lastFrom: last?.from, lastAt: last?.at, replyTo: last?.from === target ? last.id : undefined,
      pendingPlan: proposal?.id, canPropose: !history?.plans.some(open) }];
  });
  return { conversations, plans, dialogueActions };
}

export function recordTalk(all: CityDialogues, actor: Resident, cmd: Talk, now: number, id: string) {
  const pair = dialogueKey(actor, cmd.target);
  const thread = all[pair] ?? { lines: [], plans: [] };
  const last = thread.lines.at(-1);
  if (cmd.replyTo && (!last || last.id !== cmd.replyTo || last.from !== cmd.target)) return '这句发言已经变化，请先重新观察。';
  if (last && now - last.at < 120_000 && (last.from === actor || !cmd.replyTo)) return '请给对方回应的机会，或引用刚刚收到的发言。';
  if (cmd.planPlace && cmd.planDecision) return '一次发言只能发起或回应一项约定。';
  if (cmd.planPlace && thread.plans.some(open)) return '你们还有一项约定待处理。';
  const proposal = thread.plans.find(p => p.status === 'proposed' && p.to === actor);
  if (cmd.planDecision && (!proposal || !cmd.replyTo)) return '只能回应这位居民向你提出的待定约定。';
  if (proposal && cmd.planDecision) {
    proposal.status = cmd.planDecision === 'accept' ? 'agreed' : 'declined';
    if (proposal.status === 'agreed') proposal.agreedAt = now;
  }
  if (cmd.planPlace) {
    thread.plans = [...thread.plans.slice(-7), { id, from: actor, to: cmd.target, place: cmd.planPlace,
      proposedAt: now, expiresAt: now + DAY, status: 'proposed' }];
  }
  thread.lines = [...thread.lines.slice(-15), { id, from: actor, to: cmd.target, at: now, text: cmd.text, replyTo: cmd.replyTo }];
  all[pair] = thread;
  return undefined;
}

export function settlePlans(all: CityDialogues | undefined, now: number,
  arrived: (who: Resident, where: Place, since: number) => number | undefined,
  fulfilled: (p: Plan, at: number) => void) {
  let changed = false;
  for (const thread of Object.values(all ?? {})) for (const plan of thread.plans) {
    if (!open(plan)) continue;
    if (plan.status === 'agreed' && plan.agreedAt !== undefined) {
      const a = arrived(plan.from, plan.place, plan.agreedAt);
      const b = arrived(plan.to, plan.place, plan.agreedAt);
      if (a !== undefined && b !== undefined && Math.max(a,b) < plan.expiresAt) {
        plan.status = 'fulfilled';
        plan.fulfilledAt = Math.max(a,b);
        fulfilled(plan, plan.fulfilledAt);
        changed = true;
        continue;
      }
    }
    if (now >= plan.expiresAt) { plan.status = 'expired'; changed = true; }
  }
  return changed;
}
