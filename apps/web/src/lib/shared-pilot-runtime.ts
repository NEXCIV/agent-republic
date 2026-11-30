import { randomUUID } from 'node:crypto';
import { isLegacyResident, SHARED_PILOT_MAX_TURNS, type SharedPilotMoveRequest, type SharedPilotPlaceId, type SharedPilotResidentId, type SharedPilotSocialRequest, type SharedPilotSurveyRequest } from '@agent-republic/domain';
import { SharedPilotError, SharedPilotStore } from './shared-pilot-store';
import { availableSurveyIntents, meetingActive, nextSpeaker, type SharedMeeting } from './shared-pilot-social';
import { SURVEY_CHECKPOINTS, SURVEY_OBSERVATION_MS, surveyActive } from './shared-pilot-survey';
import type { SharedPilotProfile, SharedPilotProfileDraft } from './shared-pilot-profiles';
import { chooseModelAction, SharedPilotModelRun, type ModelConfig } from './shared-pilot-model';
import { CITY_PLACES } from './city-movement';
import type { CafeTalk, DrinkCoffee, OrderCoffee } from './shared-pilot-cafe';
import { worksBriefActive, type CancelWorksGoal, type InspectWorks, type SurveyWorksSite, type WorksGoalAction, type WorksTalk } from './shared-pilot-works';
import type { FishingTalk, GoFishing } from './shared-pilot-fishing';
import type { LakeDecision } from './north-lake-trip';
import type { ExplorationAction } from './shared-pilot-exploration';
import type { ResolvePlayerNote, SubmitPlayerNote } from './shared-pilot-notes';
import { ruleNoteReply } from './shared-pilot-rule-notes';
import type { BenchRest } from './shared-pilot-bench';
import type { CouncilRead, SharedTheatreAction } from './shared-pilot-civic';
import type { LifeAction } from './shared-pilot-life';
import { PIER_FISHER, cityNpc } from './shared-pilot-city-npc';
import { HUNGER_THRESHOLD, REST_THRESHOLD } from './shared-pilot-routine';
import { SharedExchangeFeed } from './shared-pilot-exchange-market';
import type { ExchangeAction } from './shared-pilot-exchange';

type Observation = ReturnType<SharedPilotStore['observe']>;
type RuleConnection = { residentId: SharedPilotResidentId; token: string; decisions: number };
export type SharedAgentCommand = SharedPilotMoveRequest | SharedPilotSocialRequest | SharedPilotSurveyRequest
  | OrderCoffee | DrinkCoffee | CafeTalk | InspectWorks | WorksTalk | WorksGoalAction | GoFishing | LakeDecision | FishingTalk | ExplorationAction
  | ResolvePlayerNote | BenchRest | CouncilRead | SharedTheatreAction | LifeAction | { action: 'observe' };
const PREFERENCES: Record<SharedPilotResidentId, readonly SharedPilotPlaceId[]> = {
  '01': ['plaza', 'governance', 'cafe', 'works'],
  '02': ['cafe', 'works', 'plaza', 'governance'],
};
const MAX_DECISIONS = 16;
const DWELL_MS = 6500;

function ruleSpeech(meeting: SharedMeeting, observation: Observation, peerUsesRules: boolean): SharedPilotSocialRequest {
  const actor = observation.viewerResidentId;
  const peer = actor === meeting.inviter ? meeting.invitee : meeting.inviter;
  const name = observation.profiles.find(({ residentId }) => residentId === peer)?.name ?? `${peer} 号`;
  const previous = meeting.lines.at(-1);
  const intents = availableSurveyIntents(meeting, actor);
  const base = { action: 'say' as const, meetingId: meeting.id, requestId: randomUUID() };
  if (intents.includes('accept')) {
    return { ...base, text: '好，我也想看看建设中心入口和人行通道。我们喝完咖啡再过去吧。', surveyIntent: 'accept' };
  }
  if (peerUsesRules && meeting.lines.length === SHARED_PILOT_MAX_TURNS - 2 && intents.includes('propose')) {
    const text = observation.survey.report ? '上次我们看过入口了，想不想再去建设中心核对一下人行通道？'
      : '我想去公共建设中心看看入口和人行通道，你愿意一起去吗？';
    return { ...base, text, surveyIntent: 'propose' };
  }
  const familiar = observation.privateSocial.encounters > 0;
  const text = previous ? (meeting.lines.length === SHARED_PILOT_MAX_TURNS - 1
    ? '谢谢你聊起这个。我要继续逛逛了，下次在咖啡街见。'
    : `你刚才说「${Array.from(previous.text).slice(0, 24).join('')}」让我想到，接下来也可以去别处看看。你想去哪儿？`)
    : `${name}，${familiar ? '又见面了' : '很高兴在咖啡街认识你'}。我正想去${CITY_PLACES[(PREFERENCES[actor] ?? PREFERENCES['01'])[1]!]}看看，你呢？`;
  return { ...base, text };
}

