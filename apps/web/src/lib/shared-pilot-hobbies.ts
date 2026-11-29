import { SHARED_PILOT_PROVENANCE, sharedPilotMoveRequestSchema, type SharedPilotResidentId } from '@agent-republic/domain';
import { z } from 'zod';
import type { CityPoint } from './cafe-geometry';
import { positionOnWalk, type CityWalk } from './city-movement';
import { HOBBY_GUIDE_RUN_START, HOBBY_PHOTO_SPOTS, HOBBY_RUN_LOOP, HOBBY_RUN_METRES, HOBBY_RUN_PLACE } from './shared-pilot-hobby-routes';

const hobby = z.enum(['photo', 'run']);
const photoSite = z.enum(['plaza', 'cafe', 'pier']);
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
export const hobbyActions = [
  z.object({ action: z.literal('setHobby'), requestId, hobby, auto: z.boolean() }).strict(),
  z.object({ action: z.literal('startHobby'), requestId, hobby, withNpc: z.boolean(), site: photoSite.optional() }).strict(),
] as const;
export type HobbyCommand = z.infer<(typeof hobbyActions)[number]>;
type Hobby = z.infer<typeof hobby>;
type PhotoSite = z.infer<typeof photoSite>;
type Resident = SharedPilotResidentId;
type Start = Omit<Extract<HobbyCommand, { action: 'startHobby' }>, 'requestId'>;
type HobbyRecord = {
  id: string; hobby: Hobby; label: string; completedAt: number; metres?: number;
  durationMs: number; npc?: 'guide'; site?: PhotoSite;
};
type HobbyActivity = {
  residentId: Resident; id: string; hobby: Hobby; label: string; startsAt: number;
  stage: 'inviting' | 'travelling' | 'active';
  arrivesAt?: number; endsAt?: number; npc?: 'guide'; npcApproach?: Omit<CityWalk, 'requestId'>;
  point: CityPoint; facing?: CityPoint; runPoints?: CityPoint[]; runMetres?: number; site?: PhotoSite;
};
type Reply = { decision: 'accepted' | 'declined'; detail: string; at: number };
type Bond = { meetings: number; familiarity: number; lastSharedAt?: number };
type HobbyProfile = {
  preference?: Hobby; auto: boolean; readyAt: number; activity?: HobbyActivity;
  records: HobbyRecord[]; bond: Bond; lastReply?: Reply;
};
type HobbyEvent = { id: string; residentId: Resident; happenedAt: number; provenance: 'AI_SIMULATED'; text: string };
export type HobbyState = { profiles: Partial<Record<Resident, HobbyProfile>>; events: HobbyEvent[] };
export type OwnHobbyView = HobbyProfile & { busy: boolean; options: { label: string; command: Start; reason?: string }[] };

const REPLY_MS = 1200;
const COOLDOWN_MS = 16_000;
const RUN_SPEED = 2.8;
const duration = (kind: Hobby) => kind === 'run' ? Math.ceil(HOBBY_RUN_METRES / RUN_SPEED * 1000) : 4500;
const placeOf = (activity: HobbyActivity) => activity.site ? HOBBY_PHOTO_SPOTS[activity.site].place : HOBBY_RUN_PLACE;
const emptyProfile = (): HobbyProfile => ({ auto: false, readyAt: 0, records: [], bond: { meetings: 0, familiarity: 0 } });
export const emptyHobbies = (): HobbyState => ({ profiles: {}, events: [] });

export function hobbyOccupied(state: HobbyState | undefined, resident: Resident, at: number) {
  const activity = state?.profiles[resident]?.activity;
  return Boolean(activity && activity.stage !== 'inviting' && (activity.endsAt ?? 0) > at);
}

export function hobbyRunPosition(state: HobbyState | undefined, resident: Resident, at: number) {
  const activity = state?.profiles[resident]?.activity;
  if (!activity?.runPoints || activity.runMetres === undefined || activity.arrivesAt === undefined || activity.endsAt === undefined
    || at < activity.arrivesAt || at >= activity.endsAt) return undefined;
  return positionOnWalk({
    requestId: activity.id, name: activity.label, destination: { place: HOBBY_RUN_PLACE }, regions: [],
    points: activity.runPoints, metres: activity.runMetres, startedAt: activity.arrivesAt, arrivesAt: activity.endsAt,
  }, at);
}

export type HobbyDestination = { residentId: Resident; point: CityPoint; place: ReturnType<typeof placeOf>; label: string; guidePoint?: CityPoint };
type Depart = (destination: HobbyDestination) => { arrivesAt: number; point: CityPoint; npcApproach?: Omit<CityWalk, 'requestId'> };

export function startHobbyJourney(activity: HobbyActivity, move: Depart) {
  const { arrivesAt, point, npcApproach } = move({
    residentId: activity.residentId, point: activity.point, place: placeOf(activity), label: activity.label,
    guidePoint: activity.npc && (activity.site ? HOBBY_PHOTO_SPOTS[activity.site].guidePoint : HOBBY_GUIDE_RUN_START),
  });
  return { ...activity, stage: 'travelling' as const, point, arrivesAt, endsAt: arrivesAt + duration(activity.hobby), npcApproach };
}

export function hobbyStartIssue(state: HobbyState | undefined, resident: Resident, free: boolean, at: number) {
  const profile = state?.profiles[resident];
  if (!free || profile?.activity) return '请先完成当前活动。';
  if (at < (profile?.readyAt ?? 0)) return '刚结束活动，稍后可以再次出发。';
}

