import type { DatabaseSync } from 'node:sqlite';
import { SHARED_PILOT_PROVENANCE, sharedPilotMoveRequestSchema, sharedPilotSpeechSchema, type SharedPilotResidentId } from '@agent-republic/domain';
import { z } from 'zod';
import { FISHING_SPOT, type CityPoint } from './cafe-geometry';
import { LAKE_FISH, LAKE_SPOTS, LAKE_ZONES, lakeWater, lakeZoneSchema, type FishSpecies, type LakeZone } from './north-lake';
import { LAKE_MAX_TRIP_MS, changeLakeTrip, lakeEndsAt, lakeTripView, type LakeDecision, type LakeTrip } from './north-lake-trip';

type Resident = SharedPilotResidentId;
export const PIER_ANGLER = { kind: 'person', id: 'pier.angler' } as const;
export const PIER_ANGLER_NAME = '北岸钓客 · 阿澄';
export const ANGLER_POSITION: CityPoint = [72.45, 0.09, -186.8];
export const FISHING_WAIT: Record<Resident, CityPoint> = { '01': [71, 0.09, -188], '02': [71.85, 0.09, -188] };
export function fishingWaitPoint(id: Resident): CityPoint {
  const fixed = FISHING_WAIT[id];
  if (fixed) return fixed;
  return [71.85, .09, -188 - 2 * Math.min(29, Number(id.slice(1)) - 2) / 29];
}

const approach = 3100;
const cast = 1500;
const wait = 10000;
const reel = 1800;
const leave = 3100;
export const FISHING_LANDING_MS = 1000;
const LANDING_REVEAL_MS = 400;
export const FISHING_TIMING = { approach, cast, wait, reel, leave, total: approach + cast + wait + reel + leave };
const provenance = { mode: 'DEMO', provenance: SHARED_PILOT_PROVENANCE } as const;
const resultText = { released: '钓到一条小鱼，解钩后放回湖里。', noCatch: '这一竿没有钓到鱼，已收竿。' } as const;
type Result = keyof typeof resultText;
export type FishingStage = 'travelling' | 'queued' | 'approaching' | 'selecting' | 'changing' | 'casting' | 'fishing' | 'reeling' | 'landing' | 'leaving' | 'completed';
export const FISHING_STATUS: Record<FishingStage, string> = {
  travelling: '前往北岸码头', queued: '在码头等钓位', approaching: '走向钓位', selecting: '正在看水选点', changing: '正在换落点',
  casting: '抛竿', fishing: '看浮漂等鱼', reeling: '收线', landing: '提鱼出水', leaving: '收好钓具', completed: '钓鱼结束',
};
export const goFishingSchema = z.object({ action: z.literal('goFishing'), requestId: sharedPilotMoveRequestSchema.shape.requestId, zoneId: lakeZoneSchema.optional() }).strict();
export const delegateFishingSchema = goFishingSchema.pick({ requestId: true }).extend({ action: z.literal('delegateFishing') }).strict();
export const fishingTalkSchema = z.object({
  action: z.literal('fishingTalk'), question: sharedPilotSpeechSchema.refine(text => !/[\p{Cc}\p{Cf}]/u.test(text)),
}).strict();
export type GoFishing = z.infer<typeof goFishingSchema>;
export type FishingTalk = z.infer<typeof fishingTalkSchema>;

export function fishingOutcome(at: number, id: Resident): Result {
  const roll = Math.imul(at + (id === '02' ? 1 : 0), 0x9e3779b1) >>> 29;
  return roll < 5 ? 'released' : 'noCatch';
}

function phaseAt(elapsed: number) {
  const startCast = approach;
  const startWaiting = startCast + cast;
  const startReel = startWaiting + wait;
  const startLeaving = startReel + reel;
  if (elapsed < startCast) return { stage: 'approaching' as const, progress: elapsed / approach };
  if (elapsed < startWaiting) return { stage: 'casting' as const, progress: (elapsed - startCast) / cast };
  if (elapsed < startReel) return { stage: 'fishing' as const, progress: (elapsed - startWaiting) / wait };
  if (elapsed < startLeaving) return { stage: 'reeling' as const, progress: (elapsed - startReel) / reel };
  return { stage: 'leaving' as const, progress: (elapsed - startLeaving) / leave };
}

