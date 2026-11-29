import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET, POST } from '../src/app/api/nexciv-preview/shared/route';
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
    change, get, agent, restart,
    advanceTo(time: number) { now = time; },
    tick() { globalPilot.nexcivSharedPilot?.runtime.tick(); },
    async claim(name: string, avatar: string) {
      const response = await change({ action: 'claim', name, avatar });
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

function cookieFrom(response: Response) {
  const header = response.headers.get('set-cookie');
  expect(header).toMatch(/HttpOnly.*SameSite=strict/i);
  return header!.split(';')[0]!;
}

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
    expect((await test.change({ action: 'claim', name: '第三名玩家', avatar: 'citizen' })).status).toBe(409);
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
