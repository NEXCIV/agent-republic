import { SHARED_PILOT_PROVENANCE, sharedPilotMoveRequestSchema, type SharedPilotPlaceId, type SharedPilotResidentId } from '@agent-republic/domain';
import { z } from 'zod';
import { CITY_HOUR_MS, nextCityWorkDay, nextCityWorkStart, shortLifeFixture } from './shared-pilot-clock';
import { coverEscrow, rentEscrow, residentCash, salesEscrow, type CityLedger } from './shared-pilot-ledger';
import { SHARED_SIMULATION_RESIDENT_IDS } from './shared-pilot-city-npc';
import { dialogueKey, dialogueView, peerTalkSchema, recordTalk, settlePlans, type CityDialogues } from './shared-pilot-dialogue';
import { SHARED_CITY_PLACES as CITY_PLACES, type CityDestination } from './city-movement';
import { freeTimeChoices, IDLE_PAUSE_MS } from './shared-pilot-free-time';
import { chooseAutonomousHobby, emptyHobbies, hobbyActions, hobbyProjection, ownHobby, selectSocialStyle, type HobbyCommand, type HobbyDestination, type HobbyState } from './shared-pilot-hobbies';
import { advanceMeetups, applyMeetup, emptyMeetups, hobbyMeetupActions, meetupView, type MeetupState } from './shared-pilot-hobby-meetups';
import { foodReserve, foodSchema, foodStock, MARKET_ITEMS, migrateFoodStock, receiveFoodDelivery, recordWork, takeFood, workplaceView, workTaskId, workTaskSchema, workTasks, type FoodDemand, type MarketFood, type WorkplaceInput, type WorkplaceState } from './shared-pilot-workplaces';

import { ENERGY_CHANGE, FIRST_SHIFT_DELAY_MS, HUNGER_THRESHOLD, hungerAt, needsMeal, newRoutine, recordRoutine, relieveHunger,
  REST_MS, REST_THRESHOLD, routineOf, routineView, seedHunger, setMood, SHIFT_INTERVAL_MS, type Routines } from './shared-pilot-routine';
import { alternateFood, endMarketVisit, marketActions, marketDemand, marketOccupied, marketView, MARKET_WAIT_MS, waitAtMarket,
  type MarketVisits } from './shared-pilot-market';
import { deliveryOpen, DELIVERY_ENERGY, DELIVERY_PAY, PICKUP_WINDOW_MS, supplyActions, supplyOrders, supplyView, type SupplyDeliveries } from './shared-pilot-supply';
import { mealId, mealPrice, MEALS, socialMeal, type DiningTrip, type MealId, type MealOrder } from './shared-pilot-dining';
import { chooseLeaseRenewal, dailyRent, residenceAt, HOME_REST_MS, HOMES, housingActions, housingView, rentPeriodMs,
  type HomeId, type HousingLedger } from './shared-pilot-housing';
import { activeStalls, breakfastActions, chooseStall, closeStall, findStall, publicStall, recordStallCustomer,
  STALL_COST, STALL_LABELS, stallActive, stallsBusyUntil, stallView, startStall, type ActiveStall, type BreakfastMarket, type StallSite } from './shared-pilot-breakfast';
import { COVER_WAIT_MS, coverAssigned, stallCoverActions, stallCoverView } from './shared-pilot-stall-cover';
import { isHobbySocialStyle, type HobbySocialStyle } from './shared-pilot-profiles';
import { OUTINGS } from './shared-pilot-hobby-routes';
import { accessiblePhoto, applyPhotoAction, homePhotoAction, photoActions, photoAlbumView } from './shared-pilot-photo-album';
import { wantsCompany, welcomeOuting, type WelcomeWish } from './shared-pilot-welcome';
import { applyGathering, gatheringActions, gatheringDemand, gatheringOptions, publicGatherings, type Gatherings } from './shared-pilot-gatherings';
import { encounterLabel, neighborPair, neighborView, neighborsOf, type Neighborhood } from './shared-pilot-neighbors';
import { goalView, maxRentReserve, newGoalRecord, recordSharedRun, setLifeGoal, type LifeGoalsLedger } from './shared-pilot-goals';

export const STARTER_TICKETS = 12;
export const SHIFT_WAGE = 30;
const LEGACY_SHIFT_WAGE = 6;
export const WORK_BONUS = 2;
const SHIFT_DURATION_MS = 8 * CITY_HOUR_MS;
export const MARKET_TRAINING_SHIFTS = 2;
const JOB_REVIEW_DELAY_MS = 120_000;

export const CITY_JOBS = {
  cafe: { title: '咖啡摊店员', place: 'cafe', workplace: '咖啡街', description: '整理柜台，按顾客点单制作咖啡。', duration: 38_000,
    tasks: ['清点杯具', '整理柜台'] },
  works: { title: '建设中心见习员', place: 'works', workplace: '公共建设中心', description: '核对现场清单并整理当班巡查记录。', duration: 32_000,
    tasks: ['复核入口动线', '登记当班交接'] },
  market: { title: '市集店员', place: 'cafe', workplace: '街角市集', description: '看货架余量，决定当班先补哪种货。', duration: 32_000, tasks: [] },
  pier: { title: '码头巡护员', place: 'pier', workplace: '北岸码头', description: '巡查水纹和钓位，给其他居民留下选点建议。', duration: 32_000, tasks: [] },
  theatre: { title: '剧场场务', place: 'forum', workplace: '社区剧场', description: '按现场进度发布排期、到场简报或散场记录。', duration: 32_000, tasks: [] },
} as const;
export const CITY_SOCIAL = {
  greet: '打招呼', coffee: '请喝咖啡', gift: '送城市明信片', invite: '约在咖啡街见面',
  treat: '请吃街坊热餐', date: '邀约晚餐',
  help: '请帮忙巡查', disagree: '表达不满', apologize: '道歉',
} as const;

type Resident = SharedPilotResidentId;
const jobSchema = z.enum(['cafe', 'works', 'market', 'pier', 'theatre']);
const verbSchema = z.enum(['greet', 'coffee', 'gift', 'invite', 'help', 'disagree', 'apologize', 'treat', 'date']);
const targetSchema = z.custom<Resident>(value => SHARED_SIMULATION_RESIDENT_IDS.some(id => id === value));
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
export const lifeActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setRoutine'), requestId, enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('restHere'), requestId }).strict(),
  z.object({ action: z.literal('applyJob'), requestId, jobId: jobSchema }).strict(),
  z.object({ action: z.literal('switchJob'), requestId, jobId: jobSchema }).strict(),
  z.object({ action: z.literal('startShift'), requestId }).strict(),
  z.object({ action: z.literal('workStep'), requestId, step: z.union([z.literal(0), z.literal(1)]) }).strict(),
  z.object({ action: z.literal('workShift'), requestId, task: workTaskSchema }).strict(),
  z.object({ action: z.literal('takeJobLeave'), requestId }).strict(),
  z.object({ action: z.literal('quitJob'), requestId }).strict(),
  z.object({ action: z.literal('socialOffer'), requestId, verb: verbSchema, target: targetSchema }).strict(),
  z.object({ action: z.literal('socialReply'), requestId, offerId: z.string().uuid(), decision: z.enum(['accept', 'decline']) }).strict(),
  peerTalkSchema,
  z.object({ action: z.literal('setSocialStyle'), requestId, socialStyle: z.custom<HobbySocialStyle>(isHobbySocialStyle) }).strict(),
  setLifeGoal,
  ...hobbyActions,
  ...hobbyMeetupActions,
  ...gatheringActions,
  ...photoActions,
  homePhotoAction,
  ...marketActions,
  z.object({ action: z.literal('orderMeal'), meal: mealId, requestId }).strict(),
  ...supplyActions,
  ...housingActions,
  ...breakfastActions,
  ...stallCoverActions,
]);
export type LifeAction = z.infer<typeof lifeActionSchema>;
export type LifeIntent<T = LifeAction> = T extends LifeAction ? Omit<T, 'requestId'> : never;
export type JobId = z.infer<typeof jobSchema>;
type SocialVerb = z.infer<typeof verbSchema>;
type Shift = { jobId: JobId; arrivesAt: number; endsAt: number; wage?: number; recorded: boolean; nextStep: number; tasksDone?: string[]; marketDuties?: 2 };
type JobCommutes = Partial<Record<JobId, number>>;
type Career = {
  jobId?: JobId; experience: Partial<Record<JobId, number>>; performance: Partial<Record<JobId, number>>;
  readyAt: number; shift?: Shift; marketShifts?: number; jobChangedAt?: number;
};
type Relationship = { familiarity: number; trust: number; tension: number };
type OfferStatus = 'pending' | 'declined' | 'expired' | 'accepted' | 'meeting';
type Offer = { id: string; from: Resident; to: Resident; verb: SocialVerb; createdAt: number; deadline: number; bill?: number;
  status: OfferStatus; group?: number; meetAt?: number; trips?: { host: DiningTrip; guest: DiningTrip } };
type SocialMemory = { offerId: string; peer: Resident; happenedAt: number; kind: 'outing'; place: 'cafe'; occasion?: 'treat' | 'date' };
type LifeEvent = { id: string; residentId: Resident; target?: Resident; happenedAt: number; provenance: 'AI_SIMULATED'; text: string;
  kind: 'JOB_HIRED' | 'JOB_CHANGED' | 'JOB_LEFT' | 'JOB_LEAVE' | 'SUPPLY_DELIVERED' | 'SHIFT_FINISHED' | 'WORK_CHECKED' | 'SOCIAL_ACCEPTED' | 'SOCIAL_LOCAL' | 'PEER_SPOKE' | 'PLAN_AGREED' | 'PLAN_FULFILLED'; verb?: SocialVerb };
type Receipt = { action: LifeAction['action']; residentId: Resident; acceptedAt: number; offerId?: string; lineId?: string; provenance: 'AI_SIMULATED'; mode: 'DEMO' };

export type LifeState = {
  revision: number;
  careers: Record<Resident, Career>; relationships: Record<Resident, Relationship>; offers: Offer[]; events: LifeEvent[];
  dialogues?: CityDialogues;
  peerRelations?: Partial<Record<Resident, Partial<Record<Resident, Relationship>>>>;
  contacts: Record<string, number>;
  receipts: Record<Resident, Record<string, { hash: string; receipt: Receipt }>>;
  workplaces?: WorkplaceState;
  marketVisits?: MarketVisits;
  dining?: Partial<Record<Resident, MealOrder>>;
  supplyDeliveries?: SupplyDeliveries;
  housing?: HousingLedger;
  breakfast?: BreakfastMarket;
  hobbies?: HobbyState;
  routines?: Routines;
  goals?: LifeGoalsLedger;
  tickets?: Partial<Record<Resident, number>>;
  hobbyMeetups?: MeetupState;
  socialMemories?: Partial<Record<Resident, SocialMemory[]>>;
  neighborhood?: Neighborhood;
  welcomes?: Partial<Record<Resident, WelcomeWish>>;
  gatherings?: Gatherings;
};
type PairContext = { canTalk: boolean; near: boolean; atCafe: boolean; helpAvailable: boolean; playerPair: boolean };
export type LifeContext = {
  claimed?: (who: Resident) => boolean;
  leisurePosition?: (who: Resident) => { place: SharedPilotPlaceId; arrivedAt?: number } | undefined;
  leisureTravelMs?: (who: Resident, target: CityDestination) => number | undefined;
  commute?: (home: HomeId, job: JobId, who: Resident) => number | undefined;
  coverageDistance?: (who: Resident, site: StallSite) => number;
  stallDistance?: (who: Resident, site: StallSite) => number;
  stallWalkSeconds?: (who: Resident, site: StallSite) => number | undefined;
  stallVisitArrival?: (who: Resident, site: StallSite) => number | undefined;
  homeDistance?: (who: Resident, home: HomeId) => number;
  marketDistance?: (who: Resident) => number; completedTrip?: (who: Resident, tripId: string) => boolean; distanceTo?: (who: Resident, point: import('./cafe-geometry').CityPoint) => number; free: Record<string, boolean>; peers: Resident[]; meetingGroup: number | undefined; pair: (actor: Resident, peer: Resident) => PairContext };
export const CITY_SOCIAL_RANGE = 12;
const SOCIAL_WAIT = 60_000;
const PLAYER_INVITE_WAIT = 24 * 60 * 60_000;
const SHIFT_BREAK = 35_000;
const LEAVE_MS = 90_000;
const MARKET_RETRY_WINDOW_MS = 360_000;
const DINNER_INVITE_COOLDOWN_MS = 360_000;
const isDirect = (verb: SocialVerb) => verb === 'greet' || verb === 'disagree';
const otherResident = (actor: Resident): Resident => actor === '01' ? '02' : '01';

const isOuting = (verb: SocialVerb) => verb === 'invite' || Boolean(socialMeal(verb));

function newSocialBill(verb: SocialVerb) {
  const meal = socialMeal(verb);
  return meal ? 2 * mealPrice(meal) : undefined;
}

function quotedSocialBill(offer: Offer) {
  return offer.bill ?? (offer.verb === 'date' ? 12 : newSocialBill(offer.verb));
}

function workStart(at: number, readyAt: number) {
  return shortLifeFixture() ? Math.max(at, readyAt) : nextCityWorkStart(at, readyAt);
}

function leaveIssue(career: Career, at: number, free: boolean) {
  if (!free) return '请先完成当前活动。';
  if (shortLifeFixture() ? at < career.readyAt - SHIFT_BREAK : workStart(at, career.readyAt) > at) return '当前没有可请假的班次。';
}

function canAccept(offer: Offer, context: LifeContext, life: LifeState) {
  if (!context.free[offer.to]) return false;
  if (balanceOf(life, offer.from) < (quotedSocialBill(offer) ?? 0)) return false;
  if (isOuting(offer.verb)) return context.free[offer.from] && context.meetingGroup !== undefined;
  const pair = context.pair(offer.from, offer.to);
  if (offer.verb === 'coffee') return pair.near && pair.atCafe;
  if (offer.verb === 'help') return pair.near && pair.helpAvailable;
  return true;
}

