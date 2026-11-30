import type { SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { CITY_MINUTE_MS, shortLifeFixture } from './shared-pilot-clock';

export const HUNGER_THRESHOLD = 55;
const HUNGER_START = 15;
const MOOD_DURATION_MS = 150_000;

type HungerClock = { at: number; value: number };
type Mood = { kind: 'pleased' | 'disappointed'; at: number; reason: string };

export const REST_THRESHOLD = 35;
export const REST_MS = 18_000;
export const FIRST_SHIFT_DELAY_MS = 45_000;
export const SHIFT_INTERVAL_MS = 180_000;
export const ENERGY_CHANGE = { shift: -32, run: -22, photo: -6, rest: 48 } as const;

type Entry = { id: number; at: number; text: string; reason?: string; energyChange: number; ticketChange?: number; hungerChange?: number };
type Routine = {
  enabled: boolean;
  enabledAt?: number;
  energy: number;
  nextWorkAt: number;
  hungerClock?: HungerClock;
  mood?: Mood;
  restUntil?: number;
  benchUntil?: number;
  sequence: number;
  entries: Entry[];
};
export type Routines = Partial<Record<Resident, Routine>>;

export function newRoutine(): Routine {
  return { enabled: false, energy: 100, nextWorkAt: 0, sequence: 0, entries: [] };
}

export function routineOf(routines: Routines | undefined, resident: Resident) {
  return routines?.[resident] ?? newRoutine();
}

export function seedHunger(routine: Routine, at: number) {
  if (routine.hungerClock) return false;
  routine.hungerClock = { at, value: HUNGER_START };
  return true;
}

export function hungerAt(clock: HungerClock | undefined, at: number) {
  const step = CITY_MINUTE_MS * (shortLifeFixture() ? 1 : 10);
  return clock ? Math.min(100, clock.value + Math.floor(Math.max(0, at - clock.at) / step)) : HUNGER_START;
}

export function needsMeal(routine: Routine, at: number) {
  return routine.energy < 100 || hungerAt(routine.hungerClock, at) >= HUNGER_THRESHOLD;
}

export function relieveHunger(routine: Routine, at: number, amount: number) {
  const before = hungerAt(routine.hungerClock, at);
  const after = Math.max(0, before - amount);
  routine.hungerClock = { at, value: after };
  return before - after;
}

export function setMood(routine: Routine, at: number, kind: Mood['kind'], reason: string) {
  if (!routine.mood || at >= routine.mood.at) routine.mood = { kind, at, reason };
}

export function routineView(routine: Routine, at: number) {
  const { hungerClock, mood, ...view } = routine;
  return { ...view, hunger: hungerAt(hungerClock, at), mood: mood && at < mood.at + MOOD_DURATION_MS ? mood : undefined };
}

export function recordRoutine(routine: Routine, at: number, text: string, options?: { reason?: string; energyChange?: number; ticketChange?: number; hungerChange?: number }) {
  const previous = routine.energy;
  routine.energy = Math.min(100, Math.max(0, previous + (options?.energyChange ?? 0)));
  routine.entries = [...routine.entries, {
    id: ++routine.sequence, at, text, reason: options?.reason, energyChange: routine.energy - previous, ticketChange: options?.ticketChange, hungerChange: options?.hungerChange,
  }].slice(-48);
}

export function advanceRests(routines: Routines | undefined, at: number) {
  let changed = false;
  for (const routine of Object.values(routines ?? {})) {
    if (!routine) continue;
    for (const key of ['restUntil', 'benchUntil'] as const) {
      const finished = routine[key];
      if (finished === undefined || finished > at) continue;
      delete routine[key];
      recordRoutine(routine, finished, key === 'benchUntil' ? '在咖啡街长椅歇好了' : '休息完毕', {
        energyChange: ENERGY_CHANGE.rest,
      });
      changed = true;
    }
  }
  return changed;
}
