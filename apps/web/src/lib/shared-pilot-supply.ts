import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { foodSchema, foodReserve, foodStock, MARKET_ITEMS, type MarketFood, type WorkplaceState } from './shared-pilot-workplaces';

const requestId = sharedPilotMoveRequestSchema.shape.requestId;
const deliveryId = z.string().uuid();
export const supplyActions = [
  z.object({ action: z.literal('acceptSupplyDelivery'), requestId, item: foodSchema }).strict(),
  z.object({ action: z.literal('loadSupplyDelivery'), requestId, deliveryId }).strict(),
  z.object({ action: z.literal('cancelSupplyDelivery'), requestId, deliveryId }).strict(),
] as const;
type Command = { action: 'acceptSupplyDelivery'; item: MarketFood }
  | { action: 'loadSupplyDelivery' | 'cancelSupplyDelivery'; deliveryId: string };
export const DELIVERY_PAY = 8;
export const PICKUP_WINDOW_MS = 150_000;
export const DELIVERY_ENERGY = 12;
export const REORDER_LEVEL = 2;

export type SupplyDelivery = {
  id: string; item: MarketFood; tripId: string; arrivesAt: number; deadline: number;
  stage: 'toPier' | 'toMarket' | 'delivered' | 'expired' | 'cancelled';
  finishedAt?: number;
};
export type SupplyDeliveries = Partial<Record<Resident, SupplyDelivery>>;

export function deliveryOpen(delivery: SupplyDelivery | undefined, at: number): delivery is SupplyDelivery & { stage: 'toPier' | 'toMarket' } {
  return Boolean(delivery && at < delivery.deadline && (delivery.stage === 'toPier' || delivery.stage === 'toMarket'));
}

export function supplyOrders(deliveries: SupplyDeliveries | undefined, workplace: WorkplaceState | undefined, at: number) {
  return foodSchema.options.flatMap(item => {
    const assigned = (Object.keys(deliveries ?? {}) as Resident[]).find(id => {
      const delivery = deliveries?.[id];
      return deliveryOpen(delivery, at) && delivery.item === item;
    });
    return assigned || (foodReserve(workplace, item) === 0 && foodStock(workplace, item) <= REORDER_LEVEL)
      ? [{ item, assigned, stage: assigned ? deliveries?.[assigned]?.stage : undefined, pay: DELIVERY_PAY }] : [];
  });
}

export function supplyView(deliveries: SupplyDeliveries | undefined, workplace: WorkplaceState | undefined,
  actor: Resident, at: number, free: boolean, tripComplete: (tripId: string) => boolean) {
  const current = deliveries?.[actor];
  const orders = supplyOrders(deliveries, workplace, at);
  const options: { label: string; command: Command }[] = [];
  if (deliveryOpen(current, at)) {
    if (current.stage === 'toPier') {
      if (tripComplete(current.tripId)) options.push({ label: '提货并送往市集', command: { action: 'loadSupplyDelivery', deliveryId: current.id } });
      options.push({ label: '放弃委托', command: { action: 'cancelSupplyDelivery', deliveryId: current.id } });
    }
  } else if (free) {
    for (const order of orders) {
      if (!order.assigned) options.push({ label: '接单 · ' + MARKET_ITEMS[order.item].label,
        command: { action: 'acceptSupplyDelivery', item: order.item } });
    }
  }
  return { current, orders, options };
}