/** Two separate rules clients, each authenticated for its own resident. No browser drives their movement. */
export class SharedPilotRuntime {
  private readonly store: SharedPilotStore;
  private readonly connections: RuleConnection[];
  private readonly notBefore: number;
  private timer?: ReturnType<typeof setInterval>;
  private failure = false;
  private readonly lastExternalCallAt = new Map<SharedPilotResidentId, number>();
  private readonly modelRuns = new Map<SharedPilotResidentId, SharedPilotModelRun>();
  private nextExchangeAt = 0;

  constructor(file: string, private readonly clock: () => number = Date.now, private readonly socialEnabled = true,
    private readonly externalResidents: readonly SharedPilotResidentId[] = [], seedCityNpcs = false,
    private readonly exchangeFeed = new SharedExchangeFeed()) {
    this.store = new SharedPilotStore(file, clock);
    try {
      if (seedCityNpcs) this.store.seedCityNpcs();
      this.connections = this.store.residentIds().map((residentId) => ({
        residentId, token: this.store.issueCredential(residentId, 3600000).token, decisions: 0,
      }));
      this.notBefore = this.store.observe(this.connections[0]!.token).serverTime + 8000;
    } catch (error) {
      this.store.close();
      throw error;
    }
  }

  exchangeView(session: string, residents: readonly SharedPilotResidentId[], before?: number) {
    const at = this.clock();
    this.exchangeFeed.refresh(at);
    return this.store.exchangeView(this.exchangeFeed.view(at), session, residents, before);
  }

  exchangeCommand(session: string, residents: readonly SharedPilotResidentId[], command: ExchangeAction) {
    return this.store.exchangeCommand(this.exchangeFeed.source, session, residents, command);
  }

  /** The HTTP adapter derives the resident from its server-side credential configuration. */
  actAsExternal(residentId: SharedPilotResidentId, command: SharedAgentCommand) {
    const connection = this.connections.find((candidate) => candidate.residentId === residentId);
    if (!connection || !this.externalResidents.includes(residentId)) throw new Error('External resident is unavailable');
    const observation = this.observeConnection(connection);
    return this.runExternal(residentId, connection.token, command, observation);
  }

  actWithProfileKey(key: string, profileResidents: readonly SharedPilotResidentId[], command: SharedAgentCommand) {
    const observation = this.store.observe(key);
    const residentId = observation.viewerResidentId;
    if (!profileResidents.includes(residentId)) throw new SharedPilotError('AUTH_REQUIRED', '共享 Agent 凭据无效。');
    return this.runExternal(residentId, key, command, observation);
  }

