import type { SharedPilotResidentId as Resident } from '@agent-republic/domain';

export const REST_THRESHOLD = 35;
export const REST_MS = 18_000;
export const FIRST_SHIFT_DELAY_MS = 45_000;
export const SHIFT_INTERVAL_MS = 180_000;
export const ENERGY_CHANGE = { shift: -32, run: -22, photo: -6, rest: 48 } as const;

type Entry = { id: number; at: number; text: string; reason?: string; energyChange: number; ticketChange?: number };
type Routine = {
  enabled: boolean;
  energy: number;
  nextWorkAt: number;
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

export function recordRoutine(routine: Routine, at: number, text: string, options?: { reason?: string; energyChange?: number; ticketChange?: number }) {
  const previous = routine.energy;
  routine.energy = Math.min(100, Math.max(0, previous + (options?.energyChange ?? 0)));
  routine.entries = [...routine.entries, {
    id: ++routine.sequence, at, text, reason: options?.reason, energyChange: routine.energy - previous, ticketChange: options?.ticketChange,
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