type LakePose = ReturnType<typeof lakeTripView>['pose'];
export function fishingPose(visit: { residentId: Resident; startsAt: number | null; lake?: { pose: LakePose } | null }, at: number) {
  if (visit.startsAt === null) return;
  if (visit.lake) {
    const { stage, fromAt, until, from, to, target } = visit.lake.pose;
    if (stage === 'completed' || at < fromAt) return;
    const progress = Math.max(0, Math.min(1, (at - fromAt) / Math.max(1, until - fromAt)));
    const walking = (stage === 'approaching' || stage === 'changing' || stage === 'leaving')
      && (from[0] !== to[0] || from[2] !== to[2]);
    const sample = (part: number): CityPoint => {
      const mix = Math.min(1, Math.max(0, part));
      if (stage === 'approaching') return mix < 0.45
        ? [from[0], from[1], from[2] + (to[2] - from[2]) * mix / 0.45]
        : [from[0] + (to[0] - from[0]) * (mix - 0.45) / 0.55, from[1], to[2]];
      if (stage === 'leaving') return mix < 0.55
        ? [from[0] + (to[0] - from[0]) * mix / 0.55, from[1], from[2]]
        : [to[0], from[1], from[2] + (to[2] - from[2]) * (mix - 0.55) / 0.45];
      return [from[0] + (to[0] - from[0]) * mix, from[1] + (to[1] - from[1]) * mix, from[2] + (to[2] - from[2]) * mix];
    };
    const point = sample(progress);
    const endFacing = progress < 0.995 ? sample(progress + 0.025) : point.map((value, index) => 2 * value - sample(progress - 0.025)[index]!) as CityPoint;
    const facing = walking ? endFacing : target ?? [point[0] + 2, point[1], point[2]] as CityPoint;
    return { stage, progress, point, facing, walking };
  }
  const elapsed = at - visit.startsAt;
  if (elapsed < 0 || elapsed >= FISHING_TIMING.total) return;
  const phase = phaseAt(elapsed);
  const start = fishingWaitPoint(visit.residentId);
  const [x, y, z] = FISHING_SPOT;
  const facing: CityPoint = [x + 2, y, z];
  const leaveElapsed = elapsed - (FISHING_TIMING.total - leave);
  if (phase.stage === 'leaving' && leaveElapsed < FISHING_LANDING_MS) {
    return { stage: 'landing' as const, progress: leaveElapsed / FISHING_LANDING_MS, point: FISHING_SPOT, facing, walking: false };
  }
  const walking = phase.stage === 'approaching' || phase.stage === 'leaving';
  if (!walking) return { ...phase, point: FISHING_SPOT, facing, walking };
  const first = start[2] - z;
  const second = x - start[0];
  const remaining = phase.stage === 'leaving' ? 1 - (leaveElapsed - FISHING_LANDING_MS) / (leave - FISHING_LANDING_MS) : phase.progress;
  const sample = (distance: number): CityPoint => {
    const metres = Math.max(0, Math.min(first + second, distance));
    return [start[0] + Math.max(0, metres - first), y, start[2] - Math.min(first, metres)];
  };
  const distance = remaining * (first + second);
  return { ...phase, walking, point: sample(distance), facing: sample(distance + (phase.stage === 'leaving' ? -0.25 : 0.25)) };
}

export const FISHING_TABLE = `CREATE TABLE shared_pilot_fishing (
  movement_seq INTEGER PRIMARY KEY REFERENCES shared_pilot_moves(seq),
  starts_at INTEGER, result TEXT NOT NULL CHECK(result IN ('released','noCatch')), lake_json TEXT
);`;
type Row = { movement_seq: number; starts_at: number | null; result: Result; resident_id: Resident;
  request_id: string; started_at: number; arrives_at: number; lake_json: string | null };
const selection = `SELECT f.*, m.resident_id, m.request_id, m.started_at, m.arrives_at
  FROM shared_pilot_fishing f JOIN shared_pilot_moves m ON m.seq=f.movement_seq`;
const lakeOf = (row: Row): LakeTrip | null => row.lake_json ? JSON.parse(row.lake_json) as LakeTrip : null;
function rowEnd(row: Row, lake = lakeOf(row)) {
  if (row.starts_at === null) return null;
  return lake ? lakeEndsAt(lake, row.starts_at) : row.starts_at + FISHING_TIMING.total;
}

export class FishingVisits {
  constructor(private readonly db: DatabaseSync) {}

  find(id: Resident, requestId: string) {
    return this.db.prepare(`${selection} WHERE m.resident_id=? AND m.request_id=?`).get(id, requestId) as Row | undefined;
  }

  active(at: number, id?: Resident) {
    const rows = this.db.prepare(`${selection} WHERE (? IS NULL OR m.resident_id=?) AND (f.starts_at IS NULL OR f.starts_at + ? > ?)`)
      .all(id ?? null, id ?? null, LAKE_MAX_TRIP_MS, at) as Row[];
    return rows.some(row => (rowEnd(row) ?? Infinity) > at);
  }

