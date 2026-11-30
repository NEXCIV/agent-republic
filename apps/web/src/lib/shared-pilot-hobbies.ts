import { SHARED_PILOT_PROVENANCE, sharedPilotMoveRequestSchema, type SharedPilotResidentId } from '@agent-republic/domain';
import { z } from 'zod';
import type { CityPoint } from './cafe-geometry';
import { positionOnWalk, type CityWalk } from './city-movement';
import { HOBBY_GUIDE_RUN_START, HOBBY_PHOTO_SPOTS, HOBBY_RUN_METRES, RUN_ROUTES, type RunRoute } from './shared-pilot-hobby-routes';
import type { HobbySocialStyle } from './shared-pilot-profiles';
import type { PhotoArchive } from './shared-pilot-photo-album';

const hobby = z.enum(['photo', 'run']);
const photoSite = z.enum(['plaza', 'cafe', 'pier']);
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
export const hobbyActions = [
  z.object({ action: z.literal('setHobby'), requestId, hobby, auto: z.boolean() }).strict(),
  z.object({ action: z.literal('startHobby'), requestId, hobby, withNpc: z.boolean(), site: photoSite.optional(), route: z.enum(['plaza','shore']).optional() }).strict(),
] as const;
export type HobbyCommand = z.infer<(typeof hobbyActions)[number]>;
export type Hobby = z.infer<typeof hobby>;
type PhotoSite = z.infer<typeof photoSite>;
type Resident = SharedPilotResidentId;
type Start = Omit<Extract<HobbyCommand, { action: 'startHobby' }>, 'requestId'>;
type HobbyRecord = {
  id: string; hobby: Hobby; label: string; completedAt: number; metres?: number;
  durationMs: number; npc?: 'guide'; site?: PhotoSite; route?: RunRoute; peer?: Resident; gathering?: true;
};
type HobbyActivity = {
  residentId: Resident; id: string; hobby: Hobby; label: string; startsAt: number;
  stage: 'inviting' | 'travelling' | 'active';
  arrivesAt?: number; endsAt?: number; npc?: 'guide'; npcApproach?: Omit<CityWalk, 'requestId'>;
  point: CityPoint; facing?: CityPoint; runPoints?: CityPoint[]; runMetres?: number; site?: PhotoSite; route?: RunRoute; peer?: Resident;
  meetupId?: string; gathering?: true;
};
type Reply = { decision: 'accepted' | 'declined'; detail: string; at: number };
type Bond = { meetings: number; familiarity: number; lastSharedAt?: number };
type Progress = { photos: number; runs: number; metres: number; sites: PhotoSite[]; routes: RunRoute[] };
function countRecord(progress: Progress, record: HobbyRecord) {
  if (record.hobby === 'photo') {
    progress.photos++;
    if (record.site && !progress.sites.includes(record.site)) progress.sites.push(record.site);
  } else {
    progress.runs++;
    progress.metres += record.metres ?? 0;
    const route = record.route ?? 'plaza';
    if (!progress.routes.includes(route)) progress.routes.push(route);
  }
}
type HobbyProfile = {
  progress?: Progress;
  socialStyle?: HobbySocialStyle;
  preference?: Hobby; auto: boolean; readyAt: number; activity?: HobbyActivity;
  records: HobbyRecord[]; bond: Bond; lastReply?: Reply;
};
type HobbyEvent = { id: string; residentId: Resident; happenedAt: number; provenance: 'AI_SIMULATED'; text: string };
export type HobbyState = { profiles: Partial<Record<Resident, HobbyProfile>>; events: HobbyEvent[]; photos?: PhotoArchive;
  homePhotos?: Partial<Record<Resident, string>> };
function progressOf(profile: HobbyProfile): Progress {
  if (profile.progress) return profile.progress;
  const progress: Progress = { photos: 0, runs: 0, metres: 0, sites: [], routes: [] };
  profile.records.forEach(record => countRecord(progress, record));
  return progress;
}
export type OwnHobbyView = HobbyProfile & { socialStyle: HobbySocialStyle; progress: Progress; busy: boolean; freeOptions: { label: string; command: Start; reason?: string }[]; options: { label: string; command: Start; reason?: string }[] };

