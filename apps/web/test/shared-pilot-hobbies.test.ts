import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET, POST } from '../src/app/api/nexciv-preview/shared/route';
import { SharedPilotRuntime } from '../src/lib/shared-pilot-runtime';

const skipWithoutSqlite = it.skipIf(!process.getBuiltinModule?.('node:sqlite'));
const seats = ['01'] as const;
const profile = { name: '湖畔小岚', avatar: 'citizen' } as const;
const pilotUrl = new URL('http://127.0.0.1:3142/api/nexciv-preview/shared');

function hobbyCity() {
  const folder = mkdtempSync(join(tmpdir(), 'nexciv-hobbies-'));
  const file = join(folder, 'shared.sqlite');
  let at = Date.UTC(2026, 10, 29, 9);
  let runtime = new SharedPilotRuntime(file, () => at);
  return {
    get runtime() { return runtime; },
    get at() { return at; },
    seek(time: number) { at = time; },
    reopen() {
      runtime.close();
      runtime = new SharedPilotRuntime(file, () => at);
    },
    close() {
      runtime.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

skipWithoutSqlite('one resident automatically finishes a solo run and keeps exactly one result after reopening the city', () => {
  const city = hobbyCity();
  try {
    const { session } = city.runtime.claimProfile(profile, seats, '');
    const own = () => city.runtime.profileLife(session, seats).hobby;
    const publicView = () => city.runtime.snapshot().life.hobbies;
    expect(city.runtime.profile(session)).toMatchObject({ hasKey: false });
    expect(city.runtime.snapshot().profiles).toEqual([{ residentId: '01', ...profile }]);
    city.runtime.lifeAction(session, seats, { action: 'setHobby', hobby: 'run', auto: true, requestId: randomUUID() });
    expect(own()).toMatchObject({ preference: 'run', auto: true, records: [] });

    for (let second = 0; second < 30 && !own().activity; second++) {
      city.seek(city.at + 1_000);
      city.runtime.tick();
    }
    const trip = own().activity;
    assert.ok(trip && trip.arrivesAt !== undefined);
    expect(trip).toMatchObject({ residentId: '01', hobby: 'run', stage: 'active' });
    expect(trip.npc).toBeUndefined();
    expect(publicView().activities).toContainEqual(expect.objectContaining({ id: trip.id, stage: 'active' }));
    expect(own().records).toEqual([]);

    city.reopen();
    expect(own().activity).toMatchObject({ id: trip.id, stage: 'active' });
    expect(own().records).toEqual([]);
    city.seek(trip.arrivesAt);
    const active = own().activity;
    assert.ok(active && active.endsAt !== undefined);
    expect(active).toMatchObject({ id: trip.id, stage: 'active' });
    const startingPosition = city.runtime.snapshot().residents[0]!.position;
    city.seek(trip.arrivesAt + 3000);
    expect(city.runtime.snapshot().residents[0]!.position).not.toEqual(startingPosition);
    city.seek(active.endsAt - 1);
    expect(own().records).toEqual([]);
    city.seek(active.endsAt);
    const results = own().records;
    expect(results).toEqual([expect.objectContaining({ id: trip.id, hobby: 'run', completedAt: active.endsAt })]);
    expect(results[0]!.metres).toBeGreaterThan(0);
    expect(results[0]!.durationMs).toBeGreaterThan(0);
    expect(publicView().activities).toEqual([]);
    expect(own().bond.meetings).toBe(0);

    city.reopen();
    city.runtime.tick();
    expect(own()).toMatchObject({ preference: 'run', auto: true, records: results });
    city.seek(own().readyAt);
    city.runtime.tick();
    expect(own().activity).toMatchObject({ hobby: 'run', stage: 'inviting', npc: 'guide' });
    expect(city.runtime.snapshot().profiles).toHaveLength(1);
  } finally {
    city.close();
  }
});

skipWithoutSqlite('the city handles a guide invitation independently and records a bond only after the shared outing', () => {
  const city = hobbyCity();
  try {
    const { session } = city.runtime.claimProfile(profile, seats, '');
    const own = () => city.runtime.profileLife(session, seats).hobby;
    const command = { action: 'startHobby', hobby: 'photo', withNpc: true, requestId: randomUUID() } as const;
    const initialBond = own().bond;
    const receipt = city.runtime.lifeAction(session, seats, command);
    expect(city.runtime.lifeAction(session, seats, command)).toEqual(receipt);
    const invitation = own().activity;
    assert.ok(invitation);
    expect(invitation).toMatchObject({ residentId: '01', hobby: 'photo', stage: 'inviting', npc: 'guide' });
    expect(own().lastReply).toBeUndefined();
    expect(own().bond).toEqual(initialBond);
    expect(() => city.runtime.lifeAction(session, seats, { ...command, requestId: randomUUID() }))
      .toThrow(expect.objectContaining({ code: 'BUSY' }));

    city.reopen();
    city.seek(city.at + 1_200);
    city.runtime.tick();
    const trip = own().activity;
    assert.ok(trip && trip.arrivesAt !== undefined);
    expect(trip).toMatchObject({ id: invitation.id, stage: 'travelling', npc: 'guide' });
    expect(own().lastReply).toMatchObject({ decision: 'accepted' });
    expect(own().bond).toEqual(initialBond);
    city.seek(trip.arrivesAt);
    const active = own().activity;
    assert.ok(active && active.endsAt !== undefined);
    expect(active).toMatchObject({ id: invitation.id, stage: 'active' });
    expect(own()).toMatchObject({ records: [], bond: initialBond });

    city.seek(active.endsAt);
    const finished = own();
    expect(finished.records).toEqual([expect.objectContaining({ id: trip.id, hobby: 'photo', npc: 'guide' })]);
    expect(finished.bond.meetings).toBe(initialBond.meetings + 1);
    expect(finished.bond.familiarity).toBeGreaterThan(initialBond.familiarity);
    expect(finished.bond.lastSharedAt).toBe(active.endsAt);
    expect(() => city.runtime.lifeAction(session, seats, { ...command, requestId: randomUUID() }))
      .toThrow(expect.objectContaining({ code: 'BUSY' }));
    city.reopen();
    city.runtime.tick();
    expect(own()).toMatchObject({ records: finished.records, lastReply: finished.lastReply, bond: finished.bond });
    expect(city.runtime.snapshot().profiles).toEqual([{ residentId: '01', ...profile }]);
  } finally {
    city.close();
  }
});

skipWithoutSqlite('hobby commands require a browser session and visitors only receive public activity', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nexciv-hobbies-profile-'));
  const state = globalThis as typeof globalThis & { nexcivSharedPilot?: { runtime: SharedPilotRuntime } };
  const change = (body: unknown, cookie = '') => POST(new NextRequest(`${pilotUrl}?profile=1`, {
    method: 'POST', headers: { host: pilotUrl.host, origin: pilotUrl.origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const viewCity = (cookie = '') => GET(new NextRequest(pilotUrl, { headers: { host: pilotUrl.host, cookie } })).json();
  const preference = { action: 'setHobby', hobby: 'photo', auto: false, requestId: randomUUID() };
  const outing = { action: 'startHobby', hobby: 'photo', withNpc: false, requestId: randomUUID() };
  try {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('NEXCIV_SHARED_PILOT_DB', join(folder, 'shared.sqlite'));
    vi.stubEnv('NEXCIV_SHARED_AGENT_01_KEY', '');
    vi.stubEnv('NEXCIV_SHARED_AGENT_02_KEY', '');
    vi.stubEnv('NEXCIV_SHARED_AGENT_KEY', '');

    expect((await change(preference)).status).toBe(401);
    const claimed = await change({ action: 'claim', ...profile });
    expect(claimed.status).toBe(201);
    const cookie = claimed.headers.get('set-cookie')!.split(';')[0]!;
    expect((await change({ action: 'claim', ...profile }, cookie)).status).toBe(409);
    expect((await change({ ...preference, residentId: '02' }, cookie)).status).toBe(400);
    expect((await change({ ...outing, completedAt: Date.now() }, cookie)).status).toBe(400);
    expect((await change({ ...outing, site: 'off-map' }, cookie)).status).toBe(400);
    expect((await change(preference, cookie)).status).toBe(200);
    expect((await change(outing, cookie)).status).toBe(200);
    const owner = await viewCity(cookie);
    const visitor = await viewCity();
    expect(owner).toMatchObject({ ownResidentId: '01', ownLife: { hobby: { preference: 'photo', auto: false, records: [] } } });
    expect(visitor).toMatchObject({ ownLife: null, ownResidentId: null, profiles: [{ residentId: '01', ...profile }] });
    expect(visitor.life.hobbies.activities).toEqual([expect.objectContaining({ residentId: '01', hobby: 'photo', stage: 'travelling' })]);
    expect(visitor.life.hobbies.activities).toEqual(owner.life.hobbies.activities);
    expect(visitor.life.hobbies).not.toHaveProperty('preference');
    expect(visitor.life.hobbies).not.toHaveProperty('bond');
    expect(visitor.life.hobbies).not.toHaveProperty('lastReply');
  } finally {
    state.nexcivSharedPilot?.runtime.close();
    state.nexcivSharedPilot = undefined;
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  }
});