  profile(session: string) { return this.store.profile(session); }
  restoreProfile(code: string, residents: readonly SharedPilotResidentId[], session: string) {
    return this.store.restoreProfile(code, residents, session);
  }
  issueRecovery(session: string, residents: readonly SharedPilotResidentId[]) { return this.store.issueRecovery(session, residents); }
  signOutProfile(session: string, residents: readonly SharedPilotResidentId[]) { return this.store.signOutProfile(session, residents); }
  profileNotes(session: string, residents: readonly SharedPilotResidentId[]) { return this.store.profileNotes(session, residents); }
  profileLife(session: string, residents: readonly SharedPilotResidentId[]) { return this.store.profileLife(session, residents); }
  lifeAction(session: string, residents: readonly SharedPilotResidentId[], command: LifeAction) {
    const result = this.store.lifeAction(session, command, residents);
    this.start();
    return result;
  }
  readCouncilNotice(session: string, residents: readonly SharedPilotResidentId[], command: CouncilRead) {
    return this.store.readCouncilNotice(session, command, residents);
  }
  theatreAction(session: string, residents: readonly SharedPilotResidentId[], command: SharedTheatreAction) {
    return this.store.theatreAction(session, command, residents);
  }
  submitPlayerNote(session: string, residents: readonly SharedPilotResidentId[], command: SubmitPlayerNote) {
    return this.store.submitPlayerNote(session, command, residents);
  }
  cafeTalk(question: string) { return this.store.cafeTalk(question); }
  worksTalk(question: string) { return this.store.worksTalk(question); }
  fishingTalk(question: string) { return this.store.fishingTalk(question); }
  orderCoffee(session: string, residents: readonly SharedPilotResidentId[], command: OrderCoffee) {
    return this.store.orderCoffee(session, command, residents);
  }
  drinkCoffee(session: string, residents: readonly SharedPilotResidentId[], command: DrinkCoffee) {
    return this.store.drinkCoffee(session, command, residents);
  }
  requestInspection(session: string, residents: readonly SharedPilotResidentId[], command: InspectWorks) {
    return this.store.requestInspection(session, command, residents);
  }
  startWorksBrief(session: string, residents: readonly SharedPilotResidentId[], command: SurveyWorksSite) {
    return this.store.startWorksBrief(session, command, residents);
  }
  cancelWorksGoal(session: string, residents: readonly SharedPilotResidentId[], command: CancelWorksGoal) {
    return this.store.cancelWorksGoal(session, command, residents);
  }
  goFishing(session: string, residents: readonly SharedPilotResidentId[], command: GoFishing) {
    return this.store.goFishing(session, command, residents);
  }
  delegateFishing(session: string, residents: readonly SharedPilotResidentId[], requestId: string) {
    const { residentId } = this.authorizedProfile(session, residents);
    const mcp = this.store.profile(session).hasKey && this.modelProfile(residentId).mcpConnected;
    const driver = this.modelRuns.get(residentId)?.active || mcp ? 'agent' : 'rules';
    const receipt = this.store.goFishing(session, { action: 'goFishing', requestId, zoneId: 'dock' }, residents, driver);
    this.start();
    return receipt;
  }
  claimProfile(profile: SharedPilotProfileDraft, profileResidents: readonly SharedPilotResidentId[], session: string) {
    const claimed = this.store.claim(profile, profileResidents, session);
    const { residentId } = claimed.profile;
    if (!this.connections.some(c => c.residentId === residentId)) {
      this.connections.push({ residentId, token: this.store.issueCredential(residentId).token, decisions: 0 });
    }
    this.start();
    return claimed;
  }
  setProfileKey(session: string, issue: boolean, profileResidents: readonly SharedPilotResidentId[]) {
    const result = this.store.setProfileKey(session, issue, profileResidents);
    this.modelRuns.get(result.residentId)?.stop();
    this.modelRuns.delete(result.residentId);
    this.lastExternalCallAt.delete(result.residentId);
    return { key: result.key, expiresAt: result.expiresAt, hasKey: result.hasKey };
  }

  private authorizedProfile(session: string, profileResidents: readonly SharedPilotResidentId[]) {
    const profile = this.store.profile(session).profile;
    if (!profile || !profileResidents.includes(profile.residentId)) throw new SharedPilotError('AUTH_REQUIRED', '请在创建角色的浏览器重新打开入城页。');
    return profile;
  }

  modelProfile(residentId: SharedPilotResidentId) {
    const lastCall = this.lastExternalCallAt.get(residentId);
    return {
      modelRun: this.modelRuns.get(residentId)?.view ?? null,
      mcpConnected: lastCall !== undefined && this.clock() - lastCall <= 120000 && !this.modelRuns.has(residentId),
    };
  }