const REPLY_MS = 1200;
const COOLDOWN_MS = 16_000;
const RUN_SPEED = 2.8;
export const hobbyDuration = (activity: HobbyActivity) => activity.hobby === 'run' ? Math.ceil((activity.runMetres ?? HOBBY_RUN_METRES) / RUN_SPEED * 1000) : 4500;
export const placeOf = (activity: HobbyActivity) => activity.site ? HOBBY_PHOTO_SPOTS[activity.site].place : RUN_ROUTES[activity.route ?? 'plaza'].place;
const emptyProfile = (): HobbyProfile => ({ auto: false, readyAt: 0, records: [], bond: { meetings: 0, familiarity: 0 } });
export const emptyHobbies = (): HobbyState => ({ profiles: {}, events: [] });
export function selectInterest(state: HobbyState, resident: Resident, preference: Hobby, auto: boolean) {
  const profile = state.profiles[resident] ??= emptyProfile();
  profile.preference = preference;
  profile.auto = auto;
}

export function selectSocialStyle(state: HobbyState, resident: Resident, socialStyle: HobbySocialStyle) {
  const profile = state.profiles[resident] ??= emptyProfile();
  profile.socialStyle = socialStyle;
}

export function hobbyOccupied(state: HobbyState | undefined, resident: Resident, at: number) {
  const activity = state?.profiles[resident]?.activity;
  return Boolean(activity && activity.stage !== 'inviting' && (activity.endsAt ?? 0) > at);
}

export function hobbyRunPosition(state: HobbyState | undefined, resident: Resident, at: number) {
  const activity = state?.profiles[resident]?.activity;
  if (!activity?.runPoints || activity.runMetres === undefined || activity.arrivesAt === undefined || activity.endsAt === undefined
    || at < activity.arrivesAt || at >= activity.endsAt) return undefined;
  return positionOnWalk({
    requestId: activity.id, name: activity.label, destination: { place: placeOf(activity) }, regions: [],
    points: activity.runPoints, metres: activity.runMetres, startedAt: activity.arrivesAt, arrivesAt: activity.endsAt,
  }, at);
}

export type HobbyDestination = { residentId: Resident; point: CityPoint; place: ReturnType<typeof placeOf>; label: string; guidePoint?: CityPoint };
type Depart = (destination: HobbyDestination) => { arrivesAt: number; point: CityPoint; npcApproach?: Omit<CityWalk, 'requestId'> };

export function startHobbyJourney(activity: HobbyActivity, move: Depart) {
  const { arrivesAt, point, npcApproach } = move({
    residentId: activity.residentId, point: activity.point, place: placeOf(activity), label: activity.label,
    guidePoint: activity.npc && (activity.site ? HOBBY_PHOTO_SPOTS[activity.site].guidePoint
      : activity.route === 'shore' ? activity.runPoints![3]! : HOBBY_GUIDE_RUN_START),
  });
  return { ...activity, stage: 'travelling' as const, point, arrivesAt, endsAt: arrivesAt + hobbyDuration(activity), npcApproach };
}

export function hobbyStartIssue(state: HobbyState | undefined, resident: Resident, free: boolean, at: number) {
  const profile = state?.profiles[resident];
  if (!free || profile?.activity) return '请先完成当前活动。';
  if (at < (profile?.readyAt ?? 0)) return '刚结束活动，稍后可以再次出发。';
}

export function makeHobbyActivity(residentId: Resident, action: Start, at: number, id: string, companionPosition = false): HobbyActivity {
  const site = action.hobby === 'photo' ? action.site ?? 'plaza' : undefined;
  const spot = site && HOBBY_PHOTO_SPOTS[site];
  const course = RUN_ROUTES[action.route ?? 'plaza'];
  const path = course.points;
  const runPoints = companionPosition ? [...path.slice(3, -1), ...path.slice(0, 4)] : path;
  return {
    residentId, id, hobby: action.hobby, stage: 'inviting', startsAt: at,
    label: spot ? spot.label : course.label, point: spot ? (companionPosition ? spot.guidePoint : spot.point) : runPoints[0]!,
    ...(spot ? { site, facing: spot.facing } : { runPoints, runMetres: course.metres, route: action.route ?? 'plaza' }),
    ...(action.withNpc ? { npc: 'guide' as const } : {}),
  };
}

export function beginTogether(state: HobbyState, activity: HobbyActivity, peer: Resident | undefined, at: number, meetupId?: string) {
  const profile = state.profiles[activity.residentId] ??= emptyProfile();
  profile.activity = { ...activity, peer, meetupId, stage: 'active', arrivesAt: at, endsAt: at + hobbyDuration(activity) };
  return profile.activity.endsAt!;
}

