import { z } from 'zod';
import { shortLifeFixture } from './shared-pilot-clock';

export const mealId = z.enum(['snack', 'lunch', 'supper']);
export type MealId = z.infer<typeof mealId>;
export const MEALS = {
  snack: { label: '烤饼简餐', price: 2, energy: 10, satiety: 25 },
  lunch: { label: '街坊热餐', price: 5, energy: 24, satiety: 55 },
  supper: { label: '主厨晚餐', price: 12, energy: 32, satiety: 75 },
} as const;
export const mealPrice = (id: MealId) => id === 'supper' && shortLifeFixture() ? 6 : MEALS[id].price;

export function socialMeal(verb: string) {
  if (verb === 'treat') return 'lunch';
  if (verb === 'date') return 'supper';
}

export type DiningTrip = { tripId: string; arrivesAt: number };
export type MealOrder = DiningTrip & { meal: MealId; price?: number };