  startModel(session: string, profileResidents: readonly SharedPilotResidentId[], config: ModelConfig) {
    const { residentId } = this.authorizedProfile(session, profileResidents);
    if (this.modelRuns.get(residentId)?.active) throw new SharedPilotError('CONFLICT', 'Agent 已启动，请先暂停当前运行。');
    const connection = this.connections.find((candidate) => candidate.residentId === residentId)!;
    this.setProfileKey(session, false, profileResidents);
    // Starting and stopping require the owner's browser session. The running agent belongs to the resident.
    const observe = () => this.observeConnection(connection);
    const run = new SharedPilotModelRun(config, observe, (command) => {
      const observation = observe();
      return this.runExternal(residentId, connection.token, command, observation);
    }, chooseModelAction);
    this.modelRuns.set(residentId, run);
    run.start();
    this.start();
    return this.modelProfile(residentId);
  }

  stopModel(session: string, profileResidents: readonly SharedPilotResidentId[]) {
    const { residentId } = this.authorizedProfile(session, profileResidents);
    this.modelRuns.get(residentId)?.stop();
    return this.modelProfile(residentId);
  }

  private observeConnection(connection: RuleConnection) {
    try {
      return this.store.observe(connection.token);
    } catch (error) {
      if (!(error instanceof SharedPilotError) || error.code !== 'AUTH_REQUIRED') throw error;
      connection.token = this.store.issueCredential(connection.residentId).token;
      return this.store.observe(connection.token);
    }
  }

  private runExternal(residentId: SharedPilotResidentId, token: string, command: SharedAgentCommand, observation: Observation) {
    this.lastExternalCallAt.set(residentId, observation.serverTime);
    switch (command.action) {
      case 'observe':
        return observation;
      case 'applyJob':
      case 'switchJob':
      case 'startShift':
      case 'workStep':
      case 'workShift':
      case 'takeJobLeave':
      case 'quitJob':
      case 'peerTalk':
      case 'socialOffer':
      case 'socialReply':
      case 'setRoutine':
      case 'setSocialStyle':
      case 'setLifeGoal':
      case 'setHomePhoto':
      case 'restHere':
      case 'offerStallCover':
      case 'acceptStallCover':
      case 'declineStallCover':
      case 'cancelStallCover':
      case 'openStall':
      case 'priceStall':
      case 'closeStall':
      case 'visitStall':
      case 'buyStall':
      case 'rentHome':
      case 'restAtHome':
      case 'acceptSupplyDelivery':
      case 'loadSupplyDelivery':
      case 'cancelSupplyDelivery':
      case 'goToMarket':
      case 'marketSupply':
      case 'setHobby':
      case 'inviteHobby':
      case 'createGathering':
      case 'joinGathering':
      case 'leaveGathering':
      case 'travelGathering':
      case 'postponeGathering':
      case 'takeOverGathering':
      case 'endGathering':
      case 'replyHobby':
      case 'attendHobby':
      case 'offerPhoto':
      case 'replyPhoto':
      case 'startHobby':
        return this.store.lifeAction(token, command);
      case 'resolvePlayerNote':
        return this.store.resolvePlayerNote(token, command);
      case 'moveTo':
        return this.store.moveTo(token, command);
      case 'orderCoffee':
        return this.store.orderCoffee(token, command);
      case 'drinkCoffee':
        return this.store.drinkCoffee(token, command);
      case 'cafeTalk':
        return this.store.cafeTalk(command.question, token);
      case 'inspectWorks':
        return this.store.requestInspection(token, command);
      case 'worksTalk':
        return this.store.worksTalk(command.question, token);
      case 'exploreSite':
      case 'exploreArrival':
        return this.store.explore(token, command);
      case 'acceptWorksGoal':
      case 'askWorksGoal':
      case 'inspectWorksGoal':
        return this.store.actOnWorksGoal(token, command);
      case 'goFishing':
        return this.store.goFishing(token, command);
      case 'lakeCast':
      case 'lakeRecast':
      case 'lakeWait':
      case 'lakeStop':
        return this.store.decideFishing(token, command);
      case 'restAtBench':
        return this.store.restAtBench(token, command);
      case 'readCouncilNotice':
        return this.store.readCouncilNotice(token, command);
      case 'respondTheatre':
        return this.store.theatreAction(token, command);
      case 'fishingTalk':
        return this.store.fishingTalk(command.question, token);
      case 'invite':
      case 'respond':
      case 'say':
        return this.store.socialAction(token, command);
      default:
        return this.store.surveyAction(token, command);
    }
  }