  insert(movement: number, result: Result, zone?: LakeZone, driver?: LakeTrip['driver']) {
    this.db.prepare('INSERT INTO shared_pilot_fishing (movement_seq,result,lake_json) VALUES (?,?,?)')
      .run(movement, zone ? 'noCatch' : result, zone ? JSON.stringify({ zone, driver, decisions: [] } satisfies LakeTrip) : null);
  }

  receipt(row: Row) {
    const lake = lakeOf(row);
    return { ...provenance, action: 'goFishing' as const, requestId: row.request_id, residentId: row.resident_id,
      acceptedAt: row.started_at, arrivesAt: row.arrives_at, ...(lake && { zoneId: lake.zone, driver: lake.driver }) };
  }

  decide(actor: Resident, input: LakeDecision, at: number) {
    const row = this.db.prepare(`${selection} WHERE m.resident_id=? AND f.movement_seq=?`).get(actor, Number(input.visitId.slice(8))) as Row | undefined;
    const plan = row && lakeOf(row);
    if (!row || !plan) return { state: 'missing' as const };
    const prior = plan.decisions.find(action => action.requestId === input.requestId);
    const spotId = 'spotId' in input ? input.spotId : undefined;
    const receipt = (acceptedAt: number) => ({ state: 'accepted' as const, action: input.action, acceptedAt, visitId: input.visitId, requestId: input.requestId });
    if (prior) return prior.selected === input.action && prior.spotId === spotId ? receipt(prior.acceptedAt) : { state: 'stale' as const };
    if (row.starts_at === null) return { state: 'stale' as const };
    const next = changeLakeTrip(plan, input, row.starts_at, fishingWaitPoint(actor), at, row.movement_seq);
    if (!next) return { state: 'stale' as const };
    this.db.prepare('UPDATE shared_pilot_fishing SET lake_json=? WHERE movement_seq=?').run(JSON.stringify(next), row.movement_seq);
    return receipt(at);
  }

  settle(at: number) {
    const ready = this.db.prepare(`${selection} WHERE f.starts_at IS NULL AND m.completed_at IS NOT NULL
      ORDER BY m.arrives_at, f.movement_seq`).all() as Row[];
    if (!ready.length) return;
    const last = this.db.prepare(`${selection} WHERE f.starts_at IS NOT NULL ORDER BY f.starts_at DESC LIMIT 1`).get() as Row | undefined;
    let freeAt = last ? rowEnd(last)! : 0;
    const schedule = this.db.prepare('UPDATE shared_pilot_fishing SET starts_at=? WHERE movement_seq=?');
    for (const row of ready) {
      const start = Math.max(row.arrives_at, freeAt);
      if (start > at) break;
      schedule.run(start, row.movement_seq);
      freeAt = rowEnd({ ...row, starts_at: start })!;
    }
  }

