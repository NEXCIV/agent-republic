import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { SHARED_SIMULATION_RESIDENT_IDS } from './shared-pilot-city-npc';
import { beginTogether, makeHobbyActivity, placeOf, type HobbyDestination, type HobbyState } from './shared-pilot-hobbies';
import { REST_MS } from './shared-pilot-routine';
import type { CityPoint } from './cafe-geometry';
import { HOBBY_PHOTO_SPOTS, OUTINGS, RUN_ROUTES, type Outing } from './shared-pilot-hobby-routes';
import { meetupPhotoMemories } from './shared-pilot-photo-album';

const outings = Object.keys(OUTINGS) as [Outing, ...Outing[]];
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
const reply = { offerId: z.string().uuid(), revision: z.number().int().positive(), requestId };
export const hobbyMeetupActions = [
  z.object({ action: z.literal('inviteHobby'), requestId, target: z.custom<Resident>(v => SHARED_SIMULATION_RESIDENT_IDS.some(id => id === v)), outing: z.enum(outings) }).strict(),
  z.object({ action: z.literal('replyHobby'), ...reply, decision: z.enum(['accept','later','decline']) }).strict(),
  z.object({ action: z.literal('attendHobby'), ...reply }).strict(),
] as const;
type Command = z.infer<(typeof hobbyMeetupActions)[number]>;
type WithoutId<T> = T extends unknown ? Omit<T, 'requestId'> : never;
type Intent = WithoutId<Command>;
type Status = 'invited' | 'agreed' | 'active' | 'completed' | 'declined' | 'missed';
type Plan = { id: string; from: Resident; to: Resident; outing: Outing; status: Status; revision: number;
  replyFrom: Resident; createdAt: number; scheduledAt: number; deadline: number; rescheduledBy?: Resident; agreedAt?: number;
  trips: Partial<Record<Resident, string>>; attended: Partial<Record<Resident, number>>; endsAt?: number; closedAt?: number;
  invitationReason: string; replyReason?: string; rescheduleReason?: string };