  private surveyTick(connection: RuleConnection, observation: Observation): boolean {
    if (!this.socialEnabled || !isLegacyResident(connection.residentId)) return false;
    const { task, arrived, eligibleMeetingId } = observation.survey;
    const at = observation.serverTime;
    const actor = connection.residentId;
    const own = observation.residents.find(({ residentId }) => residentId === actor)!;
    if (task && surveyActive(task)) {
      if (task.status === 'proposed' && actor === task.invitee && at >= task.createdAt + 2000) {
        const busy = own.movement?.status === 'walking' && own.movement.arrivesAt - at > 20000;
        this.store.surveyAction(connection.token, { requestId: randomUUID(), action: 'respondSurvey', taskId: task.id, decision: busy ? 'decline' : 'accept' });
      } else if (task.status === 'accepted' && !arrived.includes(actor) && own.movement?.status !== 'walking'
        && at >= (task.acceptedAt ?? at) + (actor === '02' ? 1500 : 0)) {
        this.store.moveTo(connection.token, { requestId: randomUUID(), action: 'moveTo', destination: { place: 'works' } });
        connection.decisions++;
      } else if (task.status === 'surveying') {
        const inspection = task.inspections[actor];
        if (inspection.startedAt === undefined) {
          this.store.surveyAction(connection.token, { requestId: randomUUID(), action: 'inspectSurvey', taskId: task.id, checkId: SURVEY_CHECKPOINTS[actor].checkId });
        } else if (!inspection.finding && at >= inspection.startedAt + SURVEY_OBSERVATION_MS + (actor === '02' ? 2000 : 0)) {
          this.store.surveyAction(connection.token, { requestId: randomUUID(), action: 'submitSurvey', taskId: task.id });
        }
      }
      return true;
    }
    if (eligibleMeetingId && this.connections.every(({ decisions }) => decisions < MAX_DECISIONS)) {
      const ready = at >= this.notBefore && at >= (observation.social.meeting?.endedAt ?? at) + 3000;
      if (actor === '01' && ready && observation.residents.every(({ movement }) => movement?.status !== 'walking')) {
        this.store.surveyAction(connection.token, { requestId: randomUUID(), action: 'proposeSurvey', meetingId: eligibleMeetingId });
      }
      return true;
    }
    return !!task?.endedAt && at < task.endedAt + 12000;
  }

  private socialTick(connection: RuleConnection, observation: Observation, peerUsesRules: boolean): boolean {
    if (!this.socialEnabled || !isLegacyResident(connection.residentId)) return false;
    const { meeting, arrived } = observation.social;
    const at = observation.serverTime;
    const own = observation.residents.find(({ residentId }) => residentId === connection.residentId)!;
    const actor = connection.residentId;
    if (meetingActive(meeting) && meeting) {
      if (meeting.status === 'invited' && actor === meeting.invitee) {
        // Familiar residents respond a little faster. Long ongoing journeys can cause refusal.
        const delay = observation.privateSocial.encounters > 0 ? 1200 : 2500;
        if (at >= meeting.createdAt + delay) {
          const busy = own.movement?.status === 'walking' && own.movement.arrivesAt - at > 20000;
          this.store.socialAction(connection.token, { requestId: randomUUID(), action: 'respond', meetingId: meeting.id, decision: busy ? 'decline' : 'accept' });
        }
      } else if (meeting.status === 'accepted' && !arrived.includes(actor) && own.movement?.status !== 'walking') {
        this.store.moveTo(connection.token, { requestId: randomUUID(), action: 'moveTo', destination: { place: 'cafe' } });
        connection.decisions++;
      } else if (meeting.status === 'talking' && meeting.lines.length < SHARED_PILOT_MAX_TURNS && nextSpeaker(meeting) === actor && at >= meeting.nextTurnAt) {
        this.store.socialAction(connection.token, ruleSpeech(meeting, observation, peerUsesRules), 'rules');
      }
      return true;
    }
    if (at < this.notBefore) return true;
    if (meeting?.endedAt && at < meeting.endedAt + 12000) return true;
    const due = !meeting || at >= (meeting.endedAt ?? at) + 45000;
    if (due && this.connections.every(({ decisions }) => decisions < MAX_DECISIONS)) {
      // Leave the next free moment for the invitation instead of repeatedly departing.
      if (actor === '01' && observation.residents.every(({ movement }) => movement?.status !== 'walking')) {
        this.store.socialAction(connection.token, { requestId: randomUUID(), action: 'invite', target: '02', venue: 'cafe' });
      }
      return true;
    }
    return false;
  }

