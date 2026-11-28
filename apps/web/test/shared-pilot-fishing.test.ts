import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';
import { FISHING_SPOT } from '../src/lib/cafe-geometry';
import { FISHING_LANDING_MS, FISHING_TIMING, fishingOutcome, fishingPose } from '../src/lib/shared-pilot-fishing';
import { LAKE_FISH, LAKE_SPOT_IDS, lakeEncounter } from '../src/lib/north-lake';

it('checks the owning session, rejects claimed outcomes, and resumes a single fishing request', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nexciv-fishing-'));
  const store = new SharedPilotStore(path.join(directory, 'city.sqlite'), () => 100000);
  try {
    const { session } = store.claim({ name: '小满', avatar: 'citizen' }, ['01'], '');
    const { token } = store.issueCredential('01');
    const command = { action: 'goFishing', requestId: randomUUID() };
    expect(() => store.goFishing(session, command, ['02'])).toThrow(expect.objectContaining({ code: 'AUTH_REQUIRED' }));
    expect(() => store.goFishing(token, { ...command, result: 'released' })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(() => store.fishingTalk('有空位吗？', token)).toThrow(expect.objectContaining({ code: 'UNREACHABLE' }));
    const accepted = store.goFishing(session, command, ['01']);
    expect(store.goFishing(token, command)).toEqual(accepted);
    expect(() => store.moveTo(token, { ...command, action: 'moveTo', destination: { place: 'pier' } })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(store.observe(token).fishing.visits).toHaveLength(1);
    expect(JSON.stringify(store.observe(token).fishing)).not.toContain(command.requestId);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('uses current water observations, records one randomized length per catch, and restores the journal across restart', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nexciv-lake-'));
  const file = path.join(directory, 'city.sqlite');
  let now = 100000;
  let store = new SharedPilotStore(file, () => now);
  try {
    const first = store.issueCredential('01').token;
    const second = store.issueCredential('02').token;
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues');
    try {
      for (const sample of [3, 11]) random.mockReturnValueOnce(Uint32Array.of(sample, 99));
      const measured = [];
      let selectedSpecies: keyof typeof LAKE_FISH | undefined;
      for (const sample of [3, 11]) {
        const trip = store.goFishing(first, { action: 'goFishing', requestId: randomUUID(), zoneId: 'dock' });
        const castReady = trip.arrivesAt + 3100;
        now = castReady;
        const { fishing } = store.observe(first);
        expect(fishing.water.spots).toHaveLength(9);
        expect(Object.keys(LAKE_FISH)).toHaveLength(8);
        expect(fishing.water).not.toHaveProperty('schools');
        expect(fishing.water.spots.every(spot => spot.observedAt <= now)).toBe(true);
        const visit = fishing.visits.at(-1)!;
        expect(visit).toMatchObject({ stage: 'selecting', zoneId: 'dock', lake: { canChoose: true, revision: 0 } });
        const seed = Number(visit.id.slice(8));
        const target = Array.from({ length: 81 }, (_, i) => castReady + i * 1000).flatMap(at => ['dock-shade', 'dock-edge', 'dock-mooring'].map(id => {
          const spot = id as 'dock-shade' | 'dock-edge' | 'dock-mooring';
          return { at, spot, hit: lakeEncounter(spot, at + 9500, at + 41500, seed) };
        })).find(({ hit }) => hit && (selectedSpecies === undefined || selectedSpecies === hit.species))!;
        expect(target).toBeDefined();
        selectedSpecies = target.hit!.species;
        now = target.at;
        const cast = { action: 'lakeCast', requestId: randomUUID(), visitId: visit.id, observedAt: now, revision: 0, spotId: target.spot };
        expect(() => store.decideFishing(second, cast)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
        expect(() => store.decideFishing(first, { ...cast, spotId: 'deep-open' })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
        expect(() => store.decideFishing(first, { ...cast, observedAt: now - 45001 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
        const receipt = store.decideFishing(first, cast);
        expect(store.observe(first).fishing.visits.at(-1)).toMatchObject({ stage: 'casting', result: null, lake: { fish: null, canChoose: false } });
        const [min, max] = LAKE_FISH[selectedSpecies].size;
        const lengthCm = min + sample % (max - min + 1);
        const liftAt = target.hit!.at + 4800;
        now = liftAt + 2000;
        expect(store.observe(first).fishing.visits.at(-1)).toMatchObject({ stage: 'landing', landingOutcome: 'released',
          lake: { fish: { species: selectedSpecies, lengthCm } }, released: null, result: null });
        now = liftAt + 3400;
        expect(store.observe(first).fishing.visits.at(-1)).toMatchObject({ stage: 'leaving', released: {
          fish: { species: selectedSpecies, lengthCm }, spotId: target.spot, releasedAt: now,
        }, result: null });
        now += 3600;
        const done = store.observe(first).fishing;
        expect(done.visits.at(-1)?.result).toMatchObject({ outcome: 'released', fish: { species: selectedSpecies, lengthCm }, spotId: target.spot });
        expect(done.events.filter(event => event.kind === 'FISH_CAST' && event.id.startsWith(visit.id + '-'))).toHaveLength(1);
        expect(store.decideFishing(first, cast)).toEqual(receipt);
        measured.push({ lengthCm, firstAt: done.visits.at(-1)!.result!.recordedAt });
      }
      expect(measured[0]!.lengthCm).not.toEqual(measured[1]!.lengthCm);
      expect(random).toHaveBeenCalledTimes(2);
      store.close();
      store = new SharedPilotStore(file, () => now);
      expect(store.observe(first).fishing.journal).toEqual([{
        residentId: '01', species: selectedSpecies, count: 2, firstAt: measured[0]!.firstAt,
        bestCm: Math.max(...measured.map(record => record.lengthCm)),
      }]);
    } finally {
      random.mockRestore();
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('permits one change after waiting and casts at the new landing point', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nexciv-recast-'));
  let now = 100000;
  const store = new SharedPilotStore(path.join(directory, 'city.sqlite'), () => now);
  try {
    const token = store.issueCredential('01').token;
    const trip = store.goFishing(token, { action: 'goFishing', requestId: randomUUID(), zoneId: 'dock' });
    now = trip.arrivesAt + 3100;
    const visit = store.observe(token).fishing.visits.at(-1)!;
    const first = Array.from({ length: 81 }, (_, i) => now + i * 1000).flatMap(at => LAKE_SPOT_IDS.filter(spot =>
      spot.startsWith('dock-') && !lakeEncounter(spot, at + 9500, at + 41500, Number(visit.id.slice(8)))).map(spot => ({ at, spot })))[0]!;
    expect(first).toBeDefined();
    now = first.at;
    const decide = (action: string, revision: number, spotId?: string) => store.decideFishing(token,
      { visitId: visit.id, requestId: randomUUID(), action, revision, observedAt: now, ...(spotId && { spotId }) });
    decide('lakeCast', 0, first.spot);
    expect(() => decide('lakeWait', 1)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    now += 16600;
    expect(store.observe(token).fishing.visits.at(-1)?.lake).toMatchObject({ elapsedMs: 15100, canChoose: true, bite: 'quiet' });
    decide('lakeRecast', 1, 'deep-open');
    expect(store.observe(token).fishing.visits.at(-1)).toMatchObject({ stage: 'changing', lake: { spotId: 'deep-open', revision: 2, canChoose: false } });
    now += 3600;
    const active = store.observe(token).fishing;
    expect(active.visits.at(-1)).toMatchObject({ stage: 'casting', lake: { pose: { target: [82.2, -1.31, -189.3] } } });
    expect(active.events.filter(event => event.kind === 'FISH_CAST')).toHaveLength(2);
    now += 16800;
    expect(() => decide('lakeWait', 2)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('gives the first physical arrival the rod and resumes a queued resident after restart', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nexciv-fishing-'));
  const file = path.join(directory, 'city.sqlite');
  let now = 100000;
  let store = new SharedPilotStore(file, () => now);
  try {
    const a = store.issueCredential('01').token;
    const b = store.issueCredential('02').token;
    const trips = [store.goFishing(a, { action: 'goFishing', requestId: randomUUID() }),
      store.goFishing(b, { action: 'goFishing', requestId: randomUUID() })]
      .sort((left, right) => left.arrivesAt - right.arrivesAt);
    expect(store.observe(a).fishing.visits.every(visit => visit.stage === 'travelling')).toBe(true);
    expect(store.fishingTalk('有空位吗？').text).toContain('钓位空着');
    now = trips[0]!.arrivesAt + FISHING_TIMING.approach;
    const casting = store.observe(a);
    expect(casting.fishing.visits.find(visit => visit.residentId === trips[0]!.residentId)?.stage).toBe('casting');
    expect(casting.residents.find(resident => resident.residentId === trips[0]!.residentId)?.position).toEqual(FISHING_SPOT);
    now = trips[1]!.arrivesAt;
    const queue = store.observe(b).fishing;
    expect(queue.visits.find(visit => visit.residentId === trips[1]!.residentId)?.stage).toBe('queued');
    expect(store.fishingTalk('有空位吗？').text).toContain('1 位等候');
    store.close();
    store = new SharedPilotStore(file, () => now);
    expect(store.observe(a).fishing).toEqual(queue);
    const trip = trips[0]!;
    const landingAt = trip.arrivesAt + FISHING_TIMING.total - FISHING_TIMING.leave;
    now = landingAt - 800;
    expect(store.observe(a).fishing.visits.find(visit => visit.residentId === trip.residentId)?.landingOutcome).toBeNull();
    now = landingAt;
    const landing = store.observe(a).fishing;
    expect(landing.visits.find(visit => visit.residentId === trip.residentId)).toMatchObject({
      stage: 'leaving', landingOutcome: fishingOutcome(trip.acceptedAt, trip.residentId), result: null,
    });
    expect(landing.events.some(event => event.kind === 'FISH_FINISHED')).toBe(false);
    expect(fishingPose({ residentId: trip.residentId, startsAt: trip.arrivesAt }, now)).toMatchObject({
      stage: 'landing', walking: false, point: FISHING_SPOT,
    });
    expect(fishingPose({ residentId: trip.residentId, startsAt: trip.arrivesAt }, now + FISHING_LANDING_MS)).toMatchObject({
      stage: 'leaving', walking: true, point: FISHING_SPOT,
    });
    now = trips[0]!.arrivesAt + FISHING_TIMING.total;
    const handoff = store.observe(a).fishing;
    expect(handoff.visits.find(visit => visit.residentId === trips[0]!.residentId)?.stage).toBe('completed');
    expect(handoff.visits.find(visit => visit.residentId === trips[1]!.residentId)?.stage).toBe('approaching');
    now += FISHING_TIMING.total;
    const done = store.observe(b).fishing;
    expect(done.visits.every(visit => visit.stage === 'completed' && visit.result)).toBe(true);
    expect(done.events.filter(event => event.kind === 'FISH_FINISHED')).toHaveLength(2);
    expect(store.observe(a).fishing).toEqual(done);
    expect(new Set(Array.from({ length: 16 }, (_, index) => fishingOutcome(100000 + index, '01'))))
      .toEqual(new Set(['released', 'noCatch']));
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