function marketTraining(career: Career) {
  // Older market shifts allowed at most one completed task per shift.
  return career.marketShifts ?? Math.min(career.experience.market ?? 0, career.performance.market ?? 0, MARKET_TRAINING_SHIFTS);
}

const career = (): Career => ({ experience: { cafe: 0, works: 0 }, performance: { cafe: 0, works: 0 }, readyAt: 0 });
const relationship = (): Relationship => ({ familiarity: 0, trust: 0, tension: 0 });

export function registerLifeResident(life: LifeState, id: Resident, at: number) {
  life.careers[id] ??= career();
  life.receipts[id] ??= {};
  seedHunger(residentRoutine(life, id), at);
}

function bond(life: LifeState, actor: Resident, peer: Resident): Relationship {
  // Original two-resident saves keep their existing directional scores.
  if ((actor === '01' || actor === '02') && peer === otherResident(actor)) return life.relationships[actor];
  const peers = (life.peerRelations ??= {})[actor] ??= {};
  return peers[peer] ??= relationship();
}

export function emptyLife(): LifeState {
  return { revision: 0, careers: { '01': career(), '02': career() }, relationships: { '01': relationship(), '02': relationship() },
    offers: [], events: [], contacts: {}, receipts: { '01': {}, '02': {} } };
}

function balanceOf(life: LifeState, resident: Resident) {
  return life.tickets?.[resident] ?? STARTER_TICKETS;
}

export function lifeCashBalances(life: LifeState | undefined, residents: readonly Resident[]) {
  const balances = new Map(residents.map(id => [residentCash(id), (life?.tickets?.[id] ?? STARTER_TICKETS) * 100]));
  for (const id of residents) {
    const reserved = life?.goals?.[id]?.rent.reserved ?? 0;
    if (reserved) balances.set(rentEscrow(id), reserved * 100);
  }
  for (const stall of activeStalls(life?.breakfast)) {
    if (stall.deferredRevenue) balances.set(salesEscrow(stall.id), stall.revenue * 100);
    if (stall.cover?.stage === 'offered' || coverAssigned(stall.cover)) balances.set(coverEscrow(stall.id), stall.cover.wage * 100);
  }
  return balances;
}

export function changeLifeBalance(life: LifeState, resident: Resident, delta: number) {
  (life.tickets ??= {})[resident] = balanceOf(life, resident) + delta;
}

function postLifeCash(ledger: CityLedger, life: LifeState, resident: Resident, delta: number, other: string | null,
  at: number, reason: string, ref?: string) {
  if (!delta) return;
  const wallet = residentCash(resident);
  ledger.move(delta < 0 ? wallet : other, delta < 0 ? other : wallet, Math.abs(delta) * 100, at, reason, ref);
  changeLifeBalance(life, resident, delta);
}

export function residentRoutine(life: LifeState, who: Resident) {
  return (life.routines ??= {})[who] ??= newRoutine();
}

function eatMeal(life: LifeState, actor: Resident, at: number, item: MarketFood, label: string, price: number, reason?: string) {
  const routine = residentRoutine(life, actor);
  const energy = routine.energy;
  const hungerRecovered = relieveHunger(routine, at, MARKET_ITEMS[item].satiety);
  const visit = life.marketVisits?.[actor];
  if (visit?.unfilled) delete visit.unfilled;
  recordRoutine(routine, at, label, { ticketChange: -price, energyChange: MARKET_ITEMS[item].recovery,
    hungerChange: -hungerRecovered, reason });
  return { recovered: routine.energy - energy, hungerRecovered };
}

export const activeShift = (life: LifeState | undefined, id: Resident, at: number) => (life?.careers[id]?.shift?.endsAt ?? 0) > at;

function serveMeal(ledger: CityLedger, life: LifeState, who: Resident, meal: MealId, at: number, bill: number, ref: string, occasion?: string) {
  const food = MEALS[meal];
  const routine = residentRoutine(life, who);
  const text = occasion ? occasion + ' · ' + food.label : '在咖啡街吃了' + food.label;
  const hungerChange = -relieveHunger(routine, at, food.satiety);
  postLifeCash(ledger, life, who, -bill, null, at, 'meal', ref);
  recordRoutine(routine, at, text, { ticketChange: -bill, energyChange: food.energy, hungerChange });
  if (occasion || meal === 'supper') setMood(routine, at, 'pleased', text);
}
const availableAt = (life: LifeState, who: Resident) => Math.max(life.careers[who]?.shift?.endsAt ?? 0, life.hobbies?.profiles[who]?.activity?.endsAt ?? 0,
  life.routines?.[who]?.restUntil ?? 0, life.routines?.[who]?.benchUntil ?? 0, life.housing?.[who]?.rest?.endsAt ?? 0,
  stallsBusyUntil(life.breakfast, who),
  life.marketVisits?.[who]?.result ? 0 : life.marketVisits?.[who]?.deadline ?? 0,
  life.supplyDeliveries?.[who]?.stage === 'toPier' || life.supplyDeliveries?.[who]?.stage === 'toMarket'
    ? life.supplyDeliveries[who]?.arrivesAt ?? 0 : 0);
function gatheringContext(life: LifeState, actor: Resident, context: LifeContext) {
  return {
    claimed: context.claimed?.(actor) ?? false,
    free: Boolean(context.free[actor]) && !life.hobbies?.profiles[actor]?.activity,
    busyUntil: availableAt(life, actor),
    travelMs: (target: CityDestination) => context.leisureTravelMs?.(actor, target),
  };
}
function ownMeetups(life: LifeState, actor: Resident, now: number, context: LifeContext) {
  return meetupView(life.hobbyMeetups, life.hobbies, actor, now, Boolean(context.free[actor]), context.peers, who => availableAt(life,who),
    context.distanceTo, routineOf(life.routines, actor).energy <= REST_THRESHOLD, peer => {
      const memory = neighborView(life.neighborhood, actor, peer);
      if (memory?.coveredForMe) return 2;
      return memory?.talkedAt === undefined ? 0 : 1;
    });
}

export function settleHobbyMeetups(life: LifeState, at: number, arrived: (who: Resident, trip: string) => number | undefined) {
  if (!life.hobbyMeetups?.plans.length) return false;
  return advanceMeetups(life.hobbyMeetups, life.hobbies ??= emptyHobbies(), at, arrived, (plan, success, missed) => {
    const { from, to, outing, agreedAt, closedAt } = plan;
    if (!success) for (const who of [from, to]) {
      const detail = agreedAt === undefined ? '邀约到期未回应' : missed.includes(who) ? '自己未到场' : '未能一起开始';
      recordRoutine(residentRoutine(life, who), closedAt!, detail + ' · ' + OUTINGS[outing].label);
    }
    if (success) {
      changeRelationship(life, from, to, 'invite');
      neighborPair(life.neighborhood ??= {}, from, to).activity = { label: OUTINGS[outing].label, at: closedAt! };
      if (OUTINGS[outing].hobby === 'run') {
        recordSharedRun(life.goals, from, to, closedAt!);
        recordSharedRun(life.goals, to, from, closedAt!);
      }
    } else if (missed.length === 1) {
      const absent = missed[0]!;
      const present = from === absent ? to : from;
      setMood(residentRoutine(life, present), closedAt!, 'disappointed', '按约到了集合点，对方没有出现');
      const relationship = bond(life, present, absent);
      relationship.trust = bounded(relationship.trust - 2);
      relationship.tension = bounded(relationship.tension + 2);
    }
  });
}
export const activeOuting = (life: LifeState | undefined, id: Resident, at: number) => life?.offers.some(offer =>
  offer.status === 'meeting' && (offer.from === id || offer.to === id) && (offer.meetAt ?? 0) > at) ?? false;

const ranked = (xp: number) => xp >= 5 ? '熟练' : xp >= 2 ? '独立当班' : '见习';
const bounded = (value: number) => Math.min(100, Math.max(0, value));

function changeRelationship(life: LifeState, from: Resident, to: Resident, verb: SocialVerb) {
  const changes: Record<SocialVerb, [number, number, number]> = {
    greet: [3, 1, 0], gift: [3, 6, 0], coffee: [4, 5, 0], invite: [8, 5, -2],
    help: [3, 3, 0], disagree: [1, -4, 18], apologize: [1, 3, -20], treat: [5, 4, -2], date: [5, 4, -2],
  };
  const [familiarity, trust, tension] = changes[verb];
  for (const id of [from, to]) {
    const relationship = bond(life, id, id === from ? to : from);
    relationship.familiarity = bounded(relationship.familiarity + familiarity);
    relationship.trust = bounded(relationship.trust + (id === to ? trust : Math.trunc(trust / 2)));
    relationship.tension = bounded(relationship.tension + (id === to ? tension : Math.trunc(tension / 2)));
  }
}

function log(life: LifeState, event: Omit<LifeEvent, 'provenance' | 'id'>) {
  life.events = [...life.events, { ...event, id: `life-${++life.revision}`, provenance: SHARED_PILOT_PROVENANCE }]
    .sort((a, b) => a.happenedAt - b.happenedAt).slice(-30);
}

function releaseCover(ledger: CityLedger, life: LifeState, market: BreakfastMarket, stall: ActiveStall, at: number, stage: 'expired' | 'cancelled' | 'declined') {
  const cover = stall.cover;
  if (!cover || cover.stage === 'expired' || cover.stage === 'cancelled' || cover.stage === 'declined') return;
  const { id, wage, seconds, expiresAt, attempt, target } = cover;
  const helper = coverAssigned(cover) ? cover.helper : target;
  postLifeCash(ledger, life, stall.seller, wage, coverEscrow(stall.id), at, 'cover_refund', id);
  const results = market.coverResults ??= {};
  results[stall.seller] = { role: 'owner', status: stage, wage, at, partner: helper, site: stall.site };
  if (helper) results[helper] = { role: 'helper', status: stage, wage, at, partner: stall.seller, site: stall.site };
  const text = stage === 'declined' ? '对方婉拒了代班，退回预留工钱'
    : stage === 'cancelled' ? '撤回代班委托，退回工钱' : '代班未开始，退回预留工钱';
  recordRoutine(residentRoutine(life, stall.seller), at, text, { ticketChange: wage });
  stall.cover = { id, wage, seconds, expiresAt, attempt, stage, target };
}

function advanceBreakfastCover(ledger: CityLedger, life: LifeState, market: BreakfastMarket, stall: ActiveStall, at: number,
  tripArrival?: (who: Resident, tripId: string) => number | undefined) {
  const cover = stall.cover;
  if (!cover) return false;
  if (cover.stage === 'offered' && at >= cover.expiresAt) {
    releaseCover(ledger, life, market, stall, cover.expiresAt, 'expired');
    return true;
  }
  let changed = false;
  if (cover.stage === 'travelling' && at >= cover.arrivesAt) {
    if (tripArrival?.(cover.helper, cover.tripId) !== cover.arrivesAt) {
      releaseCover(ledger, life, market, stall, cover.arrivesAt, 'expired');
      return true;
    }
    cover.stage = 'covering';
    stall.closesAt = cover.endsAt;
    recordRoutine(residentRoutine(life, cover.helper), cover.arrivesAt, '到达早餐摊并开始代班');
    recordRoutine(residentRoutine(life, stall.seller), cover.arrivesAt, '早餐摊已交接，可以离开');
    changed = true;
  }
  if (cover.stage === 'covering' && at >= cover.endsAt) {
    const { helper, wage, endsAt } = cover;
    postLifeCash(ledger, life, helper, wage, coverEscrow(stall.id), endsAt, 'cover_wage', cover.id);
    stall.wages = (stall.wages ?? 0) + wage;
    const results = market.coverResults ??= {};
    results[helper] = { role: 'helper', status: 'completed', wage, at: endsAt, partner: stall.seller, site: stall.site };
    results[stall.seller] = { role: 'owner', status: 'completed', wage, at: endsAt, partner: helper, site: stall.site };
    recordRoutine(residentRoutine(life, helper), endsAt, '完成早餐摊代班', { ticketChange: wage });
    const pair = neighborPair(life.neighborhood ??= {}, stall.seller, helper);
    (pair.covers ??= {})[helper] = (pair.covers?.[helper] ?? 0) + 1;
    changeRelationship(life, helper, stall.seller, 'help');
    delete stall.cover;
    return true;
  }
  return changed;
}

function settleBreakfastStall(ledger: CityLedger, life: LifeState, market: BreakfastMarket, stall: ActiveStall, at: number) {
  const report = closeStall(market, stall, at);
  if (!stall.deferredRevenue || !report.revenue) return;
  const goal = life.goals?.[stall.seller];
  const saved = goal?.current === 'rent' && !goal.rent.paid
    ? Math.min(maxRentReserve() - goal.rent.reserved, Math.max(0, report.balance)) : 0;
  if (goal) goal.rent.reserved += saved;
  const proceeds = report.revenue - saved;
  ledger.move(salesEscrow(stall.id), rentEscrow(stall.seller), saved * 100, at, 'rent_reserve', stall.id);
  postLifeCash(ledger, life, stall.seller, proceeds, salesEscrow(stall.id), at, 'stall_proceeds', stall.id);
  const label = STALL_LABELS[stall.site ?? 'market'];
  recordRoutine(residentRoutine(life, stall.seller), at, saved
    ? label + '营业款已结算，留出 ' + saved + ' 张租金' : label + '营业款已结算', { ticketChange: proceeds });
}

