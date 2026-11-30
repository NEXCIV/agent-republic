import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import type { CityDestination } from './city-movement';
import { beginTogether, makeHobbyActivity, placeOf, type HobbyDestination, type HobbyState } from './shared-pilot-hobbies';
import { HOBBY_PHOTO_SPOTS, OUTINGS, RUN_ROUTES, type Outing } from './shared-pilot-hobby-routes';

const outings = Object.keys(OUTINGS) as [Outing, ...Outing[]];
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
const slot = { requestId, gatheringId: z.string().uuid(), round: z.number().int().positive(), revision: z.number().int().positive() };
export const gatheringActions = [
  z.object({ action: z.literal('createGathering'), requestId, outing: z.enum(outings),
    firstIn: z.union([z.literal(1), z.literal(3)]), every: z.union([z.literal(3), z.literal(5)]) }).strict(),
  z.object({ action: z.literal('joinGathering'), ...slot }).strict(),
  z.object({ action: z.literal('leaveGathering'), ...slot }).strict(),
  z.object({ action: z.literal('travelGathering'), ...slot }).strict(),
  z.object({ action: z.literal('takeOverGathering'), ...slot }).strict(),
  z.object({ action: z.literal('postponeGathering'), ...slot }).strict(),
  z.object({ action: z.literal('endGathering'), ...slot }).strict(),
] as const;
type Action = z.infer<(typeof gatheringActions)[number]>;
type WithoutId<T> = T extends Action ? Omit<T, 'requestId'> : never;
type Intent = WithoutId<Action>;

const MINUTE = 60_000;
const CHECK_IN_WINDOW = 45_000;
const HOST_GRACE = 15_000;
const CAPACITY = 6;
type Result = { round: number; at: number; attended: number; outcome: 'held' | 'missed' };
type Round = {
  number: number; revision: number; startsAt: number; postponed: boolean;
  trips: Partial<Record<Resident, string>>; arrivals: Partial<Record<Resident, number>>;
  endsAt?: number; participating?: Resident[]; hostSince?: number;
};
type Gathering = {
  id: string; outing: Outing; organizer: Resident; every: 3 | 5; members: Partial<Record<Resident, number>>;
  round: Round; history: Result[]; held: number; missedInRow: number; endedAt?: number; previousOrganizer?: Resident;
};
export type Gatherings = Gathering[];
type Context = {
  claimed: boolean; free: boolean; busyUntil: number;
  travelMs: (target: CityDestination) => number | undefined;
};
type Option = { label: string; command: Intent };
const nextRound = (number: number, startsAt: number): Round => ({
  number, revision: 1, startsAt, postponed: false, trips: {}, arrivals: {},
});
const deadline = (round: Round) => round.startsAt + CHECK_IN_WINDOW;
const memberIds = (group: Gathering) => Object.keys(group.members) as Resident[];
function place(group: Gathering) {
  const spec = OUTINGS[group.outing];
  return spec.hobby === 'photo' ? HOBBY_PHOTO_SPOTS[spec.site].place : RUN_ROUTES[spec.route].place;
}

function activityFor(group: Gathering, actor: Resident) {
  const index = group.members[actor] ?? 0;
  const spec = OUTINGS[group.outing];
  const activity = makeHobbyActivity(actor, { ...spec, action: 'startHobby', withNpc: false }, group.round.startsAt,
    group.id + '-' + group.round.number + '-' + actor, index % 2 === 1);
  const offset = Math.floor(index / 2) * 0.55;
  const shift = ([x, y, z]: typeof activity.point): typeof activity.point => [x + offset, y, z + offset * .35];
  return { ...activity, point: shift(activity.point), runPoints: activity.runPoints?.map(shift), gathering: true as const };
}

