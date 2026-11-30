import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { HOMES, type HomeId } from './shared-pilot-housing';

export const LIFE_GOALS = {
  none: '暂不设目标',
  rent: '靠经营付房租',
  firstHome: '攒钱买第一套房',
  runningBuddy: '找到固定跑友',
} as const;
export const RUNS_WITH_BUDDY = 2;
export const MAX_RENT_RESERVE = Math.max(...Object.values(HOMES).map(home => home.rent));

const goalSchema = z.enum(['none', 'rent', 'runningBuddy', 'firstHome']);
export type LifeGoal = z.infer<typeof goalSchema>;
export const setLifeGoal = z.object({
  action: z.literal('setLifeGoal'), requestId: sharedPilotMoveRequestSchema.shape.requestId, goal: goalSchema,
}).strict();

type GoalRecord = {
  current: LifeGoal;
  rent: { reserved: number; paid?: { homeId: HomeId; amount: number; at: number } };
  running: { runs: Partial<Record<Resident, number>>; buddy?: { peer: Resident; at: number } };
};
export type LifeGoalsLedger = Partial<Record<Resident, GoalRecord>>;

export function newGoalRecord(): GoalRecord {
  return { current: 'none', rent: { reserved: 0 }, running: { runs: {} } };
}

export function goalView(ledger: LifeGoalsLedger | undefined, actor: Resident, homeId: HomeId = 'garden') {
  return { ...(ledger?.[actor] ?? newGoalRecord()), requiredRent: HOMES[homeId].rent };
}

export function recordSharedRun(ledger: LifeGoalsLedger | undefined, actor: Resident, peer: Resident, at: number) {
  const goal = ledger?.[actor];
  if (goal?.current !== 'runningBuddy' || goal.running.buddy) return;
  const count = (goal.running.runs[peer] ?? 0) + 1;
  goal.running.runs[peer] = count;
  if (count >= RUNS_WITH_BUDDY) goal.running.buddy = { peer, at };
}