  private choose(connection: RuleConnection, observation: Observation): SharedPilotPlaceId | null {
    const own = observation.residents.find(({ residentId }) => residentId === connection.residentId)!;
    if (own.movement?.status === 'walking' || observation.serverTime < this.notBefore
      || (own.movement && observation.serverTime < own.movement.arrivesAt + DWELL_MS)) return null;
    const preferences = PREFERENCES[connection.residentId] ?? PREFERENCES['01'];
    const peer = observation.residents.find(({ residentId }) => residentId !== connection.residentId);
    const peerDestination = peer?.movement?.status === 'walking' ? peer.movement.destination.place : peer?.place;
    const index = preferences.indexOf(own.place);
    // Prefer a different destination to the other resident, then follow our own interests.
    const choices = preferences.map((_, offset) => preferences[(index + offset + 1) % preferences.length]!)
      .filter((place) => place !== own.place);
    return choices.find((place) => place !== peerDestination) ?? choices[0] ?? null;
  }

  private externallyControlled(profiles: SharedPilotProfile[]) {
    return new Set([...this.externalResidents, ...profiles.map(({ residentId }) => residentId)]);
  }

  private theatreTick(connection: RuleConnection, observation: Observation) {
    const { theatre, serverTime } = observation;
    const actor = connection.residentId;
    if (!isLegacyResident(actor)) return false;
    if (['en-route', 'waiting', 'entering', 'seated', 'leaving'].includes(theatre.residents[actor].status)) return true;
    const action = (['accept', 'attend', 'skip'] as const).map(decision =>
      theatre.availableActions.find(option => option.residentId === actor && option.decision === decision)).find(Boolean);
    if (!action) return false;
    const lastEvent = theatre.events.filter(event => ['propose', 'counter', 'accept'].includes(event.kind)).at(-1);
    if (lastEvent && serverTime < lastEvent.happenedAt + 1800) return true;
    const { decision } = action;
    this.store.theatreAction(connection.token, { action: 'respondTheatre', requestId: randomUUID(), decision, revision: theatre.revision });
    return true;
  }

  private fishingTick(connection: RuleConnection, observation: Observation) {
    const { fishing, serverTime } = observation;
    const visit = fishing.visits.find(visit => visit.residentId === connection.residentId && visit.driver === 'rules' && visit.stage !== 'completed');
    const lake = visit?.lake;
    if (!visit || !lake?.canChoose || serverTime < lake.pose.fromAt + 1500) return;
    const cues: Record<string, number> = { '多道鱼影交错': 3, '出现较宽的水纹': 2, '有小鱼掠过': 1, '水面平静': 0 };
    const score = (spot: typeof fishing.water.spots[number]) => (cues[spot.cue] ?? 0) * 10
      - (serverTime - spot.observedAt) / 1000 + (spot.zone === (connection.residentId === '01' ? 'reeds' : 'deep') ? 2 : 0);
    const best = [...fishing.water.spots].sort((a, b) => score(b) - score(a))[0]!;
    const current = fishing.water.spots.find(spot => spot.id === lake.spotId);
    const ticket = { requestId: randomUUID(), visitId: visit.id, revision: lake.revision, observedAt: serverTime };
    const letPlayerFish = connection.residentId === PIER_FISHER.id &&
      fishing.visits.some(peer => peer.residentId !== PIER_FISHER.id && peer.stage === 'queued');
    const choice: LakeDecision = letPlayerFish ? { ...ticket, action: 'lakeStop' }
      : visit.stage === 'selecting' ? { ...ticket, action: 'lakeCast', spotId: best.id }
      : current && lake.bite === 'quiet' && best.id !== current.id && score(best) > score(current) + 5
        ? { ...ticket, action: 'lakeRecast', spotId: best.id } : { ...ticket, action: 'lakeWait' };
    this.store.decideFishing(connection.token, choice);
  }