export function gatheringOptions(groups: Gatherings | undefined, actor: Resident, at: number, context: Context) {
  const options: Option[] = [];
  const active = (groups ?? []).filter(group => group.endedAt === undefined);
  const canHost = context.claimed && !active.some(group => group.organizer === actor);
  for (const group of active) {
    const round = group.round;
    if (!context.claimed || round.endsAt !== undefined || at >= deadline(round)) continue;
    const ticket = { gatheringId: group.id, round: round.number, revision: round.revision };
    const enrolled = group.members[actor] !== undefined;
    if (!enrolled) {
      const overlapping = active.some(other => other !== group && other.members[actor] !== undefined
        && Math.abs(other.round.startsAt - round.startsAt) < CHECK_IN_WINDOW * 2);
      if (!overlapping && memberIds(group).length < CAPACITY) {
        options.push({ label: '报名参加', command: { action: 'joinGathering', ...ticket } });
      }
      continue;
    }
    if (actor !== group.organizer) options.push({ label: '退出活动', command: { action: 'leaveGathering', ...ticket } });
    if (actor === group.organizer && at < round.startsAt && !Object.keys(round.trips).length) {
      if (!round.postponed) options.push({ label: '本场延后 1 分钟', command: { action: 'postponeGathering', ...ticket } });
      options.push({ label: '停止举办', command: { action: 'endGathering', ...ticket } });
    }
    if (context.free && !round.trips[actor]) {
      const [x, , z] = activityFor(group, actor).point;
      const travel = context.travelMs({ x, z });
      if (travel !== undefined && at + travel <= deadline(round) && at + travel >= round.startsAt - 65_000) {
        options.push({ label: '出发赴约', command: { action: 'travelGathering', ...ticket } });
      }
    }
    if (actor !== group.organizer && !active.some(other => other.organizer === actor) && context.free
      && at >= round.startsAt + HOST_GRACE && round.arrivals[actor] !== undefined && round.arrivals[group.organizer] === undefined) {
      options.push({ label: '接手组织', command: { action: 'takeOverGathering', ...ticket } });
    }
  }
  const waiting = active.find(group => group.round.trips[actor] && group.members[actor] !== undefined && group.round.endsAt === undefined
    && at < deadline(group.round));
  const postpone = options.find(({ command }) => command.action === 'postponeGathering' && active.some(group =>
    group.id === command.gatheringId && group.round.startsAt < context.busyUntil && context.busyUntil <= group.round.startsAt + MINUTE));
  const suggested = postpone ?? options.find(option => option.command.action === 'takeOverGathering')
    ?? options.find(option => option.command.action === 'travelGathering');
  return { canHost, options, suggested, waiting: waiting && { label: OUTINGS[waiting.outing].label } };
}

export function applyGathering(groups: Gatherings, actor: Resident, action: Action, at: number, context: Context,
  newId: () => string, depart: (destination: HobbyDestination) => string) {
  const view = gatheringOptions(groups, actor, at, context);
  if (action.action === 'createGathering') {
    if (!view.canHost || groups.some(group => group.endedAt === undefined && group.outing === action.outing)) return;
    const id = newId();
    groups.push({ id, outing: action.outing, organizer: actor, every: action.every, members: { [actor]: 0 },
      round: nextRound(1, at + action.firstIn * MINUTE), history: [], held: 0, missedInRow: 0 });
    const archived = groups.filter(group => group.endedAt !== undefined);
    for (const old of archived.slice(0, -10)) groups.splice(groups.indexOf(old), 1);
    return id;
  }
  const option = view.options.find(({ command }) => command.action !== 'createGathering' && command.action === action.action
    && command.gatheringId === action.gatheringId && command.round === action.round && command.revision === action.revision);
  if (!option) return;
  const group = groups.find(group => group.id === action.gatheringId)!;
  const round = group.round;
  switch (action.action) {
    case 'joinGathering':
      group.members[actor] = Array.from({ length: CAPACITY }, (_, index) => index)
        .find(index => !Object.values(group.members).includes(index))!;
      break;
    case 'leaveGathering':
      delete group.members[actor];
      delete round.trips[actor];
      delete round.arrivals[actor];
      break;
    case 'travelGathering': {
      const activity = activityFor(group, actor);
      round.trips[actor] = depart({ residentId: actor, point: activity.point, place: placeOf(activity), label: '街区活动 · ' + activity.label });
      break;
    }
    case 'takeOverGathering':
      group.previousOrganizer = group.organizer;
      group.organizer = actor;
      round.hostSince = at;
      round.revision++;
      break;
    case 'postponeGathering':
      round.startsAt += MINUTE;
      round.postponed = true;
      round.revision++;
      break;
    case 'endGathering':
      group.endedAt = at;
      break;
  }
  return group.id;
}