export function advanceLife(ledger: CityLedger, life: LifeState, at: number, arrival: Parameters<typeof settlePlans>[2],
  tripArrival: (who: Resident, tripId: string) => number | undefined,
  payPublicWage: (who: Resident, tickets: number, at: number) => void) {
  let changed = settlePlans(life.dialogues, at, arrival, (plan, at) => {
    log(life, { kind: 'PLAN_FULFILLED', residentId: plan.from, target: plan.to, happenedAt: at,
      text: `${plan.from} 和 ${plan.to} 都已抵达${CITY_PLACES[plan.place]}，完成了两人的约定。` });
    changeRelationship(life, plan.from, plan.to, 'invite');
    neighborPair(life.neighborhood ??= {}, plan.from, plan.to).activity = { label: '在' + CITY_PLACES[plan.place] + '赴约', at };
  });
  if (migrateFoodStock(life.workplaces, at)) changed = true;
  for (const who of Object.keys(life.dining ?? {}) as Resident[]) {
    const order = life.dining![who]!;
    if (at < order.arrivesAt) continue;
    const price = order.price ?? (order.meal === 'supper' ? 6 : mealPrice(order.meal));
    if (tripArrival?.(who, order.tripId) === order.arrivesAt && balanceOf(life, who) >= price) {
      serveMeal(ledger, life, who, order.meal, order.arrivesAt, price, order.tripId);
    } else recordRoutine(residentRoutine(life, who), order.arrivesAt, '用餐取消 · 未扣券');
    delete life.dining![who];
    changed = true;
  }
  const breakfast = life.breakfast;
  if (breakfast) for (const stall of activeStalls(breakfast)) {
    if (advanceBreakfastCover(ledger, life, breakfast, stall, at, tripArrival)) changed = true;
    if (at >= stall.closesAt) {
      releaseCover(ledger, life, breakfast, stall, stall.closesAt, 'expired');
      settleBreakfastStall(ledger, life, breakfast, stall, stall.closesAt);
      recordRoutine(residentRoutine(life, stall.seller), stall.closesAt, STALL_LABELS[stall.site ?? 'market'] + '营业结束');
      changed = true;
    } else if (!stall.arrived && tripArrival?.(stall.seller, stall.tripId) === stall.opensAt) {
      stall.arrived = true;
      changed = true;
    }
  }
  for (const id of Object.keys(life.housing ?? {}) as Resident[]) {
    const housing = life.housing?.[id];
    if (!housing) continue;
    const { rest, lease } = housing;
    if (rest && at >= rest.endsAt) {
      if (tripArrival?.(id, rest.tripId) === rest.arrivesAt) {
        recordRoutine(residentRoutine(life, id), rest.endsAt, '在' + HOMES[rest.homeId].label + '休息完毕', {
          energyChange: HOMES[rest.homeId].recovery,
        });
        if (rest.homeId === 'skyline') setMood(residentRoutine(life, id), rest.endsAt, 'pleased', '在景观套房睡了个好觉');
      }
      delete housing.rest;
      changed = true;
    }
    if (lease && at >= lease.paidThrough) {
      delete housing.lease;
      recordRoutine(residentRoutine(life, id), lease.paidThrough, HOMES[lease.homeId].label + '租期结束');
      changed = true;
    }
  }
  for (const id of Object.keys(life.supplyDeliveries ?? {}) as Resident[]) {
    const delivery = life.supplyDeliveries?.[id];
    if (!delivery || (delivery.stage !== 'toPier' && delivery.stage !== 'toMarket')) continue;
    const arrivalAt = delivery.stage === 'toMarket' ? tripArrival?.(id, delivery.tripId) : undefined;
    const label = MARKET_ITEMS[delivery.item].label;
    if (arrivalAt !== undefined && arrivalAt <= delivery.deadline) {
      delivery.stage = 'delivered';
      delivery.finishedAt = arrivalAt;
      receiveFoodDelivery(life.workplaces ??= {}, delivery.item);
      postLifeCash(ledger, life, id, DELIVERY_PAY, null, arrivalAt, 'delivery', delivery.id);
      recordRoutine(residentRoutine(life, id), arrivalAt, '送达一箱' + label, { ticketChange: DELIVERY_PAY, energyChange: -DELIVERY_ENERGY });
      log(life, { residentId: id, happenedAt: arrivalAt, kind: 'SUPPLY_DELIVERED', text: id + ' 号给市集后仓送来一箱' + label + '。' });
      changed = true;
    } else if (at >= delivery.deadline) {
      delivery.stage = 'expired';
      delivery.finishedAt = delivery.deadline;
      recordRoutine(residentRoutine(life, id), delivery.deadline, '补货委托超时 · ' + label);
      changed = true;
    }
  }
  for (const id of Object.keys(life.marketVisits ?? {}) as Resident[]) {
    const visit = life.marketVisits?.[id];
    if (!visit || visit.result || at < visit.deadline) continue;
    if (tripArrival?.(id, visit.tripId) === visit.arrivesAt && foodStock(life.workplaces, visit.item) === 0
      && balanceOf(life, id) >= MARKET_ITEMS[visit.item].price) visit.unfilled = true;
    endMarketVisit(visit, 'expired', visit.deadline);
    recordRoutine(residentRoutine(life, id), visit.deadline, '等候结束，离开市集 · ' + MARKET_ITEMS[visit.item].label);
    changed = true;
  }
  for (const id of Object.keys(life.careers) as Resident[]) {
    const career = life.careers[id]!;
    const shift = career.shift;
    if (!shift || shift.recorded || at < shift.endsAt) continue;
    shift.recorded = true;
    const tasks = shift.nextStep + (shift.tasksDone?.length ?? 0);
    const marketShifts = marketTraining(career);
    if (shift.jobId === 'market') {
      career.marketShifts = Math.min(MARKET_TRAINING_SHIFTS, marketShifts + (tasks > 0 ? 1 : 0));
      if (career.marketShifts > marketShifts && career.marketShifts === MARKET_TRAINING_SHIFTS) {
        recordRoutine(residentRoutine(life, id), shift.endsAt, '市集工作已熟练', { reason: '下一班可处理两类货架补货' });
      }
    }
    career.experience[shift.jobId] = (career.experience[shift.jobId] ?? 0) + 1;
    career.performance[shift.jobId] = (career.performance[shift.jobId] ?? 0) + tasks;
    career.readyAt = Math.max(career.readyAt, shift.endsAt + (shortLifeFixture() ? SHIFT_BREAK : 0));
    const routine = residentRoutine(life, id);
    routine.nextWorkAt = shortLifeFixture() ? shift.endsAt + SHIFT_INTERVAL_MS : workStart(shift.endsAt, career.readyAt);
    const wage = (shift.wage ?? LEGACY_SHIFT_WAGE) + (tasks > 0 ? WORK_BONUS : 0);
    payPublicWage(id, wage, shift.endsAt);
    changeLifeBalance(life, id, wage);
    recordRoutine(routine, shift.endsAt, '结束' + CITY_JOBS[shift.jobId].title + '的班次', {
      energyChange: ENERGY_CHANGE.shift, ticketChange: wage,
      reason: tasks > 0 ? '班次工资与当班工作奖金' : '班次工资',
    });
    log(life, { residentId: id, happenedAt: shift.endsAt,
      kind: 'SHIFT_FINISHED', text: `${id} 号完成了一班${CITY_JOBS[shift.jobId].title}的工作。` });
    changed = true;
  }
  for (const offer of life.offers) {
    if (offer.status === 'pending' && offer.deadline <= at) { offer.status = 'expired'; changed = true; }
    if (offer.status !== 'meeting' || offer.meetAt === undefined || at < offer.meetAt) continue;
    const meal = socialMeal(offer.verb);
    const occasion = offer.verb === 'date' ? '在咖啡街约会' : '在咖啡街一起吃饭';
    if (meal) {
      const trips = offer.trips;
      const bill = quotedSocialBill(offer)!;
      if (!trips || tripArrival?.(offer.from, trips.host.tripId) !== trips.host.arrivesAt
        || tripArrival?.(offer.to, trips.guest.tripId) !== trips.guest.arrivesAt || balanceOf(life, offer.from) < bill) {
        offer.status = 'expired';
        for (const who of [offer.from, offer.to]) recordRoutine(residentRoutine(life, who), offer.meetAt, '聚餐未完成 · 未扣券');
        changed = true;
        continue;
      }
      serveMeal(ledger, life, offer.from, meal, offer.meetAt, bill, offer.id, '和 ' + offer.to + ' 号' + occasion);
      serveMeal(ledger, life, offer.to, meal, offer.meetAt, 0, offer.id, '受 ' + offer.from + ' 号邀请' + occasion);
    }
    offer.status = 'accepted';
    changeRelationship(life, offer.from, offer.to, offer.verb);
    const experience = meal ? occasion : '在咖啡街见面';
    neighborPair(life.neighborhood ??= {}, offer.from, offer.to).activity = { label: experience, at: offer.meetAt };
    const memories = life.socialMemories ??= {};
    for (const resident of [offer.from, offer.to]) {
      const memory: SocialMemory = {
        offerId: offer.id, peer: resident === offer.from ? offer.to : offer.from, happenedAt: offer.meetAt, kind: 'outing', place: 'cafe',
        ...(offer.verb === 'treat' || offer.verb === 'date' ? { occasion: offer.verb } : {}),
      };
      memories[resident] = [...(memories[resident] ?? []), memory].slice(-16);
    }
    log(life, { residentId: offer.from, target: offer.to, verb: offer.verb,
      happenedAt: offer.meetAt, kind: 'SOCIAL_ACCEPTED', text: `${offer.from} 号和 ${offer.to} 号${experience}。` });
    changed = true;
  }
  return changed;
}

function contactKey(actor: Resident, peer: Resident, verb: SocialVerb) {
  return (actor === '01' || actor === '02') && peer === otherResident(actor)
    ? `${actor}:${verb}` : `${actor}:${peer}:${verb}`;
}

function socialIssue(life: LifeState, actor: Resident, peer: Resident, verb: SocialVerb, at: number, context: LifeContext) {
  const pair = context.pair(actor, peer);
  if (!context.free[actor] || (isDirect(verb) && !context.free[peer])) return '居民正在忙，等空下来再互动。';
  if (!isOuting(verb) && !pair.near) return '两位居民需要先到附近。';
  if (balanceOf(life, actor) < (newSocialBill(verb) ?? 0)) return '生活券不足以支付两人餐费。';
  if (verb === 'coffee' && !pair.atCafe) return '到咖啡街可以请对方喝咖啡。';
  if (verb === 'help' && !pair.helpAvailable) return '现场没有可领取的巡查。';
  if (verb === 'apologize' && bond(life, actor, peer).tension <= 0) return '目前没有需要道歉的冲突。';
  if (verb === 'disagree' && bond(life, actor, peer).familiarity === 0) return '先认识对方，再表达不满。';
  const last = life.contacts[contactKey(actor, peer, verb)];
  if (last !== undefined && at < last + (verb === 'greet' ? 45_000 : 90_000)) return '刚进行过这项互动，请稍后再试。';
  if (!isDirect(verb) && life.offers.some(offer => ((offer.from === actor && offer.to === peer) || (offer.from === peer && offer.to === actor))
    && (offer.status === 'meeting' || (offer.status === 'pending' && (!pair.playerPair || isOuting(offer.verb) === isOuting(verb)))))) return '请先处理已有的邀请。';
}

function canWorkStep(shift: Shift | undefined, step: 0 | 1, at: number) {
  return shift && CITY_JOBS[shift.jobId].tasks.length > step && at >= shift.arrivesAt + step * 9000 && at < shift.endsAt && shift.nextStep === step;
}

function availableWork(life: LifeState, shift: Shift, at: number, input?: WorkplaceInput) {
  const limit = shift.jobId === 'cafe' ? Infinity : shift.marketDuties ?? 1;
  if (at < shift.arrivesAt || at >= shift.endsAt || (shift.tasksDone?.length ?? 0) >= limit) return [];
  return workTasks(shift.jobId, life.workplaces, at, input).filter(({ task }) => !shift.tasksDone?.includes(workTaskId(task)));
}

function transferIssue(life: LifeState, actor: Resident, job: JobId, at: number, context: LifeContext) {
  const current = life.careers[actor]!.jobId;
  if (!current) return '请直接应聘岗位。';
  if (current === job) return '已经在这个岗位工作。';
  if (!context.free[actor] || activeShift(life, actor, at)) return '当前活动或班次结束后可以换岗。';
}

function commuteOptions(life: LifeState, actor: Resident, at: number, context: LifeContext): JobCommutes {
  const home = residenceAt(life.housing?.[actor], at);
  const commute = context.commute;
  if (!home || !commute) return {};
  return Object.fromEntries(jobSchema.options.map(job => [job, commute(home, job, actor)]));
}

export function lifeOptions(life: LifeState, actor: Resident, at: number, context: LifeContext, input?: WorkplaceInput) {
  const career = life.careers[actor]!;
  const shift = career.shift;
  const nextShiftAt = workStart(at, career.readyAt);
  const work = shift && at >= shift.arrivesAt && at < shift.endsAt;
  const steps = work ? ([0, 1] as const).slice(0, CITY_JOBS[shift.jobId].tasks.length).map(step => ({
    label: CITY_JOBS[shift.jobId].tasks[step]!, command: { action: 'workStep' as const, step },
    reason: shift.nextStep > step ? '已登记' : canWorkStep(shift, step, at) ? undefined : '等待当前步骤',
  })) : undefined;
  const careerActions: { label: string; command: LifeIntent; reason?: string }[] = work ? [
    ...availableWork(life, shift, at, input).map(({ task, label }) => ({ label, command: { action: 'workShift' as const, task } })),
    ...(steps ?? []),
  ] : (career.jobId ? [
    { label: '去上班', command: { action: 'startShift' }, reason: !context.free[actor] ? '请先完成当前活动。' : at < nextShiftAt ? '还没到下一班。' : undefined },
    { label: '请假', command: { action: 'takeJobLeave' }, reason: leaveIssue(career, at, Boolean(context.free[actor])) },
    { label: '辞职', command: { action: 'quitJob' }, reason: activeShift(life, actor, at) ? '请先结束当班工作。' : undefined },
  ] : jobSchema.options.map(jobId => ({ label: `应聘${CITY_JOBS[jobId].title}`, command: { action: 'applyJob', jobId } })));
  if (career.jobId) for (const jobId of jobSchema.options) {
    if (career.jobId !== jobId) careerActions.push({
      label: '转任' + CITY_JOBS[jobId].title, command: { action: 'switchJob', jobId }, reason: transferIssue(life, actor, jobId, at, context),
    });
  }
  const socialActions = context.peers.filter(peer => peer !== actor).flatMap(peer => verbSchema.options.map(verb => ({
    label: CITY_SOCIAL[verb] + (socialMeal(verb) ? ' · 双人 ' + newSocialBill(verb) + ' 券' : ''), command: { action: 'socialOffer' as const, verb, target: peer },
    reason: socialIssue(life, actor, peer, verb, at, context) })));
  return { careerActions, socialActions, careerDevelopment: {
    marketShifts: marketTraining(career), currentMarketDuties: shift?.marketDuties ?? 1,
    commute: commuteOptions(life, actor, at, context),
  } };
}