type History = { completed: number; missedByPeer: number; missedBySelf?: number; lastOutcome?: 'completed' | 'missedByPeer'; rearranged: number; lastAt: number };
export type MeetupState = { plans: Plan[]; met: Record<string, true>; memories: Partial<Record<Resident, Partial<Record<Resident, History>>>> };
export const emptyMeetups = (): MeetupState => ({ plans: [], met: {}, memories: {} });
const key = (a: Resident, b: Resident) => [a,b].sort().join('/');
const WINDOW = 180_000;
const participants = (plan: Plan) => [plan.from, plan.to] as const;
const open = (p: Plan) => p.status === 'invited' || p.status === 'agreed' || p.status === 'active';
const emptyHistory = (): History => ({ completed: 0, missedByPeer: 0, rearranged: 0, lastAt: 0 });
export function rememberEncounter(state: MeetupState, a: Resident, b: Resident) {
  const pair = key(a,b);
  if (state.met[pair]) return false;
  state.met[pair] = true;
  return true;
}
function reason(history?: History) {
  if (history?.missedByPeer && history.lastOutcome !== 'completed') return '对方曾有约未到，可换个时段或另选同伴';
  if (history?.completed) return '之前一起完成过活动';
  if (history?.rearranged) return '之前协商过改约';
  return '已经遇见，兴趣相同';
}
export function meetupView(state: MeetupState | undefined, hobbies: HobbyState | undefined, actor: Resident, now: number,
  free: boolean, peers: Resident[], availableAt: (who: Resident) => number, distanceTo?: (who: Resident, point: CityPoint) => number, tired = false,
  affinity: (who: Resident) => number = () => 0) {
  const plans = (state?.plans ?? []).filter(p => participants(p).includes(actor));
  const memories = state?.memories[actor] ?? {};
  const photoMemories = meetupPhotoMemories(hobbies?.photos, actor);
  const remembersPhoto = (peer: Resident) => memories[peer]?.lastOutcome === 'missedByPeer' ? undefined : photoMemories.get(peer);
  const whyFor = (peer: Resident, outing: Outing) => {
    const entry = OUTINGS[outing].hobby === 'photo' && remembersPhoto(peer);
    if (!entry) return reason(memories[peer]);
    const place = HOBBY_PHOTO_SPOTS[entry.photo.site].label;
    return '之前一起完成过' + place + '取景' + (entry.received ? '，还收到了对方的明信片' : '');
  };
  const preference = hobbies?.profiles[actor]?.preference;
  const options: { command: Intent; label: string; reason: string; preferred: boolean }[] = [];
  const add = (command: Intent, label: string, why: string, preferred = false) => options.push({ command, label, reason: why, preferred });
  const pending = plans.find(open);
  if (pending) {
    const peer = actor === pending.from ? pending.to : pending.from;
    const why = whyFor(peer, pending.outing);
    const ticket = { offerId: pending.id, revision: pending.revision };
    if (pending.status === 'invited' && pending.replyFrom === actor) {
      const stillInterested = preference === OUTINGS[pending.outing].hobby;
      const conflicts = availableAt(actor) > pending.scheduledAt || (!free && pending.scheduledAt <= now);
      const needsRestNow = tired && pending.scheduledAt < now + REST_MS;
      const preferLater = conflicts || needsRestNow || Boolean(memories[peer]?.missedByPeer && memories[peer]?.lastOutcome !== 'completed' && !pending.rescheduledBy);
      add({ action: 'replyHobby', ...ticket, decision: 'accept' }, '接受', why, stillInterested && !preferLater);
      if (!pending.rescheduledBy) add({ action: 'replyHobby', ...ticket, decision: 'later' }, '改约到稍后', conflicts ? '当前安排与活动时间冲突' : needsRestNow ? '精力偏低，想先休息' : why, stillInterested && preferLater);
      add({ action: 'replyHobby', ...ticket, decision: 'decline' }, '婉拒', stillInterested ? why : '当前兴趣已改变', !stillInterested || ((conflicts || needsRestNow) && !!pending.rescheduledBy));
    }
    if (pending.status === 'agreed' && !pending.trips[actor] && now >= pending.scheduledAt && free && !hobbies?.profiles[actor]?.activity) {
      add({ action: 'attendHobby', ...ticket }, '出发赴约', OUTINGS[pending.outing].label, true);
    }
  } else if (preference && free && now >= (hobbies?.profiles[actor]?.readyAt ?? 0)) {
    const score = (id: Resident) => (memories[id]?.completed ?? 0) - 2 * (memories[id]?.missedByPeer ?? 0)
      + (preference === 'photo' && remembersPhoto(id)?.received ? 0.5 : 0);
    const candidates = peers.filter(peer => actor !== peer && state?.met[key(actor,peer)] && hobbies?.profiles[peer]?.preference === preference
      && !state.plans.some(p => open(p) && participants(p).includes(peer))
      && !plans.some(p => participants(p).includes(peer) && (p.closedAt ?? 0) + 60_000 > now))
      .sort((a,b) => score(b) - score(a) || Math.max(now, availableAt(a)) - Math.max(now, availableAt(b))
        || affinity(b) - affinity(a) || a.localeCompare(b));
    const recent = hobbies?.profiles[actor]?.records.at(-1);
    const possiblePlaces = outings.filter(o => OUTINGS[o].hobby === preference);
    for (const peer of candidates) {
      const approach = (outing: Outing) => {
        const activity = OUTINGS[outing];
        const point = activity.hobby === 'photo' ? HOBBY_PHOTO_SPOTS[activity.site].point : RUN_ROUTES[activity.route].points[0]!;
        return Math.max(distanceTo?.(actor, point) ?? 0, distanceTo?.(peer, point) ?? 0);
      };
      const places = [...possiblePlaces].sort((a,b) =>
        Number(OUTINGS[a].label === recent?.label) - Number(OUTINGS[b].label === recent?.label) || approach(a) - approach(b));
      for (const outing of places) {
        const why = [whyFor(peer, outing)];
        const familiarity = affinity(peer);
        if (familiarity) why.push(familiarity === 2 ? '对方以前帮我代班' : '以前聊过天');
        if (availableAt(peer) > now) why.push('对方已有安排，可协商时间');
        if (distanceTo && outing === places[0]) why.push('已考虑双方位置');
        add({ action: 'inviteHobby', target: peer, outing }, '邀请 ' + peer + ' · ' + OUTINGS[outing].label,
          why.join(' · '), peer === candidates[0] && outing === places[0] && Boolean(recent));
      }
    }
  }
  return { plans: plans.slice(-10), memories, options, pending: Boolean(pending) };
}
export type MeetupView = ReturnType<typeof meetupView>;

