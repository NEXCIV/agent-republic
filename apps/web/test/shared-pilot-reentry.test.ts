import { randomBytes, randomUUID } from 'node:crypto';
import { dropExchangeTables } from './shared-pilot-schema-fixture';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET, POST } from '../src/app/api/nexciv-preview/shared/route';
import { STALL_LABELS } from '../src/lib/shared-pilot-breakfast';
import { emptyHobbies, selectInterest } from '../src/lib/shared-pilot-hobbies';
import { emptyMeetups, meetupView, rememberEncounter } from '../src/lib/shared-pilot-hobby-meetups';
import * as model from '../src/lib/shared-pilot-model';
import type { SharedPilotRuntime } from '../src/lib/shared-pilot-runtime';

const sqliteTest = it.skipIf(!process.getBuiltinModule?.('node:sqlite'));
const endpoint = new URL('http://127.0.0.1:3142/api/nexciv-preview/shared');
const accountEndpoint = new URL('?profile=1', endpoint);
const returnPattern = /^nxc_return_[A-Za-z0-9_-]{43}$/;
const day = 86_400_000;
const globalPilot = globalThis as typeof globalThis & { nexcivSharedPilot?: { runtime: SharedPilotRuntime } };

function city() {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-reentry-'));
  let now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  for (const name of ['NEXCIV_SHARED_AGENT_KEY', 'NEXCIV_SHARED_AGENT_01_KEY', 'NEXCIV_SHARED_AGENT_02_KEY']) vi.stubEnv(name, '');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('NEXCIV_SHARED_PILOT_DB', join(directory, 'city.sqlite'));

  const change = (body: unknown, cookie = '', origin = endpoint.origin) => POST(new NextRequest(accountEndpoint, {
    method: 'POST',
    headers: { host: endpoint.host, origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const get = (cookie = '', url = endpoint) => GET(new NextRequest(url, { headers: { host: endpoint.host, cookie } })).json();
  const agent = (key: string, body: unknown = { action: 'observe' }) => POST(new NextRequest(endpoint, {
    method: 'POST',
    headers: { host: endpoint.host, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const restart = () => {
    globalPilot.nexcivSharedPilot?.runtime.close();
    globalPilot.nexcivSharedPilot = undefined;
  };
  return {
    change, get, agent, restart, file: join(directory, 'city.sqlite'),
    advanceTo(time: number) { now = time; },
    tick() { globalPilot.nexcivSharedPilot?.runtime.tick(); },
    async claim(name: string, avatar: string, hobby?: 'photo' | 'run') {
      const response = await change({ action: 'claim', name, avatar, ...(hobby && { hobby }) });
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.recoveryCode).toMatch(returnPattern);
      return { cookie: cookieFrom(response), recoveryCode: body.recoveryCode as string, profile: body.profile };
    },
    close() {
      restart();
      clock.mockRestore();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

sqliteTest('lets two separately created players dine together and see their own housing and meal budgets', async () => {
  const t = city();
  try {
    const a = await t.claim('小禾', 'citizen');
    const b = await t.claim('阿舟', 'builder');
    const send = (cookie: string, fields: object) => t.change({ requestId: randomUUID(), ...fields }, cookie);
    const before = await t.get(a.cookie);
    expect(before.ownLife.housing.homes).toHaveLength(3);
    expect(before.ownLife.dining.menu).toHaveLength(3);
    const invite = await send(a.cookie, { action: 'socialOffer', target: b.profile.residentId, verb: 'date' });
    expect(invite.ok).toBe(true);
    const inbox = (await t.get(b.cookie)).ownLife.inbox;
    expect(inbox[0]).toMatchObject({ verb: 'date', from: a.profile.residentId });
    expect((await send(b.cookie, { action: 'socialReply', offerId: inbox[0].id, decision: 'accept' })).ok).toBe(true);
    const meeting = (await t.get(a.cookie)).life.outings[0];
    expect(meeting.label).toBe('晚餐约会');
    t.advanceTo(meeting.endsAt);
    t.restart();
    expect((await t.get(a.cookie)).ownLife.budget.balance).toBe(before.ownLife.budget.balance - 12);
    expect((await t.get(b.cookie)).ownLife.routine.mood.kind).toBe('pleased');
    expect((await t.get(b.cookie)).ownLife.budget.balance).toBe(12);
  } finally { t.close(); }
});

sqliteTest('rechecks the host wallet when dinner finishes and rules respect a guest preferring solitude', async () => {
  const t = city();
  try {
    const a = await t.claim('林帆', 'citizen');
    const b = await t.claim('小雨', 'builder');
    const send = async (cookie: string, fields: object) => {
      const reply = await t.change({ requestId: randomUUID(), ...fields }, cookie);
      expect(reply.ok).toBe(true);
    };
    await send(b.cookie, { action: 'setSocialStyle', socialStyle: 'solo' });
    await send(b.cookie, { action: 'setRoutine', enabled: true });
    await send(a.cookie, { action: 'socialOffer', target: b.profile.residentId, verb: 'treat' });
    const start = (await t.get()).serverTime;
    t.advanceTo(start + 1500);
    const own = (await t.get(b.cookie)).ownLife;
    expect(own.routine.next.command).toMatchObject({ action: 'socialReply', decision: 'decline' });
    await send(b.cookie, own.routine.next.command);
    expect((await t.get(a.cookie)).ownLife.budget.balance).toBe(12);
    await send(b.cookie, { action: 'setSocialStyle', socialStyle: 'social' });
    await send(a.cookie, { action: 'socialOffer', target: b.profile.residentId, verb: 'date' });
    t.advanceTo(start + 3200);
    const accepted = (await t.get(b.cookie)).ownLife.routine.next.command;
    expect(accepted).toMatchObject({ action: 'socialReply', decision: 'accept' });
    await send(b.cookie, accepted);
    const end = (await t.get()).life.outings[0].endsAt;
    await send(a.cookie, { action: 'exchangeTransfer', direction: 'deposit', tickets: 4 });
    t.advanceTo(end);
    const after = (await t.get(a.cookie)).ownLife;
    expect(after.budget.balance).toBe(8);
    expect(after.outbox.at(-1).status).toBe('expired');
    expect(after.socialMemories).toHaveLength(0);
    expect((await t.get(b.cookie)).ownLife.budget.balance).toBe(12);
  } finally { t.close(); }
});

function cookieFrom(response: Response) {
  const header = response.headers.get('set-cookie');
  expect(header).toMatch(/HttpOnly.*SameSite=strict/i);
  return header!.split(';')[0]!;
}

sqliteTest('gives a permanent market NPC an independent life without taking a player slot', async () => {
  const t = city();
  try {
    vi.stubEnv('NODE_ENV', 'development');
    const start = (await t.get()).serverTime;
    const resident = (await t.get()).residents.find(({ residentId }) => residentId === 'P31');
    expect(resident).toMatchObject({ npc: { name: '林遥', avatar: 'creator-female' } });
    const forged = await t.change({ action: 'claim', name: '林遥', avatar: 'citizen', residentId: 'P31' });
    expect(forged.status).toBe(400);
    const player = await t.claim('访客甲', 'citizen');
    expect(player.profile.residentId).toBe('01');
    const other = await t.claim('访客乙', 'builder');
    expect(other.profile.residentId).toBe('02');
    expect((await t.get()).profiles).toHaveLength(2);
    expect((await t.get(player.cookie)).ownResidentId).toBe('01');

    let worked = false;
    let restocked = false;
    let tookPhotos = false;
    for (let step = 1; step <= 100 && !(worked && restocked && tookPhotos); step++) {
      t.advanceTo(start + step * 5000);
      t.tick();
      const view = await t.get();
      worked ||= view.life.events.some(event => event.residentId === 'P31' && event.kind === 'SHIFT_FINISHED');
      restocked ||= view.life.events.some(event => event.residentId === 'P31' && event.kind === 'WORK_CHECKED' && event.text.includes('补满了市集'));
      tookPhotos ||= view.life.hobbies.events.some(event => event.residentId === 'P31' && event.text.includes('留下取景纪念卡'));
    }
    expect(worked).toBe(true);
    expect(restocked).toBe(true);
    expect(tookPhotos).toBe(true);
    const before = await t.get();
    t.restart();
    const after = await t.get();
    expect(after.residents.filter(({ residentId }) => residentId === 'P31')).toHaveLength(1);
    expect(after.life.careers.P31).toEqual(before.life.careers.P31);
    expect(after.life.hobbies.events.filter(({ residentId }) => residentId === 'P31'))
      .toEqual(before.life.hobbies.events.filter(({ residentId }) => residentId === 'P31'));
  } finally { t.close(); }
});

sqliteTest('runs the coffee owner and angler independently of player sessions', async () => {
  const t = city();
  try {
    vi.stubEnv('NODE_ENV', 'development');
    const start = (await t.get()).serverTime;
    const guest = await t.claim('来客', 'citizen');
    expect(guest.profile.residentId).toBe('01');
    const playerKey = (await (await t.change({ action: 'issue' }, guest.cookie)).json()).key;
    const order = await t.agent(playerKey, { action: 'orderCoffee', requestId: randomUUID(), drink: 'americano' });
    expect(order.status).toBe(200);
    const { arrivesAt } = await order.json();
    const early = await t.get();
    expect(early.residents.filter(row => ['P32', 'P33'].includes(row.residentId)).map(row => row.npc?.name))
      .toEqual(['阿棠', '阿澄']);
    expect(early.cafe.business).toBe('self-service');

    let opened = false;
    let served = false;
    let closed = false;
    let cast = false;
    let fished = false;
    for (let at = start + 1000; at <= Math.max(arrivesAt, start) + 180_000; at += 1000) {
      t.advanceTo(at);
      t.tick();
      const view = await t.get();
      opened ||= view.cafe.business === 'staffed';
      closed ||= opened && view.cafe.business === 'self-service';
      served ||= view.cafe.orders.some(row => row.residentId === '01' && row.preparedBy === 'P32');
      cast ||= view.fishing.events.some(event => event.residentId === 'P33' && event.kind === 'FISH_CAST');
      fished ||= view.fishing.visits.some(visit => visit.residentId === 'P33' && visit.result);
      if (opened && served && closed && cast && fished) break;
    }
    expect({ opened, served, closed, cast, fished }).toEqual({ opened: true, served: true, closed: true, cast: true, fished: true });
    const before = await t.get();
    t.restart();
    const reopened = await t.get();
    expect(reopened.profiles).toHaveLength(1);
    expect(reopened.fishing.visits.filter(visit => visit.residentId === 'P33')).toEqual(before.fishing.visits.filter(visit => visit.residentId === 'P33'));
    expect(reopened.life.careers.P32).toEqual(before.life.careers.P32);
  } finally { t.close(); }
});

sqliteTest('lets a waiting player use the dock before the NPC starts another cast', async () => {
  const t = city();
  try {
    const player = await t.claim('来码头散步的人', 'citizen');
    const { key } = await (await t.change({ action: 'issue' }, player.cookie)).json();
    const walk = await t.agent(key, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'pier' } });
    expect(walk.status).toBe(200);
    const { arrivesAt } = await walk.json();
    t.advanceTo(arrivesAt + 1);
    t.restart();
    vi.stubEnv('NODE_ENV', 'development');
    const start = (await t.get()).serverTime;
    t.tick();
    expect((await t.get()).fishing.visits.some(visit => visit.residentId === 'P33')).toBe(true);
    const trip = await t.agent(key, { action: 'goFishing', requestId: randomUUID(), zoneId: 'dock' });
    expect(trip.status).toBe(200);
    let beforeAnotherCast = false;
    for (let at = start + 500; at <= start + 25_000; at += 500) {
      t.advanceTo(at);
      t.tick();
      const view = await t.get();
      const personal = view.fishing.visits.find(visit => visit.residentId === player.profile.residentId);
      if (personal?.startsAt != null && personal.startsAt <= at) {
        expect(view.fishing.visits.filter(visit => visit.residentId === 'P33')).toHaveLength(1);
        expect(view.fishing.visits.find(visit => visit.residentId === 'P33').result).toBeTruthy();
        beforeAnotherCast = true;
        break;
      }
    }
    expect(beforeAnotherCast).toBe(true);
  } finally { t.close(); }
});

sqliteTest('registers optional interests, requires an actual nearby player and rejects self-authored acceptances', async () => {
  const t = city();
  try {
    const a = await t.claim('陶言', 'researcher', 'photo');
    const b = await t.claim('格桑', 'builder', 'run');
    expect((await t.get(a.cookie)).ownLife.hobby.preference).toBe('photo');
    expect((await t.get(b.cookie)).ownLife.hobby.preference).toBe('run');
    const invite = { action: 'inviteHobby', target: '02', outing: 'pier-photo', requestId: randomUUID() };
    expect((await t.change(invite, a.cookie)).ok).toBe(false);
    const c = await t.claim('邻居', 'service', 'photo');
    const sent = await t.change({ ...invite, target: 'P3' }, a.cookie);
    expect(sent.status).toBe(200);
    const { offerId } = await sent.json();
    const reply = { action: 'replyHobby', offerId, revision: 1, decision: 'accept', requestId: randomUUID() };
    expect((await t.change(reply, a.cookie)).ok).toBe(false);
    expect((await t.change(reply, b.cookie)).ok).toBe(false);
    expect((await t.change({ action: 'setHobby', hobby: 'run', auto: true, requestId: randomUUID() }, c.cookie)).ok).toBe(true);
    const changed = (await t.get(c.cookie)).ownLife.hobbyMeetups.options.find((o: { preferred: boolean }) => o.preferred);
    expect(changed.command).toMatchObject({ action: 'replyHobby', decision: 'decline' });
    expect((await t.change({ ...changed.command, requestId: randomUUID() }, c.cookie)).ok).toBe(true);
    t.restart();
    const view = (await t.get(a.cookie)).ownLife;
    expect(view.hobbyMeetups.plans[0].status).toBe('declined');
    expect(view.hobbyMeetups.memories).toEqual({});
    expect(view.hobby.records).toEqual([]);
    expect(JSON.stringify((await t.get(b.cookie)).ownLife)).not.toContain(offerId);
  } finally { t.close(); }
});

sqliteTest('private arrival wishes lead to different feasible first activities and real results', async () => {
  const t = city();
  try {
    const claim = async (name: string, wish: string) => {
      const response = await t.change({ action: 'claim', name, avatar: 'citizen', wish });
      expect(response.status).toBe(201);
      expect(await response.json()).not.toHaveProperty('wish');
      return cookieFrom(response);
    };
    expect((await t.change({ action: 'claim', name: '无效', avatar: 'citizen', wish: '不'.repeat(121) })).status).toBe(400);
    const first = await claim('晓风', '想用相机拍下这座城市');
    const second = await claim('晨光', '希望每天在湖边跑步');
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    expect((await own(first)).welcome.wish).toBe('想用相机拍下这座城市');
    expect((await own(second)).welcome.wish).toBe('希望每天在湖边跑步');
    const key = (await (await t.change({ action: 'issue' }, first)).json()).key;
    const observed = await (await t.agent(key)).json();
    expect(observed.lifeSelf.welcome.wish).toBe('想用相机拍下这座城市');
    expect(JSON.stringify(observed)).not.toContain('希望每天在湖边跑步');
    expect(JSON.stringify(await t.get())).not.toContain('想用相机拍下这座城市');
    await t.change({ action: 'revoke' }, first);
    t.tick();
    const photo = (await own(first)).hobby.activity;
    const run = (await own(second)).hobby.activity;
    expect(photo).toMatchObject({ hobby: 'photo' });
    expect(run).toMatchObject({ hobby: 'run', route: 'shore' });
    expect((await own(first)).welcome.result).toBeUndefined();
    t.advanceTo(Math.max(photo.endsAt, run.endsAt));
    t.restart();
    expect((await own(first)).welcome.result).toMatchObject({ hobby: 'photo' });
    expect((await own(second)).welcome.result).toMatchObject({ hobby: 'run' });
  } finally { t.close(); }
});

sqliteTest('a public recurring gathering survives a change of host and only actual sessions change the stall offer', async () => {
  const t = city();
  try {
    const host = await t.claim('小满', 'citizen');
    const guest = await t.claim('小雨', 'builder');
    const send = async (cookie: string, command: object) => {
      const r = await t.change({ requestId: randomUUID(), ...command }, cookie);
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json();
    };
    const start = (await t.get()).serverTime;
    const create = { action: 'createGathering', outing: 'plaza-photo', firstIn: 1, every: 3, requestId: randomUUID() };
    expect((await t.change(create)).status).toBe(401);
    expect((await t.change({ ...create, organizer: '02' }, host.cookie)).status).toBe(400);
    const created = await send(host.cookie, create);
    expect(await send(host.cookie, create)).toEqual(created);
    const current = async () => (await t.get()).life.gatherings[0];
    const first = await current();
    expect(first).toMatchObject({ organizer: '01', registered: 1, attended: 0, held: 0 });
    expect((await t.get()).life.gatheringDemand).toEqual([]);
    const newcomer = await t.claim('阿晚', 'citizen');
    const a = { gatheringId: first.id, round: first.round, revision: first.revision };
    expect((await t.change({ requestId: randomUUID(), action: 'takeOverGathering', ...a }, newcomer.cookie)).status).toBe(409);
    for (const c of [guest.cookie, newcomer.cookie]) await send(c, { action: 'joinGathering', ...a });
    expect((await current()).attended).toBe(0);
    for (const c of [host.cookie, guest.cookie, newcomer.cookie]) await send(c, { action: 'travelGathering', ...a });
    const arriving = await t.get();
    t.advanceTo(Math.max(start + 60_000, ...arriving.residents.map((r: { movement?: { arrivesAt: number } }) => r.movement?.arrivesAt ?? 0)) + 5_000);
    await t.get();
    t.restart();
    const second = await current();
    expect(second).toMatchObject({ organizer: '01', held: 1, last: { attended: 3, outcome: 'held' } });
    const b = { gatheringId: first.id, round: second.round, revision: second.revision };
    expect((await t.change({ requestId: randomUUID(), action: 'travelGathering', ...a }, guest.cookie)).status).toBe(409);
    const branchAt = (await t.get()).serverTime;
    t.restart();
    const branch = readFileSync(t.file);
    t.advanceTo(second.startsAt - 10_000);
    await send(host.cookie, { action: 'applyJob', jobId: 'market' });
    await send(host.cookie, { action: 'startShift' });
    expect((await t.get(host.cookie)).ownLife.gatherings.suggested.command).toMatchObject({ action: 'postponeGathering' });
    expect((await t.change({ requestId: randomUUID(), action: 'postponeGathering', ...b }, guest.cookie)).status).toBe(409);
    await send(host.cookie, { action: 'postponeGathering', ...b });
    expect(await current()).toMatchObject({ startsAt: second.startsAt + 60_000, postponed: true, revision: b.revision + 1 });
    expect((await t.change({ requestId: randomUUID(), action: 'travelGathering', ...b }, guest.cookie)).status).toBe(409);
    t.restart();
    writeFileSync(t.file, branch);
    t.advanceTo(branchAt);

    t.advanceTo(second.startsAt - 25_000);
    for (const c of [guest.cookie, newcomer.cookie]) await send(c, { action: 'travelGathering', ...b });
    t.advanceTo(second.startsAt + 16_000);
    await send(guest.cookie, { action: 'takeOverGathering', ...b });
    t.advanceTo(second.startsAt + 36_000);
    const third = await current();
    expect(third).toMatchObject({ organizer: '02', held: 2, last: { attended: 2, outcome: 'held' } });
    expect((await t.get()).life.gatheringDemand).toContainEqual(expect.objectContaining({ site: 'plaza', sessions: 2 }));
    expect((await t.get(newcomer.cookie)).ownLife.photoAlbum.authored).toHaveLength(2);

    const shopkeeper = await t.claim('小川', 'service');
    await send(shopkeeper.cookie, { action: 'setStallAuto', enabled: true });
    await send(shopkeeper.cookie, { action: 'setRoutine', enabled: true });
    t.advanceTo(third.startsAt - 40_000);
    const seller = (await t.get(shopkeeper.cookie)).ownLife;
    expect(seller.routine.next).toMatchObject({
      reason: expect.stringContaining('5 人次实际到场'),
      command: expect.objectContaining({ action: 'openStall', site: 'plaza', minutes: 2 }),
    });
    t.tick();
    const active = (await t.get()).life.storefronts.plaza;
    expect(active).toMatchObject({ seller: 'P4' });
    expect(active.closesAt).toBeGreaterThan(third.startsAt);
    t.advanceTo(third.startsAt + 250_000);
    await t.get();
    await t.get();
    expect(await current()).toMatchObject({ status: 'ended', held: 2 });
    expect((await t.get()).life.gatheringDemand).toEqual([]);
  } finally { t.close(); }
});

it.skipIf(!process.getBuiltinModule?.('node:sqlite') || process.env.NEXCIV_WEEK_REPLAY !== '1')(
  'replays a seven-day neighborhood with and without the organizer on shift', async () => {
    const t = city();
    try {
      const host = await t.claim('知夏', 'citizen');
      const companion = await t.claim('阿榆同学', 'builder');
      const newcomer = await t.claim('小望', 'researcher');
      const shopper = await t.claim('阿澜', 'citizen');
      const send = async (cookie: string, command: object) => {
        const result = await t.change({ ...command, requestId: randomUUID() }, cookie);
        expect(result.status, await result.text()).toBe(200);
      };
      const own = async (profile: typeof host) => (await t.get(profile.cookie)).ownLife;
      const current = async () => (await t.get()).life.gatherings[0];
      const ticket = ({ id, round, revision }: Awaited<ReturnType<typeof current>>) => ({ gatheringId: id, round, revision });
      for (let count = 0; count < 5; count++) {
        await send(shopper.cookie, { action: 'startHobby', hobby: 'run', route: 'plaza', withNpc: false });
        t.advanceTo((await own(shopper)).hobby.activity.endsAt + 17_000);
      }
      await send(host.cookie, { action: 'applyJob', jobId: 'market' });
      await send(host.cookie, { action: 'createGathering', outing: 'plaza-photo', firstIn: 1, every: 3 });
      const first = await current();
      for (const { cookie } of [companion, newcomer]) await send(cookie, { action: 'joinGathering', ...ticket(first) });
      for (const { cookie } of [host, companion, newcomer]) await send(cookie, { action: 'travelGathering', ...ticket(first) });
      t.advanceTo(first.startsAt + 26_000);
      const second = await current();
      expect(second).toMatchObject({ held: 1, last: { outcome: 'held', attended: 3 } });
      const seller = await t.claim('小路', 'service');
      const forkAt = (await t.get()).serverTime;
      t.restart();
      const save = readFileSync(t.file);
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');

      for (const onShift of [false, true]) {
        t.restart();
        writeFileSync(t.file, save);
        t.advanceTo(forkAt);
        t.advanceTo(second.startsAt - 20_000);
        if (onShift) await send(host.cookie, { action: 'startShift' });
        else await send(host.cookie, { action: 'travelGathering', ...ticket(second) });
        for (const { cookie } of [companion, newcomer]) await send(cookie, { action: 'travelGathering', ...ticket(second) });
        t.advanceTo(second.closesAt + 1);
        const third = await current();
        expect(third.last).toMatchObject(onShift ? { outcome: 'missed', attended: 2 } : { outcome: 'held', attended: 3 });
        t.advanceTo(third.startsAt - 40_000);
        await send(seller.cookie, { action: 'setStallAuto', enabled: true });
        await send(seller.cookie, { action: 'setRoutine', enabled: true });
        const opening = (await own(seller)).routine.next;
        const site = onShift ? 'market' : 'plaza';
        expect(opening.command).toMatchObject({ action: 'openStall', site });
        expect((await t.get()).life.gatheringDemand).toHaveLength(onShift ? 0 : 1);
        t.tick();
        const stall = (await t.get()).life.storefronts[site];
        expect(stall).toMatchObject({ seller: seller.profile.residentId });

        t.advanceTo(stall.opensAt + 1);
        await send(shopper.cookie, { action: 'setRoutine', enabled: true });
        const shopping = (await own(shopper)).routine.next;
        expect(shopping.command).toMatchObject({ action: 'visitStall', stallId: stall.id });
        t.tick();
        const trip = (await t.get()).residents.find((r: { residentId: string }) => r.residentId === shopper.profile.residentId).movement;
        expect(trip.locationLabel).toBe(STALL_LABELS[site]);
        t.advanceTo(trip.arrivesAt + 1);
        t.tick();
        const arrived = await own(shopper);
        expect(arrived.stall.purchase).toMatchObject({ site, paid: stall.price });
        console.info(JSON.stringify({ onShift, second: third.last, stall: site, destination: trip.locationLabel,
          paid: arrived.stall.purchase?.paid, reason: opening.reason, shopping: shopping.reason }));

        for (const { cookie } of [host, companion, newcomer]) await send(cookie, { action: 'setRoutine', enabled: true });
        const start = (await t.get()).serverTime;
        const step = (at: number) => { t.advanceTo(at); t.tick(); };
        const minute = 60_000;
        for (let elapsed = 10_000; elapsed <= 6 * minute; elapsed += 10_000) step(start + elapsed);
        for (let date = 1; date <= 7; date++) {
          const at = start + date * day;
          for (let sample = at - day + 30 * minute; sample < at; sample += 30 * minute) {
            step(sample);
            if ((sample - start) % (3 * 60 * minute) === 0) await new Promise<void>(resolve => setImmediate(resolve));
          }
          for (let sample = at - 3 * minute; sample <= at; sample += 10_000) step(sample);
          t.restart();
          const view = await t.get();
          expect(view.serverTime).toBe(at);
          const db = new DatabaseSync(t.file, { readOnly: true });
          try {
            const moves = db.prepare(`SELECT resident_id AS resident, count(*) AS trips,
                count(DISTINCT json_extract(route_json, '$.name')) AS distinctDestinations, max(started_at) AS lastTrip
              FROM shared_pilot_moves WHERE started_at > ? AND started_at <= ? GROUP BY resident_id ORDER BY resident_id`).all(at - day, at);
            const broken = db.prepare(`SELECT count(*) AS count FROM shared_pilot_moves
              WHERE arrives_at <= ? AND completed_at IS NULL`).get(at)?.count;
            expect(broken).toBe(0);
            expect(moves).toHaveLength(5);
            const sample = { onShift, day: date, moves,
              gatherings: view.life.gatherings.map(({ held, status }: { held: number; status: string }) => ({ held, status })) };
            console.info(JSON.stringify(sample));
          } finally { db.close(); }
        }
      }
    } finally { t.close(); }
  }, 20 * 60_000);

sqliteTest('two new residents independently choose a first photo site and running route', async () => {
  const t = city();
  try {
    const photographer = await t.claim('海桐', 'service', 'photo');
    const runner = await t.claim('向野', 'builder', 'run');
    t.tick();
    const own = async (cookie: string) => (await t.get(cookie)).ownLife.hobby;
    const photo = (await own(photographer.cookie)).activity;
    const run = (await own(runner.cookie)).activity;
    expect(photo).toMatchObject({ site: 'pier', hobby: 'photo' });
    expect(run).toMatchObject({ route: 'plaza', hobby: 'run' });
    t.advanceTo(Math.max(photo.endsAt, run.endsAt));
    t.restart();
    expect((await own(photographer.cookie)).progress).toMatchObject({ sites: ['pier'], photos: 1, runs: 0 });
    const solo = (await t.get(photographer.cookie)).ownLife.photoAlbum;
    expect(solo.authored).toEqual([expect.objectContaining({ author: '01', site: 'pier', completedAt: photo.endsAt })]);
    expect(solo.authored[0]).not.toHaveProperty('peer');
    expect(solo.options).toEqual([]);
    expect((await own(runner.cookie)).progress).toMatchObject({ routes: ['plaza'], runs: 1, photos: 0 });
    expect((await own(runner.cookie)).records[0].metres).toBeGreaterThan(0);
  } finally { t.close(); }
});

sqliteTest('two independently ticking residents discover a peer, invite, accept, travel and photograph together', async () => {
  const t = city();
  try {
    const a = await t.claim('川云', 'service', 'photo');
    const b = await t.claim('立夏', 'technician', 'photo');
    let time = (await t.get()).serverTime;
    let status = '';
    for (let step = 0; step < 150 && status !== 'completed'; step++) {
      t.advanceTo(time);
      t.tick();
      const world = await t.get(a.cookie);
      status = world.ownLife.hobbyMeetups.plans.at(-1)?.status ?? '';
      time += 6_000;
    }
    const first = (await t.get(a.cookie)).ownLife;
    expect(status, JSON.stringify(first.hobbyMeetups.plans)).toBe('completed');
    expect(first.hobby.records.map((r: { peer?: string }) => r.peer)).toContain('02');
    expect((await t.get(b.cookie)).ownLife.hobbyMeetups.memories['01'].completed).toBe(1);
    const original = first.hobbyMeetups.plans[0];
    let invitationReason: string | undefined;
    for (let step = 0; step < 90 && !invitationReason; step++) {
      t.advanceTo(time);
      t.tick();
      const view = (await t.get(a.cookie)).ownLife;
      const second = view.hobbyMeetups.plans.at(-1);
      if (second?.id !== original.id) invitationReason = second?.invitationReason;
      time += 6_000;
    }
    const album = (await t.get(a.cookie)).ownLife.photoAlbum;
    expect(album.received).toContainEqual(expect.objectContaining({
      author: '02', meetupId: original.id, gift: expect.objectContaining({ status: 'accepted' }),
    }));
    expect(invitationReason).toContain('收到了对方的明信片');
  } finally { t.close(); }
});

it('chooses a partner from real contacts by availability and previous cooperation', () => {
  const state = emptyMeetups();
  const hobbies = emptyHobbies();
  const roster = ['P3','02','01'] as const;
  for (const id of roster) selectInterest(hobbies, id, 'photo', true);
  rememberEncounter(state, 'P3', '01');
  rememberEncounter(state, 'P3', '02');
  const preferredTarget = () => {
    const choice = meetupView(state, hobbies, 'P3', 100_000, true, [...roster], id => id === '01' ? 110_000 : 0)
      .options[0]?.command;
    return choice?.action === 'inviteHobby' && choice.target;
  };
  expect(preferredTarget()).toBe('02');
  const lakeside = meetupView(state, hobbies, 'P3', 100_000, true, [...roster], () => 0,
    (_id, point) => Math.hypot(point[0] - 71, point[2] + 184));
  expect(lakeside.options[0]?.command).toMatchObject({ outing: 'pier-photo' });
  state.memories.P3 = { '01': { completed: 1, missedByPeer: 0, rearranged: 0, lastAt: 80_000 } };
  expect(preferredTarget()).toBe('01');
  state.memories.P3['01']!.missedByPeer = 1;
  expect(preferredTarget()).toBe('02');
});

sqliteTest('keeps routine settings owner-only and settles work, running and rest once after a restart', async () => {
  const t = city();
  try {
    const a = await t.claim('小满', 'builder', 'run');
    const b = await t.claim('嘉仪', 'researcher', 'photo');
    const command = (action: string, fields = {}) => ({ action, requestId: randomUUID(), ...fields });
    const set = command('setRoutine', { enabled: true });
    expect((await t.change(set)).status).toBe(401);
    const { key } = await (await t.change({ action: 'issue' }, a.cookie)).json();
    expect((await t.agent(key, set)).ok).toBe(false);
    expect((await t.change(set, a.cookie)).ok).toBe(true);
    expect((await t.change({ ...set, energy: 100 }, a.cookie)).status).toBe(400);
    const run = command('startHobby', { hobby: 'run', withNpc: false, route: 'plaza' });
    expect((await t.change(run, a.cookie)).ok).toBe(true);
    const own = async () => (await t.get(a.cookie)).ownLife;
    t.advanceTo((await own()).hobby.activity.endsAt);
    expect((await own()).routine.energy).toBe(78);
    expect((await t.change(command('applyJob', { jobId: 'market' }), a.cookie)).ok).toBe(true);
    expect((await t.change(command('startShift'), a.cookie)).ok).toBe(true);
    const shift = (await t.get(a.cookie)).life.careers['01'].shift;
    expect((await t.change(command('restHere'), a.cookie)).ok).toBe(false);
    t.advanceTo(shift.endsAt);
    expect((await own()).routine.energy).toBe(46);
    const rest = command('restHere');
    expect((await t.change(rest, a.cookie)).ok).toBe(true);
    const during = (await own()).routine;
    expect(during.energy).toBe(46);
    expect((await t.agent(key, { ...command('moveTo'), destination: { place: 'plaza' } })).ok).toBe(false);
    t.restart();
    t.advanceTo(during.restUntil);
    expect((await own()).routine.energy).toBe(94);
    expect((await t.change(rest, a.cookie)).ok).toBe(true);
    const entries = (await own()).routine.entries as { text: string; energyChange: number }[];
    expect(entries.filter(entry => entry.energyChange !== 0).map(entry => entry.energyChange)).toEqual([-22, -32, 48]);
    expect((await t.get(b.cookie)).ownLife.routine).toMatchObject({ enabled: false, energy: 100, entries: [] });
    expect(await t.get()).not.toHaveProperty('ownLife.routine');
  } finally { t.close(); }
});

sqliteTest('supports two unattended routines, distinct jobs, and a private tip that changes what the resident does', async () => {
  const t = city();
  try {
    const a = await t.claim('夏榆', 'builder', 'run');
    const b = await t.claim('松音', 'researcher', 'photo');
    const send = (player: typeof a, action: string, fields = {}) => t.change({ action, requestId: randomUUID(), ...fields }, player.cookie);
    const read = async (player: typeof a) => (await t.get(player.cookie)).ownLife.routine;
    expect((await send(a, 'setRoutine', { enabled: true })).ok).toBe(true);
    expect((await send(b, 'setRoutine', { enabled: true })).ok).toBe(true);
    const clock = (await t.get()).serverTime;
    const noteId = randomUUID();
    const tip = { action: 'submitPlayerNote', noteId, text: '先休息' };
    t.tick();
    const end = (await t.get(a.cookie)).ownLife.hobby.activity.endsAt;
    expect((await t.change(tip, a.cookie)).ok).toBe(true);
    t.advanceTo(end);
    t.tick();
    const during = await read(a);
    expect(during.restUntil).toBeGreaterThan(end);
    expect((await t.get(a.cookie)).ownNotes[0].status).toBe('adopted');
    expect((await t.get(b.cookie)).ownNotes).toEqual([]);
    t.restart();
    // The simulation is driven without either player's browser or Agent credential submitting more actions.
    await t.get();
    for (let time = end + 20_000; time < clock + 540_000; time += 6_000) {
      t.advanceTo(time);
      t.tick();
    }
    const runner = await read(a);
    const photographer = await read(b);
    expect(runner.enabled).toBe(true);
    expect(runner.entries).toContainEqual(expect.objectContaining({ text: '结束市集店员的班次', energyChange: -32 }));
    expect(runner.entries).toContainEqual(expect.objectContaining({ text: '休息完毕', energyChange: expect.any(Number) }));
    expect(runner.entries).toContainEqual(expect.objectContaining({ reason: '精力偏低，休息后再出发' }));
    expect(photographer.entries).toContainEqual(expect.objectContaining({ text: '结束码头巡护员的班次' }));
    expect(photographer.entries).toContainEqual(expect.objectContaining({ text: '完成活动 · 北岸码头湖景' }));
    expect(photographer.entries.some((entry: { text: string }) => entry.text.includes('市集店员'))).toBe(false);
    expect(runner.next.label).toBeTruthy();
    expect(photographer.next.label).toBeTruthy();
  } finally { t.close(); }
});

sqliteTest('only a resident at the market can take a serving, and retrying spends stock once', async () => {
  const t = city();
  try {
    const shopper = await t.claim('竹青', 'citizen');
    const clerk = await t.claim('星岚', 'builder');
    const send = (cookie: string, action: object) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const view = () => t.get(shopper.cookie);
    const stock = async () => (await view()).life.workplaces.market.find((item: { id: string }) => item.id === 'fruit');
    expect((await view()).ownLife.budget.balance).toBe(12);
    expect((await stock()).price).toBe(7);
    expect((await send(shopper.cookie, { action: 'startHobby', hobby: 'run', withNpc: false })).ok).toBe(true);
    t.advanceTo((await view()).ownLife.hobby.activity.endsAt);
    expect((await send(shopper.cookie, { action: 'goToMarket', item: 'fruit' })).ok).toBe(true);
    const visit = (await view()).ownLife.market.visit;
    const take = { action: 'marketSupply', choice: 'take', visitId: visit.id, revision: visit.revision, requestId: randomUUID() };
    expect((await send(shopper.cookie, take)).ok).toBe(false);
    expect((await send(clerk.cookie, take)).ok).toBe(false);
    expect((await send(shopper.cookie, { ...take, price: 0 })).status).toBe(400);
    t.advanceTo(visit.arrivesAt);
    expect((await stock()).waiting).toBe(1);
    expect((await send(shopper.cookie, take)).ok).toBe(false);
    expect((await send(clerk.cookie, { action: 'applyJob', jobId: 'market' })).ok).toBe(true);
    expect((await send(clerk.cookie, { action: 'startShift' })).ok).toBe(true);
    t.advanceTo((await view()).life.careers['02'].shift.arrivesAt);
    expect((await send(clerk.cookie, { action: 'workShift', task: { kind: 'market', item: 'fruit' } })).ok).toBe(true);
    expect((await stock()).stock).toBe(5);
    expect((await send(shopper.cookie, take)).ok).toBe(true);
    expect((await send(shopper.cookie, take)).ok).toBe(true);
    expect((await stock()).stock).toBe(4);
    expect((await view()).ownLife.budget.balance).toBe(5);
    expect((await t.get(clerk.cookie)).ownLife.budget.balance).toBe(12);
    t.restart();
    t.advanceTo(visit.arrivesAt + 300_000);
    expect((await stock()).stock).toBe(4);
    expect((await view()).ownLife.routine.energy).toBe(100);
    expect((await view()).ownLife.market.visit).toMatchObject({ result: 'supplied', item: 'fruit', paid: 7 });
    const worker = (await t.get(clerk.cookie)).ownLife;
    expect(worker.budget.balance).toBe(20);
    expect(worker.routine.entries.filter((entry: { ticketChange?: number }) => entry.ticketChange === 8)).toHaveLength(1);
    expect((await t.get(clerk.cookie)).ownLife.budget.balance).toBe(20);
    expect((await t.get(clerk.cookie)).ownLife.market.visit).toBeUndefined();
  } finally { t.close(); }
});

sqliteTest('can switch away from an empty shelf and releases the resident when a later visit expires', async () => {
  const t = city();
  try {
    const a = await t.claim('陶果', 'citizen');
    const send = (action: object) => t.change({ requestId: randomUUID(), ...action }, a.cookie);
    const own = async () => (await t.get(a.cookie)).ownLife;
    expect((await send({ action: 'startHobby', hobby: 'run', withNpc: false })).ok).toBe(true);
    t.advanceTo((await own()).hobby.activity.endsAt + 17_000);
    expect((await send({ action: 'goToMarket', item: 'fruit' })).ok).toBe(true);
    const visit = (await own()).market.visit;
    t.advanceTo(visit.arrivesAt);
    const ticket = { action: 'marketSupply', visitId: visit.id, revision: visit.revision };
    expect((await send({ ...ticket, choice: 'switch' })).ok).toBe(true);
    expect((await send({ ...ticket, choice: 'take' })).ok).toBe(false);
    expect((await send({ ...ticket, choice: 'take', revision: visit.revision + 1 })).ok).toBe(true);
    expect((await own()).market.visit).toMatchObject({ item: 'bread', result: 'supplied' });
    t.advanceTo(visit.arrivesAt + 90_001);
    expect((await send({ action: 'startHobby', hobby: 'run', withNpc: false })).ok).toBe(true);
    t.advanceTo((await own()).hobby.activity.endsAt);
    expect((await send({ action: 'goToMarket', item: 'fruit' })).ok).toBe(true);
    const later = (await own()).market.visit;
    t.advanceTo(later.deadline);
    expect((await own()).market.visit.result).toBe('expired');
    expect((await own()).freeToTravel).toBe(true);
    expect((await own()).routine.energy).toBe(78);
  } finally { t.close(); }
});

for (const reversed of [false, true]) sqliteTest('replays resident demand with a clerk on duty or on leave, roles reversed: ' + reversed, async () => {
  const t = city();
  try {
    const first = await t.claim(reversed ? '林晓' : '春岚', 'researcher', reversed ? undefined : 'run');
    const second = await t.claim(reversed ? '小序' : '原野', 'builder', reversed ? 'run' : undefined);
    const [shopper, clerk] = reversed ? [second, first] : [first, second];
    const send = async (player: typeof first, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, player.cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (player: typeof first) => (await t.get(player.cookie)).ownLife;
    async function run(player: typeof first) {
      await send(player, { action: 'startHobby', hobby: 'run', withNpc: false, route: 'plaza' });
      t.advanceTo((await own(player)).hobby.activity.endsAt + 17_000);
    }
    // Both available portions of bread are actually used. Fruit is already empty.
    for (const player of [shopper, clerk]) {
      await run(player);
      await send(player, { action: 'goToMarket', item: 'bread' });
      const trip = (await own(player)).market.visit;
      t.advanceTo(trip.arrivesAt);
      await send(player, { action: 'marketSupply', choice: 'take', visitId: trip.id, revision: trip.revision });
    }
    for (let index = 0; index < 3; index++) await run(shopper);
    await send(clerk, { action: 'applyJob', jobId: 'market' });
    const saved = await t.get(shopper.cookie);
    expect(saved.ownLife.routine.energy).toBe(34);
    expect(saved.life.workplaces.market.filter((item: { id: string }) => item.id !== 'postcards')
      .every((item: { stock: number }) => item.stock === 0)).toBe(true);
    t.restart();
    const baseline = readFileSync(t.file);
    for (const onDuty of [true, false]) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(saved.serverTime);
      await send(shopper, { action: 'setRoutine', enabled: true });
      expect((await own(shopper)).routine.next.command?.action).not.toBe('goToMarket');
      await send(shopper, { action: 'goToMarket', item: 'fruit' });
      const trip = (await own(shopper)).market.visit;
      expect(trip).toMatchObject({ item: 'fruit' });
      t.advanceTo(trip.arrivesAt);
      await send(clerk, { action: onDuty ? 'startShift' : 'takeJobLeave' });
      if (onDuty) {
        const shift = (await t.get(clerk.cookie)).life.careers[clerk.profile.residentId].shift;
        t.advanceTo(shift.arrivesAt);
        const guess = (await own(shopper)).market.recommended;
        expect(guess.command.choice).toBe('wait');
        const options = (await own(clerk)).careerActions;
        expect(options[0]).toMatchObject({ command: { action: 'workShift', task: { kind: 'market', item: 'fruit' } } });
        expect(options[0].label).toContain('1 位居民等候');
        t.tick();
        await send(clerk, { action: 'setRoutine', enabled: true });
      }
      t.tick();
      t.tick();
      t.restart();
      const after = await own(shopper);
      expect(after.market.visit.result).toBe(onDuty ? 'supplied' : 'left');
      expect(after.routine.energy).toBe(onDuty ? 68 : 34);
      if (onDuty) {
        expect(after.routine.entries).toEqual(expect.arrayContaining([
          expect.objectContaining({ text: '在市集等补货 · 时令水果' }),
          expect.objectContaining({ text: '买了时令水果', energyChange: 34, ticketChange: -7 }),
        ]));
        const worker = await own(clerk);
        expect(worker.routine.entries).toContainEqual(expect.objectContaining({ text: '补满了市集的时令水果' }));
      } else {
        expect(after.routine.restUntil).toBeGreaterThan(trip.arrivesAt);
        t.advanceTo(after.routine.restUntil);
        expect((await own(shopper)).routine.energy).toBe(82);
      }
    }
  } finally { t.close(); }
});

sqliteTest('replays a tired resident resting on a tight budget or buying fruit with earned wages', async () => {
  const t = city();
  try {
    const a = await t.claim('闻溪', 'citizen', 'run');
    const b = await t.claim('香禾', 'service');
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async () => (await t.get(a.cookie)).ownLife;
    async function run() {
      await send(a.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
      t.advanceTo((await own()).hobby.activity.endsAt + 17_000);
    }
    await send(b.cookie, { action: 'applyJob', jobId: 'market' });
    await send(b.cookie, { action: 'startShift' });
    t.advanceTo((await t.get()).life.careers['02'].shift.arrivesAt);
    await send(b.cookie, { action: 'workShift', task: { kind: 'market', item: 'fruit' } });
    for (const item of ['fruit', 'bread'] as const) {
      await run();
      await send(a.cookie, { action: 'goToMarket', item });
      const visit = (await own()).market.visit;
      t.advanceTo(visit.arrivesAt);
      await send(a.cookie, { action: 'marketSupply', choice: 'take', visitId: visit.id, revision: visit.revision });
      t.advanceTo(visit.arrivesAt + 90_001);
      if (item === 'fruit') {
        const view = await own();
        expect(view.budget.balance).toBe(5);
        expect(view.market.affordableFoods).toEqual(['bread']);
      }
    }
    for (let index = 0; index < 3; index++) await run();
    await send(a.cookie, { action: 'applyJob', jobId: 'cafe' });
    const start = await t.get(a.cookie);
    expect(start.ownLife.budget.balance).toBe(1);
    expect(start.ownLife.routine.energy).toBe(34);
    t.restart();
    const baseline = readFileSync(t.file);
    for (const work of [false, true]) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(start.serverTime);
      if (work) {
        await send(a.cookie, { action: 'startShift' });
        const shift = (await t.get()).life.careers['01'].shift;
        t.advanceTo(shift.arrivesAt);
        await send(a.cookie, { action: 'workStep', step: 0 });
        expect((await own()).budget.balance).toBe(1);
        t.advanceTo(shift.endsAt);
        expect((await own()).budget.balance).toBe(9);
      } else {
        await send(a.cookie, { action: 'takeJobLeave' });
        const denied = await t.change({ action: 'goToMarket', item: 'bread', requestId: randomUUID() }, a.cookie);
        expect(denied.status).toBe(409);
        expect(await denied.json()).toMatchObject({ error: '生活券不足，可以去休息。' });
      }
      await send(a.cookie, { action: 'setRoutine', enabled: true });
      const before = await own();
      expect(before.routine.next.command.action).toBe(work ? 'goToMarket' : 'restHere');
      t.tick();
      if (work) {
        const visit = (await own()).market.visit;
        expect(visit.item).toBe('fruit');
        t.advanceTo(visit.arrivesAt);
        t.tick();
        const result = await own();
        expect(result.market.visit).toMatchObject({ paid: 7, result: 'supplied' });
        expect(result.budget.balance).toBe(2);
        expect(result.routine.energy).toBe(36);
      } else {
        const after = await own();
        t.advanceTo(after.routine.restUntil);
        expect((await own()).budget.balance).toBe(1);
        expect((await own()).routine.energy).toBe(82);
        expect((await own()).routine.entries).toContainEqual(expect.objectContaining({ reason: '生活券不足，先休息恢复精力' }));
      }
      t.restart();
      expect((await own()).budget.balance).toBe(work ? 2 : 1);
      expect((await t.get(b.cookie)).ownLife.budget.balance).toBe(20);
      expect(await t.get()).not.toHaveProperty('life.budget');
    }
  } finally { t.close(); }
});

sqliteTest('recovers a full life receipt history and still deduplicates rent and wages after a restart', async () => {
  const t = city();
  try {
    const resident = await t.claim('冬禾', 'citizen');
    const post = (command: object) => t.change({ requestId: randomUUID(), ...command }, resident.cookie);
    const send = async (command: object) => {
      const response = await post(command);
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      return body;
    };
    const own = async () => (await t.get(resident.cookie)).ownLife;
    const rent = { action: 'rentHome', homeId: 'garden', requestId: randomUUID() };
    const paid = await send(rent);
    expect((await own()).budget.balance).toBe(9);
    t.advanceTo(paid.acceptedAt + 2 * day);
    const settings = { action: 'setRoutine', enabled: false, requestId: randomUUID() };
    const recent = await send(settings);
    t.restart();

    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const olderReceipts = Object.fromEntries(Array.from({ length: 598 }, (_, index) => {
      const requestId = randomUUID();
      const action = { action: 'setRoutine', requestId, enabled: index % 2 === 0 };
      return [requestId, { hash: JSON.stringify(action), receipt: { ...recent, acceptedAt: paid.acceptedAt + index } }];
    }));
    const database = new DatabaseSync(t.file);
    try {
      database.prepare(`UPDATE shared_pilot_social SET state=json_set(state, '$.life.receipts."01"',
        json_patch(json_extract(state, '$.life.receipts."01"'), json(?)))`).run(JSON.stringify(olderReceipts));
    } finally { database.close(); }

    await send({ action: 'applyJob', jobId: 'works' });
    expect(await send(settings)).toEqual(recent);
    expect((await post({ ...settings, enabled: true })).status).toBe(409);
    const shiftCommand = { action: 'startShift', requestId: randomUUID() };
    const started = await send(shiftCommand);
    const shift = (await t.get()).life.careers['01'].shift;
    t.advanceTo(shift.endsAt);
    expect((await own()).budget.balance).toBe(15);
    await send({ action: 'restHere' });
    expect((await own()).routine.restUntil).toBeGreaterThan(shift.endsAt);

    const saved = new DatabaseSync(t.file, { readOnly: true });
    try {
      const row = saved.prepare(`SELECT json_extract(state, '$.life.receipts."01"') AS receipts
        FROM shared_pilot_social`).get();
      const receipts = JSON.parse(String(row?.receipts));
      expect(Object.keys(receipts)).toHaveLength(5);
      expect(receipts[rent.requestId].receipt).toEqual(paid);
      expect(receipts[settings.requestId].receipt).toEqual(recent);
    } finally { saved.close(); }

    t.restart();
    t.advanceTo(shift.endsAt + 2 * day);
    expect(await send(rent)).toEqual(paid);
    expect(await send(shiftCommand)).toEqual(started);
    expect((await post({ ...rent, homeId: 'north' })).status).toBe(409);
    expect((await own()).budget.balance).toBe(15);
    expect((await own()).housing.lease).toBeUndefined();
  } finally { t.close(); }
});

sqliteTest('makes a restock depend on a separate resident delivering a crate from the pier', async () => {
  const t = city();
  try {
    const clerk = await t.claim('遥川', 'service');
    const courier = await t.claim('杉叶', 'builder');
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const view = (cookie = courier.cookie) => t.get(cookie);
    const fruit = async () => (await view()).life.workplaces.market.find((item: { id: string }) => item.id === 'fruit');
    await send(clerk.cookie, { action: 'applyJob', jobId: 'market' });
    await send(clerk.cookie, { action: 'startShift' });
    t.advanceTo((await view()).life.careers['01'].shift.arrivesAt);
    await send(clerk.cookie, { action: 'workShift', task: { kind: 'market', item: 'fruit' } });
    t.advanceTo((await view()).life.careers['01'].shift.endsAt + 35_000);
    for (const { cookie } of [clerk, courier, clerk]) {
      await send(cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
      t.advanceTo((await view(cookie)).ownLife.hobby.activity.endsAt + 17_000);
      await send(cookie, { action: 'goToMarket', item: 'fruit' });
      const visit = (await view(cookie)).ownLife.market.visit;
      t.advanceTo(visit.arrivesAt);
      await send(cookie, { action: 'marketSupply', choice: 'take', visitId: visit.id, revision: visit.revision });
      t.advanceTo(visit.arrivesAt + 90_001);
    }
    expect(await fruit()).toMatchObject({ stock: 2, reserve: 0 });
    const before = await view();
    t.restart();
    const baseline = readFileSync(t.file);
    for (const deliver of [false, true, 'rules'] as const) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(before.serverTime);
      const initialTickets = (await view()).ownLife.budget.balance;
      if (deliver === 'rules') {
        await send(courier.cookie, { action: 'setRoutine', enabled: true });
        t.tick();
      } else await send(courier.cookie, { action: 'acceptSupplyDelivery', item: 'fruit' });
      const trip = (await view()).ownLife.delivery.current;
      const load = { action: 'loadSupplyDelivery', deliveryId: trip.id, requestId: randomUUID() };
      expect((await t.change(load, courier.cookie)).ok).toBe(false);
      expect((await t.change(load, clerk.cookie)).ok).toBe(false);
      expect((await t.change({ action: 'acceptSupplyDelivery', item: 'fruit', requestId: randomUUID() }, clerk.cookie)).ok).toBe(false);
      t.advanceTo(trip.arrivesAt);
      if (deliver) {
        if (deliver === 'rules') t.tick();
        else {
          await send(courier.cookie, load);
          await send(courier.cookie, load);
        }
        const returning = (await view()).ownLife.delivery.current;
        expect(returning.stage).toBe('toMarket');
        expect(await fruit()).toMatchObject({ stock: 2, reserve: 0 });
        expect((await view()).ownLife.budget.balance).toBe(initialTickets);
        t.restart();
        t.advanceTo(returning.arrivesAt);
        expect(await fruit()).toMatchObject({ stock: 2, reserve: 5 });
        expect((await view()).ownLife.budget.balance).toBe(initialTickets + 8);
        expect((await view()).ownLife.delivery.current.stage).toBe('delivered');
        await send(clerk.cookie, { action: 'startShift' });
        t.advanceTo((await view()).life.careers['01'].shift.arrivesAt);
        await send(clerk.cookie, { action: 'workShift', task: { kind: 'market', item: 'fruit' } });
        expect(await fruit()).toMatchObject({ stock: 5, reserve: 2 });
      } else {
        t.advanceTo(trip.deadline);
        expect(await fruit()).toMatchObject({ stock: 2, reserve: 0 });
        expect((await view()).ownLife.budget.balance).toBe(initialTickets);
        expect((await view()).ownLife.delivery.current.stage).toBe('expired');
        expect((await view()).life.supplyOrders).toContainEqual({ item: 'fruit', pay: 8 });
        await send(clerk.cookie, { action: 'startShift' });
        t.advanceTo((await view()).life.careers['01'].shift.arrivesAt);
        const blocked = { action: 'workShift', task: { kind: 'market', item: 'fruit' }, requestId: randomUUID() };
        expect((await t.change(blocked, clerk.cookie)).ok).toBe(false);
      }
    }
  } finally { t.close(); }
});

sqliteTest('remembers an empty shelf, redirects the customer, and buys only after a real delivery and restock', async () => {
  const t = city();
  try {
    const clerk = await t.claim('岑青', 'service');
    const courier = await t.claim('望川', 'builder');
    const customer = await t.claim('小禾', 'citizen');
    const send = async (cookie: string, command: object, status = 200) => {
      const result = await t.change({ requestId: randomUUID(), ...command }, cookie);
      expect(result.status, await result.text()).toBe(status);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const shelves = async () => (await t.get()).life.workplaces.market;
    const shelf = async () => (await shelves()).find((item: { id: string }) => item.id === 'fruit');
    await send(clerk.cookie, { action: 'applyJob', jobId: 'market' });
    await send(courier.cookie, { action: 'applyJob', jobId: 'works' });
    await send(customer.cookie, { action: 'applyJob', jobId: 'cafe' });
    const initial = (await t.get()).serverTime;
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    t.restart();
    const db = new DatabaseSync(t.file);
    try {
      db.prepare(`UPDATE shared_pilot_social SET state=json_set(state,
        '$.life.workplaces.foodStock', json('{"bread":0,"fruit":0}'), '$.life.workplaces.foodReserve', json('{"bread":0,"fruit":0}'),
        '$.life.routines.P3.hungerClock', json_object('at', ?, 'value', 67))`).run(initial);
    } finally { db.close(); }

    await send(customer.cookie, { action: 'goToMarket', item: 'fruit' });
    const failed = (await own(customer.cookie)).market.visit;
    t.advanceTo(failed.arrivesAt);
    await send(customer.cookie, { action: 'marketSupply', visitId: failed.id, revision: failed.revision, choice: 'take' }, 409);
    await send(customer.cookie, { action: 'marketSupply', visitId: failed.id, revision: failed.revision, choice: 'leave' });
    expect(await shelf()).toMatchObject({ waiting: 0, stock: 0, reserve: 0 });
    const branchAt = failed.arrivesAt + 91_000;
    t.advanceTo(branchAt);
    await send(customer.cookie, { action: 'setRoutine', enabled: true });
    t.restart();
    const baseline = readFileSync(t.file);

    for (const deliver of [false, true]) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(branchAt);
      const buyer = () => own(customer.cookie);
      const seller = () => own(clerk.cookie);
      expect((await buyer()).market.visit).toMatchObject({ id: failed.id, result: 'left', unfilled: true });
      expect((await buyer()).market.tripFoods).toEqual([]);
      expect((await buyer()).routine.next.command?.action).not.toBe('goToMarket');
      if (!deliver) {
        for (let elapsed = 0; elapsed <= 4 * 60_000; elapsed += 20_000) {
          t.advanceTo(branchAt + elapsed);
          t.tick();
        }
        expect((await buyer()).market.visit).toMatchObject({ id: failed.id, result: 'left' });
        expect((await buyer()).routine.entries.some((entry: { text: string; at: number }) => entry.at > branchAt && !entry.text.includes('市集'))).toBe(true);
        expect((await own(courier.cookie)).delivery.current).toBeUndefined();
        expect(await shelf()).toMatchObject({ stock: 0, reserve: 0 });
        const { key } = await (await t.change({ action: 'issue' }, customer.cookie)).json();
        const observation = await (await t.agent(key)).json();
        expect(model.modelChoices(observation).some(choice => choice.command?.action === 'goToMarket')).toBe(false);
        continue;
      }

      await send(courier.cookie, { action: 'setRoutine', enabled: true });
      expect((await own(courier.cookie)).routine.next).toMatchObject({ command: { action: 'acceptSupplyDelivery', item: 'fruit' } });
      t.tick();
      const pickup = (await own(courier.cookie)).delivery.current;
      expect(pickup).toMatchObject({ item: 'fruit', stage: 'toPier' });
      await send(clerk.cookie, { action: 'acceptSupplyDelivery', item: 'fruit' }, 409);
      t.advanceTo(pickup.arrivesAt);
      t.tick();
      const delivery = (await own(courier.cookie)).delivery.current;
      expect(delivery.stage).toBe('toMarket');
      expect(await shelf()).toMatchObject({ stock: 0, reserve: 0 });
      t.advanceTo(delivery.arrivesAt);
      expect(await shelf()).toMatchObject({ stock: 0, reserve: 5 });
      expect((await buyer()).market.tripFoods).toEqual([]);
      await send(clerk.cookie, { action: 'startShift' });
      await send(clerk.cookie, { action: 'setRoutine', enabled: true });
      const shift = (await t.get()).life.careers['01'].shift;
      t.advanceTo(shift.arrivesAt);
      expect((await seller()).routine.next.command).toMatchObject({ action: 'workShift', task: { kind: 'market', item: 'fruit' } });
      expect((await buyer()).market.visit.id).toBe(failed.id);
      const beforePurchase = (await buyer()).budget.balance;
      t.tick();
      expect(await shelf()).toMatchObject({ stock: 5, reserve: 0 });
      const browsing = await buyer();
      expect(browsing.routine.entries.at(-1)).toMatchObject({ reason: expect.stringContaining('已上架') });
      const retry = browsing.market.visit;
      expect(retry.id).not.toBe(failed.id);
      t.advanceTo(retry.arrivesAt);
      t.tick();
      expect((await buyer()).market.visit).toMatchObject({ item: 'fruit', result: 'supplied', paid: 7 });
      expect((await buyer()).budget.balance).toBe(beforePurchase - 7);
      expect(await shelf()).toMatchObject({ stock: 4, reserve: 0 });
    }

    t.restart();
    writeFileSync(t.file, baseline);
    t.advanceTo(branchAt);
    const fixture = new DatabaseSync(t.file);
    try {
      fixture.exec("UPDATE shared_pilot_social SET state=json_set(state, '$.life.workplaces.foodReserve.bread', 1)");
    } finally { fixture.close(); }
    const stallOwner = await t.claim('阿杉', 'service');
    await send(stallOwner.cookie, { action: 'openStall', site: 'plaza', item: 'bread', quantity: 1, price: 3, minutes: 2 });
    const stall = (await t.get()).life.storefronts.plaza;
    t.advanceTo(stall.opensAt + 1);
    expect((await own(customer.cookie)).routine.next.command).toMatchObject({ action: 'visitStall', stallId: stall.id });
    t.tick();
    const travel = (await t.get()).residents.find((row: { residentId: string }) => row.residentId === 'P3').movement;
    expect(travel.locationLabel).toBe('广场摊位');
    t.advanceTo(travel.arrivesAt + 1);
    t.tick();
    const purchase = await own(customer.cookie);
    expect(purchase.stall.purchase).toMatchObject({ site: 'plaza', paid: 3 });
    expect(purchase.market.visit).not.toHaveProperty('unfilled');
  } finally { t.close(); }
});

sqliteTest('keeps two residents’ leases private and moves a resident when their new job changes the commute', async () => {
  const t = city();
  try {
    const a = await t.claim('青榆', 'builder');
    const b = await t.claim('林溪', 'researcher');
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    await send(a.cookie, { action: 'applyJob', jobId: 'works' });
    await send(b.cookie, { action: 'applyJob', jobId: 'pier' });
    const { key } = await (await t.change({ action: 'issue' }, a.cookie)).json();
    const travel = await t.agent(key, { action: 'moveTo', destination: { place: 'plaza' }, requestId: randomUUID() });
    expect(travel.ok).toBe(true);
    t.advanceTo((await travel.json()).arrivesAt);
    const previous = (await t.get()).events;
    expect(previous).toHaveLength(2);
    t.restart();
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(t.file);
    try {
      db.exec('PRAGMA foreign_keys=OFF; BEGIN;');
      for (const table of ['shared_pilot_residents', 'shared_pilot_moves']) {
        const { sql } = db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(table) as { sql: string };
        const previousTable = table + '_legacy';
        db.exec(sql.replace(table, previousTable).replace(",'residence'", ''));
        db.exec('INSERT INTO ' + previousTable + ' SELECT * FROM ' + table);
        db.exec('DROP TABLE ' + table);
        db.exec('ALTER TABLE ' + previousTable + ' RENAME TO ' + table);
      }
      db.exec('CREATE UNIQUE INDEX shared_pilot_active_movement ON shared_pilot_moves(resident_id) WHERE completed_at IS NULL;');
      dropExchangeTables(db);
      db.exec('PRAGMA user_version=14; COMMIT;');
    } finally { db.close(); }
    expect((await t.get(a.cookie)).events).toEqual(previous);
    expect((await t.get(a.cookie)).life.careers['01'].jobId).toBe('works');
    const rent = { action: 'rentHome', homeId: 'garden', requestId: randomUUID() };
    expect((await t.change({ ...rent, rent: 0 }, a.cookie)).status).toBe(400);
    expect((await t.change(rent)).status).toBe(401);
    await send(a.cookie, rent);
    await send(a.cookie, rent);
    await send(b.cookie, { action: 'rentHome', homeId: 'north' });
    const garden = (await own(a.cookie)).housing.lease;
    expect(garden.homeId).toBe('garden');
    expect((await own(a.cookie)).budget.balance).toBe(9);
    expect((await own(b.cookie)).housing.lease.homeId).toBe('north');
    expect((await own(b.cookie)).budget.balance).toBe(7);
    expect(await t.get()).not.toHaveProperty('life.housing');
    const arrivals = (await t.get()).residents.map((resident: { movement: { arrivesAt: number } }) => resident.movement.arrivesAt);
    t.advanceTo(Math.max(...arrivals));

    await send(a.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
    t.advanceTo((await own(a.cookie)).hobby.activity.endsAt);
    await send(a.cookie, { action: 'restAtHome' });
    const recovery = (await own(a.cookie)).housing.rest;
    t.advanceTo(recovery.arrivesAt);
    expect((await own(a.cookie)).routine.energy).toBe(78);
    expect((await t.get(a.cookie)).residents[0].place).toBe('residence');
    t.restart();
    t.advanceTo(recovery.endsAt);
    expect((await own(a.cookie)).routine.energy).toBe(100);
    const before = (await own(a.cookie)).housing.homes;
    expect(before.find(({ id }) => id === 'garden').commuteSeconds).toBeLessThan(before.find(({ id }) => id === 'north').commuteSeconds);
    expect((await t.change({ action: 'rentHome', homeId: 'garden', requestId: randomUUID() }, a.cookie)).status).toBe(409);
    t.restart();
    const baseline = readFileSync(t.file);

    t.advanceTo(garden.paidThrough - 50_000);
    await send(a.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(a.cookie)).routine.next.command).toMatchObject({ action: 'rentHome', homeId: 'garden' });
    t.tick();
    expect((await own(a.cookie)).housing.lease).toMatchObject({ homeId: 'garden', paidThrough: garden.paidThrough + 360_000 });
    expect((await own(a.cookie)).budget.balance).toBe(6);

    t.restart();
    writeFileSync(t.file, baseline);
    await send(a.cookie, { action: 'quitJob' });
    await send(a.cookie, { action: 'applyJob', jobId: 'pier' });
    await send(a.cookie, { action: 'setRoutine', enabled: true });
    const choosing = await own(a.cookie);
    const after = choosing.housing.homes;
    expect(after.find(({ id }) => id === 'north').commuteSeconds).toBeLessThan(after.find(({ id }) => id === 'garden').commuteSeconds);
    expect(choosing.routine.next.command).toMatchObject({ action: 'rentHome', homeId: 'north' });
    expect(choosing.routine.next.reason).toMatch(/通勤.*秒/);
    t.tick();
    expect((await own(a.cookie)).housing.lease.homeId).toBe('north');
    expect((await own(a.cookie)).budget.balance).toBe(4);
    expect((await own(b.cookie)).budget.balance).toBe(7);
    t.advanceTo(garden.paidThrough);
    expect((await own(b.cookie)).housing.lease).toBeUndefined();
    expect((await own(b.cookie)).budget.balance).toBe(7);
    const relocated = (await t.get()).residents[0].movement;
    t.advanceTo(Math.max(garden.paidThrough, relocated.arrivesAt));
    expect((await t.get()).residents[0].movement).toMatchObject({ locationLabel: '北岸公寓', status: 'arrived' });
    await send(b.cookie, { action: 'rentHome', homeId: 'north' });
    const secondArrival = (await t.get()).residents[1].movement.arrivesAt;
    t.advanceTo(secondArrival);
    const residents = (await t.get()).residents;
    expect(residents[1].movement).toMatchObject({ locationLabel: '北岸公寓', status: 'arrived' });
    expect(Math.abs(residents[0].position[0] - residents[1].position[0])).toBeGreaterThan(0.9);
    expect(await t.get()).toMatchObject({ events: expect.arrayContaining([
      expect.objectContaining({ kind: 'MOVE_ARRIVED', locationLabel: '北岸公寓' }),
    ]) });
  } finally { t.close(); }
});

sqliteTest('settles one breakfast sale and lets residents react to price and sales history', async () => {
  const t = city();
  try {
    const seller = await t.claim('阿穗', 'service');
    const buyer = await t.claim('小港', 'citizen');
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const act = (cookie: string, action: object) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const send = async (cookie: string, action: object) => {
      const response = await act(cookie, action);
      expect(response.status, await response.text()).toBe(200);
    };
    const open = { action: 'openStall', quantity: 3, price: 6, minutes: 2 };
    expect((await act('', open)).status).toBe(401);
    expect((await act(seller.cookie, { ...open, quantity: 5 })).status).toBe(400);
    expect((await act(seller.cookie, { ...open, cost: 0 })).status).toBe(400);
    for (let index = 0; index < 3; index++) {
      await send(buyer.cookie, { action: 'startHobby', hobby: 'run', withNpc: false, route: 'plaza' });
      t.advanceTo((await own(buyer.cookie)).hobby.activity.endsAt + 17_000);
      await own(buyer.cookie);
    }
    expect((await own(buyer.cookie)).routine.energy).toBe(34);
    await send(seller.cookie, open);
    const preparing = (await t.get()).life.breakfastStall;
    expect(preparing).toMatchObject({ status: 'travelling', seller: '01', stock: 3 });
    const quote = { stallId: preparing.id, revision: preparing.revision };
    expect((await act(buyer.cookie, { action: 'buyStall', ...quote })).status).toBe(409);
    expect((await act(buyer.cookie, open)).status).toBe(409);
    expect((await own(seller.cookie)).budget.balance).toBe(6);
    expect((await t.get()).life.workplaces.market[0].reserve).toBe(3);
    t.advanceTo(preparing.opensAt);
    expect((await t.get()).life.breakfastStall.status).toBe('open');
    expect((await act(buyer.cookie, { action: 'priceStall', ...quote, price: 2 })).status).toBe(409);
    expect((await act(seller.cookie, { action: 'buyStall', ...quote })).status).toBe(409);
    expect((await act(buyer.cookie, { action: 'buyStall', ...quote })).status).toBe(409);
    await send(buyer.cookie, { action: 'visitStall', stallId: preparing.id });
    const arrival = (await t.get()).residents[1].movement.arrivesAt;
    t.advanceTo(arrival);
    await own(buyer.cookie);
    t.restart();
    const before = readFileSync(t.file);

    await send(buyer.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(buyer.cookie)).routine.next.command).toMatchObject({ action: 'goToMarket', item: 'bread' });
    t.tick();
    expect((await own(buyer.cookie)).market.visit.item).toBe('bread');
    expect((await t.get()).life.breakfastStall.stock).toBe(3);

    t.restart();
    writeFileSync(t.file, before);
    const purchaseId = randomUUID();
    const receiptCommand = { action: 'buyStall', ...quote, requestId: purchaseId };
    const responses = await Promise.all([act(buyer.cookie, receiptCommand), act(buyer.cookie, receiptCommand)]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    const [original, replay] = await Promise.all(responses.map(response => response.json()));
    expect(replay).toEqual(original);
    expect((await t.get()).life.breakfastStall.stock).toBe(2);
    expect((await own(seller.cookie)).budget.balance).toBe(12);
    expect((await own(buyer.cookie)).budget.balance).toBe(6);

    t.restart();
    writeFileSync(t.file, before);
    await send(seller.cookie, { action: 'priceStall', ...quote, price: 3 });
    expect((await act(buyer.cookie, { action: 'buyStall', ...quote })).status).toBe(409);
    await send(buyer.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(buyer.cookie)).routine.next.command).toMatchObject({ action: 'buyStall', stallId: preparing.id });
    const purchase = { ...(await own(buyer.cookie)).routine.next.command, requestId: randomUUID() };
    t.tick();
    let after = await t.get(seller.cookie);
    expect(after.life.breakfastStall.stock).toBe(2);
    expect(after.ownLife.budget.balance).toBe(9);
    expect((await own(buyer.cookie)).budget.balance).toBe(9);
    expect((await own(buyer.cookie)).routine.energy).toBe(60);
    expect((await own(buyer.cookie)).stall.purchase.hungerRecovered).toBeGreaterThan(0);
    expect((await act(buyer.cookie, purchase)).status).toBe(409);
    expect(await t.get()).not.toHaveProperty('life.breakfastStall.revenue');
    expect((await own(buyer.cookie)).stall.report).toBeUndefined();

    await send(seller.cookie, { action: 'setStallAuto', enabled: true });
    await send(seller.cookie, { action: 'setRoutine', enabled: true });
    t.restart();
    t.advanceTo(preparing.closesAt);
    after = await t.get(seller.cookie);
    expect(after.life.breakfastStall).toBeNull();
    expect(after.ownLife.stall.report).toMatchObject({ cost: 6, revenue: 3, balance: -3, sold: 1, quantity: 3, leftover: 2 });
    expect(after.ownLife.stall.suggested).toMatchObject({ action: 'openStall', quantity: 2, price: 3 });
    await send(buyer.cookie, { action: 'setRoutine', enabled: false });
    t.advanceTo(preparing.closesAt + 90_000);
    t.tick();
    expect((await t.get()).life.breakfastStall).toMatchObject({ seller: '01', stock: 2, price: 3 });
    expect((await own(seller.cookie)).budget.balance).toBe(5);
  } finally { t.close(); }
});

sqliteTest('returns unclaimed stall wages and pays a substitute only after serving the full shift', async () => {
  const t = city();
  try {
    const owner = await t.claim('黎禾', 'service');
    const helper = await t.claim('小杉', 'builder');
    const customer = await t.claim('小源', 'citizen');
    const act = (cookie: string, action: object) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const send = async (cookie: string, action: object) => {
      const response = await act(cookie, action);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const balance = async (cookie: string) => (await own(cookie)).budget.balance;
    const stall = async () => (await t.get()).life.breakfastStall;
    for (const profile of [owner, helper, customer]) {
      await send(profile.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
    }
    t.advanceTo(Math.max(...await Promise.all([owner, helper, customer].map(async profile => (await own(profile.cookie)).hobby.activity.endsAt))) + 17_000);
    for (let index = 0; index < 2; index++) {
      await send(owner.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
      t.advanceTo((await own(owner.cookie)).hobby.activity.endsAt + 17_000);
    }
    expect((await own(owner.cookie)).routine.energy).toBe(34);
    await send(owner.cookie, { action: 'openStall', quantity: 3, price: 3, minutes: 2 });
    t.advanceTo((await stall()).opensAt);
    const stallId = (await stall()).id;
    for (const profile of [helper, customer]) await send(profile.cookie, { action: 'visitStall', stallId });
    t.advanceTo(Math.max(...(await t.get()).residents.map((resident: { movement: { arrivesAt: number } }) => resident.movement.arrivesAt)));
    await t.get();
    const publish = { action: 'offerStallCover', stallId, wage: 1, seconds: 30 };
    expect((await act('', publish)).status).toBe(401);
    expect((await act(owner.cookie, { ...publish, wage: 0 })).status).toBe(400);
    expect((await act(owner.cookie, { ...publish, wage: 8 })).status).toBe(409);
    expect((await act(helper.cookie, publish)).status).toBe(409);
    const replayAt = (await t.get()).serverTime;
    t.restart();
    const baseline = readFileSync(t.file);

    await send(owner.cookie, publish);
    const firstOffer = (await stall()).cover;
    expect(await balance(owner.cookie)).toBe(5);
    expect((await act(owner.cookie, { action: 'acceptStallCover', stallId, offerId: firstOffer.id })).status).toBe(409);
    await send(helper.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(helper.cookie)).routine.next.command?.action).not.toBe('acceptStallCover');
    t.tick();
    expect((await stall()).cover.stage).toBe('offered');
    t.advanceTo(firstOffer.expiresAt);
    expect((await stall()).cover.stage).toBe('expired');
    expect((await stall()).operator).toBe('01');
    expect(await balance(owner.cookie)).toBe(6);
    expect(await balance(helper.cookie)).toBe(12);
    expect((await act(helper.cookie, { action: 'acceptStallCover', stallId, offerId: firstOffer.id })).status).toBe(409);
    t.restart();
    expect(await balance(owner.cookie)).toBe(6);
    await send(helper.cookie, { action: 'setRoutine', enabled: false });
    await send(owner.cookie, { action: 'setStallAuto', enabled: true });
    await send(owner.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(owner.cookie)).routine.next.command).toMatchObject({ action: 'offerStallCover', wage: 2 });
    t.tick();
    const retried = (await stall()).cover;
    expect(retried).toMatchObject({ stage: 'offered', wage: 2, seconds: 15 });
    t.advanceTo(retried.expiresAt);
    expect(await balance(owner.cookie)).toBe(6);
    expect((await own(owner.cookie)).routine.next.label).toBe('经营早餐摊');

    t.restart();
    writeFileSync(t.file, baseline);
    t.advanceTo(replayAt);
    await send(owner.cookie, publish);
    const oldOffer = (await stall()).cover;
    await send(owner.cookie, { ...publish, previousOfferId: oldOffer.id, wage: 4 });
    const updated = (await stall()).cover;
    expect(await balance(owner.cookie)).toBe(2);
    expect((await act(helper.cookie, { action: 'acceptStallCover', stallId, offerId: oldOffer.id })).status).toBe(409);
    await send(helper.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(helper.cookie)).routine.next.command).toMatchObject({ action: 'acceptStallCover', offerId: updated.id });
    t.tick();
    const assigned = (await stall()).cover;
    expect(assigned.stage).toBe('travelling');
    expect((await stall()).operator).toBe('01');
    expect(await balance(helper.cookie)).toBe(12);
    expect((await act(customer.cookie, { action: 'acceptStallCover', stallId, offerId: updated.id })).status).toBe(409);
    expect((await act(owner.cookie, { action: 'restHere' })).status).toBe(409);
    expect((await act(owner.cookie, { action: 'cancelStallCover', stallId, offerId: updated.id })).status).toBe(409);
    t.advanceTo(assigned.arrivesAt);
    const handover = await stall();
    expect(handover).toMatchObject({ status: 'open', operator: '02', cover: { stage: 'covering', helper: '02' } });
    expect((await own(owner.cookie)).freeToTravel).toBe(true);
    expect((await own(helper.cookie)).freeToTravel).toBe(false);
    const { key } = await (await t.change({ action: 'issue' }, owner.cookie)).json();
    expect((await t.agent(key, { action: 'moveTo', destination: { place: 'plaza' }, requestId: randomUUID() })).ok).toBe(true);
    await send(customer.cookie, { action: 'buyStall', stallId, revision: handover.revision });
    expect((await stall()).stock).toBe(2);
    expect(await balance(owner.cookie)).toBe(5);
    expect(await balance(helper.cookie)).toBe(12);
    t.restart();
    t.advanceTo(handover.cover.endsAt - 1);
    expect(await balance(helper.cookie)).toBe(12);
    t.advanceTo(handover.cover.endsAt);
    expect(await stall()).toBeNull();
    expect(await balance(helper.cookie)).toBe(16);
    expect(await balance(owner.cookie)).toBe(5);
    expect((await own(owner.cookie)).stall.report).toMatchObject({ cost: 6, revenue: 3, wages: 4, balance: -7 });
    expect((await own(helper.cookie)).stall.coverResult).toMatchObject({ status: 'completed', wage: 4, role: 'helper' });
    expect((await own(customer.cookie)).stall.coverResult).toBeUndefined();
    t.restart();
    expect(await balance(helper.cookie)).toBe(16);
  } finally { t.close(); }
});

sqliteTest('lets a hungry resident eat at full energy while a fed resident goes home to rest', async () => {
  const t = city();
  try {
    const a = await t.claim('岚叶', 'citizen');
    const b = await t.claim('林舟', 'builder');
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const first = await t.get(a.cookie);
    expect(first.ownLife.routine.hunger).toBe(15);
    const run = async () => {
      await send(b.cookie, { action: 'startHobby', hobby: 'run', route: 'plaza', withNpc: false });
      t.advanceTo((await own(b.cookie)).hobby.activity.endsAt + 17_000);
      await own(b.cookie);
    };
    for (let i = 0; i < 4; i++) await run();
    expect((await own(b.cookie)).routine.energy).toBe(12);
    expect((await own(b.cookie)).routine.mood).toMatchObject({ kind: 'pleased', reason: expect.stringContaining('跑') });
    await send(b.cookie, { action: 'goToMarket', item: 'bread' });
    const meal = (await own(b.cookie)).market.visit;
    t.advanceTo(meal.arrivesAt);
    await send(b.cookie, { action: 'marketSupply', choice: 'take', visitId: meal.id, revision: meal.revision });
    expect((await own(b.cookie)).routine.hunger).toBeLessThan(20);
    await run();
    await send(b.cookie, { action: 'rentHome', homeId: 'garden' });
    const walk = (await t.get()).residents[1].movement;
    t.advanceTo(Math.max(walk.arrivesAt + 100, first.serverTime + 400_000));
    expect((await own(a.cookie)).routine).toMatchObject({ energy: 100, hunger: expect.any(Number) });
    expect((await own(a.cookie)).routine.hunger).toBeGreaterThanOrEqual(55);
    expect((await own(b.cookie)).routine.energy).toBe(16);
    expect((await own(b.cookie)).routine.hunger).toBeLessThan(55);
    expect((await t.get()).life).not.toHaveProperty('routines');

    await send(a.cookie, { action: 'setRoutine', enabled: true });
    await send(b.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(a.cookie)).routine.next).toMatchObject({
      reason: expect.stringContaining('饿'), command: { action: 'goToMarket', item: 'bread' },
    });
    expect((await own(b.cookie)).routine.next.command).toMatchObject({ action: 'restAtHome' });
    t.tick();
    const mealTrip = (await own(a.cookie)).market.visit;
    const rest = (await own(b.cookie)).housing.rest;
    t.advanceTo(mealTrip.arrivesAt);
    const beforeMeal = (await own(a.cookie)).routine.hunger;
    const forged = await t.change({ requestId: randomUUID(), action: 'marketSupply', choice: 'take', visitId: mealTrip.id,
      revision: mealTrip.revision, hungerRecovered: 100 }, a.cookie);
    expect(forged.status).toBe(400);
    t.tick();
    expect((await own(a.cookie)).routine).toMatchObject({ energy: 100, hunger: beforeMeal - 45 });
    expect((await own(a.cookie)).market.visit).toMatchObject({ hungerRecovered: 45, paid: 4 });
    t.advanceTo(Math.max(rest.endsAt, mealTrip.arrivesAt));
    expect((await own(b.cookie)).routine.energy).toBe(81);
    const settled = (await own(a.cookie)).routine.hunger;
    t.restart();
    expect((await own(a.cookie)).routine.hunger).toBe(settled);
  } finally { t.close(); }
});

sqliteTest('exchanges leisure plans when two otherwise identical residents swap their social style', async () => {
  const t = city();
  try {
    const create = async (name: string, socialStyle: string) => {
      const response = await t.change({ action: 'claim', name, avatar: 'citizen', hobby: 'run', socialStyle });
      expect(response.status).toBe(201);
      return cookieFrom(response);
    };
    expect((await t.change({ action: 'claim', name: '试跑', avatar: 'citizen', hobby: 'run', socialStyle: 'forced' })).status).toBe(400);
    const a = await create('松雪', 'solo');
    const b = await create('晨光', 'social');
    const act = (cookie: string, command: object) => t.change({ requestId: randomUUID(), ...command }, cookie);
    const send = async (cookie: string, command: object) => {
      const response = await act(cookie, command);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const expectPlans = async (solo: string, social: string) => {
      const alone = await own(solo), together = await own(social);
      expect(alone.routine.energy).toBe(together.routine.energy);
      expect(alone.routine.hunger).toBe(together.routine.hunger);
      expect(alone.hobby.socialStyle).toBe('solo');
      expect(together.hobby.socialStyle).toBe('social');
      expect(alone.routine.next).toMatchObject({ reason: expect.stringContaining('偏爱独处'),
        command: { action: 'startHobby', hobby: 'run', withNpc: false } });
      expect(together.routine.next).toMatchObject({ reason: expect.stringContaining('喜欢结伴'),
        command: { action: 'inviteHobby' } });
    };

    expect((await t.get()).life.hobbies).not.toHaveProperty('profiles');
    expect((await act('', { action: 'setSocialStyle', socialStyle: 'solo' })).status).toBe(401);
    expect((await act(a, { action: 'setSocialStyle', socialStyle: 'social', residentId: '02' })).status).toBe(400);
    for (const cookie of [a,b]) await send(cookie, { action: 'rentHome', homeId: 'garden' });
    const arrivals = (await t.get()).residents.map((r: { movement: { arrivesAt: number } }) => r.movement.arrivesAt);
    t.advanceTo(Math.max(...arrivals));
    for (const cookie of [a,b]) await send(cookie, { action: 'setRoutine', enabled: true });
    await expectPlans(a,b);
    const replayAt = (await t.get()).serverTime;
    t.restart();
    const baseline = readFileSync(t.file);
    await t.get();
    t.tick();
    expect((await own(a)).hobby.activity).toMatchObject({ hobby: 'run' });
    expect((await own(b)).hobbyMeetups.plans[0]).toMatchObject({ from: '02', to: '01' });

    t.restart();
    writeFileSync(t.file, baseline);
    t.advanceTo(replayAt);
    await send(a, { action: 'setSocialStyle', socialStyle: 'social' });
    await send(b, { action: 'setSocialStyle', socialStyle: 'solo' });
    t.restart();
    await expectPlans(b,a);
    const invitation = (await own(a)).routine.next.command;
    await send(a, invitation);
    const offer = (await own(b)).hobbyMeetups.plans[0];
    await send(b, { action: 'replyHobby', decision: 'decline', offerId: offer.id, revision: offer.revision });
    expect((await own(a)).routine.next).toMatchObject({ reason: expect.stringContaining('先独自'),
      command: { action: 'startHobby', withNpc: false } });
    expect((await own(b)).hobbyMeetups.plans[0].status).toBe('declined');
    const { key } = await (await t.change({ action: 'issue' }, a)).json();
    expect((await t.agent(key, { action: 'setSocialStyle', socialStyle: 'solo', requestId: randomUUID() })).status).toBe(401);
    expect((await own(a)).hobby.socialStyle).toBe('social');
  } finally { t.close(); }
});

sqliteTest('settles real breakfast profit before it can pay a personal rent goal', async () => {
  const t = city();
  try {
    const a = await t.claim('禾心', 'service');
    const b = await t.claim('小汐', 'citizen');
    const act = (cookie: string, action: object) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const send = async (cookie: string, action: object) => {
      const response = await act(cookie, action);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    expect((await act('', { action: 'setLifeGoal', goal: 'rent' })).status).toBe(401);
    expect((await act(a.cookie, { action: 'setLifeGoal', goal: 'rent', reserved: 99 })).status).toBe(400);
    await send(a.cookie, { action: 'setLifeGoal', goal: 'rent' });
    expect((await t.get()).life).not.toHaveProperty('goal');
    expect((await own(a.cookie)).goal).toMatchObject({ current: 'rent', rent: { reserved: 0 } });
    await send(b.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
    t.advanceTo((await own(b.cookie)).hobby.activity.endsAt);
    await send(a.cookie, { action: 'openStall', quantity: 1, price: 5, minutes: 2 });
    const initial = (await t.get()).life.breakfastStall;
    t.advanceTo(initial.opensAt);
    await send(b.cookie, { action: 'visitStall', stallId: initial.id });
    const arrived = (await t.get()).residents[1].movement.arrivesAt;
    t.advanceTo(arrived);
    t.restart();
    const beforeSale = readFileSync(t.file);

    await send(a.cookie, { action: 'priceStall', stallId: initial.id, revision: initial.revision, price: 2 });
    const cheaper = (await t.get()).life.breakfastStall;
    await send(b.cookie, { action: 'buyStall', stallId: cheaper.id, revision: cheaper.revision });
    t.advanceTo(cheaper.closesAt);
    const even = await own(a.cookie);
    expect(even.stall.report.balance).toBe(0);
    expect(even.goal.rent.reserved).toBe(0);
    expect(even.budget.balance).toBe(12);

    t.restart();
    writeFileSync(t.file, beforeSale);
    t.advanceTo(arrived);
    const pay = { action: 'buyStall', stallId: initial.id, revision: initial.revision, requestId: randomUUID() };
    await send(b.cookie, pay);
    await send(b.cookie, pay);
    expect((await own(b.cookie)).budget.balance).toBe(7);
    expect((await own(a.cookie)).budget.balance).toBe(10);
    expect((await own(a.cookie)).goal.rent.reserved).toBe(0);
    const final = (await t.get()).life.breakfastStall;
    await send(a.cookie, { action: 'closeStall', stallId: final.id, revision: final.revision });
    const settled = await own(a.cookie);
    expect(settled.stall.report.balance).toBe(3);
    expect(settled.budget.balance).toBe(12);
    expect(settled.goal.rent.reserved).toBe(3);
    expect(settled.goal.rent.paid).toBeUndefined();

    t.restart();
    const baseline = readFileSync(t.file);
    await send(a.cookie, { action: 'setLifeGoal', goal: 'none' });
    expect((await own(a.cookie)).budget.balance).toBe(15);
    expect((await own(a.cookie)).goal.rent.reserved).toBe(0);
    t.restart();
    writeFileSync(t.file, baseline);
    await send(a.cookie, { action: 'setRoutine', enabled: true });
    expect((await own(a.cookie)).routine.next).toMatchObject({ reason: expect.stringContaining('经营盈利'),
      command: { action: 'rentHome', homeId: 'garden' } });
    t.tick();
    const paid = await own(a.cookie);
    expect(paid.housing.lease.homeId).toBe('garden');
    expect(paid.goal.rent).toMatchObject({ reserved: 0, paid: { homeId: 'garden', amount: 3 } });
    expect(paid.budget.balance).toBe(12);
    t.restart();
    expect((await own(a.cookie)).goal.rent).toEqual(paid.goal.rent);
    expect((await own(b.cookie)).goal.rent.paid).toBeUndefined();
  } finally { t.close(); }
});

sqliteTest('swaps goal-driven choices and confirms a fixed running partner after two actual outings', async () => {
  const t = city();
  try {
    const a = await t.claim('晨星', 'citizen', 'run');
    const b = await t.claim('嘉树', 'builder', 'run');
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    for (const { cookie } of [a,b]) {
      await send(cookie, { action: 'rentHome', homeId: 'garden' });
      await send(cookie, { action: 'setStallAuto', enabled: true });
    }
    const times = (await t.get()).residents.map((r: { movement: { arrivesAt: number } }) => r.movement.arrivesAt);
    t.advanceTo(Math.max(...times));
    for (const { cookie } of [a,b]) await send(cookie, { action: 'setRoutine', enabled: true });
    const compare = async (runner: string, trader: string) => {
      await send(runner, { action: 'setLifeGoal', goal: 'runningBuddy' });
      await send(trader, { action: 'setLifeGoal', goal: 'rent' });
      const running = await own(runner), trading = await own(trader);
      expect(running.routine.energy).toBe(trading.routine.energy);
      expect(running.routine.hunger).toBe(trading.routine.hunger);
      expect(running.budget.balance).toBe(trading.budget.balance);
      expect(running.routine.next.command.action).toBe('inviteHobby');
      expect(trading.routine.next.command.action).toBe('openStall');
    };
    await compare(b.cookie, a.cookie);
    await compare(a.cookie, b.cookie);

    const completeOuting = async () => {
      const next = (await own(a.cookie)).routine.next;
      expect(next.command.action).toBe('inviteHobby');
      await send(a.cookie, next.command);
      let plan = (await own(b.cookie)).hobbyMeetups.plans.at(-1);
      expect((await own(a.cookie)).goal.running.runs['02'] ?? 0).toBeLessThan(2);
      await send(b.cookie, { action: 'replyHobby', offerId: plan.id, revision: plan.revision, decision: 'accept' });
      plan = (await own(a.cookie)).hobbyMeetups.plans.at(-1);
      for (const { cookie } of [a,b]) await send(cookie, { action: 'attendHobby', offerId: plan.id, revision: plan.revision });
      const arrivals = (await t.get()).residents.map((r: { movement: { arrivesAt: number } }) => r.movement.arrivesAt);
      t.advanceTo(Math.max(...arrivals));
      const active = (await own(a.cookie)).hobbyMeetups.plans.at(-1);
      expect(active.status).toBe('active');
      t.advanceTo(active.endsAt);
      return (await own(a.cookie)).hobbyMeetups.plans.at(-1).closedAt;
    };
    const first = await completeOuting();
    expect((await own(a.cookie)).goal.running).toMatchObject({ runs: { '02': 1 } });
    expect((await own(a.cookie)).goal.running.buddy).toBeUndefined();
    t.restart();
    t.advanceTo(first + 60_001);
    expect((await own(a.cookie)).routine.next.reason).toContain('再约');
    await completeOuting();
    expect((await own(a.cookie)).goal.running).toMatchObject({ runs: { '02': 2 }, buddy: { peer: '02' } });
    expect((await own(b.cookie)).hobbyMeetups.memories['01'].completed).toBe(2);
    t.restart();
    expect((await own(a.cookie)).goal.running.runs['02']).toBe(2);
  } finally { t.close(); }
});

sqliteTest('unlocks broader market duties only after two productive shifts settle', async () => {
  const t = city();
  try {
    const a = await t.claim('小林', 'service');
    const b = await t.claim('清和', 'citizen');
    const act = (action: object, cookie = a.cookie) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const send = async (action: object, cookie = a.cookie) => {
      const response = await act(action, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const once = async () => (await t.get(a.cookie)).ownLife;
    const restock = (item: string) => ({ action: 'workShift', task: { kind: 'market', item } });
    await send({ action: 'applyJob', jobId: 'market' });
    expect((await act({ action: 'switchJob', jobId: 'pier' }, b.cookie)).status).toBe(409);
    expect((await act({ action: 'switchJob', jobId: 'pier', residentId: '02' })).status).toBe(400);

    const start = async () => {
      await send({ action: 'startShift' });
      const shift = (await t.get()).life.careers['01'].shift;
      expect((await act({ action: 'switchJob', jobId: 'pier' })).status).toBe(409);
      t.advanceTo(shift.arrivesAt);
      return shift;
    };
    const end = async (endsAt: number) => {
      t.advanceTo(endsAt + 35_000);
      return once();
    };

    const idle = await start();
    expect((await end(idle.endsAt)).careerDevelopment.marketShifts).toBe(0);
    const first = await start();
    await send(restock('fruit'));
    expect((await act(restock('bread'))).status).toBe(409);
    expect((await end(first.endsAt)).careerDevelopment.marketShifts).toBe(1);

    const second = await start();
    await send(restock('postcards'));
    expect((await once()).careerDevelopment.marketShifts).toBe(1);
    await end(second.endsAt);
    t.restart();
    expect((await once()).careerDevelopment.marketShifts).toBe(2);
    expect((await t.get(b.cookie)).ownLife.careerDevelopment.marketShifts).toBe(0);

    t.advanceTo(second.endsAt + 150_000);
    const skilled = await start();
    await send(restock('bread'));
    await send(restock('postcards'));
    expect((await act(restock('postcards'))).status).toBe(409);
    expect((await t.get()).life.careers['01'].shift.tasksDone).toBe(2);
    await end(skilled.endsAt);
    expect((await once()).budget.balance).toBe(42);
  } finally { t.close(); }
});

sqliteTest('keeps the local job and switches the distant worker to a better commute without losing experience', async () => {
  const t = city();
  try {
    const a = await t.claim('远山', 'citizen', 'photo');
    const b = await t.claim('白露', 'researcher', 'photo');
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    for (const { cookie } of [a,b]) {
      await send(cookie, { action: 'applyJob', jobId: 'works' });
      await send(cookie, { action: 'startShift' });
    }
    const careers = (await t.get()).life.careers;
    const lastShift = Math.max(careers['01'].shift.endsAt, careers['02'].shift.endsAt);
    t.advanceTo(lastShift);
    await send(a.cookie, { action: 'rentHome', homeId: 'garden' });
    await send(b.cookie, { action: 'rentHome', homeId: 'north' });
    const workDue = lastShift + 180_000;
    t.advanceTo(workDue);
    for (const { cookie } of [a,b]) await send(cookie, { action: 'setRoutine', enabled: true });
    const near = await own(a.cookie);
    const far = await own(b.cookie);
    expect(near.routine.next.command.action).toBe('startShift');
    expect(far.routine.next).toMatchObject({ command: { action: 'switchJob', jobId: 'pier' }, reason: expect.stringMatching(/通勤.*秒/) });
    expect(far.careerDevelopment.commute.pier).toBeLessThan(far.careerDevelopment.commute.works);
    t.tick();
    expect((await t.get()).life.careers['01'].jobId).toBe('works');
    expect((await t.get()).life.careers['02'].jobId).toBe('pier');
    expect((await own(b.cookie)).experience.works).toBe(1);
    expect((await own(b.cookie)).routine.entries.some(entry => entry.reason?.includes('单程通勤'))).toBe(true);
    t.restart();
    expect((await t.get()).life.careers['02'].jobId).toBe('pier');
    expect((await own(b.cookie)).experience.works).toBe(1);
  } finally { t.close(); }
});

sqliteTest('meets and greets a different neighbor after changing only the new residence', async () => {
  const t = city();
  try {
    const a = await t.claim('小岛', 'citizen');
    const b = await t.claim('庭月', 'researcher');
    const c = await t.claim('灯海', 'service');
    const send = async (cookie: string, action: object) => {
      const response = await t.change({ requestId: randomUUID(), ...action }, cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    await send(b.cookie, { action: 'rentHome', homeId: 'garden' });
    await send(c.cookie, { action: 'rentHome', homeId: 'north' });
    const start = Math.max(...(await t.get()).residents.filter(r => r.movement).map(r => r.movement.arrivesAt));
    t.advanceTo(start);
    await t.get();
    t.restart();
    const baseline = readFileSync(t.file);

    for (const [homeId, target, stranger] of [['garden', '02', 'P3'], ['north', 'P3', '02']] as const) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(start);
      await send(a.cookie, { action: 'rentHome', homeId });
      t.advanceTo((await t.get()).residents[0].movement.arrivesAt);
      await send(a.cookie, { action: 'setRoutine', enabled: true });
      const before = await own(a.cookie);
      expect(before).toBeDefined();
      expect(before.neighbors[target]).toMatchObject({ first: { place: homeId }, greeted: false });
      expect(before.neighbors[stranger]).toBeUndefined();
      expect((await t.get()).life).not.toHaveProperty('neighbors');
      expect(before.routine.next.command).toMatchObject({ action: 'socialOffer', verb: 'greet', target });
      t.tick();
      expect((await own(a.cookie)).neighbors[target].greeted).toBe(true);
      const peer = target === '02' ? b : c;
      await send(a.cookie, { action: 'peerTalk', target, text: '你也住在这里吗？' });
      const line = (await own(peer.cookie)).conversations.at(-1);
      await send(peer.cookie, { action: 'peerTalk', target: '01', replyTo: line.id, text: '嗯，我刚搬来不久。' });
      t.restart();
      expect((await own(a.cookie)).neighbors[target]).toMatchObject({ first: { place: homeId }, talkedAt: expect.any(Number) });
      expect((await own(target === '02' ? c.cookie : b.cookie)).neighbors['01']).toBeUndefined();
    }
  } finally { t.close(); }
});

sqliteTest('asks the resident who actually covered before, scopes the offer, and refunds a decline once', async () => {
  const t = city();
  try {
    const a = await t.claim('棠禾', 'service');
    const b = await t.claim('青果', 'builder');
    const c = await t.claim('小川', 'citizen');
    const act = (cookie: string, action: object) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const send = async (cookie: string, action: object) => {
      const response = await act(cookie, action);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const stall = async () => (await t.get()).life.breakfastStall;
    const open = async () => {
      await send(a.cookie, { action: 'openStall', quantity: 1, price: 3, minutes: 2 });
      t.advanceTo((await stall()).opensAt);
      return (await stall()).id;
    };
    for (const who of [a, b, c]) await send(who.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
    t.advanceTo(Math.max(...await Promise.all([a,b,c].map(async who => (await own(who.cookie)).hobby.activity.endsAt))) + 17_000);
    const first = await open();
    for (const who of [b,c]) await send(who.cookie, { action: 'visitStall', stallId: first });
    t.advanceTo(Math.max(...(await t.get()).residents.map(r => r.movement.arrivesAt)));
    await send(a.cookie, { action: 'offerStallCover', stallId: first, wage: 4, seconds: 15 });
    await send(b.cookie, { action: 'acceptStallCover', stallId: first, offerId: (await stall()).cover.id });
    expect((await own(a.cookie)).neighbors['02']?.coveredForMe ?? 0).toBe(0);
    t.advanceTo((await stall()).cover.endsAt);
    expect((await stall())).toBeNull();
    expect((await own(a.cookie)).neighbors['02'].coveredForMe).toBe(1);
    expect((await own(b.cookie)).neighbors['01'].coveredForThem).toBe(1);
    expect((await own(c.cookie)).neighbors['01']?.coveredForMe ?? 0).toBe(0);
    for (let i = 0; i < 2; i++) {
      await send(a.cookie, { action: 'startHobby', hobby: 'run', withNpc: false });
      t.advanceTo((await own(a.cookie)).hobby.activity.endsAt + 17_000);
    }
    const second = await open();
    await send(a.cookie, { action: 'setStallAuto', enabled: true });
    await send(a.cookie, { action: 'setRoutine', enabled: true });
    const before = await own(a.cookie);
    expect(before.routine.next).toMatchObject({ command: { action: 'offerStallCover', target: '02', stallId: second },
      reason: expect.stringContaining('代过班') });
    t.tick();
    const posted = await own(a.cookie);
    const directed = (await own(b.cookie)).stall.coverage.decline;
    expect(directed).toMatchObject({ action: 'declineStallCover', stallId: second });
    expect((await stall()).cover).toBeUndefined();
    expect((await own(c.cookie)).stall.coverage.accept).toBeUndefined();
    expect((await act(c.cookie, { ...directed, action: 'acceptStallCover' })).status).toBe(409);
    expect((await act(c.cookie, directed)).status).toBe(409);
    const decline = { ...directed, requestId: randomUUID() };
    await send(b.cookie, decline);
    await send(b.cookie, decline);
    const after = await own(a.cookie);
    expect(after.stall.coverResult).toMatchObject({ status: 'declined', partner: '02' });
    expect(after.budget.balance).toBe(before.budget.balance);
    expect(posted.budget.balance).toBeLessThan(before.budget.balance);
    expect(after.neighbors['02'].coveredForMe).toBe(1);
    expect(after.routine.next.command).toMatchObject({ action: 'offerStallCover' });
    expect(after.routine.next.command.target).toBeUndefined();
    t.restart();
    expect((await own(a.cookie)).neighbors['02'].coveredForMe).toBe(1);
    expect((await own(a.cookie)).budget.balance).toBe(before.budget.balance);
  } finally { t.close(); }
});

sqliteTest('lets two stores trade concurrently and changes the shopper and next opening from actual prices and sales', async () => {
  const t = city();
  try {
    const a = await t.claim('晴川', 'service');
    const b = await t.claim('山橙', 'builder');
    const c = await t.claim('阿湾', 'citizen');
    const act = (cookie: string, action: object) => t.change({ requestId: randomUUID(), ...action }, cookie);
    const send = async (cookie: string, action: object) => {
      const response = await act(cookie, action);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const shops = async () => (await t.get()).life.storefronts;
    for (let i = 0; i < 5; i++) {
      await send(c.cookie, { action: 'startHobby', hobby: 'run', route: 'plaza', withNpc: false });
      t.advanceTo((await own(c.cookie)).hobby.activity.endsAt + 17_000);
    }
    expect((await own(c.cookie)).routine.energy).toBe(0);
    const open = { action: 'openStall', quantity: 1, minutes: 2 };
    await send(a.cookie, { ...open, site: 'market', item: 'bread', price: 2 });
    expect((await act(b.cookie, { ...open, site: 'market', item: 'fruit', price: 3 })).status).toBe(409);
    expect((await act(b.cookie, { ...open, site: 'plaza', item: 'fruit', price: 3, cost: 0 })).status).toBe(400);
    await send(b.cookie, { ...open, site: 'plaza', item: 'fruit', price: 3 });
    const start = Math.max((await shops()).market.opensAt, (await shops()).plaza.opensAt);
    t.advanceTo(start);
    const original = await shops();
    expect(original).toMatchObject({
      market: { seller: '01', status: 'open', item: 'bread', stock: 1 },
      plaza: { seller: '02', status: 'open', item: 'fruit', stock: 1 },
    });
    expect((await own(a.cookie)).budget.balance).toBe(10);
    expect((await own(b.cookie)).budget.balance).toBe(9);
    expect((await act(a.cookie, { action: 'closeStall', stallId: original.plaza.id, revision: 1 })).status).toBe(409);
    expect((await act(c.cookie, { action: 'buyStall', stallId: original.market.id, revision: 1 })).status).toBe(409);
    await send(c.cookie, { action: 'setRoutine', enabled: true });
    const next = async () => (await own(c.cookie)).routine.next;
    const changePrice = (price: number) => send(a.cookie, { action: 'priceStall', stallId: original.market.id, revision: 1, price });
    expect((await next()).command.stallId).toBe(original.market.id);
    t.restart();
    const baseline = readFileSync(t.file);

    await changePrice(8);
    expect((await next()).command.stallId).toBe(original.plaza.id);
    t.tick();
    const redirected = (await t.get()).residents.find(r => r.residentId === 'P3').movement;
    expect(redirected.locationLabel).toBe('广场摊位');
    t.advanceTo(redirected.arrivesAt);
    await send(c.cookie, (await next()).command);
    expect((await own(c.cookie)).stall.purchase).toMatchObject({ item: 'fruit', site: 'plaza', paid: 3, recovered: 34 });
    expect((await shops()).market.stock).toBe(1);
    expect((await shops()).plaza.stock).toBe(0);
    t.restart();
    writeFileSync(t.file, baseline);
    t.advanceTo(start);
    const order = (await next()).command;
    expect(order).toMatchObject({ action: 'visitStall', stallId: original.market.id });
    t.tick();
    const trip = (await t.get()).residents.find(r => r.residentId === 'P3').movement;
    expect(trip.locationLabel).toBe('早餐摊');
    t.advanceTo(trip.arrivesAt);
    const buy = (await next()).command;
    expect(buy).toMatchObject({ action: 'buyStall', stallId: original.market.id });
    expect((await act(c.cookie, { ...buy, revision: 0 })).status).toBe(400);
    const once = { ...buy, requestId: randomUUID() };
    await send(c.cookie, once);
    await send(c.cookie, once);
    expect((await shops()).market.stock).toBe(0);
    expect((await shops()).plaza.stock).toBe(1);
    expect((await own(c.cookie)).budget.balance).toBe(10);
    expect((await own(a.cookie)).budget.balance).toBe(12);
    expect((await next()).command.stallId).toBe(original.plaza.id);
    await send(a.cookie, { action: 'closeStall', stallId: original.market.id, revision: 2 });
    t.advanceTo(original.plaza.closesAt + 90_000);
    const seller = await own(a.cookie);
    const unsold = await own(b.cookie);
    expect(seller.stall.report).toMatchObject({ sold: 1, revenue: 2, balance: 0, site: 'market' });
    expect(unsold.stall.report).toMatchObject({ sold: 0, revenue: 0, balance: -3, item: 'fruit', site: 'plaza' });
    await send(b.cookie, { action: 'setStallAuto', enabled: true });
    expect((await own(b.cookie)).storeOpening).toMatchObject({ site: 'market', item: 'fruit', quantity: 1 });

    await send(a.cookie, { ...open, site: 'market', item: 'bread', price: 2 });
    const reopened = (await shops()).market;
    t.advanceTo(reopened.opensAt);
    await send(c.cookie, { action: 'buyStall', stallId: reopened.id, revision: reopened.revision });
    await send(a.cookie, { action: 'closeStall', stallId: reopened.id, revision: 2 });
    expect((await own(a.cookie)).stall.report.returning).toBe(1);
    t.restart();
    expect((await own(a.cookie)).stall.report.sold).toBe(1);
    expect((await own(b.cookie)).stall.report.leftover).toBe(1);
    expect(await shops()).toEqual({ market: null, plaza: null });
  } finally { t.close(); }
});

sqliteTest('uses free time between shifts with no chosen hobby or life goal', async () => {
  const t = city();
  try {
    const a = await t.claim('小路', 'citizen');
    t.advanceTo((await t.get()).serverTime + 900_000);
    const send = async (action: object) => {
      const result = await t.change({ requestId: randomUUID(), ...action }, a.cookie);
      expect(result.status, await result.text()).toBe(200);
    };
    await send({ action: 'applyJob', jobId: 'works' });
    await send({ action: 'startShift' });
    const shift = (await t.get()).life.careers['01'].shift;
    t.advanceTo(shift.endsAt);
    await send({ action: 'goToMarket', item: 'bread' });
    const own = async () => (await t.get(a.cookie)).ownLife;
    const visit = (await own()).market.visit;
    const idleAt = visit.arrivesAt;
    t.advanceTo(idleAt);
    await send({ action: 'marketSupply', choice: 'take', visitId: visit.id, revision: visit.revision });
    await send({ action: 'setRoutine', enabled: true });
    expect((await own()).routine.hunger).toBeGreaterThanOrEqual(55);
    expect((await own()).hobby.preference).toBeUndefined();
    expect((await own()).goal.current).toBe('none');
    t.advanceTo(idleAt + 12_001);
    const { next } = (await own()).routine;
    expect(next.command.action).toMatch(/^(moveTo|startHobby)$/);
    expect(next.command.hobby).not.toBe('run');
    expect(next.reason).toMatch(/空档/);
    t.tick();
    const moving = (await t.get()).residents.find(r => r.residentId === '01').movement;
    expect(moving.startedAt).toBeGreaterThan(shift.endsAt);
    expect(moving.arrivesAt).toBeLessThan(shift.endsAt + 180_000);
    const events = (await t.get()).events.length;
    t.tick();
    expect((await t.get()).events.length).toBe(events);
    t.restart();
    expect((await own()).routine.entries.some(entry => entry.reason?.includes('空档'))).toBe(true);
  } finally { t.close(); }
});

sqliteTest('answers a status question during work and gives an actionable private reply to a free-time suggestion', async () => {
  const t = city();
  try {
    const a = await t.claim('禾光', 'builder');
    const b = await t.claim('小舟', 'citizen');
    const send = async (action: object) => {
      const body = 'noteId' in action ? action : { requestId: randomUUID(), ...action };
      const response = await t.change(body, a.cookie);
      const data = await response.json();
      expect(response.status, JSON.stringify(data)).toBe(200);
      return data;
    };
    const notes = async () => (await t.get(a.cookie)).ownNotes;
    await send({ action: 'applyJob', jobId: 'works' });
    await send({ action: 'startShift' });
    const shift = (await t.get()).life.careers['01'].shift;
    t.advanceTo(shift.arrivesAt + 100);
    const question = await send({ action: 'submitPlayerNote', noteId: randomUUID(), text: '你在干嘛？' });
    t.tick();
    expect((await notes()).at(-1)).toMatchObject({ id: question.id, status: 'answered', reason: expect.stringContaining('值班') });
    expect((await t.get()).life.careers['01'].shift.stage).toBe('working');
    expect((await t.get(b.cookie)).ownNotes).toEqual([]);
    const before = (await t.get()).events.length;
    await send({ action: 'setRoutine', enabled: true });
    const during = await send({ action: 'submitPlayerNote', noteId: randomUUID(), text: '去逛逛' });
    t.tick();
    expect((await notes()).at(-1)).toMatchObject({ id: during.id, status: 'skipped', reason: expect.stringContaining('值班') });
    expect((await t.get()).events.length).toBe(before);

    t.advanceTo(shift.endsAt + 20_000);
    const after = await send({ action: 'submitPlayerNote', noteId: randomUUID(), text: '去逛逛' });
    t.tick();
    expect((await notes()).at(-1)).toMatchObject({ id: after.id, status: 'adopted', activityLabel: expect.any(String) });
    expect((await t.get()).events.some(event => event.residentId === '01' && event.kind === 'MOVE_STARTED'
      && event.happenedAt >= shift.endsAt)).toBe(true);
    t.restart();
    expect((await notes()).at(-1).status).toBe('adopted');
  } finally { t.close(); }
});

type InvitationView = import('../src/lib/shared-pilot-hobby-meetups').MeetupView;
sqliteTest('changes an invitation decision after work has ended when the resident needs to recover', async () => {
  const t = city();
  try {
    const a = await t.claim('青禾', 'citizen', 'run');
    const b = await t.claim('远山', 'builder', 'run');
    const send = async (player: typeof a, action: string, fields = {}) => {
      const response = await t.change({ action, requestId: randomUUID(), ...fields }, player.cookie);
      expect(response.status, await response.text()).toBe(200);
    };
    const own = async () => (await t.get(a.cookie)).ownLife;
    const { key } = await (await t.change({ action: 'issue' }, b.cookie)).json();
    const meet = await t.agent(key, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'plaza' } });
    const begin = (await meet.json()).arrivesAt;
    t.advanceTo(begin);
    await t.get();
    t.restart();
    const baseline = readFileSync(t.file);
    for (const tired of [false, true]) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(begin);
      if (tired) {
        for (let index = 0; index < 2; index++) {
          await send(a, 'startHobby', { hobby: 'run', withNpc: false, route: 'plaza' });
          t.advanceTo((await own()).hobby.activity.endsAt + 17_000);
        }
        await send(a, 'applyJob', { jobId: 'market' });
        await send(a, 'startShift');
        t.advanceTo((await t.get()).life.careers['01'].shift.endsAt);
      }
      await send(b, 'inviteHobby', { target: '01', outing: 'shore-run' });
      await send(a, 'setRoutine', { enabled: true });
      const before = await own();
      expect(before.freeToTravel).toBe(true);
      expect(before.routine.energy).toBe(tired ? 24 : 100);
      expect(before.routine.next.command).toMatchObject({ action: 'replyHobby', decision: tired ? 'later' : 'accept' });
      t.tick();
      const after = await own();
      expect(after.hobbyMeetups.plans[0]).toMatchObject(tired
        ? { rescheduledBy: '01', rescheduleReason: '精力偏低，想先休息' } : { status: 'agreed' });
      if (tired) {
        t.tick();
        expect((await own()).routine.restUntil).toBeGreaterThan(before.hobbyMeetups.plans[0].createdAt);
      }
    }
  } finally { t.close(); }
});

for (const variant of [
  { names: ['初晴', '望舒'], hobby: 'photo', outing: 'plaza-photo', job: 'market' },
  { names: ['麦冬', '小满'], hobby: 'run', outing: 'shore-run', job: 'pier' },
] as const) sqliteTest('replays the same two-player city with and without a shift: ' + variant.outing, async () => {
  const t = city();
  try {
    const a = await t.claim(variant.names[0], 'creator-male', variant.hobby);
    const b = await t.claim(variant.names[1], 'builder');
    const send = async (cookie: string, command: object) => {
      const r = await t.change({ requestId: randomUUID(), ...command }, cookie);
      const data = await r.json();
      expect(r.status, JSON.stringify(data)).toBe(200);
      return data;
    };
    const own = async (cookie: string) => (await t.get(cookie)).ownLife;
    const plans = async (cookie: string): Promise<InvitationView> => (await own(cookie)).hobbyMeetups;
    await send(b.cookie, { action: 'setHobby', hobby: variant.hobby, auto: false });
    const observer = variant.hobby === 'photo' ? await t.claim('路过的居民', 'citizen') : undefined;
    const key = (await (await t.change({ action: 'issue' }, b.cookie)).json()).key;
    const arrival = await t.agent(key, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'plaza' } });
    expect(arrival.ok).toBe(true);
    const start = (await arrival.json()).arrivesAt;
    t.advanceTo(start);
    expect((await plans(a.cookie)).options.some(o => o.command.action === 'inviteHobby' && o.command.target === '02')).toBe(true);
    t.restart();
    const baseline = readFileSync(t.file);
    for (const shift of [false,true]) {
      t.restart();
      writeFileSync(t.file, baseline);
      t.advanceTo(start);
      const { offerId } = await send(a.cookie, { action: 'inviteHobby', target: '02', outing: variant.outing });
      if (shift) {
        await send(b.cookie, { action: 'applyJob', jobId: variant.job });
        await send(b.cookie, { action: 'startShift' });
      }
      const suggestion = (await plans(b.cookie)).options.find(o => o.preferred)!;
      expect(suggestion.command).toMatchObject({ action: 'replyHobby', decision: shift ? 'later' : 'accept', offerId });
      const available = model.modelChoices(await (await t.agent(key)).json());
      expect(available.some(choice => choice.command?.action === 'replyHobby')).toBe(true);
      if (shift) {
        expect((await own(b.cookie)).tradeoff).toMatchObject({ peer: '01', outing: variant.outing });
        expect((await t.change({ action: 'revoke' }, b.cookie)).ok).toBe(true);
        const noteId = randomUUID();
        expect((await t.change({ action: 'submitPlayerNote', noteId, text: '下班后再赴约' }, b.cookie)).ok).toBe(true);
        t.tick();
        expect((await t.get(b.cookie)).ownNotes).toContainEqual(expect.objectContaining({ id: noteId, status: 'adopted' }));
        expect(JSON.stringify(await t.get(a.cookie))).not.toContain(noteId);
        const counter = await plans(a.cookie);
        expect(counter.plans[0]).toMatchObject({ replyFrom: '01', revision: 2, status: 'invited', rescheduledBy: '02' });
        expect(counter.plans[0]!.scheduledAt).toBeGreaterThan(start);
        expect((await plans(b.cookie)).options).toEqual([]);
        await send(a.cookie, counter.options.find(o => o.preferred)!.command);
        t.advanceTo(counter.plans[0]!.scheduledAt);
      } else {
        const noteId = randomUUID();
        const note = await t.change({ action: 'submitPlayerNote', noteId, text: '如果方便就和对方一起去。' }, b.cookie);
        expect(note.ok).toBe(true);
        const adoption = { action: 'resolvePlayerNote', decision: 'adopted', noteId, reason: '今天有空，想一起出门。',
          activity: { ...suggestion.command, requestId: randomUUID() } };
        expect((await t.agent(key, adoption)).ok).toBe(true);
        expect((await t.agent(key, adoption)).ok).toBe(true);
        expect((await t.get(b.cookie)).ownNotes[0].status).toBe('adopted');
        expect(JSON.stringify(await t.get(a.cookie))).not.toContain(noteId);
      }
      const agreed = (await plans(a.cookie)).plans[0]!;
      expect(agreed.status).toBe('agreed');
      expect((await own(a.cookie)).hobby.records).toHaveLength(0);
      const attend = { action: 'attendHobby', revision: agreed.revision, offerId };
      if (variant.hobby === 'photo') expect((await own(a.cookie)).photoAlbum.authored).toEqual([]);
      await send(a.cookie, attend);
      if (!shift) await send(b.cookie, attend);
      const view = await t.get(a.cookie);
      const arrivals = view.residents.flatMap((r: { movement?: { arrivesAt: number } }) => r.movement ? [r.movement.arrivesAt] : []);
      t.advanceTo(Math.max(...arrivals));
      if (shift) {
        expect((await plans(a.cookie)).plans[0]!.status).toBe('agreed');
        t.advanceTo(agreed.deadline + 1);
      } else {
        const active = (await plans(a.cookie)).plans[0]!;
        expect(active.status).toBe('active');
        expect((await own(a.cookie)).hobby.activity.point).not.toEqual((await own(b.cookie)).hobby.activity.point);
        t.advanceTo(active.endsAt!);
      }
      t.restart();
      const after = await plans(a.cookie);
      expect(after.plans[0]!.status).toBe(shift ? 'missed' : 'completed');
      expect(after.memories['02']).toMatchObject({ completed: shift ? 0 : 1, missedByPeer: shift ? 1 : 0, rearranged: shift ? 1 : 0 });
      expect((await own(a.cookie)).hobby.records).toHaveLength(shift ? 0 : 1);
      if (shift) expect((await own(a.cookie)).routine.mood).toMatchObject({ kind: 'disappointed', reason: expect.stringContaining('对方没有出现') });
      if (!shift) {
        expect((await own(a.cookie)).hobby.records[0]).toMatchObject({ hobby: variant.hobby, peer: '02' });
        expect((await own(b.cookie)).hobby.records[0]).toMatchObject({ hobby: variant.hobby, peer: '01' });
      }
      if (variant.hobby === 'photo') {
        const album = (await own(a.cookie)).photoAlbum;
        if (shift) {
          expect(album.authored).toEqual([]);
          expect((await own(b.cookie)).photoAlbum.received).toEqual([]);
        } else {
          const [photo] = album.authored;
          expect(photo).toMatchObject({ author: '01', peer: '02', meetupId: offerId, site: 'plaza', completedAt: after.plans[0]!.closedAt });
          expect((await own(b.cookie)).photoAlbum.authored[0]).toMatchObject({ author: '02', peer: '01', meetupId: offerId });
          const sendPhoto = { action: 'offerPhoto', photoId: photo.id, requestId: randomUUID() };
          const reply = { action: 'replyPhoto', photoId: photo.id, decision: 'accept', requestId: randomUUID() };
          expect((await t.change(sendPhoto)).status).toBe(401);
          expect((await t.change(sendPhoto, observer!.cookie)).status).toBe(409);
          expect((await t.change({ ...sendPhoto, target: observer!.profile.residentId }, a.cookie)).status).toBe(400);
          const [receipt, retry] = await Promise.all([send(a.cookie, sendPhoto), send(a.cookie, sendPhoto)]);
          expect(retry).toEqual(receipt);
          expect((await t.change({ ...sendPhoto, requestId: randomUUID() }, a.cookie)).status).toBe(409);
          expect((await t.change(reply, a.cookie)).status).toBe(409);
          expect((await t.change(reply, observer!.cookie)).status).toBe(409);
          const display = { action: 'setHomePhoto', photoId: photo.id, requestId: randomUUID() };
          expect((await t.change(display, a.cookie)).status).toBe(409);
          await send(b.cookie, { action: 'rentHome', homeId: 'garden' });
          expect((await t.change(display, b.cookie)).status).toBe(409);
          expect(JSON.stringify(await t.get(observer!.cookie))).not.toContain(photo.id);
          expect(JSON.stringify(await t.get())).not.toContain(photo.id);
          expect((await own(b.cookie)).photoAlbum.received[0]).toMatchObject({ id: photo.id, gift: { status: 'offered' } });
          const peerObservation = await (await t.agent(key)).json();
          expect(model.modelChoices(peerObservation).some(choice => choice.command?.action === 'replyPhoto')).toBe(true);
          expect((await t.agent(key, reply)).ok).toBe(true);
          expect((await t.agent(key, reply)).ok).toBe(true);
          expect((await t.agent(key, { ...reply, requestId: randomUUID(), decision: 'decline' })).status).toBe(409);
          expect((await t.agent(key, display)).status).toBe(401);
          const shown = await send(b.cookie, display);
          expect(await send(b.cookie, display)).toEqual(shown);
          t.restart();
          expect((await own(b.cookie)).homePhoto).toMatchObject({ id: photo.id, author: '01' });
          expect((await own(a.cookie)).homePhoto).toBeUndefined();
          expect((await own(b.cookie)).photoAlbum.received).toEqual([expect.objectContaining({ id: photo.id, gift: expect.objectContaining({ status: 'accepted' }) })]);
          await send(b.cookie, { action: 'setHomePhoto', photoId: null });
          expect((await own(b.cookie)).homePhoto).toBeUndefined();
          await send(b.cookie, { action: 'offerPhoto', photoId: (await own(b.cookie)).photoAlbum.authored[0].id });
          const otherPhoto = (await own(a.cookie)).photoAlbum.received[0];
          await send(a.cookie, { action: 'replyPhoto', photoId: otherPhoto.id, decision: 'decline' });
          expect((await own(a.cookie)).photoAlbum.received).toEqual([]);
        }
      }
      t.advanceTo(after.plans[0]!.closedAt! + 61_000);
      await send(b.cookie, { action: 'inviteHobby', target: '01', outing: variant.outing });
      const again = (await plans(a.cookie)).options.find(o => o.preferred)!;
      expect(again.command).toMatchObject({ decision: shift ? 'later' : 'accept' });
      expect(again.reason).toContain(shift ? '未到' : '完成过');
      if (!shift && variant.hobby === 'photo') expect(again.reason).toContain('中央广场地标');
    }
  } finally { t.close(); }
});

sqliteTest('rejects anonymous, cross-origin, and resident-selection attempts during account recovery', async () => {
  const test = city();
  try {
    const unknownCode = `nxc_return_${randomBytes(32).toString('base64url')}`;
    expect((await test.change({ action: 'issueRecovery' })).status).toBe(401);
    expect((await test.change({ action: 'restore', recoveryCode: 'incorrect' })).status).toBe(400);
    expect((await test.change({ action: 'restore', recoveryCode: unknownCode })).status).toBe(401);
    expect((await test.change({ action: 'restore', recoveryCode: unknownCode, residentId: '02' })).status).toBe(400);
    expect((await test.change({ action: 'restore', recoveryCode: unknownCode }, '', 'https://example.test')).status).toBe(403);
    expect((await test.get()).profiles).toEqual([]);
  } finally {
    test.close();
  }
});

sqliteTest('reopens the same resident with a private recovery code and revokes old browser sessions independently of MCP', async () => {
  const test = city();
  try {
    const first = await test.claim('小岚', 'citizen');
    const second = await test.claim('小满', 'builder');
    expect(first.recoveryCode).not.toBe(second.recoveryCode);
    expect((await test.change({ action: 'claim', name: '重复角色', avatar: 'citizen' }, first.cookie)).status).toBe(409);
    expect((await test.change({ action: 'restore', recoveryCode: second.recoveryCode }, first.cookie)).status).toBe(409);
    expect((await test.get(first.cookie, accountEndpoint)).profile).toEqual(first.profile);
    expect((await test.get(second.cookie, accountEndpoint)).profile).toEqual(second.profile);
    for (const view of [await test.get(), await test.get(first.cookie, accountEndpoint), await test.get(second.cookie)]) {
      expect(JSON.stringify(view)).not.toContain(first.recoveryCode);
      expect(JSON.stringify(view)).not.toContain(second.recoveryCode);
      expect(view).not.toHaveProperty('recoveryCode');
    }
    expect((await test.agent(first.recoveryCode)).status).toBe(401);
    const issued = await test.change({ action: 'issue' }, first.cookie);
    expect(issued.status).toBe(200);
    const { key } = await issued.json();
    expect((await test.change({ action: 'restore', recoveryCode: key })).status).toBe(400);

    test.restart();
    const restored = await test.change({ action: 'restore', recoveryCode: first.recoveryCode });
    expect(restored.status).toBe(200);
    const restoredCookie = cookieFrom(restored);
    expect(restoredCookie).not.toBe(first.cookie);
    expect(await restored.json()).toMatchObject({ profile: first.profile, hasKey: true });
    expect((await test.get(first.cookie)).ownResidentId).toBeNull();
    expect((await test.get(second.cookie)).ownResidentId).toBe('02');
    expect((await test.get(restoredCookie)).profiles).toEqual([first.profile, second.profile]);
    expect(await (await test.agent(key)).json()).toMatchObject({ viewerResidentId: '01' });

    const replacement = await test.change({ action: 'issueRecovery' }, restoredCookie);
    expect(replacement.status).toBe(200);
    const { recoveryCode } = await replacement.json();
    expect(recoveryCode).toMatch(returnPattern);
    expect(recoveryCode).not.toBe(first.recoveryCode);
    expect((await test.change({ action: 'restore', recoveryCode: first.recoveryCode })).status).toBe(401);
    const signOut = await test.change({ action: 'signOut' }, restoredCookie);
    expect(signOut.ok).toBe(true);
    expect(signOut.headers.get('set-cookie')).toMatch(/Max-Age=0/i);
    expect((await test.get(restoredCookie)).ownResidentId).toBeNull();
    expect((await test.agent(key)).status).toBe(200);
    expect((await test.change({ action: 'restore', recoveryCode })).status).toBe(200);
  } finally {
    test.close();
  }
});

sqliteTest('finishes an in-flight Agent decision while the owner is signed out and lets the restored owner pause it', async () => {
  const test = city();
  const decision = { choice: 'intro:works', text: '我想去建设中心看看。' };
  let answer!: (value: typeof decision) => void;
  const pending = new Promise<typeof decision>(resolve => { answer = resolve; });
  const choose = vi.spyOn(model, 'chooseModelAction').mockReturnValue(pending);
  try {
    const { cookie, recoveryCode } = await test.claim('小岚', 'citizen');
    const start = await test.change({
      action: 'startModel', baseUrl: 'https://example.com/v1', model: 'test-model', apiKey: 'fixture-secret',
    }, cookie);
    expect(start.status).toBe(200);
    await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce());
    expect((await test.change({ action: 'signOut' }, cookie)).ok).toBe(true);
    expect((await test.change({ action: 'stopModel' }, cookie)).status).toBe(401);
    answer(decision);
    await vi.waitFor(async () => {
      const world = await test.get();
      expect(world.ownModelRun).toBeNull();
      expect(world.engines[0]).toMatchObject({ driver: 'MODEL', status: 'running' });
      expect(world.residents[0].movement.destination.place).toBe('works');
    });

    const restored = await test.change({ action: 'restore', recoveryCode });
    expect(restored.status).toBe(200);
    const restoredCookie = cookieFrom(restored);
    expect((await test.get(restoredCookie, accountEndpoint)).modelRun).toMatchObject({ status: 'running', calls: 1 });
    expect((await test.change({ action: 'stopModel' }, restoredCookie)).status).toBe(200);
    expect((await test.get(restoredCookie, accountEndpoint)).modelRun.status).toBe('paused');
  } finally {
    choose.mockRestore();
    test.close();
  }
});

sqliteTest('keeps a private invite for the offline player and records two separate memories only after both arrive', async () => {
  const test = city();
  try {
    const first = await test.claim('小岚', 'citizen');
    const second = await test.claim('小满', 'builder');
    expect((await test.change({ action: 'signOut' }, second.cookie)).ok).toBe(true);
    const offer = { action: 'socialOffer', target: '02', verb: 'invite', requestId: randomUUID() };
    const sent = await test.change(offer, first.cookie);
    expect(sent.status).toBe(200);
    const receipt = await sent.json();
    const { offerId, acceptedAt } = receipt;
    expect((await (await test.change(offer, first.cookie)).json())).toEqual(receipt);
    expect((await test.change({ action: 'socialReply', decision: 'accept', offerId, requestId: randomUUID() }, first.cookie)).status).toBe(409);
    expect((await test.change({ action: 'socialReply', decision: 'accept', offerId, requestId: randomUUID() }, second.cookie)).status).toBe(401);

    test.advanceTo(acceptedAt + 2 * 60 * 60 * 1000);
    test.restart();
    await test.get();
    test.tick();
    expect((await test.get(first.cookie)).ownLife.outbox).toContainEqual(expect.objectContaining({
      id: offerId, status: 'pending', deadline: acceptedAt + day,
    }));
    expect(JSON.stringify(await test.get())).not.toContain(offerId);
    const restored = await test.change({ action: 'restore', recoveryCode: second.recoveryCode });
    expect(restored.status).toBe(200);
    const secondCookie = cookieFrom(restored);
    expect((await test.get(secondCookie)).ownLife.inbox).toContainEqual(expect.objectContaining({ id: offerId, canAccept: true }));
    const reply = { action: 'socialReply', decision: 'accept', offerId, requestId: randomUUID() };
    expect((await test.change(reply, secondCookie)).status).toBe(200);
    const cityView = await test.get();
    expect(cityView.life.outing.participants).toEqual(['01', '02']);
    const { endsAt } = cityView.life.outing;
    const firstArrivals = cityView.residents.map((person: { movement: { arrivesAt: number } }) => person.movement.arrivesAt);
    expect(new Set(firstArrivals).size).toBe(2);
    expect(endsAt).toBeGreaterThan(Math.max(...firstArrivals));

    test.advanceTo(endsAt - 1);
    expect((await test.get(first.cookie)).ownLife.socialMemories).toEqual([]);
    expect((await test.get(secondCookie)).ownLife.socialMemories).toEqual([]);
    test.advanceTo(endsAt);
    test.restart();
    const sender = (await test.get(first.cookie)).ownLife;
    const receiver = (await test.get(secondCookie)).ownLife;
    expect(sender.relationship.familiarity).toBeGreaterThan(0);
    expect(receiver.relationship.familiarity).toBeGreaterThan(0);
    expect(sender.socialMemories).toEqual([{ offerId, peer: '02', happenedAt: endsAt, kind: 'outing', place: 'cafe' }]);
    expect(receiver.socialMemories).toEqual([{ offerId, peer: '01', happenedAt: endsAt, kind: 'outing', place: 'cafe' }]);
    expect((await test.change(reply, secondCookie)).status).toBe(200);
    expect((await test.get(first.cookie)).ownLife.socialMemories).toEqual(sender.socialMemories);
    expect((await test.get()).life).not.toHaveProperty('socialMemories');
  } finally {
    test.close();
  }
});

sqliteTest('keeps a returned player free to decline and expires unanswered offers at the recorded deadline', async () => {
  const test = city();
  try {
    const first = await test.claim('小岚', 'citizen');
    const second = await test.claim('小满', 'builder');
    const invite = () => test.change({ action: 'socialOffer', target: '02', verb: 'invite', requestId: randomUUID() }, first.cookie);
    expect((await test.change({ action: 'signOut' }, second.cookie)).ok).toBe(true);
    const pending = await invite();
    expect(pending.status).toBe(200);
    const { offerId, acceptedAt } = await pending.json();
    test.advanceTo(acceptedAt + 4 * 60 * 60 * 1000);
    const restored = await test.change({ action: 'restore', recoveryCode: second.recoveryCode });
    expect(restored.status).toBe(200);
    const secondCookie = cookieFrom(restored);
    const respond = (id: string, decision: string) =>
      test.change({ action: 'socialReply', decision, offerId: id, requestId: randomUUID() }, secondCookie);
    expect((await respond(offerId, 'decline')).status).toBe(200);
    expect((await test.get(first.cookie)).ownLife.outbox).toContainEqual(expect.objectContaining({ id: offerId, status: 'declined' }));
    expect((await test.get(secondCookie)).ownLife.socialMemories).toEqual([]);
    const next = await invite();
    expect(next.status).toBe(200);
    const later = await next.json();
    test.advanceTo(later.acceptedAt + day);
    expect((await respond(later.offerId, 'accept')).status).toBe(409);
    expect((await test.get(secondCookie)).ownLife.inbox).toEqual([]);
    expect((await test.get(first.cookie)).ownLife.outbox).toContainEqual(expect.objectContaining({ id: later.offerId, status: 'expired' }));
  } finally {
    test.close();
  }
});

sqliteTest('keeps a day-long invitation in the inbox when shorter interactions fill the recent history', async () => {
  const test = city();
  try {
    const first = await test.claim('小岚', 'citizen');
    const second = await test.claim('小满', 'builder');
    const send = (verb: string) => test.change({ action: 'socialOffer', target: '02', verb, requestId: randomUUID() }, first.cookie);
    const remoteGreeting = await send('greet');
    expect(remoteGreeting.status).toBe(409);
    expect((await remoteGreeting.json()).code).toBe('UNREACHABLE');
    const { key } = await (await test.change({ action: 'issue' }, first.cookie)).json();
    const travel = await test.agent(key, { action: 'moveTo', destination: { place: 'cafe' }, requestId: randomUUID() });
    expect(travel.status).toBe(200);
    test.advanceTo((await travel.json()).arrivesAt);
    expect((await send('greet')).status).toBe(200);
    expect((await test.get(first.cookie)).ownLife.relationship.familiarity).toBeGreaterThan(0);

    const invitation = await send('invite');
    expect(invitation.status).toBe(200);
    const { offerId, acceptedAt } = await invitation.json();
    for (let index = 0; index < 24; index++) {
      test.advanceTo(acceptedAt + index * 90_000);
      expect((await send('gift')).status).toBe(200);
    }
    test.advanceTo(acceptedAt + 24 * 90_000);
    expect((await test.get(second.cookie)).ownLife.inbox).toEqual([
      expect.objectContaining({ id: offerId, status: 'pending', deadline: acceptedAt + day }),
    ]);
  } finally {
    test.close();
  }
});

sqliteTest('lets three accounts choose their own peers, work independently and keep separate memories after restart', async () => {
  const test = city();
  try {
    const a = await test.claim('小岚', 'citizen');
    const b = await test.claim('小满', 'builder');
    const c = await test.claim('小秋', 'researcher');
    const cid = c.profile.residentId;
    expect(new Set([a.profile.residentId, b.profile.residentId, cid]).size).toBe(3);
    const send = (cookie: string, body: object) => test.change({ requestId: randomUUID(), ...body }, cookie);
    const invite = (cookie: string, target: string) => send(cookie, { action: 'socialOffer', verb: 'invite', target });
    expect((await invite(c.cookie, cid)).ok).toBe(false);
    expect((await invite(a.cookie, 'P29')).ok).toBe(false);
    const { key } = await (await test.change({ action: 'issue' }, a.cookie)).json();
    const observed = await (await test.agent(key)).json();
    expect(observed.nearby).toContainEqual(expect.objectContaining({ id: 'resident.' + cid, name: '小秋' }));
    const targets = model.modelChoices(observed).filter(option => option.command?.action === 'socialOffer' && option.command.verb === 'invite');
    expect(targets.map(option => option.id).sort()).toEqual(['life:socialOffer:invite:02', 'life:socialOffer:invite:' + cid]);
    const first = await invite(a.cookie, '02');
    expect(first.ok).toBe(true);
    const { offerId } = await first.json();
    const reply = { action: 'socialReply', offerId, decision: 'accept' };
    expect((await send(c.cookie, reply)).ok).toBe(false);
    expect(JSON.stringify(await test.get(c.cookie))).not.toContain(offerId);
    const second = await invite(c.cookie, '02');
    expect(second.ok).toBe(true);
    const other = await second.json();
    const { key: bKey } = await (await test.change({ action: 'issue' }, b.cookie)).json();
    const replies = model.modelChoices(await (await test.agent(bKey)).json()).map(option => option.id);
    expect(replies).toEqual(expect.arrayContaining(['life:reply:' + offerId + ':accept', 'life:reply:' + other.offerId + ':decline', 'wait']));
    expect((await send(b.cookie, reply)).ok).toBe(true);
    expect((await send(c.cookie, { action: 'applyJob', jobId: 'market' })).ok).toBe(true);
    expect((await send(c.cookie, { action: 'startShift' })).ok).toBe(true);
    const world = await test.get(c.cookie);
    expect(world.life.careers[cid].shift.jobId).toBe('market');
    expect(world.residents).toHaveLength(3);
    expect((await test.get(b.cookie)).ownLife.inbox).toContainEqual(expect.objectContaining({ id: other.offerId, canAccept: false }));
    test.advanceTo(Math.max(world.life.outing.endsAt, world.life.careers[cid].shift.endsAt));
    test.restart();
    const after = await test.get(c.cookie);
    expect(after.ownLife.socialMemories).toEqual([]);
    expect(after.ownLife.experience.market).toBe(1);
    expect((await test.get(b.cookie)).ownLife.relationships[cid].familiarity).toBe(0);
    const receive = await send(b.cookie, { ...reply, offerId: other.offerId });
    expect(receive.ok).toBe(true);
    test.advanceTo((await test.get()).life.outing.endsAt);
    expect((await test.get(c.cookie)).ownLife.socialMemories[0].peer).toBe('02');
    expect((await test.get(b.cookie)).ownLife.socialMemories.map((m: { peer: string }) => m.peer)).toEqual(['01', cid]);
    expect((await test.get(a.cookie)).ownLife.socialMemories).toHaveLength(1);
  } finally { test.close(); }
});

sqliteTest('lets new neighbors converse privately and records a confirmed plan only when both actually arrive', async () => {
  const test = city();
  try {
    const a = await test.claim('林舟', 'researcher');
    const b = await test.claim('予安', 'builder');
    const c = await test.claim('乔麦', 'service');
    const talk = (cookie: string, target: string, text: string, extra: object = {}) =>
      test.change({ action: 'peerTalk', requestId: randomUUID(), target, text, ...extra }, cookie);
    expect((await talk(c.cookie, '02', '你那里有多远？')).status).toBe(409);
    expect((await talk(c.cookie, 'P3', '我在广场。')).ok).toBe(false);
    const hello = await talk(c.cookie, '01', '我想去码头看看水纹，你想一起去吗？', { planPlace: 'pier' });
    expect(hello.status).toBe(200);
    const { lineId } = await hello.json();
    const { key: modelKey } = await (await test.change({ action: 'issue' }, a.cookie)).json();
    const choices = model.modelChoices(await (await test.agent(modelKey)).json());
    const answer = { choice: 'talk:P3:' + lineId, text: '好，我也想观察水纹。', planDecision: 'accept' };
    expect(model.parseModelDecision(JSON.stringify(answer), choices)).toEqual(answer);
    expect(model.parseModelDecision(JSON.stringify({ ...answer, target: '02' }), choices)).toBeUndefined();
    expect(model.parseModelDecision(JSON.stringify({ ...answer, planPlace: 'pier' }), choices)).toBeUndefined();
    expect((await talk(c.cookie, '01', '我替你答应。', { replyTo: lineId, planDecision: 'accept' })).ok).toBe(false);
    expect((await talk(b.cookie, 'P3', '我也答应。', { replyTo: lineId, planDecision: 'accept' })).ok).toBe(false);
    expect((await talk(a.cookie, 'P3', 'https://example.test', { replyTo: lineId })).ok).toBe(false);
    expect((await talk(a.cookie, 'P3', '好，我也想观察水纹。', { replyTo: lineId, planDecision: 'accept' })).status).toBe(200);
    const bystander = await test.get(b.cookie);
    expect(JSON.stringify(bystander)).not.toContain('我想去码头看看水纹');
    expect(bystander.ownLife.conversations).toEqual([]);
    expect(bystander.ownLife.plans).toEqual([]);
    expect((await test.get(c.cookie)).ownLife.plans[0].status).toBe('agreed');
    const travel = async (cookie: string) => {
      const { key } = await (await test.change({ action: 'issue' }, cookie)).json();
      const response = await test.agent(key, { action: 'moveTo', destination: { place: 'pier' }, requestId: randomUUID() });
      expect(response.ok).toBe(true);
      test.advanceTo((await response.json()).arrivesAt);
    };
    await travel(a.cookie);
    expect((await test.get(a.cookie)).ownLife.plans[0].status).toBe('agreed');
    await travel(c.cookie);
    await travel(b.cookie);
    test.restart();
    const after = await test.get(c.cookie);
    const positions = after.residents.map((resident: { position: number[] }) => resident.position as [number, number, number]);
    for (const [i, p] of positions.entries()) for (const q of positions.slice(i + 1)) {
      expect(Math.hypot(p[0] - q[0], p[2] - q[2])).toBeGreaterThanOrEqual(1);
    }
    expect(after.ownLife.conversations.map((line: { from: string }) => line.from)).toEqual(['P3','01']);
    expect(after.ownLife.plans[0].status).toBe('fulfilled');
    expect(after.life.events.filter((e: { kind: string }) => e.kind === 'PLAN_FULFILLED')).toHaveLength(1);
  } finally { test.close(); }
});

sqliteTest('migrates a two-resident v13 city and preserves its pending private invitation and sessions', async () => {
  const test = city();
  try {
    const a = await test.claim('阿禾', 'citizen');
    const b = await test.claim('小榆', 'builder');
    const sent = await test.change({ action: 'socialOffer', verb: 'invite', target: '02', requestId: randomUUID() }, a.cookie);
    const { offerId } = await sent.json();
    test.restart();
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(test.file);
    dropExchangeTables(db);
    try {
      db.exec(`PRAGMA foreign_keys=OFF;
        BEGIN;
        CREATE TABLE v13_residents (id TEXT PRIMARY KEY CHECK(id IN ('01','02')), place TEXT NOT NULL);
        INSERT INTO v13_residents SELECT * FROM shared_pilot_residents;
        DROP TABLE shared_pilot_residents;
        ALTER TABLE v13_residents RENAME TO shared_pilot_residents;
        PRAGMA user_version=13;
        COMMIT;`);
    } finally { db.close(); }
    const c = await test.claim('小秋', 'researcher');
    expect(c.profile.residentId).toBe('P3');
    expect((await test.get(a.cookie)).ownLife.outbox[0].id).toBe(offerId);
    expect((await test.get(b.cookie)).ownLife.inbox[0].id).toBe(offerId);
    expect((await test.get(c.cookie)).ownLife.inbox).toEqual([]);
  } finally { test.close(); }
});

sqliteTest('allocates unique residents through the last available slot and leaves a full city intact', async () => {
  const test = city();
  try {
    for (let i = 1; i <= 30; i++) {
      const player = await test.claim('居民' + i, 'citizen');
      expect(player.profile.residentId).toBe(i < 3 ? '0' + i : 'P' + i);
    }
    expect((await test.change({ action: 'claim', name: '新居民', avatar: 'citizen' })).status).toBe(409);
    const view = await test.get();
    expect(view.profiles).toHaveLength(30);
    expect(view.residents).toHaveLength(30);
    expect(new Set(view.residents.map((r: { position: number[] }) => r.position.join(','))).size).toBe(30);
  } finally { test.close(); }
});

sqliteTest('gives simultaneously meeting pairs different positions on the café sidewalk', async () => {
  const test = city();
  try {
    const players = await Promise.all(['甲甲', '乙乙', '丙丙', '丁丁'].map(name => test.claim(name, 'citizen')));
    for (const [a, b] of [[players[0]!, players[1]!], [players[2]!, players[3]!]] as const) {
      const sent = await test.change({ action: 'socialOffer', verb: 'invite', target: b.profile.residentId, requestId: randomUUID() }, a.cookie);
      const { offerId } = await sent.json();
      expect((await test.change({ action: 'socialReply', decision: 'accept', offerId, requestId: randomUUID() }, b.cookie)).status).toBe(200);
    }
    const view = await test.get();
    expect(view.life.outings).toHaveLength(2);
    test.advanceTo(Math.max(...view.life.outings.map((outing: { endsAt: number }) => outing.endsAt)));
    const arrivals = await test.get();
    expect(new Set(arrivals.residents.map((r: { position: number[] }) => r.position.join(','))).size).toBe(4);
  } finally { test.close(); }
});