type Effects = { start: (job: JobId) => number; coffee: () => void; prepareCoffee: (orderId: string) => string | undefined;
  help: () => void; meet: (peer: Resident, group: number, label: string) => { host: DiningTrip; guest: DiningTrip };
  mealTrip: (label: string) => DiningTrip; newId: () => string; hobby: (action: HobbyCommand) => void;
  homeTrip: (homeId: HomeId, label: string) => { tripId: string; arrivesAt: number };
  supplyTrip: (target: 'pier' | 'market') => { tripId: string; arrivesAt: number };
  stallTrip: (side: 'seller' | 'buyer' | 'helper', site: StallSite) => { tripId: string; arrivesAt: number };
  marketTrip: () => { tripId: string; arrivesAt: number };
  goToHobby: (destination: HobbyDestination) => string };
export class LifeActionError extends Error {
  constructor(readonly code: 'BUSY' | 'INVALID_REQUEST' | 'CONFLICT' | 'NOT_FOUND' | 'LIMIT_REACHED' | 'UNREACHABLE', message: string) { super(message); }
}

const ORDINARY_RECEIPT_TTL_MS = 24 * 60 * 60_000;
// These actions do not create a payment, a commitment, or a work result.
const ordinaryReceiptActions = new Set<LifeAction['action']>([
  'restHere', 'setRoutine', 'setStallAuto', 'setSocialStyle', 'setHobby', 'setHomePhoto',
]);