export function advanceGatherings(groups: Gatherings, hobbies: HobbyState, at: number,
  currentArrival: (who: Resident, trip: string) => number | undefined, available: (who: Resident) => boolean) {
  let changed = false;
  for (const group of groups) {
    while (group.endedAt === undefined) {
      const round = group.round;
      if (round.endsAt === undefined) {
        const present = memberIds(group).filter(who => {
          const trip = round.trips[who];
          const arrival = trip ? currentArrival(who, trip) : undefined;
          const valid = arrival !== undefined && arrival <= deadline(round) ? arrival : undefined;
          if (valid !== round.arrivals[who]) {
            if (valid === undefined) delete round.arrivals[who];
            else round.arrivals[who] = valid;
            changed = true;
          }
          return valid !== undefined && !hobbies.profiles[who]?.activity && available(who);
        });
        if (at >= round.startsAt && present.length >= 2 && present.includes(group.organizer)) {
          const startsAt = Math.max(round.startsAt, round.hostSince ?? 0, ...present.map(who => round.arrivals[who]!));
          round.participating = present;
          for (const who of present) round.endsAt = beginTogether(hobbies, activityFor(group, who), undefined, startsAt);
          changed = true;
        }
      }
      if (at < (round.endsAt ?? deadline(round))) break;
      const participated = round.participating;
      group.history.push({ round: round.number, at: round.endsAt ?? deadline(round),
        attended: participated?.length ?? Object.keys(round.arrivals).length, outcome: participated ? 'held' : 'missed' });
      group.history = group.history.slice(-6);
      if (participated) group.held++;
      group.missedInRow = participated ? 0 : group.missedInRow + 1;
      if (group.missedInRow >= 2) group.endedAt = deadline(round);
      else group.round = nextRound(round.number + 1, round.startsAt + group.every * MINUTE);
      changed = true;
    }
  }
  return changed;
}

export function publicGatherings(groups: Gatherings | undefined) {
  return (groups ?? []).map(group => ({
    id: group.id, organizer: group.organizer, previousOrganizer: group.previousOrganizer, outing: group.outing,
    every: group.every, place: place(group), round: group.round.number, revision: group.round.revision,
    startsAt: group.round.startsAt, closesAt: deadline(group.round), held: group.held,
    postponed: group.round.postponed, registered: memberIds(group).length,
    attended: group.round.participating?.length ?? Object.keys(group.round.arrivals).length,
    status: group.endedAt !== undefined ? 'ended' as const : group.round.endsAt !== undefined ? 'active' as const : 'scheduled' as const,
    last: group.history.at(-1),
  }));
}

export function gatheringDemand(groups: Gatherings | undefined, at: number) {
  return (groups ?? []).flatMap(group => {
    const location = place(group);
    if (group.endedAt !== undefined || group.round.startsAt < at || group.round.endsAt !== undefined
      || (location !== 'cafe' && location !== 'plaza')) return [];
    const sessions = group.history.slice(-2);
    if (sessions.length < 2 || sessions.some(result => result.outcome !== 'held')) return [];
    return [{ gatheringId: group.id, startsAt: group.round.startsAt, sessions: sessions.length,
      site: location === 'cafe' ? 'market' as const : 'plaza' as const,
      arrivals: sessions.reduce((total, entry) => total + entry.attended, 0) }];
  }).sort((a, b) => a.startsAt - b.startsAt);
}
