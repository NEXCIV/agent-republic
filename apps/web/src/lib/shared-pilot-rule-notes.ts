import { randomUUID } from 'node:crypto';
import { SHARED_CITY_PLACES as CITY_PLACES } from './city-movement';
import { CITY_JOBS } from './shared-pilot-life';
import { isStatusQuestion, noteWords, type NoteActivity, type ResolvePlayerNote } from './shared-pilot-notes';
import type { SharedPilotStore } from './shared-pilot-store';

type Observation = ReturnType<SharedPilotStore['observe']>;

function describeActivity(observation: Observation) {
  const { viewerResidentId: actor, serverTime: at, lifeSelf } = observation;
  const person = observation.residents.find(row => row.residentId === actor)!;
  const shift = observation.life.careers[actor]?.shift;
  if (shift?.stage === 'working') {
    return '我正在' + CITY_JOBS[shift.jobId].workplace + '值班，约 ' + Math.ceil((shift.endsAt - at) / 1000) + ' 秒后下班。';
  }
  if (person.movement?.status === 'walking') {
    return '我正前往' + (person.movement.locationLabel ?? CITY_PLACES[person.movement.destination.place]) + '，约 '
      + Math.max(1, Math.ceil((person.movement.arrivesAt - at) / 1000)) + ' 秒后到。';
  }
  const place = person.movement?.locationLabel ?? CITY_PLACES[person.place];
  if (lifeSelf.hobby.activity) return '我在' + place + '，正在进行' + lifeSelf.hobby.activity.label + '。';
  if (!lifeSelf.freeToTravel) {
    const activity = lifeSelf.routine.next?.label;
    return '我在' + place + '，' + (activity ? '当前安排是「' + activity + '」。' : '手头的活动还没结束。');
  }
  const next = lifeSelf.routine.next;
  return '我在' + place + '。' + (next?.command ? '接下来想' + next.label + '。' : '现在有段空档，正看看附近有什么可做。');
}

export function ruleNoteReply(observation: Observation): ResolvePlayerNote | undefined {
  const note = observation.playerNotes.find(note => note.status === 'pending');
  if (!note) return;
  const base = { action: 'resolvePlayerNote' as const, noteId: note.id };
  if (isStatusQuestion(note.text)) return { ...base, decision: 'answered', reason: describeActivity(observation) };

  const words = noteWords(note.text).replace(/^(?:请你?|能不能|可以|建议你?|你)(?:先)?/, '');
  if (observation.lifeSelf.tradeoff && /^(?:下班后再(?:赴约|见面)|先问能不能改约)$/.test(words)) {
    const option = observation.lifeSelf.hobbyMeetups.options.find(choice => choice.command.action === 'replyHobby'
      && choice.command.decision === 'later' && choice.preferred);
    if (option) return { ...base, decision: 'adopted', reason: '手头还有班次，我先问对方下班后是否有空。',
      activity: { ...option.command, requestId: randomUUID() } };
  }
  const rest = /^(?:先|去)?(?:休息|歇)(?:一下|一会儿|一会|会儿)?(?:吧|吗)?$/.test(words);
  const walk = /^(?:先|去)?(?:逛逛|散步|走走|到处看看|看看附近|找点事做|自己安排)(?:吧|吗)?$/.test(words);
  const photo = /^(?:先|去)?(?:拍照|摄影|取景)(?:吧|吗)?$/.test(words);
  const run = /^(?:先|去)?(?:跑步|跑一会儿)(?:吧|吗)?$/.test(words);
  if (!rest && !walk && !photo && !run) return { ...base, decision: 'answered',
    reason: '我看到纸条了。可以问我在做什么，也可以建议我去逛逛、取景、跑步或休息。' };

  const { lifeSelf } = observation;
  if (!lifeSelf.freeToTravel) return { ...base, decision: 'skipped', reason: describeActivity(observation) + '我想先把这件事做完。' };
  if (!lifeSelf.routine.enabled) return { ...base, decision: 'skipped', reason: '我看到建议了。开启自主日程后，我就能自己安排这些活动。' };
  if (rest) {
    if (lifeSelf.routine.energy >= 90) return { ...base, decision: 'skipped', reason: '现在精力足够，我想继续今天的安排。' };
    return { ...base, decision: 'adopted', reason: '还有恢复精力的空间，我先歇一下。',
      activity: { action: 'restHere', requestId: randomUUID() } };
  }
  const options = lifeSelf.freeTime;
  const chosen = walk ? options.find(option => option.command.action === 'moveTo') ?? options[0]
    : options.find(({ command }) => command.action === 'startHobby' && command.hobby === (photo ? 'photo' : 'run'));
  if (!chosen) return { ...base, decision: 'skipped', reason: '我想留出时间给手头的安排和补给，之后再看看附近。' };
  const activity: NoteActivity = { ...chosen.command, requestId: randomUUID() };
  return { ...base, decision: 'adopted', reason: '正好有空，我打算' + chosen.label + '。', activity };
}
