import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { modelChoices } from '../src/lib/shared-pilot-model';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';

it('validates jobs, reaches the workplace, settles experience once, and can take leave or change jobs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-job-'));
  const file = join(directory, 'pilot.sqlite');
  let now = 100_000;
  let store = new SharedPilotStore(file, () => now);
  try {
    const actor = store.issueCredential('01').token;
    const act = (action: string, fields = {}) => store.lifeAction(actor, { action, requestId: randomUUID(), ...fields });
    expect(() => act('startShift')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => act('applyJob', { jobId: 'cafe', residentId: '02' })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(() => store.lifeAction('wrong', { action: 'applyJob', jobId: 'cafe', requestId: randomUUID() })).toThrow(expect.objectContaining({ code: 'AUTH_REQUIRED' }));
    expect(modelChoices(store.observe(actor)).find(choice => choice.id === 'life:applyJob:cafe')?.command)
      .toMatchObject({ action: 'applyJob', jobId: 'cafe' });
    act('applyJob', { jobId: 'cafe' });
    const command = { action: 'startShift', requestId: randomUUID() };
    const receipt = store.lifeAction(actor, command);
    expect(store.lifeAction(actor, command)).toEqual(receipt);
    const shift = store.observe(actor).life.careers['01'].shift!;
    expect(shift.stage).toBe('travelling');
    expect(() => act('workStep', { step: 0 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => act('quitJob')).toThrow(expect.objectContaining({ code: 'BUSY' }));
    now = shift.arrivesAt;
    expect(store.observe(actor).life.careers['01'].shift?.stage).toBe('working');
    expect(modelChoices(store.observe(actor)).find(choice => choice.id === 'life:work:0')?.command)
      .toMatchObject({ action: 'workStep', step: 0 });
    expect(() => act('workStep', { step: 1 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    act('workStep', { step: 0 });
    expect(() => act('workStep', { step: 0 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => store.moveTo(actor, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'plaza' } })).toThrow(expect.objectContaining({ code: 'BUSY' }));
    store.close();
    store = new SharedPilotStore(file, () => now);
    now = shift.endsAt;
    expect(store.observe(actor).life.careers['01']).toMatchObject({ jobId: 'cafe', experience: 1, completedTasks: 1, shift: { stage: 'completed' } });
    expect(store.observe(actor).life.events.filter(event => event.kind === 'SHIFT_FINISHED')).toHaveLength(1);
    act('takeJobLeave');
    expect(() => act('startShift')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    act('quitJob');
    act('applyJob', { jobId: 'works' });
    expect(store.observe(actor).lifeSelf).toMatchObject({ experience: { cafe: 1, works: 0 } });
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('turns an accepted social invitation into two real arrivals before it improves the relationship', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-outing-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const a = store.issueCredential('01').token;
    const b = store.issueCredential('02').token;
    const invite = store.lifeAction(a, { action: 'socialOffer', target: '02', verb: 'invite', requestId: randomUUID() });
    const command = { action: 'socialReply', decision: 'accept', offerId: invite.offerId, requestId: randomUUID() };
    store.lifeAction(b, command);
    const crossing = store.observe(a);
    expect(crossing.lifeSelf.relationship.trust).toBe(0);
    expect(crossing.residents.map(person => person.movement?.destination.place)).toEqual(['cafe', 'cafe']);
    now = crossing.life.outing!.endsAt - 1;
    expect(store.observe(b).life.outing).toBeDefined();
    now++;
    expect(store.observe(a).lifeSelf.relationship.trust).toBeGreaterThan(0);
    expect(store.observe(a).life.outing).toBeUndefined();
    expect(store.observe(b).life.events.filter(item => item.verb === 'invite')).toHaveLength(1);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('requires proximity, protects offers, changes relationships only for the real interaction, and rejects repeat replies', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-relationship-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const a = store.issueCredential('01').token;
    const b = store.issueCredential('02').token;
    const send = (verb: string) => store.lifeAction(a, { action: 'socialOffer', verb, target: '02', requestId: randomUUID() });
    expect(() => send('greet')).toThrow(expect.objectContaining({ code: 'UNREACHABLE' }));
    now = store.moveTo(b, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'plaza' } }).arrivesAt;
    send('greet');
    expect(() => send('greet')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const gift = send('gift');
    expect(store.observe(a).life.events.some(event => event.kind === 'SOCIAL_ACCEPTED')).toBe(false);
    expect(store.observe(b).lifeSelf.inbox[0]).toMatchObject({ id: gift.offerId, verb: 'gift' });
    const reply = { action: 'socialReply', requestId: randomUUID(), offerId: gift.offerId, decision: 'accept' };
    expect(() => store.lifeAction(a, reply)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => store.lifeAction(b, { ...reply, trust: 100 })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    const accepted = store.lifeAction(b, reply);
    expect(store.lifeAction(b, reply)).toEqual(accepted);
    expect(() => store.lifeAction(b, { ...reply, requestId: randomUUID() })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const av = store.observe(a);
    expect(av.lifeSelf.relationship.trust).toBeGreaterThan(0);
    expect(store.observe(b).lifeSelf.relationship.trust).toBeGreaterThan(av.lifeSelf.relationship.trust);
    expect(av.life).not.toHaveProperty('offers');
    expect(av.life.events.filter(event => event.kind === 'SOCIAL_ACCEPTED')).toHaveLength(1);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
