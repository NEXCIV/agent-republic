import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';

export const HOMES = {
  garden: { label: '东区花园住宅', rent: 3 },
  north: { label: '北岸公寓', rent: 5 },
} as const;
const homeId = z.enum(['garden', 'north']);
export type HomeId = z.infer<typeof homeId>;
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
export const housingActions = [
  z.object({ action: z.literal('rentHome'), homeId, requestId }).strict(),
  z.object({ action: z.literal('restAtHome'), requestId }).strict(),
] as const;
type RentalCommand = { action: 'rentHome'; homeId: HomeId };
export const RENT_PERIOD_MS = 360_000;
export const RENEW_EARLY_MS = 60_000;
export const HOME_REST_MS = 12_000;
export const HOME_REST_ENERGY = 65;
export type Lease = { homeId: HomeId; rentedAt: number; paidThrough: number };
type HomeRest = { homeId: HomeId; tripId: string; arrivesAt: number; endsAt: number };
export type HousingState = { lease?: Lease; rest?: HomeRest };
export type HousingLedger = Partial<Record<Resident, HousingState>>;

export function housingView(state: HousingState | undefined, at: number, balance: number, energy: number,
  free: boolean, commute: (home: HomeId) => number | undefined, reservedRent = 0) {
  const lease = state?.lease && state.lease.paidThrough > at ? state.lease : undefined;
  const rest = state?.rest && state.rest.endsAt > at ? state.rest : undefined;
  const homes = homeId.options.map(id => {
    const { label, rent } = HOMES[id];
    const current = lease?.homeId === id;
    const reason = !free ? '请先完成当前安排。' : Math.max(balance, reservedRent) < rent ? '生活券不足。'
      : current && lease.paidThrough - at > RENEW_EARLY_MS ? '租期最后一分钟可以续租。' : undefined;
    return { id, label, rent, current, commuteSeconds: commute(id), reason };
  });
  const options: { label: string; command: RentalCommand | { action: 'restAtHome' } }[] = homes.filter(home => !home.reason).map(home => ({
    label: (home.current ? '续租' : lease ? '搬到' : '入住') + home.label, command: { action: 'rentHome', homeId: home.id },
  }));
  if (lease && free && energy < 100 && lease.paidThrough - at >= HOME_REST_MS) {
    options.push({ label: '回家休息', command: { action: 'restAtHome' } });
  }
  return { lease, rest, homes, options };
}

export function chooseLeaseRenewal(view: ReturnType<typeof housingView>, balance: number, at: number) {
  if (!view.lease || view.lease.paidThrough - at > RENEW_EARLY_MS) return;
  const current = view.homes.find(home => home.current)!;
  const other = view.homes.find(home => !home.current)!;
  const canPay = (home: typeof current) => !home.reason && balance >= home.rent + 4;
  const routeSaving = (current.commuteSeconds ?? 0) - (other.commuteSeconds ?? 0);
  const savings = routeSaving - (other.rent - current.rent) * 4;
  if (canPay(other) && savings >= 15) {
    return { label: '搬到' + other.label, reason: routeSaving > 0 ? '新住处单程通勤少约 ' + routeSaving + ' 秒' : '新住处租金更低',
      command: { action: 'rentHome' as const, homeId: other.id } };
  }
  if (canPay(current)) return { label: '续租' + current.label, reason: '目前的租金和通勤更合适',
    command: { action: 'rentHome' as const, homeId: current.id } };
  if (canPay(other)) return { label: '搬到' + other.label, reason: '这一处租金在预算内',
    command: { action: 'rentHome' as const, homeId: other.id } };
}
