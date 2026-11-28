import { z } from 'zod';
import { LAKE_FISH, LAKE_SPOTS, LAKE_ZONES, lakeEncounter, lakeSpotSchema, type LakeCatch, type LakeSpot, type LakeZone } from './north-lake';
import type { CityPoint } from './cafe-geometry';

const ticket = { requestId: z.string().uuid(), visitId: z.string().regex(/^fishing-[1-9]\d{0,12}$/),
  revision: z.number().int().min(0).max(2), observedAt: z.number().int().nonnegative() };
export const lakeDecisionSchema = z.discriminatedUnion('action', [
  z.object({ ...ticket, action: z.literal('lakeCast'), spotId: lakeSpotSchema }).strict(),
  z.object({ ...ticket, action: z.literal('lakeRecast'), spotId: lakeSpotSchema }).strict(),
  z.object({ ...ticket, action: z.literal('lakeWait') }).strict(),
  z.object({ ...ticket, action: z.literal('lakeStop') }).strict(),
]);
export type LakeDecision = z.infer<typeof lakeDecisionSchema>;

const APPROACH = 3100;
const SELECT_MS = 90000;
const CAST = 1500;
const WAIT = 42000;
const EXTRA_WAIT = 20000;
const MOVE_SPOT = 3300;
const REEL = 2800;
const LAND = 3400;
const LEAVE = 3600;
const BITE_DELAY = 2000;
const DECIDE_AFTER = 15000;
export const LAKE_MAX_TRIP_MS = APPROACH + SELECT_MS + CAST + WAIT + MOVE_SPOT + CAST + WAIT + REEL + LAND + LEAVE;

export type LakeAttempt = {
  spotId: LakeSpot; castAt: number; waitUntil: number; biteAt: number | null; fish: LakeCatch | null; landingMs?: number;
};
export type LakeTrip = {
  zone: LakeZone;
  driver?: 'rules' | 'agent';
  attempt?: LakeAttempt;
  previousSpot?: LakeSpot;
  stoppedAt?: number;
  decisions: { requestId: string; selected: LakeDecision['action']; spotId?: LakeSpot; acceptedAt: number; castAt?: number }[];
};

function findFish(spotId: LakeSpot, from: number, until: number, seed: number) {
  const hit = lakeEncounter(spotId, from, until, seed);
  if (!hit) return { biteAt: null, fish: null };
  const spec = LAKE_FISH[hit.species];
  const sample = globalThis.crypto.getRandomValues(new Uint32Array(2));
  const lengthCm = spec.size[0] + sample[0]! % (spec.size[1] - spec.size[0] + 1);
  const escaped = sample[1]! % 100 < Math.round(spec.pull * 0.4 + (lengthCm / spec.size[1]) * 9);
  return { biteAt: hit.at, fish: { species: hit.species, lengthCm, escaped } };
}

export function lakeAttempt(spotId: LakeSpot, castAt: number, seed: number): LakeAttempt {
  const waitUntil = castAt + CAST + WAIT;
  return { spotId, castAt, waitUntil, landingMs: LAND, ...findFish(spotId, castAt + CAST + 8000, waitUntil - BITE_DELAY, seed) };
}

export function extendLakeWait(attempt: LakeAttempt, seed: number): LakeAttempt {
  const waitUntil = attempt.waitUntil + EXTRA_WAIT;
  return { ...attempt, waitUntil, ...(attempt.biteAt === null
    ? findFish(attempt.spotId, attempt.waitUntil - BITE_DELAY, waitUntil - BITE_DELAY, seed) : {}) };
}

export function lakeReelAt(plan: LakeTrip, startsAt: number) {
  if (plan.stoppedAt !== undefined) return plan.stoppedAt;
  const a = plan.attempt;
  return a ? a.biteAt === null ? a.waitUntil : a.biteAt + BITE_DELAY : startsAt + APPROACH + SELECT_MS;
}

export function lakeEndsAt(plan: LakeTrip, startsAt: number) {
  return lakeReelAt(plan, startsAt) + (plan.attempt ? REEL + landingDuration(plan) : 0) + LEAVE;
}

function landingDuration(plan: LakeTrip) {
  return plan.stoppedAt === undefined && plan.attempt?.fish && !plan.attempt.fish.escaped ? plan.attempt.landingMs ?? 1100 : 1100;
}

type Stage = 'approaching' | 'selecting' | 'changing' | 'casting' | 'fishing' | 'reeling' | 'landing' | 'leaving' | 'completed';
type Frame = { stage: Stage; fromAt: number; until: number; from: CityPoint; to: CityPoint; target?: CityPoint };