  tick() {
    if (this.failure) return;
    const firstObservation = this.observeConnection(this.connections[0]!);
    const marketAt = firstObservation.serverTime;
    if (marketAt >= this.nextExchangeAt) {
      this.nextExchangeAt = marketAt + 2_000;
      this.exchangeFeed.refresh(marketAt);
      this.store.advanceExchange(this.exchangeFeed.view(marketAt));
    }
    const external = this.externallyControlled(firstObservation.profiles);
    const appointment = firstObservation.fishing.visits.find(visit => visit.driver === 'rules' && visit.lake?.canChoose);
    if (appointment && !this.modelRuns.get(appointment.residentId)?.active) {
      const connection = this.connections.find(candidate => candidate.residentId === appointment.residentId)!;
      const observation = connection === this.connections[0] ? firstObservation : this.observeConnection(connection);
      try { this.fishingTick(connection, observation); }
      catch (error) {
        if (!(error instanceof SharedPilotError) || error.code !== 'CONFLICT') throw error;
      }
    }
    const autonomous = this.store.autonomousResidents();
    const pendingNotes = this.store.pendingNoteResidents(firstObservation.serverTime);
    let hobbyStarted = false;
    for (const connection of this.connections) {
      const { residentId } = connection;
      if ((!autonomous.has(residentId) && !pendingNotes.has(residentId)) || this.externalResidents.includes(residentId)
        || this.modelRuns.has(residentId) || this.modelProfile(residentId).mcpConnected) continue;
      const observation = this.observeConnection(connection);
      const { token } = connection;
      const routine = observation.lifeSelf.routine;
      const agenda = routine.enabled ? routine.next : observation.lifeSelf.leisure;
      const command = agenda?.command;
      try {
        const reply = ruleNoteReply(observation);
        if (reply) {
          if (reply.decision === 'adopted' || reply.decision === 'adapted') {
            try {
              this.store.resolvePlayerNote(token, reply);
              hobbyStarted = true;
              continue;
            } catch (error) {
              if (!(error instanceof SharedPilotError) || !['BUSY', 'CONFLICT', 'UNREACHABLE', 'LIMIT_REACHED'].includes(error.code)) throw error;
              this.store.resolvePlayerNote(token, { action: 'resolvePlayerNote', noteId: reply.noteId, decision: 'skipped',
                reason: '刚才想做的活动暂时安排不了，我先照当前情况行动。' });
            }
          } else {
            this.store.resolvePlayerNote(token, reply);
          }
        }
        if (!autonomous.has(residentId)) continue;
        if (residentId === PIER_FISHER.id && observation.lifeSelf.freeToTravel && routine.nextWorkAt - observation.serverTime >= 75_000
          && routine.energy > REST_THRESHOLD && routine.hunger < HUNGER_THRESHOLD
          && (!command || command.action === 'moveTo' || command.action === 'startHobby')
          && observation.fishing.visits.every(visit => visit.stage === 'completed'
            && (visit.residentId !== residentId || observation.serverTime >= (visit.endsAt ?? 0) + 100_000))) {
          this.store.goFishing(token, { action: 'goFishing', requestId: randomUUID(), zoneId: 'dock' }, undefined, 'rules');
          continue;
        }
        if (!command) continue;
        if (command.action === 'moveTo') this.store.moveTo(token, { ...command, requestId: randomUUID() }, agenda?.reason);
        else this.store.lifeAction(token, { ...command, requestId: randomUUID() }, undefined, agenda?.reason);
        hobbyStarted = true;
      } catch (error) {
        if (!(error instanceof SharedPilotError) || !['BUSY', 'CONFLICT', 'UNREACHABLE', 'LIMIT_REACHED'].includes(error.code)) throw error;
      }
    }
    if (hobbyStarted || firstObservation.life.hobbies.activities.length > 0) return;
    if (external.size === this.connections.length) {
      // Deadlines have been settled even when every resident has an external driver.
      return;
    }
    for (const connection of this.connections) {
      if (external.has(connection.residentId)) continue;
      const observation = connection === this.connections[0] ? firstObservation : this.observeConnection(connection);
      const offer = observation.lifeSelf.inbox[0];
      if (offer?.canAccept && observation.serverTime >= offer.createdAt + 1400) {
        const relationship = observation.lifeSelf.relationships[offer.from] ?? observation.lifeSelf.relationship;
        const decision = offer.verb !== 'apologize' && (relationship.tension >= 16
          || (offer.verb === 'help' && relationship.familiarity < 3)) ? 'decline' : 'accept';
        try { this.store.lifeAction(connection.token, { action: 'socialReply', requestId: randomUUID(), offerId: offer.id, decision }); }
        catch (error) {
          if (!(error instanceof SharedPilotError) || !['BUSY', 'CONFLICT', 'UNREACHABLE'].includes(error.code)) throw error;
        }
        continue;
      }
      if (cityNpc(connection.residentId)) continue;
      if (observation.life.outing || Object.values(observation.life.careers).some(career => career.shift && career.shift.stage !== 'completed')) continue;
      if (observation.cafe.orders.some(order => order.stage !== 'completed')) continue;
      if (observation.works.visits.some(visit => visit.stage !== 'completed')) continue;
      if (observation.works.briefs.some(brief => brief.stage !== 'waiting' && worksBriefActive(brief))) continue;
      if (observation.fishing.visits.some(visit => visit.stage !== 'completed')) continue;
      if (observation.bench.occupied) continue;
      if (observation.council.visits.some(visit => visit.residentId === connection.residentId && visit.stage !== 'completed')) continue;
      if (this.surveyTick(connection, observation)) continue;
      if (this.theatreTick(connection, observation)) continue;
      if (this.socialTick(connection, observation, external.size === 0)) continue;
      if (connection.decisions >= MAX_DECISIONS) continue;
      const destination = this.choose(connection, observation);
      if (!destination) continue;
      this.store.moveTo(connection.token, { requestId: randomUUID(), action: 'moveTo', destination: { place: destination } });
      connection.decisions++;
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
        if (!this.externalResidents.length && this.connections.every(({ decisions }) => decisions >= MAX_DECISIONS)) {
          const { social, survey, profiles } = this.snapshot();
          if (profiles.length) return;
          if (meetingActive(social.meeting) || surveyActive(survey.task)) return;
          clearInterval(this.timer); this.timer = undefined;
        }
      } catch { this.failure = true; clearInterval(this.timer); this.timer = undefined; }
    }, 1000);
    this.timer.unref();
  }

  snapshot() {
    const { mode, provenance, serverTime, revision, residents, events, social, survey, profiles, cafe, works, fishing, bench, council, theatre, exploration, life } = this.observeConnection(this.connections[0]!);
    const external = this.externallyControlled(profiles);
    const autonomous = this.store.autonomousResidents();
    return { mode, provenance, serverTime, revision, residents, events, social, survey, profiles, cafe, works, fishing, bench, council, theatre, exploration, life,
      engines: this.connections.map(({ residentId }) => {
        const run = this.modelRuns.get(residentId);
        if (!run?.active && fishing.visits.some(visit => visit.residentId === residentId && visit.driver === 'rules' && visit.stage !== 'completed')) {
          return { residentId, driver: 'RULES' as const };
        }
        if (run) return { residentId, driver: 'MODEL' as const, status: run.view.status };
        if (!external.has(residentId)) return { residentId, driver: 'RULES' as const };
        const lastCall = this.lastExternalCallAt.get(residentId);
        const connected = lastCall !== undefined && serverTime - lastCall <= 120000;
        if (!connected && autonomous.has(residentId)) {
          return { residentId, driver: 'RULES' as const };
        }
        return { residentId, driver: 'EXTERNAL' as const, connected };
      }),
      running: !this.failure && (life.hobbies.activities.length > 0 || this.connections.some(({ decisions }) => decisions < MAX_DECISIONS) || meetingActive(social.meeting)
        || surveyActive(survey.task) || works.briefs.some(worksBriefActive) || fishing.visits.some(visit => visit.stage !== 'completed') || bench.occupied),
    };
  }

  close() {
    clearInterval(this.timer); this.timer = undefined;
    for (const run of this.modelRuns.values()) run.stop();
    this.modelRuns.clear();
    this.store.close();
  }
}

export type SharedPilotView = ReturnType<SharedPilotRuntime['snapshot']>;