  view(at: number) {
    const rows = (this.db.prepare(`${selection} ORDER BY f.movement_seq DESC LIMIT 16`).all() as Row[]).reverse();
    const visits = rows.map(row => {
      const startsAt = row.starts_at;
      const lake = lakeOf(row);
      const view = lake && startsAt !== null ? lakeTripView(lake, startsAt, fishingWaitPoint(row.resident_id), at) : null;
      const endsAt = view ? (view.pose.stage === 'completed' ? view.endsAt : null) : rowEnd(row, lake);
      const stageAt = view?.pose.stage;
      const stage: FishingStage = at < row.arrives_at ? 'travelling' : startsAt === null || at < startsAt ? 'queued'
        : stageAt ?? (at >= endsAt! ? 'completed' : phaseAt(at - startsAt).stage);
      const landingAt = startsAt === null ? null : startsAt + approach + cast + wait + reel;
      const caught = view?.visibleFish;
      const result = stage !== 'completed' ? null : view && lake
        ? { outcome: caught ? caught.escaped ? 'escaped' as const : 'released' as const : 'noCatch' as const,
          text: caught ? caught.escaped ? `${LAKE_FISH[caught.species].name}在收线时挣脱了。`
            : `在${LAKE_SPOTS[lake.attempt!.spotId].name}钓到 ${caught.lengthCm} 厘米的${LAKE_FISH[caught.species].name}，已放生。`
            : lake.attempt ? '已收线，这一竿没有钓到鱼。' : '看完水情后离开了钓位。',
          recordedAt: view.endsAt, fish: caught && !caught.escaped ? caught : null, spotId: lake.attempt?.spotId }
        : { outcome: row.result, text: resultText[row.result], recordedAt: endsAt!, fish: null, spotId: undefined };
      return { id: `fishing-${row.movement_seq}`, residentId: row.resident_id, stage, startsAt, endsAt,
        zoneId: lake?.zone, driver: lake?.driver, released: view?.released ?? null,
        lake: view && lake ? { pose: view.pose, bite: view.bite, elapsedMs: view.elapsedMs, canChoose: view.canChoose,
          revision: lake.decisions.length, fish: caught ?? null, spotId: lake.attempt?.spotId,
          fightPull: view.pose.stage === 'reeling' && view.caught ? LAKE_FISH[view.caught.species].pull : undefined } : null,
        landingOutcome: view ? caught && !caught.escaped ? 'released' as const : 'noCatch' as const
          : landingAt !== null && at >= landingAt - LANDING_REVEAL_MS && at < landingAt + FISHING_LANDING_MS ? row.result : null,
        result };
    });
    type Kind = 'FISH_REQUESTED' | 'FISH_QUEUED' | 'FISH_CAST' | 'FISH_FINISHED' | 'FISH_DECISION';
    const events = visits.flatMap((visit, index) => {
      const row = rows[index]!;
      const id = visit.residentId;
      const event = (kind: Kind, happenedAt: number, text: string) => ({ ...provenance, kind,
        id: `${visit.id}-${kind}`, residentId: id, happenedAt, text });
      const log = [event('FISH_REQUESTED', row.started_at, `${id} 号出发去北岸码头钓鱼。`)];
      if (visit.startsAt !== null) {
        if (visit.startsAt > row.arrives_at) log.push(event('FISH_QUEUED', row.arrives_at, `${id} 号已到码头，正在等钓位。`));
        const lake = lakeOf(row);
        if (lake) {
          for (const [number, choice] of lake.decisions.entries()) {
            const message = choice.spotId ? `${choice.selected === 'lakeRecast' ? '换到' : '选择'}${LAKE_SPOTS[choice.spotId].name}`
              : choice.selected === 'lakeWait' ? '继续等鱼' : '决定结束垂钓';
            log.push({ ...event('FISH_DECISION', choice.acceptedAt, `${id} 号${message}。`), id: `${visit.id}-decision-${number}` });
            if (choice.spotId && choice.castAt !== undefined && choice.castAt <= at) {
              log.push({ ...event('FISH_CAST', choice.castAt, `${id} 号在${LAKE_SPOTS[choice.spotId].name}抛竿。`), id: `${visit.id}-cast-${number}` });
            }
          }
        } else if (at >= visit.startsAt + approach) log.push(event('FISH_CAST', visit.startsAt + approach, `${id} 号在北岸码头抛竿。`));
        if (visit.result) log.push(event('FISH_FINISHED', visit.result.recordedAt, `${id} 号${visit.result.text}`));
      }
      return log;
    }).sort((a, b) => a.happenedAt - b.happenedAt);
    const occupied = visits.some(visit => visit.stage !== 'travelling' && visit.stage !== 'queued' && visit.stage !== 'completed');
    const journal = new Map<string, { residentId: Resident; species: FishSpecies; count: number; bestCm: number; firstAt: number }>();
    const lakeRows = this.db.prepare(`${selection} WHERE f.lake_json IS NOT NULL AND f.starts_at IS NOT NULL ORDER BY f.starts_at`).all() as Row[];
    for (const row of lakeRows) {
      const plan = lakeOf(row)!;
      const fish = plan.attempt?.fish;
      const firstAt = rowEnd(row, plan)!;
      if (!fish || fish.escaped || plan.stoppedAt !== undefined || at < firstAt) continue;
      const key = `${row.resident_id}:${fish.species}`;
      const found = journal.get(key);
      if (found) { found.count++; found.bestCm = Math.max(found.bestCm, fish.lengthCm); }
      else journal.set(key, { residentId: row.resident_id, species: fish.species, count: 1, bestCm: fish.lengthCm, firstAt });
    }
    return { visits, events, occupied, water: lakeWater(at), journal: [...journal.values()], queued: visits.filter(visit => visit.stage === 'queued').length };
  }

  talk(question: string, at: number) {
    const { occupied, queued, water } = this.view(at);
    const status = occupied ? `钓位有人，现有 ${queued} 位等候。前一位收竿走开后，按到场顺序轮换。` : '钓位空着，到码头就能开钓。';
    const cue = water.spots.filter(spot => spot.cue !== '水面平静').sort((a, b) => b.observedAt - a.observedAt)[0];
    const text = /在哪|哪里|路线|怎么走|怎么去|where/i.test(question)
      ? `沿北岸步道走上木栈道。可以从${Object.values(LAKE_ZONES).map(zone => zone.name).join('、')}选落点。 ${status}`
      : /鱼种|鱼情|上钩|浮漂|鱼饵|钓到|水纹|fish/i.test(question)
        ? (cue ? `${Math.floor((at - cue.observedAt) / 1000)} 秒前，${cue.name}${cue.cue}。钓到的鱼会放回湖里。` : '这会儿水面平静，可以先在码头看看。')
        : status;
    return { ...provenance, text };
  }
}