export function performLife(ledger: CityLedger, life: LifeState, actor: Resident, action: LifeAction, at: number, context: LifeContext,
  effects: Effects, input?: WorkplaceInput, reason?: string) {
  const receipts = life.receipts[actor] ??= {};
  const cutoff = at - ORDINARY_RECEIPT_TTL_MS;
  for (const [id, { receipt }] of Object.entries(receipts)) {
    if (receipt.acceptedAt <= cutoff && ordinaryReceiptActions.has(receipt.action)) delete receipts[id];
  }
  const previous = receipts[action.requestId];
  const hash = JSON.stringify(action);
  if (previous) {
    if (previous.hash !== hash) throw new LifeActionError('CONFLICT', '请求编号已用于另一项活动。');
    return previous.receipt;
  }
  const receipt: Receipt = { action: action.action, residentId: actor, acceptedAt: at, mode: 'DEMO', provenance: SHARED_PILOT_PROVENANCE };
  const career = life.careers[actor]!;
  const baseEvent = { residentId: actor, happenedAt: at };
  switch (action.action) {
    case 'setLifeGoal': {
      const goal = (life.goals ??= {})[actor] ??= newGoalRecord();
      if (action.goal !== 'rent' && goal.rent.reserved) {
        const released = goal.rent.reserved;
        postLifeCash(ledger, life, actor, released, rentEscrow(actor), at, 'rent_reserve_refund', action.requestId);
        goal.rent.reserved = 0;
        recordRoutine(residentRoutine(life, actor), at, '已将预留租金转回余额', { ticketChange: released });
      }
      goal.current = action.goal;
      break;
    }
    case 'setSocialStyle':
      selectSocialStyle(life.hobbies ??= emptyHobbies(), actor, action.socialStyle);
      break;
    case 'setStallAuto': {
      const auto = ((life.breakfast ??= {}).auto ??= {});
      if (action.enabled) auto[actor] = true;
      else delete auto[actor];
      break;
    }
    case 'openStall': {
      const { quantity, price, minutes, site = 'market', item = 'bread' } = action;
      const view = ownStall(life, actor, at, context, site);
      if (view.startIssue || quantity > view.maxBatchByItem[item]) {
        throw new LifeActionError('CONFLICT', view.startIssue ?? '该商品的进货量超过后仓库存或预算。');
      }
      const { tripId, arrivesAt } = effects.stallTrip('seller', site);
      const cost = quantity * STALL_COST[item];
      const workplace = life.workplaces ??= {};
      (workplace.foodReserve ??= {})[item] = foodReserve(workplace, item) - quantity;
      postLifeCash(ledger, life, actor, -cost, null, at, 'stall_stock', action.requestId);
      const goal = life.goals?.[actor];
      startStall(life.breakfast ??= {}, { id: effects.newId(), seller: actor, tripId, opensAt: arrivesAt,
        closesAt: arrivesAt + minutes * 60_000, arrived: false, revision: 1, site, item,
        price, quantity, stock: quantity, cost, revenue: 0,
        deferredRevenue: goal?.current === 'rent' && !goal.rent.paid ? true : undefined });
      recordRoutine(residentRoutine(life, actor), at, '为' + STALL_LABELS[site] + '进货 ' + quantity + ' 份' + MARKET_ITEMS[item].label,
        { ticketChange: -cost, reason });
      break;
    }
    case 'offerStallCover': {
      const stall = findStall(life.breakfast, at, action.stallId);
      const { durations, maxWage, candidates } = ownStallCover(life, actor, at, context, stall?.site ?? 'market');
      if (action.target && !candidates.some(candidate => candidate.residentId === action.target)) {
        throw new LifeActionError('CONFLICT', '请选择认识的居民，或公开发布代班委托。');
      }
      const pending = stall?.cover?.stage === 'offered' ? stall.cover : undefined;
      if (!stall || stall.id !== action.stallId || action.previousOfferId !== pending?.id
        || !durations.includes(action.seconds) || action.wage > maxWage) {
        throw new LifeActionError('CONFLICT', '请确认摊位营业、剩余时间和预留工钱。');
      }
      const adjustment = (pending?.wage ?? 0) - action.wage;
      postLifeCash(ledger, life, actor, adjustment, coverEscrow(stall.id), at, 'cover_reserve', action.requestId);
      stall.cover = { id: effects.newId(), stage: 'offered', wage: action.wage, seconds: action.seconds,
        expiresAt: Math.min(at + COVER_WAIT_MS, stall.closesAt - action.seconds * 1000),
        attempt: pending?.attempt ?? (stall.cover?.attempt ?? 0) + 1, target: action.target };
      recordRoutine(residentRoutine(life, actor), at, pending ? '更新早餐摊代班委托' : action.target ? '向熟人发出代班邀请' : '发布早餐摊代班委托',
        { ticketChange: adjustment, reason });
      break;
    }
    case 'cancelStallCover': {
      const stall = findStall(life.breakfast, at, action.stallId);
      const { cancel } = ownStallCover(life, actor, at, context, stall?.site ?? 'market');
      if (!stall || cancel?.offerId !== action.offerId || cancel.stallId !== action.stallId) {
        throw new LifeActionError('CONFLICT', '该委托已更新或已有帮工接班。');
      }
      releaseCover(ledger, life, life.breakfast!, stall, at, 'cancelled');
      break;
    }
    case 'declineStallCover': {
      const stall = findStall(life.breakfast, at, action.stallId);
      const { decline } = ownStallCover(life, actor, at, context, stall?.site ?? 'market');
      if (!stall || decline?.stallId !== action.stallId || decline.offerId !== action.offerId) {
        throw new LifeActionError('CONFLICT', '这条邀请已变化，或没有发给你。');
      }
      releaseCover(ledger, life, life.breakfast!, stall, at, 'declined');
      recordRoutine(residentRoutine(life, actor), at, '婉拒早餐摊代班邀请', { reason });
      break;
    }
    case 'acceptStallCover': {
      const stall = findStall(life.breakfast, at, action.stallId);
      const { accept } = ownStallCover(life, actor, at, context, stall?.site ?? 'market');
      if (!stall || stall.cover?.stage !== 'offered' || accept?.offerId !== action.offerId || accept.stallId !== action.stallId) {
        throw new LifeActionError('CONFLICT', '委托已更新，或你暂时无法在营业时间内代班。');
      }
      const { tripId, arrivesAt } = effects.stallTrip('helper', stall.site ?? 'market');
      const endsAt = arrivesAt + stall.cover.seconds * 1000;
      if (endsAt > stall.closesAt) throw new LifeActionError('CONFLICT', '步行到摊位后，剩余营业时间不足以代班。');
      stall.cover = { ...stall.cover, stage: 'travelling', helper: actor, tripId, arrivesAt, endsAt };
      recordRoutine(residentRoutine(life, actor), at, '接下早餐摊代班，前往摊位', { reason });
      break;
    }
    case 'priceStall':
    case 'closeStall': {
      const stall = findStall(life.breakfast, at, action.stallId);
      if (!stall || stall.seller !== actor || stall.id !== action.stallId || stall.revision !== action.revision) {
        throw new LifeActionError('CONFLICT', '摊位或报价已更新，请刷新后再操作自己的摊位。');
      }
      if (action.action === 'priceStall') {
        stall.price = action.price;
        stall.revision++;
        recordRoutine(residentRoutine(life, actor), at, MARKET_ITEMS[stall.item ?? 'bread'].label + '改为 ' + action.price + ' 张生活券');
      } else {
        if (coverAssigned(stall.cover)) throw new LifeActionError('CONFLICT', '已有居民接班，代班结束后将自动收摊。');
        releaseCover(ledger, life, life.breakfast!, stall, at, 'cancelled');
        settleBreakfastStall(ledger, life, life.breakfast!, stall, at);
        recordRoutine(residentRoutine(life, actor), at, '收起' + STALL_LABELS[stall.site ?? 'market'], { reason });
      }
      break;
    }
    case 'visitStall':
    case 'buyStall': {
      const breakfast = life.breakfast;
      const stall = findStall(breakfast, at, action.stallId);
      const site = stall?.site ?? 'market';
      const { order } = ownStall(life, actor, at, context, site);
      if (!breakfast || !stall || stall.id !== action.stallId || order?.action !== action.action
        || (action.action === 'buyStall' && action.revision !== stall.revision)) {
        throw new LifeActionError('CONFLICT', '请确认摊位营业、人在柜台旁且报价有效。');
      }
      if (action.action === 'visitStall') {
        const trip = effects.stallTrip('buyer', site);
        if (trip.arrivesAt >= stall.closesAt) throw new LifeActionError('CONFLICT', '预计到达时摊位已收摊。');
        recordRoutine(residentRoutine(life, actor), at, '前往' + STALL_LABELS[site], { reason });
        break;
      }
      const receiver = stall.deferredRevenue ? salesEscrow(stall.id) : residentCash(stall.seller);
      postLifeCash(ledger, life, actor, -stall.price, receiver, at, 'stall_sale', action.requestId);
      if (!stall.deferredRevenue) changeLifeBalance(life, stall.seller, stall.price);
      stall.stock--;
      stall.revenue += stall.price;
      stall.revision++;
      const item = stall.item ?? 'bread';
      const label = MARKET_ITEMS[item].label;
      const meal = eatMeal(life, actor, at, item, '在' + STALL_LABELS[site] + '买一份' + label, stall.price, reason);
      const sale = STALL_LABELS[site] + '卖出一份' + label;
      recordRoutine(residentRoutine(life, stall.seller), at, stall.deferredRevenue
        ? sale + '，收摊结算' : sale, { ticketChange: stall.deferredRevenue ? undefined : stall.price });
      recordStallCustomer(breakfast, stall, actor);
      (breakfast.purchases ??= {})[actor] = { at, paid: stall.price, ...meal, site, item };
      break;
    }
    case 'orderMeal': {
      const meal = MEALS[action.meal];
      const price = mealPrice(action.meal);
      if (!context.free[actor] || life.dining?.[actor]) throw new LifeActionError('BUSY', '请先完成当前安排。');
      if (balanceOf(life, actor) < price) throw new LifeActionError('CONFLICT', '生活券不足。');
      (life.dining ??= {})[actor] = { ...effects.mealTrip('去咖啡街吃' + meal.label), meal: action.meal, price };
      break;
    }
    case 'buyHome':
    case 'moveHome': {
      const selection = ownHousing(life, actor, at, context);
      if (!selection.options.some(({ command }) => command.action === action.action && command.homeId === action.homeId)) {
        throw new LifeActionError('CONFLICT', '请检查生活券、产权和当前安排。');
      }
      const state = (life.housing ??= {})[actor] ??= {};
      const home = HOMES[action.homeId];
      if (selection.residence !== action.homeId) effects.homeTrip(action.homeId, '搬入' + home.label);
      if (action.action === 'buyHome') {
        (state.owned ??= []).push(action.homeId);
        postLifeCash(ledger, life, actor, -home.price, null, at, 'home', action.requestId);
        recordRoutine(residentRoutine(life, actor), at, '买下' + home.label, { ticketChange: -home.price });
      } else recordRoutine(residentRoutine(life, actor), at, '搬回' + home.label);
      delete state.lease;
      state.occupiedOwned = action.homeId;
      break;
    }
    case 'rentHome': {
      const selection = ownHousing(life, actor, at, context);
      const option = selection.homes.find(home => home.id === action.homeId)!;
      if (option.reason) throw new LifeActionError('CONFLICT', option.reason);
      const housing = (life.housing ??= {})[actor] ??= {};
      const current = option.current;
      const verb = current ? '续租' : selection.lease ? '搬往' : '租下';
      if (!current) effects.homeTrip(action.homeId, verb + option.label);
      delete housing.occupiedOwned;
      housing.lease = { homeId: action.homeId,
        rentedAt: current ? selection.lease!.rentedAt : at,
        paidThrough: (current ? selection.lease!.paidThrough : at) + rentPeriodMs() };
      const goal = life.goals?.[actor];
      if (goal?.current === 'rent' && !goal.rent.paid && goal.rent.reserved >= option.rent) {
        const released = goal.rent.reserved - option.rent;
        ledger.move(rentEscrow(actor), null, option.rent * 100, at, 'rent', action.requestId);
        postLifeCash(ledger, life, actor, released, rentEscrow(actor), at, 'rent_reserve_refund', action.requestId);
        goal.rent = { reserved: 0, paid: { homeId: action.homeId, amount: option.rent, at } };
        recordRoutine(residentRoutine(life, actor), at, verb + option.label, { ticketChange: released || undefined, reason: '用经营盈利支付租金' });
      } else {
        postLifeCash(ledger, life, actor, -option.rent, null, at, 'rent', action.requestId);
        recordRoutine(residentRoutine(life, actor), at, verb + option.label, { ticketChange: -option.rent, reason });
      }
      break;
    }
    case 'restAtHome': {
      const selection = ownHousing(life, actor, at, context);
      if (!selection.residence || !selection.options.some(option => option.command.action === 'restAtHome')) {
        throw new LifeActionError('CONFLICT', '有住处、精力未满且空闲时可以回家休息。');
      }
      const homeId = selection.residence;
      const trip = effects.homeTrip(homeId, '回' + HOMES[homeId].label + '休息');
      const endsAt = trip.arrivesAt + HOME_REST_MS;
      if (selection.lease && endsAt > selection.lease.paidThrough) throw new LifeActionError('CONFLICT', '预计休息结束时租期已过，请先续租。');
      life.housing![actor]!.rest = { ...trip, homeId, endsAt };
      recordRoutine(residentRoutine(life, actor), at, '回' + HOMES[homeId].label + '休息', { reason });
      break;
    }
    case 'acceptSupplyDelivery': {
      const delivery = ownDelivery(life, actor, at, context);
      const suitable = delivery.options.some(option => option.command.action === 'acceptSupplyDelivery' && option.command.item === action.item);
      if (!suitable) throw new LifeActionError('CONFLICT', '当前不能接这项委托，请查看市集后仓和自己的安排。');
      const trip = effects.supplyTrip('pier');
      (life.supplyDeliveries ??= {})[actor] = { ...trip, id: effects.newId(), item: action.item, stage: 'toPier',
        deadline: trip.arrivesAt + PICKUP_WINDOW_MS };
      recordRoutine(residentRoutine(life, actor), at, '接下补货委托 · ' + MARKET_ITEMS[action.item].label, { reason });
      break;
    }
    case 'loadSupplyDelivery':
    case 'cancelSupplyDelivery': {
      const view = ownDelivery(life, actor, at, context);
      const delivery = view.current;
      if (!delivery || delivery.id !== action.deliveryId) throw new LifeActionError('NOT_FOUND', '找不到自己的补货委托。');
      if (!view.options.some(option => option.command.action === action.action)) throw new LifeActionError('CONFLICT', '请先实际到码头，再提货。');
      if (action.action === 'loadSupplyDelivery') {
        const trip = effects.supplyTrip('market');
        Object.assign(delivery, trip, { stage: 'toMarket', deadline: trip.arrivesAt + 15_000 });
        recordRoutine(residentRoutine(life, actor), at, '码头提货 · ' + MARKET_ITEMS[delivery.item].label, { reason });
      } else {
        delivery.stage = 'cancelled';
        delivery.finishedAt = at;
        recordRoutine(residentRoutine(life, actor), at, '放弃补货委托 · ' + MARKET_ITEMS[delivery.item].label, { reason });
      }
      break;
    }
    case 'goToMarket': {
      const market = ownMarket(life, actor, at, context);
      if (!market.affordableFoods.includes(action.item)) throw new LifeActionError('CONFLICT', '生活券不足，可以去休息。');
      if (!market.canVisit) throw new LifeActionError('CONFLICT', '当前无法前往市集。请先完成安排或等补给冷却结束。');
      const trip = effects.marketTrip();
      const visit = { id: effects.newId(), item: action.item, ...trip, price: MARKET_ITEMS[action.item].price,
        deadline: trip.arrivesAt + MARKET_WAIT_MS, revision: 1 };
      (life.marketVisits ??= {})[actor] = visit;
      recordRoutine(residentRoutine(life, actor), at, '前往市集 · ' + MARKET_ITEMS[action.item].label, { reason });
      break;
    }
    case 'marketSupply': {
      const market = ownMarket(life, actor, at, context);
      const visit = market.visit;
      if (!visit || action.visitId !== visit.id) throw new LifeActionError('NOT_FOUND', '找不到这次市集行程。');
      if (!context.completedTrip?.(actor, visit.tripId) ||
        !market.choices.some(option => option.command.choice === action.choice && option.command.revision === action.revision)) {
        throw new LifeActionError('CONFLICT', '请到市集后查看最新的库存和补给选项。');
      }
      const routine = residentRoutine(life, actor);
      const label = MARKET_ITEMS[visit.item].label;
      if (action.choice === 'take') {
        const price = visit.price ?? 0;
        const balance = balanceOf(life, actor);
        if (balance < price) throw new LifeActionError('CONFLICT', '生活券不足，可以改买或离开。');
        if (!takeFood(life.workplaces ??= {}, visit.item)) throw new LifeActionError('CONFLICT', '这一份已经被领取。');
        postLifeCash(ledger, life, actor, -price, null, at, 'market_food', action.requestId);
        const meal = eatMeal(life, actor, at, visit.item, (price ? '买了' : '领取并吃了') + label, price, reason);
        visit.paid = price;
        visit.recovered = meal.recovered;
        visit.hungerRecovered = meal.hungerRecovered;
        endMarketVisit(visit, 'supplied', at);
      } else if (action.choice === 'switch') {
        visit.item = alternateFood(visit.item);
        visit.price = MARKET_ITEMS[visit.item].price;
        visit.switched = true;
        visit.revision++;
        recordRoutine(routine, at, '市集改买' + MARKET_ITEMS[visit.item].label, { reason: reason ?? label + '缺货' });
      } else if (action.choice === 'wait') {
        waitAtMarket(visit, at);
        recordRoutine(routine, at, '在市集等补货 · ' + label, { reason });
      } else {
        if (foodStock(life.workplaces, visit.item) === 0 && balanceOf(life, actor) >= MARKET_ITEMS[visit.item].price) visit.unfilled = true;
        endMarketVisit(visit, 'left', at);
        recordRoutine(routine, at, '离开市集 · ' + label, { reason });
      }
      break;
    }
    case 'setRoutine': {
      const routine = residentRoutine(life, actor);
      if (action.enabled && !routine.enabled) {
        routine.enabledAt = at;
        if (routine.nextWorkAt === 0) routine.nextWorkAt = at + FIRST_SHIFT_DELAY_MS;
      }
      routine.enabled = action.enabled;
      break;
    }
    case 'restHere': {
      const routine = residentRoutine(life, actor);
      if (!context.free[actor]) throw new LifeActionError('BUSY', '请先完成当前活动。');
      if (routine.energy >= 100) throw new LifeActionError('CONFLICT', '精力已满。');
      routine.restUntil = at + REST_MS;
      recordRoutine(routine, at, '原地休息一会儿', { reason });
      break;
    }
    case 'createGathering':
    case 'joinGathering':
    case 'leaveGathering':
    case 'travelGathering':
    case 'postponeGathering':
    case 'takeOverGathering':
    case 'endGathering': {
      const id = applyGathering(life.gatherings ??= [], actor, action, at, gatheringContext(life, actor, context), effects.newId, effects.goToHobby);
      if (!id) throw new LifeActionError('CONFLICT', '这个街区活动或当前安排已经变化。');
      receipt.offerId = id;
      const label = {
        createGathering: '发起街区活动', joinGathering: '报名街区活动', leaveGathering: '退出街区活动',
        travelGathering: '前往街区活动', postponeGathering: '推迟本场活动', takeOverGathering: '接手组织街区活动', endGathering: '停止举办街区活动',
      }[action.action];
      recordRoutine(residentRoutine(life, actor), at, label, { reason });
      break;
    }
    case 'inviteHobby':
    case 'replyHobby':
    case 'attendHobby': {
      const view = ownMeetups(life, actor, at, context);
      const id = applyMeetup(life.hobbyMeetups ??= emptyMeetups(), actor, action, view, at,
        who => availableAt(life,who), effects.newId, effects.goToHobby);
      if (!id) throw new LifeActionError('CONFLICT', '当前没有这项兴趣邀约选择，请重新观察同伴、时间和班次。');
      receipt.offerId = id;
      const plan = life.hobbyMeetups!.plans.find(candidate => candidate.id === id)!;
      const routine = residentRoutine(life, actor);
      const label = action.action === 'inviteHobby' ? '发出邀约' : action.action === 'attendHobby' ? '出发赴约'
        : { accept: '确认赴约', later: '提出改约', decline: '婉拒邀约' }[action.decision];
      recordRoutine(routine, at, label + ' · ' + OUTINGS[plan.outing].label, { reason });
      if (action.action === 'replyHobby' && action.decision !== 'accept') {
        const peer = actor === plan.from ? plan.to : plan.from;
        recordRoutine(residentRoutine(life, peer), at,
          (action.decision === 'later' ? '对方提出改约' : '对方婉拒了邀约') + ' · ' + OUTINGS[plan.outing].label,
          { reason: action.decision === 'later' ? plan.rescheduleReason : undefined });
      }
      break;
    }
    case 'offerPhoto':
    case 'replyPhoto': {
      if (!applyPhotoAction(life.hobbies?.photos, actor, action, at)) {
        throw new LifeActionError('CONFLICT', '这张作品当前无法赠送或回应，请查看自己的相册。');
      }
      const label = action.action === 'offerPhoto' ? '赠送约拍明信片' : action.decision === 'accept' ? '收下约拍明信片' : '婉拒约拍明信片';
      recordRoutine(residentRoutine(life, actor), at, label, { reason });
      break;
    }
    case 'setHomePhoto': {
      if (!life.hobbies || !residenceAt(life.housing?.[actor], at)
        || (action.photoId !== null && !accessiblePhoto(life.hobbies.photos, actor, action.photoId))) {
        throw new LifeActionError('CONFLICT', '需要有效租约和自己可以收藏的作品。');
      }
      const display = life.hobbies.homePhotos ??= {};
      if (action.photoId === null) delete display[actor];
      else display[actor] = action.photoId;
      break;
    }
    case 'setHobby':
      effects.hobby(action);
      break;
    case 'startHobby': {
      effects.hobby(action);
      const activity = life.hobbies?.profiles[actor]?.activity;
      if (activity) recordRoutine(residentRoutine(life, actor), at, '安排活动 · ' + activity.label, { reason });
      break;
    }
    case 'applyJob':
      if (career.jobId) throw new LifeActionError('CONFLICT', '请先辞去当前职业。');
      career.jobId = action.jobId;
      career.jobChangedAt = at;
      career.readyAt = shortLifeFixture() ? at : Math.max(at, career.readyAt);
      recordRoutine(residentRoutine(life, actor), at, '入职 · ' + CITY_JOBS[action.jobId].title, { reason });
      log(life, { ...baseEvent, kind: 'JOB_HIRED', text: `${actor} 号入职${CITY_JOBS[action.jobId].title}。` });
      break;
    case 'switchJob': {
      const issue = transferIssue(life, actor, action.jobId, at, context);
      if (issue) throw new LifeActionError('CONFLICT', issue);
      const former = CITY_JOBS[career.jobId!].title;
      const next = CITY_JOBS[action.jobId].title;
      career.jobId = action.jobId;
      career.jobChangedAt = at;
      delete career.shift;
      recordRoutine(residentRoutine(life, actor), at, '转任 · ' + next, { reason: reason ?? '原岗位是' + former });
      log(life, { ...baseEvent, kind: 'JOB_CHANGED', text: `${actor} 号从${former}转任${next}。` });
      break;
    }
    case 'startShift': {
      if (!context.free[actor]) throw new LifeActionError('BUSY', '请先完成当前活动。');
      if (!career.jobId || workStart(at, career.readyAt) > at) throw new LifeActionError('CONFLICT', '暂无可开始的班次。');
      const arrivesAt = effects.start(career.jobId);
      const short = shortLifeFixture();
      const endsAt = arrivesAt + (short ? CITY_JOBS[career.jobId].duration : SHIFT_DURATION_MS);
      career.shift = { jobId: career.jobId, arrivesAt, endsAt, wage: short ? LEGACY_SHIFT_WAGE : SHIFT_WAGE, recorded: false, nextStep: 0,
        marketDuties: career.jobId === 'market' && marketTraining(career) >= MARKET_TRAINING_SHIFTS ? 2 : undefined };
      if (!short) {
        career.readyAt = nextCityWorkDay(at);
        residentRoutine(life, actor).nextWorkAt = workStart(endsAt, career.readyAt);
      }
      recordRoutine(residentRoutine(life, actor), at, '出发上班 · ' + CITY_JOBS[career.jobId].title, { reason });
      break;
    }
    case 'workStep': {
      const shift = career.shift;
      if (!shift || !canWorkStep(shift, action.step, at)) throw new LifeActionError('CONFLICT', '这项工作还未开始或已经完成。');
      shift.nextStep++;
      const task = CITY_JOBS[shift.jobId].tasks[action.step];
      recordRoutine(residentRoutine(life, actor), at, '完成当班工作 · ' + task);
      log(life, { ...baseEvent, kind: 'WORK_CHECKED', text: `${actor} 号完成「${task}」。` });
      break;
    }
    case 'workShift': {
      const shift = career.shift;
      const id = workTaskId(action.task);
      if (!shift || !availableWork(life, shift, at, input).some(({ task }) => workTaskId(task) === id)) {
        throw new LifeActionError('CONFLICT', '这项工作已经处理或现场状态已变化，请重新查看当班安排。');
      }
      const task = action.task;
      let result: string;
      if (task.kind === 'coffee') {
        const drink = effects.prepareCoffee(task.orderId);
        if (!drink) throw new LifeActionError('CONFLICT', '这笔咖啡订单已处理。');
        result = `接手制作了顾客的${drink}`;
      } else {
        result = recordWork(life.workplaces ??= {}, task, at, input);
      }
      (shift.tasksDone ??= []).push(id);
      recordRoutine(residentRoutine(life, actor), at, result);
      log(life, { ...baseEvent, kind: 'WORK_CHECKED', text: `${actor} 号${result}${result.endsWith('。') ? '' : '。'}` });
      break;
    }
    case 'takeJobLeave':
    case 'quitJob': {
      if (activeShift(life, actor, at)) throw new LifeActionError('BUSY', '请先结束当前班次。');
      if (!career.jobId) throw new LifeActionError('CONFLICT', '居民当前没有工作。');
      const quit = action.action === 'quitJob';
      const issue = !quit && leaveIssue(career, at, Boolean(context.free[actor]));
      if (issue) throw new LifeActionError('CONFLICT', issue);
      log(life, { ...baseEvent, kind: quit ? 'JOB_LEFT' : 'JOB_LEAVE', text: quit
        ? `${actor} 号辞去了${CITY_JOBS[career.jobId].title}。` : `${actor} 号请假，推迟了下一班。` });
      if (quit) delete career.jobId;
      else career.readyAt = shortLifeFixture() ? at + LEAVE_MS : nextCityWorkDay(at);
      break;
    }
    case 'peerTalk': {
      const peer = action.target;
      if (peer === actor || !context.peers.includes(peer)) throw new LifeActionError('INVALID_REQUEST', '请选择另一位居民。');
      if (!context.pair(actor, peer).canTalk) throw new LifeActionError('UNREACHABLE', '两位居民需要在附近停下来才能当面说话。');
      const id = effects.newId();
      const issue = recordTalk(life.dialogues ??= {}, actor, action, at, id);
      if (issue) throw new LifeActionError('CONFLICT', issue);
      receipt.lineId = id;
      if (action.replyTo) {
        const pair = neighborPair(life.neighborhood ??= {}, actor, peer);
        if (pair.talkedAt === undefined) changeRelationship(life, actor, peer, 'greet');
        pair.talkedAt = at;
      }
      const plan = action.planDecision === 'accept' ? life.dialogues[dialogueKey(actor, peer)]?.plans.find(p => p.status === 'agreed') : undefined;
      log(life, { ...baseEvent, target: peer, kind: plan ? 'PLAN_AGREED' : 'PEER_SPOKE', text: plan
        ? `${actor} 与 ${peer} 约好前往${CITY_PLACES[plan.place]}。`
        : `${actor} 正在与 ${peer} 交谈。` });
      break;
    }
    case 'socialOffer': {
      const peer = action.target;
      if (actor === peer || !context.peers.includes(peer)) throw new LifeActionError('INVALID_REQUEST', '请选择另一位居民。');
      const pair = context.pair(actor, peer);
      const issue = socialIssue(life, actor, peer, action.verb, at, context);
      if (issue) throw new LifeActionError(!isOuting(action.verb) && !pair.near ? 'UNREACHABLE' : 'CONFLICT', issue);
      life.contacts[contactKey(actor, peer, action.verb)] = at;
      if (isDirect(action.verb)) {
        if (action.verb === 'greet' && pair.playerPair) neighborPair(life.neighborhood ??= {}, actor, peer).greeted = true;
        if (action.verb === 'greet' && reason) recordRoutine(residentRoutine(life, actor), at, '和邻居打招呼', { reason });
        changeRelationship(life, actor, peer, action.verb);
        log(life, { ...baseEvent, target: peer, verb: action.verb, kind: 'SOCIAL_LOCAL', text: `${actor} 号向 ${peer} 号${CITY_SOCIAL[action.verb]}。` });
      } else {
        const wait = isOuting(action.verb) && pair.playerPair ? PLAYER_INVITE_WAIT : SOCIAL_WAIT;
        const offer: Offer = { id: effects.newId(), from: actor, to: peer, verb: action.verb, status: 'pending',
          createdAt: at, deadline: at + wait, bill: newSocialBill(action.verb) };
        const firstFinished = life.offers.findIndex(entry => entry.status !== 'pending' && entry.status !== 'meeting');
        if (life.offers.length >= 24 && firstFinished >= 0) life.offers.splice(firstFinished, 1);
        life.offers.push(offer);
        receipt.offerId = offer.id;
      }
      break;
    }
    case 'socialReply': {
      const offer = life.offers.find(candidate => candidate.id === action.offerId && candidate.to === actor);
      if (!offer) throw new LifeActionError('NOT_FOUND', '找不到发给你的互动。');
      if (offer.status !== 'pending') throw new LifeActionError('CONFLICT', '这条互动已经处理。');
      receipt.offerId = offer.id;
      if (action.decision === 'decline') { offer.status = 'declined'; break; }
      const verb = offer.verb;
      const peer = offer.from;
      if (!canAccept(offer, context, life)) throw new LifeActionError('BUSY', '请确认双方的安排和餐费预算。');
      if (verb === 'coffee') effects.coffee();
      if (verb === 'help') effects.help();
      if (isOuting(verb)) {
        const group = context.meetingGroup;
        if (group === undefined) throw new LifeActionError('BUSY', '咖啡街的会面位置都在使用，请稍后回应。');
        offer.status = 'meeting';
        offer.group = group;
        offer.trips = effects.meet(peer, group, verb === 'date' ? '赴咖啡街晚餐约会' : verb === 'treat' ? '赴咖啡街聚餐' : '赴咖啡街见面');
        offer.meetAt = Math.max(offer.trips.host.arrivesAt, offer.trips.guest.arrivesAt) + 6000;
        break;
      }
      offer.status = 'accepted';
      changeRelationship(life, peer, actor, verb);
      log(life, { ...baseEvent, target: peer, verb, kind: 'SOCIAL_ACCEPTED', text: `${actor} 号接受了 ${peer} 号的「${CITY_SOCIAL[verb]}」。` });
      break;
    }
  }
  receipts[action.requestId] = { hash, receipt };
  return receipt;
}