export function lakeTripView(plan: LakeTrip, startsAt: number, wait: CityPoint, at: number) {
  const attempt = plan.attempt;
  const stand = LAKE_ZONES[attempt ? LAKE_SPOTS[attempt.spotId].zone : plan.zone].stand;
  const target = attempt && LAKE_SPOTS[attempt.spotId].target;
  const initial = LAKE_ZONES[plan.zone].stand;
  const reelAt = lakeReelAt(plan, startsAt);
  const landAt = reelAt + (attempt ? REEL : 0);
  const leaveAt = landAt + (attempt ? landingDuration(plan) : 0);
  const endsAt = leaveAt + LEAVE;
  const frame = (stage: Stage, fromAt: number, until: number, from = stand, to = stand): Frame =>
    ({ stage, fromAt, until, from, to, target });
  let pose: Frame;
  if (at < startsAt + APPROACH) pose = frame('approaching', startsAt, startsAt + APPROACH, wait, initial);
  else if (at < reelAt && !attempt) pose = frame('selecting', startsAt + APPROACH, reelAt);
  else if (attempt && at < reelAt) {
    const { castAt } = attempt;
    if (at < castAt) pose = frame('changing', castAt - MOVE_SPOT, castAt,
      LAKE_ZONES[plan.previousSpot ? LAKE_SPOTS[plan.previousSpot].zone : plan.zone].stand);
    else if (at < castAt + CAST) pose = frame('casting', castAt, castAt + CAST);
    else pose = frame('fishing', castAt + CAST, attempt.waitUntil);
  } else if (at < landAt) pose = frame('reeling', reelAt, landAt);
  else if (at < leaveAt) pose = frame('landing', landAt, leaveAt);
  else if (at < endsAt) pose = frame('leaving', leaveAt, endsAt, stand, wait);
  else pose = frame('completed', endsAt, endsAt, wait, wait);
  const elapsedMs = pose.stage === 'fishing' ? at - pose.fromAt : 0;
  const bite = pose.stage !== 'fishing' || attempt?.biteAt == null ? 'quiet'
    : at >= attempt.biteAt ? 'bite' : at >= attempt.biteAt - 4500 ? 'nibble' : 'quiet';
  const caught = plan.stoppedAt === undefined ? attempt?.fish ?? null : null;
  const showFish = pose.stage === 'landing' || pose.stage === 'completed' || pose.stage === 'leaving' || (pose.stage === 'reeling' && at >= landAt - 500);
  const canChoose = pose.stage === 'selecting' || (pose.stage === 'fishing' && plan.decisions.length === 1 &&
    elapsedMs >= DECIDE_AFTER && bite !== 'bite');
  const released = at >= leaveAt && caught && !caught.escaped && attempt
    ? { fish: caught, releasedAt: leaveAt, spotId: attempt.spotId } : null;
  return { pose, endsAt, bite, elapsedMs, canChoose, caught, released, visibleFish: showFish ? caught : null };
}

export function changeLakeTrip(plan: LakeTrip, decision: LakeDecision, startsAt: number, waiter: CityPoint, at: number, seed: number): LakeTrip | undefined {
  const current = lakeTripView(plan, startsAt, waiter, at);
  if (decision.revision !== plan.decisions.length || !current.canChoose || decision.observedAt > at || at - decision.observedAt > 45000) return;
  const spotId = 'spotId' in decision ? decision.spotId : undefined;
  const toAnotherZone = spotId && LAKE_SPOTS[spotId].zone !== plan.zone;
  const castAt = spotId ? at + (decision.action === 'lakeRecast' || toAnotherZone ? MOVE_SPOT : 0) : undefined;
  const task = { requestId: decision.requestId, selected: decision.action, spotId, acceptedAt: at, castAt };
  const next = { ...plan, decisions: [...plan.decisions, task] };
  if (current.pose.stage === 'selecting') {
    if (decision.action === 'lakeStop') return { ...next, stoppedAt: at };
    if (decision.action === 'lakeCast' && (plan.driver || !toAnotherZone))
      return { ...next, attempt: lakeAttempt(decision.spotId, castAt!, seed) };
  } else if (plan.attempt) {
    if (decision.action === 'lakeStop') return { ...next, stoppedAt: at };
    if (decision.action === 'lakeWait') return { ...next, attempt: extendLakeWait(plan.attempt, seed) };
    if (decision.action === 'lakeRecast' && decision.spotId !== plan.attempt.spotId)
      return { ...next, previousSpot: plan.attempt.spotId, attempt: lakeAttempt(decision.spotId, castAt!, seed) };
  }
}