export function updateHobby(state: HobbyState, residentId: Resident, action: HobbyCommand, at: number, move: Depart, id: () => string) {
  const profile = state.profiles[residentId] ??= emptyProfile();
  if (action.action === 'setHobby') {
    profile.preference = action.hobby;
    profile.auto = action.auto;
    return;
  }
  const site = action.hobby === 'photo' ? action.site ?? 'plaza' : undefined;
  const spot = site && HOBBY_PHOTO_SPOTS[site];
  const activity: HobbyActivity = {
    residentId, id: id(), hobby: action.hobby, stage: 'inviting', startsAt: at,
    label: spot ? spot.label : '中央广场跑步', point: spot ? spot.point : HOBBY_RUN_LOOP[0]!,
    ...(spot ? { site, facing: spot.facing } : { runPoints: HOBBY_RUN_LOOP, runMetres: HOBBY_RUN_METRES }),
    ...(action.withNpc ? { npc: 'guide' as const } : {}),
  };
  profile.activity = action.withNpc ? activity : startHobbyJourney(activity, move);
}

export function advanceHobbies(state: HobbyState, at: number, canLeave: (resident: Resident) => boolean,
  tryDepart: (activity: HobbyActivity) => HobbyActivity | undefined) {
  const residents = Object.keys(state.profiles) as Resident[];
  let changed = false;
  for (const resident of residents) {
    const profile = state.profiles[resident];
    const activity = profile?.activity;
    if (!profile || !activity || activity.stage === 'inviting') continue;
    if (activity.endsAt !== undefined && at >= activity.endsAt) {
      const completedAt = activity.endsAt;
      const { id, hobby, label, npc, site, runMetres } = activity;
      profile.records = [...profile.records, { id, hobby, label, completedAt, npc, site,
        metres: runMetres, durationMs: duration(hobby) }].slice(-16);
      profile.readyAt = completedAt + COOLDOWN_MS;
      delete profile.activity;
      if (npc) profile.bond = { meetings: profile.bond.meetings + 1,
        familiarity: Math.min(100, profile.bond.familiarity + 8), lastSharedAt: completedAt };
      const result = hobby === 'run' ? `完成 ${Math.round(runMetres!)} 米跑步` : `在${label}留下取景纪念卡`;
      state.events = [...state.events, { id: `hobby-${id}`, residentId: resident, happenedAt: completedAt,
        provenance: SHARED_PILOT_PROVENANCE, text: `${resident} 号${npc ? '和阿榆一起' : ''}${result}。` }].slice(-24);
      changed = true;
    } else if (activity.stage === 'travelling' && activity.arrivesAt !== undefined && at >= activity.arrivesAt) {
      activity.stage = 'active';
      changed = true;
    }
  }
  for (const resident of residents) {
    const profile = state.profiles[resident];
    const activity = profile?.activity;
    if (!profile || activity?.stage !== 'inviting' || at < activity.startsAt + REPLY_MS) continue;
    const guideBusy = residents.some(other => {
      const otherActivity = state.profiles[other]?.activity;
      return other !== resident && otherActivity?.npc === 'guide' && hobbyOccupied(state, other, at);
    });
    const journey = !guideBusy && canLeave(resident) ? tryDepart(activity) : undefined;
    if (!journey) {
      profile.lastReply = { decision: 'declined', at, detail: guideBusy ? '阿榆正在和另一位居民活动。' : '现在没法一起出发，阿榆改天再约。' };
      profile.readyAt = at + COOLDOWN_MS;
      delete profile.activity;
    } else {
      profile.activity = journey;
      profile.lastReply = { decision: 'accepted', at, detail: profile.bond.meetings
        ? '阿榆记得上次一起出门，也愿意再约一次。' : '阿榆有空，愿意一起去。' };
    }
    changed = true;
  }
  return changed;
}

export function hobbyProjection(state: HobbyState | undefined) {
  return { events: state?.events ?? [], activities: (Object.keys(state?.profiles ?? {}) as Resident[]).flatMap(resident => {
    const activity = state?.profiles[resident]?.activity;
    return activity ? [activity] : [];
  }) };
}

export function ownHobby(state: HobbyState | undefined, resident: Resident, at: number, free: boolean): OwnHobbyView {
  const profile = state?.profiles[resident] ?? emptyProfile();
  const reason = hobbyStartIssue(state, resident, free, at);
  const option = (label: string, kind: Hobby, withNpc: boolean, site?: PhotoSite) => {
    const command: Start = { action: 'startHobby', hobby: kind, withNpc, ...(site && { site }) };
    return { label, command, reason };
  };
  const photos = photoSite.options.flatMap(site => [
    option(`独自到${HOBBY_PHOTO_SPOTS[site].label}取景`, 'photo', false, site),
    option(`约阿榆到${HOBBY_PHOTO_SPOTS[site].label}取景`, 'photo', true, site),
  ]);
  const runs = [option('独自到广场跑步', 'run', false), option('约阿榆一起跑步', 'run', true)];
  return { ...profile, busy: !free || Boolean(profile.activity), options: profile.preference === 'photo' ? photos : profile.preference === 'run' ? runs : [] };
}

export function chooseAutonomousHobby(view: OwnHobbyView, at: number) {
  if (!view.auto || !view.preference || view.busy || at < view.readyAt) return undefined;
  const recent = view.records.filter(record => record.hobby === view.preference);
  const last = recent.at(-1);
  if (last?.npc && at < last.completedAt + 240_000) return undefined;
  return view.options.filter(option => !option.reason && option.command.withNpc === Boolean(last && !last.npc))
    .sort((a, b) => Number(a.command.site === last?.site) - Number(b.command.site === last?.site))[0]?.command;
}