export function lifeProjection(life: LifeState, at: number) {
  const career = (id: Resident) => {
    const { jobId, readyAt, shift, experience, performance } = life.careers[id]!;
    const xp = jobId ? experience[jobId] ?? 0 : 0;
    return { jobId, readyAt: workStart(at, readyAt), experience: xp, completedTasks: jobId ? performance[jobId] ?? 0 : 0, rank: jobId ? ranked(xp) : undefined,
      shift: shift && { jobId: shift.jobId, arrivesAt: shift.arrivesAt, endsAt: shift.endsAt,
        tasksDone: shift.nextStep + (shift.tasksDone?.length ?? 0),
        stage: at < shift.arrivesAt ? 'travelling' as const : at < shift.endsAt ? 'working' as const : 'completed' as const } };
  };
  const outings = life.offers.filter(offer => offer.status === 'meeting' && offer.meetAt !== undefined)
    .map(offer => ({ participants: [offer.from, offer.to], label: offer.verb === 'date' ? '晚餐约会' : offer.verb === 'treat' ? '朋友聚餐' : '咖啡街会面',
      arriveTogetherAt: offer.meetAt! - 6000, endsAt: offer.meetAt! }));
  return { careers: Object.fromEntries((Object.keys(life.careers) as Resident[]).map(id => [id, career(id)])) as Record<Resident, ReturnType<typeof career>>, events: life.events, workplaces: workplaceView(life.workplaces, at, marketDemand(life.marketVisits, life.workplaces, at)),
    hobbies: hobbyProjection(life.hobbies),
    gatherings: publicGatherings(life.gatherings), gatheringDemand: gatheringDemand(life.gatherings, at),
    breakfastStall: publicStall(life.breakfast, at, 'market'),
    storefronts: { market: publicStall(life.breakfast, at, 'market'), plaza: publicStall(life.breakfast, at, 'plaza') },
    supplyOrders: supplyOrders(life.supplyDeliveries, life.workplaces, at),
    marketCustomers: (Object.keys(life.marketVisits ?? {}) as Resident[]).filter(id => marketOccupied(life.marketVisits?.[id], at)),
    homeResting: (Object.keys(life.housing ?? {}) as Resident[]).filter(id => {
      const rest = life.housing?.[id]?.rest;
      return rest && rest.arrivesAt <= at && at < rest.endsAt;
    }),
    resting: (Object.keys(life.routines ?? {}) as Resident[]).filter(id => (life.routines?.[id]?.restUntil ?? 0) > at),
    outings, outing: outings[0] };
}

export function marketRequests(life: LifeState, at: number) {
  const requests: FoodDemand = {};
  for (const actor of Object.keys(life.routines ?? {}) as Resident[]) {
    const routine = routineOf(life.routines, actor);
    const visit = life.marketVisits?.[actor];
    if (!needsMeal(routine, at) || marketOccupied(visit, at)) continue;
    const affordable = foodSchema.options.filter(item => balanceOf(life, actor) >= MARKET_ITEMS[item].price);
    const missed = visit?.unfilled && affordable.includes(visit.item) && foodStock(life.workplaces, visit.item) === 0 ? visit.item : undefined;
    const hungry = hungerAt(routine.hungerClock, at) >= HUNGER_THRESHOLD;
    const needsStock = hungry && affordable.every(item => foodStock(life.workplaces, item) === 0);
    const item = missed ?? (needsStock ? affordable.find(food => foodReserve(life.workplaces, food) > 0) ?? affordable[0] : undefined);
    if (item) requests[item] = (requests[item] ?? 0) + 1;
  }
  return requests;
}

function ownMarket(life: LifeState, actor: Resident, at: number, context: LifeContext) {
  const staff: Partial<Record<MarketFood, number>> = {};
  for (const [id, career] of Object.entries(life.careers)) {
    const shift = career?.shift;
    if (id === actor || shift?.jobId !== 'market' || shift.endsAt <= at || (shift.tasksDone?.length ?? 0) >= (shift.marketDuties ?? 1)) continue;
    for (const item of foodSchema.options) {
      if (shift.tasksDone?.includes(workTaskId({ kind: 'market', item }))) continue;
      staff[item] = Math.min(staff[item] ?? Infinity, Math.max(shift.arrivesAt, at));
    }
  }
  return marketView(life.marketVisits?.[actor], life.workplaces, at, needsMeal(routineOf(life.routines, actor), at),
    balanceOf(life, actor), Boolean(context.free[actor]), staff);
}

function ownDelivery(life: LifeState, actor: Resident, at: number, context: LifeContext) {
  const active = life.supplyDeliveries?.[actor];
  return supplyView(life.supplyDeliveries, life.workplaces, actor, at, Boolean(context.free[actor]) && !deliveryOpen(active, at),
    tripId => context.completedTrip?.(actor, tripId) === true, marketRequests(life, at), marketDemand(life.marketVisits, life.workplaces, at));
}

function ownHousing(life: LifeState, actor: Resident, at: number, context: LifeContext) {
  const job = life.careers[actor]?.jobId;
  const goal = life.goals?.[actor];
  return housingView(life.housing?.[actor], at, balanceOf(life, actor), routineOf(life.routines, actor).energy,
    Boolean(context.free[actor]), home => job ? context.commute?.(home, job, actor) : undefined,
    goal?.current === 'rent' ? goal.rent.reserved : 0);
}

function ownStallCover(life: LifeState, actor: Resident, at: number, context: LifeContext, site: StallSite) {
  const stall = stallActive(life.breakfast, at, site);
  const view = stallCoverView(stall, actor, at, balanceOf(life, actor), Boolean(context.free[actor]),
    context.coverageDistance?.(actor, site) ?? Infinity);
  const candidates = stall?.seller === actor && view.durations.length ? context.peers.flatMap(residentId => {
    if (residentId === actor || !context.pair(actor, residentId).playerPair) return [];
    const memory = neighborView(life.neighborhood, actor, residentId);
    if (!memory) return [];
    const walkSeconds = Math.ceil((context.coverageDistance?.(residentId, site) ?? Infinity) / 4) + 1;
    const available = Boolean(context.free[residentId]) && at + (walkSeconds + view.durations[0]!) * 1000 <= stall.closesAt;
    const reason = memory.coveredForMe ? '以前替我代过班' : memory.activity ? '以前一起完成过活动'
      : memory.talkedAt !== undefined ? '之前聊过天' : '之前遇见过';
    return [{ residentId, available, reason, covers: memory.coveredForMe }];
  }).sort((a, b) => Number(b.available) - Number(a.available) || b.covers - a.covers) : [];
  return { ...view, candidates };
}

function ownStall(life: LifeState, actor: Resident, at: number, context: LifeContext, site: StallSite) {
  const active = stallActive(life.breakfast, at, site);
  return { pendingRevenue: active?.seller === actor && active.deferredRevenue ? active.revenue : undefined,
    ...stallView(life.breakfast, life.workplaces, actor, at, balanceOf(life, actor), needsMeal(routineOf(life.routines, actor), at),
    Boolean(context.free[actor]), context.stallDistance?.(actor, site) ?? Infinity, site, context.stallVisitArrival?.(actor, site),
    () => context.stallWalkSeconds?.(actor, site)),
    coverage: ownStallCover(life, actor, at, context, site), coverResult: life.breakfast?.coverResults?.[actor] };
}