export function updateHobby(state: HobbyState, residentId: Resident, action: HobbyCommand, at: number, move: Depart, id: () => string) {
  if (action.action === 'setHobby') return selectInterest(state, residentId, action.hobby, action.auto);
  const profile = state.profiles[residentId] ??= emptyProfile();
  const activity = makeHobbyActivity(residentId, action, at, id());
  profile.activity = action.withNpc ? activity : startHobbyJourney(activity, move);
}

export function advanceHobbies(state: HobbyState, at: number, canLeave: (resident: Resident) => boolean,
  tryDepart: (activity: HobbyActivity) => HobbyActivity | undefined, onComplete?: (who: Resident, record: HobbyRecord) => void) {
  const residents = Object.keys(state.profiles) as Resident[];
  let changed = false;
  for (const resident of residents) {
    const profile = state.profiles[resident];
    const activity = profile?.activity;
    if (!profile || !activity || activity.stage === 'inviting') continue;
    if (activity.endsAt !== undefined && at >= activity.endsAt) {
      const completedAt = activity.endsAt;
      const { id, hobby, label, npc, site, runMetres } = activity;
      const record = { id, hobby, label, completedAt, npc, site, peer: activity.peer, route: activity.route,
        metres: runMetres, durationMs: hobbyDuration(activity), gathering: activity.gathering };
      profile.progress ??= progressOf(profile);
      countRecord(profile.progress, record);
      if (hobby === 'photo' && site) {
        const photoId = 'photo-' + id;
        (state.photos ??= {})[photoId] ??= { id: photoId, recordId: id, author: resident, site, completedAt,
          peer: activity.peer, meetupId: activity.meetupId, npc, gathering: activity.gathering };
      }
      onComplete?.(resident, record);
      profile.records = [...profile.records, record].slice(-16);
      profile.readyAt = completedAt + COOLDOWN_MS;
      delete profile.activity;
      if (npc) profile.bond = { meetings: profile.bond.meetings + 1,
        familiarity: Math.min(100, profile.bond.familiarity + 8), lastSharedAt: completedAt };
      const result = hobby === 'run' ? `完成 ${Math.round(runMetres!)} 米跑步` : `在${label}留下取景纪念卡`;
      const company = activity.peer ? '和 ' + activity.peer + ' 号一起' : npc ? '和阿榆一起' : activity.gathering ? '参加街区活动，' : '';
      state.events = [...state.events, { id: `hobby-${id}`, residentId: resident, happenedAt: completedAt,
        provenance: SHARED_PILOT_PROVENANCE, text: `${resident} 号${company}${result}。` }].slice(-24);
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
  const runs = (Object.keys(RUN_ROUTES) as RunRoute[]).flatMap(route => [false,true].map(withNpc => ({
    label: (withNpc ? '约阿榆 · ' : '独自 · ') + RUN_ROUTES[route].label,
    command: { action: 'startHobby' as const, hobby: 'run' as const, withNpc, route }, reason,
  })));
  return { ...profile, socialStyle: profile.socialStyle ?? 'flexible', progress: progressOf(profile), busy: !free || Boolean(profile.activity),
    freeOptions: reason || (profile.preference && !profile.auto) ? [] : [...photos, ...runs].filter(option => !option.command.withNpc),
    options: profile.preference === 'photo' ? photos : profile.preference === 'run' ? runs : [] };
}

export function chooseAutonomousHobby(view: OwnHobbyView, at: number, allowGuide = true) {
  if (!view.auto || !view.preference || view.busy || at < view.readyAt) return undefined;
  const recent = view.records.filter(record => record.hobby === view.preference);
  const last = recent.at(-1);
  if (allowGuide && last?.npc && at < last.completedAt + 240_000) return undefined;
  const options = view.options.filter(option => !option.reason && option.command.withNpc === Boolean(allowGuide && last && !last.npc));
  const rank = ({ command }: typeof options[number]) => {
    if (command.site) return Number(view.progress.sites.includes(command.site)) * 4
      + Number(command.site === last?.site) * 2 + Number(command.site !== 'pier');
    const route = command.route ?? 'plaza';
    return Number(view.progress.routes.includes(route)) * 4 + Number(route === last?.route) * 2;
  };
  return options.sort((a, b) => rank(a) - rank(b))[0]?.command;
}