export function applyMeetup(state: MeetupState, actor: Resident, command: Command, view: MeetupView, now: number,
  availableAt: (who: Resident) => number, newId: () => string, depart: (d: HobbyDestination) => string) {
  const option = view.options.find(({ command: c }) => {
    if (c.action === 'inviteHobby') return command.action === c.action && c.target === command.target && c.outing === command.outing;
    if (command.action === 'inviteHobby' || c.action !== command.action || c.offerId !== command.offerId || c.revision !== command.revision) return false;
    return c.action === 'attendHobby' || (command.action === 'replyHobby' && c.decision === command.decision);
  });
  if (!option) return undefined;
  if (command.action === 'inviteHobby') {
    const id = newId();
    state.plans.push({ id, from: actor, to: command.target, replyFrom: command.target, outing: command.outing, revision: 1,
      createdAt: now, scheduledAt: now, deadline: now + WINDOW, status: 'invited', trips: {}, attended: {}, invitationReason: option.reason });
    // Retain each participant's latest decisions even when the rest of the city is active.
    const keep = new Set(state.plans.filter(open));
    for (const who of SHARED_SIMULATION_RESIDENT_IDS) {
      for (const p of state.plans.filter(p => participants(p).includes(who)).slice(-10)) keep.add(p);
    }
    state.plans = state.plans.filter(p => keep.has(p));
    return id;
  }
  const p = state.plans.find(p => p.id === command.offerId)!;
  if (command.action === 'attendHobby') {
    const activity = activityFor(p, actor);
    p.trips[actor] = depart({ residentId: actor, point: activity.point, place: placeOf(activity), label: activity.label });
    return p.id;
  }
  p.revision++;
  p.replyReason = option.reason;
  if (command.decision === 'later') {
    p.rescheduledBy = actor;
    p.rescheduleReason = option.reason;
    p.replyFrom = actor === p.to ? p.from : p.to;
    p.scheduledAt = Math.max(now + 30_000, availableAt(actor), availableAt(p.replyFrom));
    p.deadline = p.scheduledAt + WINDOW;
    for (const who of participants(p)) memory(state, p, who, now).rearranged++;
  } else if (command.decision === 'accept') {
    p.status = 'agreed';
    p.agreedAt = now;
    p.deadline = Math.max(p.scheduledAt, now) + WINDOW;
  } else {
    p.status = 'declined';
    p.closedAt = now;
  }
  return p.id;
}
function activityFor(plan: Plan, who: Resident) {
  const spec = OUTINGS[plan.outing];
  return makeHobbyActivity(who, { ...spec, action: 'startHobby', withNpc: false }, plan.createdAt, plan.id + '-' + who, who === plan.to);
}
function memory(state: MeetupState, p: Plan, who: Resident, at: number) {
  const peer = who === p.from ? p.to : p.from;
  const memories = state.memories[who] ??= {};
  const entry = memories[peer] ??= emptyHistory();
  entry.lastAt = at;
  return entry;
}
export function advanceMeetups(state: MeetupState, hobbies: HobbyState, now: number,
  arrival: (who: Resident, trip: string) => number | undefined,
  outcome: (plan: Plan, success: boolean, missed: Resident[]) => void) {
  let changed = false;
  for (const p of state.plans) {
    if (!open(p)) continue;
    const both = participants(p);
    if (p.status === 'agreed') {
      const times = both.map(who => p.trips[who] ? arrival(who, p.trips[who]!) : undefined);
      for (const [i, time] of times.entries()) if (time !== undefined && time <= p.deadline && p.attended[both[i]!] === undefined) {
        p.attended[both[i]!] = time;
        changed = true;
      }
      if (times.every((time): time is number => time !== undefined && time <= p.deadline) && both.every(who => !hobbies.profiles[who]?.activity)) {
        const start = Math.max(...times);
        for (const who of both) p.endsAt = beginTogether(hobbies, activityFor(p,who), who === p.from ? p.to : p.from, start, p.id);
        p.status = 'active';
        changed = true;
      }
    }
    if (p.status === 'active' && p.endsAt !== undefined && now >= p.endsAt) {
      for (const who of both) {
        const entry = memory(state, p, who, p.endsAt);
        entry.completed++;
        entry.lastOutcome = 'completed';
      }
      p.status = 'completed';
      p.closedAt = p.endsAt;
      outcome(p, true, []);
      changed = true;
    } else if (p.status !== 'active' && now >= p.deadline) {
      const absent = p.status === 'agreed' ? both.filter(who => p.attended[who] === undefined) : [];
      for (const who of absent) {
        const entry = memory(state, p, who, p.deadline);
        entry.missedBySelf = (entry.missedBySelf ?? 0) + 1;
      }
      if (absent.length === 1) {
        const waiting = memory(state, p, absent[0] === p.from ? p.to : p.from, p.deadline);
        waiting.missedByPeer++;
        waiting.lastOutcome = 'missedByPeer';
      }
      p.status = 'missed';
      p.closedAt = p.deadline;
      outcome(p, false, absent);
      changed = true;
    }
  }
  return changed;
}
