import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { CITY_DAY_MS, CITY_HOUR_MS, shortLifeFixture } from './shared-pilot-clock';

export const HOMES = {
  garden: { label: '东区花园住宅', tier: '花园单间', rent: 5, price: 6_000, recovery: 65 },
  north: { label: '北岸公寓', tier: '舒适一居', rent: 15, price: 18_000, recovery: 78 },
  skyline: { label: '东区景观公馆', tier: '景观套房', rent: 60, price: 60_000, recovery: 90 },
} as const;
const homeId = z.enum(['garden', 'north', 'skyline']);
export type HomeId = z.infer<typeof homeId>;
const requestId = sharedPilotMoveRequestSchema.shape.requestId;
export const housingActions = [
  z.object({ action: z.literal('rentHome'), homeId, requestId }).strict(),
  z.object({ action: z.literal('buyHome'), homeId, requestId }).strict(),
  z.object({ action: z.literal('moveHome'), homeId, requestId }).strict(),
  z.object({ action: z.literal('restAtHome'), requestId }).strict(),
] as const;
type HousingCommand = { action: 'rentHome' | 'buyHome' | 'moveHome'; homeId: HomeId } | { action: 'restAtHome' };
export const rentPeriodMs = () => shortLifeFixture() ? 360_000 : CITY_DAY_MS;
export const rentRenewWindowMs = () => shortLifeFixture() ? 60_000 : CITY_HOUR_MS;
const shortRents = { garden: 3, north: 5, skyline: 9 };
export const dailyRent = (id: HomeId) => shortLifeFixture() ? shortRents[id] : HOMES[id].rent;
export const HOME_REST_MS = 12_000;
export type Lease = { homeId: HomeId; rentedAt: number; paidThrough: number };
type HomeRest = { homeId: HomeId; tripId: string; arrivesAt: number; endsAt: number };
export type HousingState = { lease?: Lease; rest?: HomeRest; owned?: HomeId[]; occupiedOwned?: HomeId };
export type HousingLedger = Partial<Record<Resident, HousingState>>;

export function residenceAt(state: HousingState | undefined, at: number) {
  return state?.occupiedOwned ?? (state?.lease && state.lease.paidThrough > at ? state.lease.homeId : undefined);
}

export function housingView(state: HousingState | undefined, at: number, balance: number, energy: number,
  free: boolean, commute: (home: HomeId) => number | undefined, reservedRent = 0) {
  const lease = state?.lease && state.lease.paidThrough > at ? state.lease : undefined;
  const rest = state?.rest && state.rest.endsAt > at ? state.rest : undefined;
  const residence = residenceAt(state, at);
  const options: { label: string; command: HousingCommand }[] = [];
  const homes = homeId.options.map(id => {
    const { label, price } = HOMES[id];
    const rent = dailyRent(id);
    const current = residence === id;
    const owned = state?.owned?.includes(id) ?? false;
    const reason = !free && !(current && lease && !shortLifeFixture()) ? '请先完成当前安排。' : owned ? '已购入'
      : Math.max(balance, reservedRent) < rent ? '生活券不足。'
      : current && lease && lease.paidThrough - at > rentRenewWindowMs() ? '临近到期时可以续租。' : undefined;
    if (!reason) options.push({ label: (current ? '续租' : residence ? '搬到' : '入住') + label, command: { action: 'rentHome', homeId: id } });
    if (free && !owned && balance >= price) options.push({ label: '全款买入' + label + ' · ' + price + ' 券', command: { action: 'buyHome', homeId: id } });
    if (free && owned && !current) options.push({ label: '搬回' + label, command: { action: 'moveHome', homeId: id } });
    return { id, ...HOMES[id], rent, owned, current, commuteSeconds: commute(id), reason };
  });
  if (residence && free && energy < 100 && (!lease || lease.paidThrough - at >= HOME_REST_MS)) {
    options.push({ label: '回家休息', command: { action: 'restAtHome' } });
  }
  return { lease, residence, rest, homes, options };
}

export function chooseLeaseRenewal(view: ReturnType<typeof housingView>, balance: number, at: number) {
  if (!view.lease || view.lease.paidThrough - at > rentRenewWindowMs()) return;
  const current = view.homes.find(home => home.current)!;
  const canPay = (home: typeof current) => !home.reason && balance >= home.rent + 4;
  const commuteAndRent = (home: typeof current) => (home.commuteSeconds ?? 0) + home.rent * 4;
  const other = view.homes.filter(home => !home.current && canPay(home))
    .sort((a, b) => commuteAndRent(a) - commuteAndRent(b))[0];
  if (other && commuteAndRent(current) - commuteAndRent(other) >= 15) {
    const routeSaving = (current.commuteSeconds ?? 0) - (other.commuteSeconds ?? 0);
    return { label: '搬到' + other.label, reason: routeSaving > 0 ? '新住处单程通勤少约 ' + routeSaving + ' 秒' : '新住处租金更低',
      command: { action: 'rentHome' as const, homeId: other.id } };
  }
  if (canPay(current)) return { label: '续租' + current.label, reason: '目前的租金和通勤更合适',
    command: { action: 'rentHome' as const, homeId: current.id } };
  if (other) return { label: '搬到' + other.label, reason: '这一处租金在预算内',
    command: { action: 'rentHome' as const, homeId: other.id } };
}