type FreeTimeChoice = ReturnType<typeof freeTimeChoices>[number];
type NextActivity = { label: string; reason?: string; command?: LifeIntent | FreeTimeChoice['command'] };

function considerJobChange(career: Career, at: number, options: ReturnType<typeof lifeOptions>, preferred: JobId): NextActivity | undefined {
  const current = career.jobId!;
  const commute = options.careerDevelopment.commute;
  const from = commute[current];
  if (from === undefined || (career.jobChangedAt !== undefined && at - career.jobChangedAt < JOB_REVIEW_DELAY_MS)) return;
  const value = (job: JobId) => (job === preferred ? 12 : 0)
    + (job === 'market' && options.careerDevelopment.marketShifts >= MARKET_TRAINING_SHIFTS ? 12 : 0);
  let best: NextActivity | undefined;
  let bestScore = 24;
  for (const option of options.careerActions) {
    if (option.reason || option.command.action !== 'switchJob') continue;
    const target = option.command.jobId;
    const to = commute[target];
    if (to === undefined) continue;
    const saved = from - to;
    const score = saved + value(target) - value(current);
    if (saved < 10 || score <= bestScore) continue;
    bestScore = score;
    best = { ...option, reason: '从住处出发单程通勤少约 ' + saved + ' 秒' + (target === preferred ? '，也符合兴趣' : '') };
  }
  return best;
}

function autonomousInterest(hobby: ReturnType<typeof ownHobby>, meetups: ReturnType<typeof ownMeetups>, at: number, allowGuide: boolean): NextActivity | undefined {
  const preferred = meetups.options.find(option => option.preferred);
  const style = hobby.socialStyle;
  if (preferred && (preferred.command.action !== 'inviteHobby' || style === 'flexible')) return preferred;
  if (meetups.pending || hobby.busy) return;
  if (style === 'social' && hobby.auto) {
    const invitation = meetups.options.find(option => option.command.action === 'inviteHobby');
    if (invitation) return { ...invitation, reason: '喜欢结伴 · ' + invitation.reason };
  }
  const command = chooseAutonomousHobby(hobby, at, allowGuide && style === 'flexible');
  if (!command) return;
  const option = hobby.options.find(choice => choice.command === command)!;
  const reason = style === 'solo' ? '偏爱独处，想自己安排这次活动'
    : style === 'social' ? '暂时约不到合适的同伴，先独自活动' : '有空推进自己的兴趣目标';
  return { label: option.label, command, reason };
}

function nextRoutineActivity(life: LifeState, actor: Resident, at: number, free: boolean, options: ReturnType<typeof lifeOptions>,
  hobby: ReturnType<typeof ownHobby>, meetups: ReturnType<typeof ownMeetups>, market: ReturnType<typeof ownMarket>,
  marketDistance: number, delivery: ReturnType<typeof ownDelivery>, housing: ReturnType<typeof ownHousing>, homeDistance: number,
  stall: ReturnType<typeof ownStall>, shopChoice: ReturnType<typeof ownStall> | undefined,
  opening: ReturnType<typeof ownStall>['autonomousOpening'], nearbyResidents: readonly Resident[], marketWindow?: ReturnType<typeof gatheringDemand>[number]): NextActivity | undefined {
  const routine = routineOf(life.routines, actor);
  if (!routine.enabled) return;
  const career = life.careers[actor]!;
  if (!shortLifeFixture() && !free) {
    const renewal = chooseLeaseRenewal(housing, balanceOf(life, actor), at);
    if (renewal && renewal.command.homeId === housing.residence) return renewal;
  }
  const siteLabel = STALL_LABELS[stall.active?.site ?? 'market'];
  if (stall.active?.cover?.helper === actor) {
    return { label: stall.active.cover.stage === 'travelling' ? '前往' + siteLabel + '代班' : '正在代班，结束后领取工钱' };
  }
  if (stall.isSeller && stall.active?.operator === actor) {
    const { stock, id, revision, status } = stall.active;
    const cover = findStall(life.breakfast, at, id)?.cover;
    if (cover?.stage === 'travelling') return { label: '继续营业，等帮工到场' };
    if (stall.auto && stock === 0) return { label: '收摊', reason: MARKET_ITEMS[stall.active.item].label + '已售罄', command: { action: 'closeStall', stallId: id, revision } };
    if (stall.auto && routine.energy <= REST_THRESHOLD && stall.coverage.durations.includes(15)) {
      const fallback = cover?.target && (cover.stage === 'declined' || cover.stage === 'expired') && cover.attempt < 2;
      const retry = cover?.stage === 'expired' && cover.attempt < 2 && stock >= 2;
      const wage = retry && !fallback ? cover.wage + 1 : 2;
      if ((!cover || retry || fallback) && stall.coverage.maxWage >= wage) {
        const candidate = !cover ? stall.coverage.candidates.find(peer => peer.available && peer.covers > 0) : undefined;
        return { label: candidate ? '请熟人代班' : fallback ? '公开找人代班' : retry ? '提高工钱重新找代班' : '找居民代班',
          reason: candidate?.reason ?? (fallback ? '熟人未接班，试试公开委托' : retry
            ? '第一份委托无人接，摊位还有库存和营业时间' : '精力偏低，希望有人接班后能去休息'),
          command: { action: 'offerStallCover', stallId: id, wage, seconds: 15, ...(candidate && { target: candidate.residentId }) } };
      }
    }
    return { label: status === 'travelling' ? '前往' + siteLabel + '准备营业' : '经营' + siteLabel,
      reason: cover?.stage === 'expired' ? '代班工钱已退回，继续营业到收摊' : undefined };
  }
  if (housing.rest) return { label: at < housing.rest.arrivesAt ? '回家后休息' : '休息后再安排活动' };
  if (deliveryOpen(delivery.current, at)) {
    const load = delivery.options.find(option => option.command.action === 'loadSupplyDelivery');
    return load ? { ...load, reason: '已到达码头供货点' }
      : { label: delivery.current.stage === 'toPier' ? '前往北岸码头提货' : '把货送往市集' };
  }
  const work = options.careerActions.find(option => !option.reason && ['workStep', 'workShift'].includes(option.command.action));
  if (work) return { ...work, reason: work.command.action === 'workShift' && work.command.task.kind === 'market'
    && work.command.task.item !== 'postcards' && (delivery.waiting[work.command.task.item] || delivery.requests[work.command.task.item])
    ? '有居民需要这项补给，先补上货架' : '当前班次有工作可以处理' };
  if (market.stage === 'travelling') return { label: '到市集后查看库存' };
  if (market.stage === 'atMarket') return market.recommended ?? { label: '在市集等补货' };
  const meetup = meetups.options.find(option => option.preferred);
  if (meetup?.command.action === 'replyHobby') return meetup;
  if (!free) {
    if ((routine.restUntil ?? 0) > at || (routine.benchUntil ?? 0) > at) return { label: '休息后再安排活动' };
    if (activeShift(life, actor, at) && routine.energy + ENERGY_CHANGE.shift <= REST_THRESHOLD) {
      return { label: '下班后休息', reason: '这班结束后精力会偏低' };
    }
    return { label: '先完成手头的安排' };
  }
  const hungry = hungerAt(routine.hungerClock, at) >= HUNGER_THRESHOLD;
  const tired = routine.energy <= REST_THRESHOLD;
  const upcomingMeetup = meetups.plans.some(plan => (plan.status === 'invited' || plan.status === 'agreed')
    && plan.scheduledAt <= at + MARKET_WAIT_MS + 20_000);
  const targetHome = housing.residence ?? 'garden';
  const goal = goalView(life.goals, actor, targetHome);
  const pursuingRent = goal.current === 'rent' && !goal.rent.paid;
  const wallet = balanceOf(life, actor);
  if (!hungry && !tired && !upcomingMeetup && goal.current === 'firstHome' && !housing.homes.some(home => home.owned)) {
    const purchase = housing.options.find(({ command }) => command.action === 'buyHome' && command.homeId === 'garden');
    if (purchase && wallet >= HOMES.garden.price + MEALS.lunch.price * 2) {
      return { ...purchase, reason: '攒够第一套房款，还能留下两份热餐钱' };
    }
  }
  let homeRest: NextActivity | undefined;
  if (!upcomingMeetup) {
    if (pursuingRent && goal.rent.reserved >= goal.requiredRent) {
      const payment = housing.options.find(option => option.command.action === 'rentHome' && option.command.homeId === targetHome);
      if (payment) return { ...payment, reason: '已攒够经营盈利，可以支付租金' };
    }
    const rent = chooseLeaseRenewal(housing, balanceOf(life, actor), at);
    if (rent) return rent;
    const restAtHome = housing.options.find(option => option.command.action === 'restAtHome');
    const atHomeTime = Math.ceil(homeDistance / 4) * 1000 + HOME_REST_MS;
    if (tired && homeDistance <= 50 && restAtHome && (!housing.lease || housing.lease.paidThrough - at >= atHomeTime + 10_000)) {
      homeRest = { ...restAtHome, reason: '精力偏低，住处就在附近' };
    }
  }
  if (homeRest && !hungry) return homeRest;
  if ((hungry || tired) && !upcomingMeetup) {
    const reason = hungry ? '肚子饿了' : '精力偏低';
    if (shopChoice?.order && shopChoice.active) {
      const shop = shopChoice.active;
      const item = MARKET_ITEMS[shop.item].label;
      const buying = shopChoice.order.action === 'buyStall';
      const travel = shopChoice.walkSeconds ? '，预计步行 ' + shopChoice.walkSeconds + ' 秒' : '，就在柜台旁';
      return { label: buying ? '买一份' + item : '去' + STALL_LABELS[shop.site] + '买' + item,
        reason: reason + '，' + item + '有货，售价 ' + shop.price + ' 张生活券' + travel, command: shopChoice.order };
    }
    if (market.canVisit && market.tripFoods.length && (hungry || marketDistance <= 80)) {
      const available = market.tripFoods.filter(item => foodStock(life.workplaces, item) > 0);
      const items = available.length ? available : market.tripFoods;
      const item = items.includes('fruit') && (!items.includes('bread') || (!hungry && routine.energy <= 20)) ? 'fruit' : 'bread';
      const why = available.includes(item) ? (market.visit?.unfilled && market.visit.item === item ? '上次缺货的' + MARKET_ITEMS[item].label + '已上架' : MARKET_ITEMS[item].label + '有货且在预算内')
        : '市集已有当班店员，后仓有货';
      return { label: '去市集买' + MARKET_ITEMS[item].label, reason: reason + '，' + why,
        command: { action: 'goToMarket', item } };
    }
  }
  const awaitingStock = market.visit?.unfilled && at < (market.visit.endedAt ?? 0) + MARKET_RETRY_WINDOW_MS;
  if (!upcomingMeetup && !awaitingStock && hungerAt(routine.hungerClock, at) >= 80 && wallet >= MEALS.snack.price) {
    const meal = wallet >= MEALS.lunch.price + (housing.lease ? dailyRent(housing.lease.homeId) : 0) ? 'lunch' : 'snack';
    return { label: '去咖啡街吃' + MEALS[meal].label, reason: '现在很饿，选一份付得起的餐食', command: { action: 'orderMeal', meal } };
  }
  if (homeRest) return homeRest;
  if (tired) {
    const reason = market.affordableFoods.length ? '精力偏低，休息后再出发' : '生活券不足，先休息恢复精力';
    return { label: '休息一会儿', reason, command: { action: 'restHere' } };
  }
  if (meetup && meetup.command.action !== 'inviteHobby') return meetup;
  if (meetups.pending) return { label: '等待约定时间或对方回应' };
  if (!hungry && goal.current === 'runningBuddy' && !goal.running.buddy && hobby.preference === 'run' && hobby.auto) {
    const invitations = meetups.options.flatMap(option => option.command.action === 'inviteHobby'
      && OUTINGS[option.command.outing].hobby === 'run' ? [{ ...option, command: option.command }] : []);
    const familiar = invitations.find(option => (goal.running.runs[option.command.target] ?? 0) > 0);
    const choice = familiar ?? invitations[0];
    if (choice) return { ...choice, reason: (familiar ? '再约上次一起跑步的居民' : '找见过的同好一起跑步') + ' · ' + choice.reason };
  }
  if (!hungry && pursuingRent && goal.rent.reserved < goal.requiredRent && opening) {
    return { label: '进货并开' + STALL_LABELS[opening.site ?? 'market'], reason: '给房租攒经营盈利', command: opening };
  }
  if (meetup?.command.action === 'inviteHobby' && hobby.socialStyle === 'flexible') return meetup;
  if (stall.coverage.accept && stall.coverage.recommended) {
    return { label: '接下' + siteLabel + '代班', reason: '有空到场，工钱与路程和时长相称', command: stall.coverage.accept };
  }
  if (stall.coverage.decline && !stall.coverage.accept) {
    return { label: '婉拒代班邀请', reason: '剩余时间不足以赶到并完成代班', command: stall.coverage.decline };
  }
  if (!hungry && routineView(routine, at).mood?.kind === 'disappointed') {
    const solo = chooseAutonomousHobby(hobby, at, false);
    const option = hobby.options.find(choice => choice.command === solo);
    if (option) return { ...option, reason: '上次等的人没来，想先独自做件喜欢的事' };
  }
  if (opening) {
    const { quantity, site = 'market' } = opening;
    const last = stall.report;
    const reason = last
      ? last.sold === 0 && (last.site ?? 'market') !== site ? '上场没卖出，少进货并换个地点试试'
        : '上场卖了 ' + last.sold + ' 份，这场准备 ' + quantity + ' 份'
      : '精力和生活券足够，先少量进货看需求';
    return { label: '进货并开' + STALL_LABELS[site], reason: marketWindow
      ? '这里最近两场活动共有 ' + marketWindow.arrivals + ' 人次实际到场，想在下一场附近营业' : reason, command: opening };
  }
  const errand = delivery.options.find(option => option.command.action === 'acceptSupplyDelivery');
  if (errand?.command.action === 'acceptSupplyDelivery') {
    const requested = delivery.requests[errand.command.item] || delivery.waiting[errand.command.item];
    if ((requested && !hungry && at < Math.max(routine.nextWorkAt, career.readyAt)) || market.affordableFoods.length === 0 || !career.jobId) {
      return { ...errand, reason: requested ? '居民需要' + MARKET_ITEMS[errand.command.item].label + '，市集后仓缺货' : '市集后仓缺货，送货可以赚生活券' };
    }
  }
  if (at >= routine.nextWorkAt && (!career.jobId || workStart(at, career.readyAt) <= at)) {
    const jobId = hobby.preference === 'photo' ? 'pier' : hobby.preference === 'run' ? 'market' : 'cafe';
    if (career.jobId) {
      const transfer = !hungry && considerJobChange(career, at, options, jobId);
      if (transfer) return transfer;
      const commute = options.careerDevelopment.commute[career.jobId];
      return { label: '去' + CITY_JOBS[career.jobId].workplace + '上班',
        reason: commute === undefined ? '到了可出勤时间，精力够用' : '目前岗位单程通勤约 ' + commute + ' 秒，继续积累经验',
        command: { action: 'startShift' } };
    }
    return { label: '应聘' + CITY_JOBS[jobId].title, reason: hobby.preference === 'photo' ? '巡护时可以熟悉北岸的取景点'
      : hobby.preference === 'run' ? '市集离广场跑线近' : '附近咖啡摊有空缺', command: { action: 'applyJob', jobId } };
  }
  const leisure = autonomousInterest(hobby, meetups, at, false);
  if (leisure) return leisure;
  if (!hungry && hobby.socialStyle !== 'solo') {
    if (hobby.socialStyle === 'social' && wallet >= mealPrice('supper') * 2 + dailyRent(targetHome) + MEALS.lunch.price
      && !life.offers.some(offer => offer.from === actor && socialMeal(offer.verb) && at - offer.createdAt < DINNER_INVITE_COOLDOWN_MS)) {
      const invite = options.socialActions.find(({ command, reason }) => {
        if (reason || !nearbyResidents.includes(command.target)) return false;
        const relation = bond(life, actor, command.target);
        return relation.familiarity >= 3 && relation.tension < 16 && command.verb === (relation.trust >= 12 ? 'date' : 'treat');
      });
      if (invite) return { ...invite, reason: '碰到熟人，付完双人餐还有下期租金和饭钱' };
    }
    for (const option of options.socialActions) {
      const { target, verb } = option.command;
      if (verb !== 'greet' || option.reason || !nearbyResidents.includes(target)) continue;
      const memory = neighborView(life.neighborhood, actor, target);
      if (memory?.first && !memory.greeted && memory.talkedAt === undefined) {
        return { ...option, label: '和附近的居民打招呼', reason: '在' + encounterLabel(memory.first.place) + '遇见过这位居民' };
      }
    }
  }

}

