import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { SHARED_SIMULATION_RESIDENT_IDS } from './shared-pilot-city-npc';
import type { StallSite } from './shared-pilot-breakfast';

export const COVER_SECONDS = [15, 30] as const;
export const COVER_MAX_WAGE = 8;
export const COVER_WAIT_MS = 20_000;
const COVER_MIN_NOTICE_MS = 5_000;

const requestId = sharedPilotMoveRequestSchema.shape.requestId;
const stallId = z.string().uuid();
const offerId = z.string().uuid();
export const stallCoverActions = [
  z.object({ action: z.literal('offerStallCover'), requestId, stallId, previousOfferId: offerId.optional(),
    wage: z.number().int().min(1).max(COVER_MAX_WAGE), seconds: z.union([z.literal(15), z.literal(30)]),
    target: z.custom<Resident>(value => SHARED_SIMULATION_RESIDENT_IDS.some(id => id === value)).optional() }).strict(),
  z.object({ action: z.literal('acceptStallCover'), requestId, stallId, offerId }).strict(),
  z.object({ action: z.literal('cancelStallCover'), requestId, stallId, offerId }).strict(),
  z.object({ action: z.literal('declineStallCover'), requestId, stallId, offerId }).strict(),
] as const;

type Terms = {
  id: string; wage: number; seconds: typeof COVER_SECONDS[number]; expiresAt: number; attempt: number; target?: Resident;
};
type Assignment = { helper: Resident; tripId: string; arrivesAt: number; endsAt: number };
export type StallCover = Terms & ({ stage: 'offered' | 'expired' | 'cancelled' | 'declined' } | (Assignment & { stage: 'travelling' | 'covering' }));
type CoverStall = { id: string; seller: Resident; arrived: boolean; closesAt: number; stock: number; cover?: StallCover };
export type StallCoverReceipt = {
  role: 'owner' | 'helper'; status: 'expired' | 'cancelled' | 'declined' | 'completed'; wage: number; at: number; partner?: Resident; site?: StallSite;
};

export function coverAssigned(cover: StallCover | undefined): cover is StallCover & Assignment {
  return cover?.stage === 'travelling' || cover?.stage === 'covering';
}

export function stallOperator(stall: CoverStall) {
  return stall.cover?.stage === 'covering' ? stall.cover.helper : stall.seller;
}

export function stallBusyUntil(stall: CoverStall | undefined, actor: Resident) {
  if (!stall) return 0;
  return stallOperator(stall) === actor || (coverAssigned(stall.cover) && stall.cover.helper === actor) ? stall.closesAt : 0;
}

export function coverProjection(cover: StallCover | undefined) {
  if (!cover) return undefined;
  const { id, stage, wage, seconds, expiresAt } = cover;
  return { id, stage, wage, seconds, expiresAt,
    helper: coverAssigned(cover) ? cover.helper : undefined,
    arrivesAt: coverAssigned(cover) ? cover.arrivesAt : undefined,
    endsAt: coverAssigned(cover) ? cover.endsAt : undefined };
}

export function stallCoverView(stall: CoverStall | undefined, actor: Resident, at: number, balance: number, free: boolean, distance: number) {
  const cover = stall?.cover;
  const isOwner = stall?.seller === actor;
  const assigned = coverAssigned(cover);
  const pending = cover?.stage === 'offered' && at < cover.expiresAt;
  const maxWage = isOwner ? Math.min(COVER_MAX_WAGE, balance + (pending ? cover.wage : 0)) : 0;
  const durations = stall?.arrived && stall.stock > 0 && isOwner && !assigned && maxWage > 0
    ? COVER_SECONDS.filter(seconds => at + seconds * 1000 + COVER_MIN_NOTICE_MS <= stall.closesAt) : [];
  const walkSeconds = Math.ceil(distance / 4) + 1;
  const recipient = pending && cover.target === actor;
  const accept = stall?.arrived && stall.stock > 0 && pending && (!cover.target || recipient) && !isOwner && free
    && at + (walkSeconds + cover.seconds) * 1000 <= stall.closesAt
    ? { action: 'acceptStallCover' as const, stallId: stall.id, offerId: cover.id } : undefined;
  const decline = stall && recipient ? { action: 'declineStallCover' as const, stallId: stall.id, offerId: cover.id } : undefined;
  const cancel = stall && pending && isOwner
    ? { action: 'cancelStallCover' as const, stallId: stall.id, offerId: cover.id } : undefined;
  const recommended = accept && pending && cover.wage >= Math.max(2, Math.ceil((cover.seconds + walkSeconds) / 12));
  return { durations, maxWage, accept, cancel, decline, target: pending && (isOwner || recipient) ? cover.target : undefined,
    recommended, walkSeconds: Number.isFinite(walkSeconds) ? walkSeconds : undefined };
}