export function ownLife(life: LifeState, actor: Resident, at: number, context: LifeContext, input?: WorkplaceInput) {
  const nearbyResidents = context.peers.filter(peer => peer !== actor && context.pair(actor, peer).canTalk);
  const options = lifeOptions(life, actor, at, context, input);
  const free = Boolean(context.free[actor]);
  const hobby = ownHobby(life.hobbies, actor, at, free);
  const hobbyMeetups = ownMeetups(life, actor, at, context);
  const gatherings = gatheringOptions(life.gatherings, actor, at, gatheringContext(life, actor, context));
  const photoAlbum = photoAlbumView(life.hobbies?.photos, actor, hobby.preference === 'photo');
  const welcome = life.welcomes?.[actor];
  const shiftEnd = life.careers[actor]?.shift?.endsAt;
  const incoming = hobbyMeetups.plans.find(plan => plan.status === 'invited' && plan.replyFrom === actor);
  const delay = hobbyMeetups.options.find(option => option.command.action === 'replyHobby'
    && option.command.decision === 'later' && option.reason === '当前安排与活动时间冲突');
  const tradeoff = incoming && delay && shiftEnd !== undefined && shiftEnd > at
    ? { peer: incoming.from === actor ? incoming.to : incoming.from, outing: incoming.outing, shiftEnd }
    : undefined;
  const market = ownMarket(life, actor, at, context);
  const delivery = ownDelivery(life, actor, at, context);
  const housing = ownHousing(life, actor, at, context);
  const homePhoto = housing.residence ? accessiblePhoto(life.hobbies?.photos, actor, life.hobbies?.homePhotos?.[actor]) : undefined;
  const storefronts = { market: ownStall(life, actor, at, context, 'market'), plaza: ownStall(life, actor, at, context, 'plaza') };
  const stores = Object.values(storefronts);
  const routine = routineOf(life.routines, actor);
  const shopping = chooseStall(stores, life.workplaces, at, routine.energy, hungerAt(routine.hungerClock, at), market.tripFoods.length === 0);
  const stall = stores.find(store => store.isSeller || store.active?.cover?.helper === actor)
    ?? stores.find(store => store.coverage.decline || store.coverage.recommended)
    ?? stores.find(store => store.visitArrival) ?? shopping ?? storefronts.market;
  const previous = stall.report?.site ?? 'market';
  const otherSite = previous === 'market' ? 'plaza' : 'market';
  const openingOrder = stall.report?.sold === 0 ? [otherSite, previous] as const : [previous, otherSite] as const;
  const marketWindow = gatheringDemand(life.gatherings, at).find(window => {
    if (!storefronts[window.site].autonomousOpening || window.startsAt - at > 110_000) return false;
    const seconds = context.stallWalkSeconds?.(actor, window.site);
    return seconds !== undefined && at + seconds * 1000 <= window.startsAt + 20_000;
  });
  const eventOpening = marketWindow && storefronts[marketWindow.site].autonomousOpening;
  const storeOpening = eventOpening ? { ...eventOpening, minutes: 2 as const }
    : storefronts[openingOrder[0]].autonomousOpening ?? storefronts[openingOrder[1]].autonomousOpening;
  const homeDistance = housing.residence ? context.homeDistance?.(actor, housing.residence) ?? Infinity : Infinity;
  const dialogue = dialogueView(life.dialogues, actor, nearbyResidents, at);
  const leisureSpot = context.leisurePosition?.(actor);
  const career = life.careers[actor]!;
  const workDue = Math.max(routine.nextWorkAt, career.jobId ? workStart(at, career.readyAt) : career.readyAt);
  const ordinary = nextRoutineActivity(life, actor, at, free, options, hobby, hobbyMeetups, market, context.marketDistance?.(actor) ?? Infinity,
    delivery, housing, homeDistance, stall, shopping, storeOpening, nearbyResidents, marketWindow);
  const mealInvite = routine.enabled && life.offers.find(offer => offer.to === actor && offer.status === 'pending'
    && socialMeal(offer.verb) && at >= offer.createdAt + 1400 && canAccept(offer, context, life));
  let dinnerReply: NextActivity | undefined;
  if (mealInvite) {
    const relation = bond(life, actor, mealInvite.from);
    const tired = routine.energy <= REST_THRESHOLD;
    const unavailable = tired || relation.tension >= 16 || hobbyMeetups.pending || hobby.socialStyle === 'solo';
    dinnerReply = { label: unavailable ? '婉拒这次邀约' : '接受聚餐邀请',
      reason: unavailable ? tired ? '需要休息' : '今天想留出自己的时间' : '手头有空，愿意一起吃饭',
      command: { action: 'socialReply', offerId: mealInvite.id, decision: unavailable ? 'decline' : 'accept' } };
  }
  const photoChoice = free && !hobby.busy && !hobbyMeetups.pending
    ? photoAlbum.reply ?? (hobby.auto && hobby.socialStyle !== 'solo' ? photoAlbum.offer : undefined)
    : undefined;
  const leisure = autonomousInterest(hobby, hobbyMeetups, at, true);
  const leisureWithPhoto = photoChoice && (!leisure || leisure.command?.action === 'inviteHobby' || leisure.command?.action === 'startHobby') ? photoChoice : leisure;
  const wishOuting = free && !hobbyMeetups.pending && !dialogue.plans.some(plan => plan.status === 'agreed')
    && routine.energy >= (hobby.preference === 'run' ? 70 : REST_THRESHOLD + 1) && hungerAt(routine.hungerClock, at) < HUNGER_THRESHOLD
    ? welcomeOuting(welcome, hobby) : undefined;
  const knownPeer = wishOuting?.command.withNpc && welcome && wantsCompany(welcome.wish)
    ? hobbyMeetups.options.find(option => option.command.action === 'inviteHobby') : undefined;
  const nextWelcome = knownPeer ? { ...knownPeer, reason: '想结识同伴 · ' + knownPeer.reason } : wishOuting;
  const groupPlan: NextActivity | undefined = gatherings.suggested
    ?? (gatherings.waiting ? { label: '准备参加 · ' + gatherings.waiting.label } : undefined);
  let groupInterest: NextActivity | undefined;
  if (!groupPlan && free && hobby.auto && hobby.socialStyle === 'social' && hobby.preference
    && !hobbyMeetups.pending && routine.energy > REST_THRESHOLD && hungerAt(routine.hungerClock, at) < HUNGER_THRESHOLD) {
    const publicGroups = publicGatherings(life.gatherings).filter(group => group.status !== 'ended');
    const match = gatherings.options.find(({ command }) => command.action === 'joinGathering' && publicGroups.some(group =>
      group.id === command.gatheringId && group.place === leisureSpot?.place && OUTINGS[group.outing].hobby === hobby.preference));
    if (match) groupInterest = { ...match, reason: '这里有人定期做我喜欢的活动，想加入他们' };
    else if (gatherings.canHost) {
      const shared = hobbyMeetups.plans.filter(plan => plan.status === 'completed' && OUTINGS[plan.outing].hobby === hobby.preference);
      const latest = shared.at(-1);
      if (latest && shared.filter(plan => plan.outing === latest.outing).length >= 2
        && !publicGroups.some(group => group.outing === latest.outing)) {
        groupInterest = { label: '发起定期活动 · ' + OUTINGS[latest.outing].label, reason: '已经和同伴多次来这里活动，想让其他居民也能参加',
          command: { action: 'createGathering', outing: latest.outing, firstIn: 3, every: 5 } };
      }
    }
  }
  const scheduled = routine.enabled && groupPlan && (free || gatherings.suggested?.command.action === 'postponeGathering') ? groupPlan
    : routine.enabled && (!ordinary || ordinary.command?.action === 'inviteHobby' || ordinary.command?.action === 'startHobby')
      ? photoChoice ?? nextWelcome ?? groupInterest ?? ordinary : ordinary;
  const openLeisure = groupPlan ?? (photoChoice ? leisureWithPhoto : nextWelcome ?? groupInterest ?? leisureWithPhoto);
  const wishNext = nextWelcome && (routine.enabled ? scheduled : openLeisure) === nextWelcome ? { label: nextWelcome.label } : undefined;
  const freeTime = routine.enabled && !scheduled && free && leisureSpot && !hobby.busy && at >= hobby.readyAt
    && !hobbyMeetups.pending && !dialogue.plans.some(plan => plan.status === 'agreed') && routine.energy > REST_THRESHOLD
    ? freeTimeChoices(actor, hobby, routine.energy, hungerAt(routine.hungerClock, at) >= HUNGER_THRESHOLD,
      leisureSpot.place, workDue > 0 ? workDue - at : Infinity,
      target => context.leisureTravelMs?.(actor, target)) : [];
  const quietSince = Math.max(routine.enabledAt ?? 0, leisureSpot?.arrivedAt ?? 0, ...routine.entries.map(entry => entry.at));
  const idleActivity = at >= quietSince + IDLE_PAUSE_MS ? freeTime[0] : undefined;
  const workIn = Math.max(0, Math.ceil((workDue - at) / 1000));
  const outOfStock = Boolean(free && market.needsFood && market.affordableFoods.length && !market.tripFoods.length && !shopping);
  const next = dinnerReply ?? scheduled ?? (routine.enabled ? idleActivity ? {
    ...idleActivity, reason: outOfStock ? '市集暂无可以买到的食物，先做别的事' : idleActivity.reason,
  } : {
    label: '歇一会儿', reason: outOfStock ? '市集暂无可以买到的食物，等库存变化再安排' : workIn ? '距下次可出勤约 ' + workIn + ' 秒，稍后再看看附近' : '稍后再看看附近',
  } : undefined);
  return { ...dialogue, ...options, freeTime,
    freeToTravel: free, experience: life.careers[actor]!.experience, relationship: bond(life, actor, otherResident(actor)),
    relationships: Object.fromEntries(context.peers.filter(peer => peer !== actor).map(peer => [peer, bond(life, actor, peer)])),
    neighbors: neighborsOf(life.neighborhood, actor, context.peers),
    dining: { order: life.dining?.[actor], menu: mealId.options.map(id => ({ id, ...MEALS[id], price: mealPrice(id),
      available: free && !life.dining?.[actor] && balanceOf(life, actor) >= mealPrice(id) })) },
    goal: goalView(life.goals, actor, housing.residence), hobby, hobbyMeetups, gatherings, photoAlbum, homePhoto,
    welcome: welcome && { ...welcome, next: wishNext }, tradeoff,
    leisure: openLeisure, market, delivery, housing, stall, storefronts, storeOpening, marketWindow, budget: { balance: balanceOf(life, actor) },
    routine: { ...routineView(routine, at), next },
    socialMemories: life.socialMemories?.[actor] ?? [],
    inbox: life.offers.filter(offer => offer.to === actor && offer.status === 'pending')
      .map(offer => ({ ...offer, bill: quotedSocialBill(offer), canAccept: canAccept(offer, context, life) })),
    outbox: life.offers.filter(offer => offer.from === actor).slice(-4).map(offer => ({ ...offer, bill: quotedSocialBill(offer) })) };
}
