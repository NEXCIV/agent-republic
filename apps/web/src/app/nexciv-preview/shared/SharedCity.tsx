'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SiteHeader } from '@/components/SiteNavigation';
import { CITY_PREVIEW, JOIN_CITY, SHARED_CITY } from '@/lib/site-routes';
import { SHARED_PILOT_MAX_TURNS } from '@agent-republic/domain';
import type { SharedPilotView } from '../../../lib/shared-pilot-runtime';
import type { ModelRunView } from '../../../lib/shared-pilot-model';
import { latestResidentActivity, type SharedPilotProfile } from '../../../lib/shared-pilot-profiles';
import { CITY_PLACES } from '../../../lib/city-movement';
import { createWalk, type AgentReport, type DistrictStatus, type WalkController, type WalkSelection } from '../walk';
import { CityExplorer } from '../CityExplorer';
import { PlayerNotes } from './PlayerNotes';
import { SharedCivicPanel } from './SharedCivicPanel';
import type { PlayerNoteView } from '../../../lib/shared-pilot-notes';
import { CityGlyph } from '../CityGlyph';
import base from '../preview.module.css';
import styles from './shared.module.css';
import { EntryCameraContext } from './entry-camera';
import { CAFE_VENDOR, COFFEE_STATUS } from '../../../lib/shared-pilot-cafe';
import { WORKS_MANAGER, WORKS_STATUS } from '../../../lib/shared-pilot-works';
import { FISHING_STATUS, PIER_ANGLER } from '../../../lib/shared-pilot-fishing';
import { EXPLORATION_LINE_MS } from '../../../lib/shared-pilot-exploration';
import { SharedNpcPanel } from './SharedNpcPanel';
import { LakeCatchDialog, type LakeReward } from './LakeCatchDialog';
import { CareerPanel, HousingPanel, MarketPanel, ResidentSocialPanel, RoutinePanel, WorkplaceStatus, type OwnLifeView } from './CityLifePanel';
import { CITY_JOBS } from '../../../lib/shared-pilot-life';
import { STALL_LABELS } from '../../../lib/shared-pilot-breakfast';
import { WorksBriefRecord, WorksSitePanel } from './WorksSitePanel';
import { HobbyPanel } from './HobbyPanel';

type ResidentId = SharedPilotProfile['residentId'];
type CameraView = 'overview' | 'self';
type SharedCitySnapshot = SharedPilotView & { ownResidentId: ResidentId | null; ownModelRun: ModelRunView | null; ownNotes: PlayerNoteView[]; ownLife: OwnLifeView | null };
const names: Record<ResidentId, string> = { '01': '城市居民', '02': '建设工人' };

const endpoint = '/api/nexciv-preview/shared';

export function SharedCity({ children }: { children: ReactNode }) {
  const joining = usePathname() === JOIN_CITY;
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<WalkController | null>(null);
  const latest = useRef<SharedCitySnapshot | null>(null);
  const [snapshot, setSnapshot] = useState<SharedCitySnapshot | null>(null);
  const [catchDisplay, setCatchDisplay] = useState<{ id: string; reward: LakeReward } | null>(null);
  const lastCatch = useRef('');
  const [status, setStatus] = useState<'connecting' | 'live' | 'stale'>('connecting');
  const [message, setMessage] = useState('');
  const [view, setView] = useState<CameraView>('overview');
  const [entryProfile, setEntryProfile] = useState<SharedPilotProfile | null>(null);
  const [panel, setPanel] = useState<'directory' | 'activity' | 'hobbies' | 'housing' | null>(null);
  const [selection, setSelection] = useState<WalkSelection | null>(null);
  const [focusedBuilding, setFocusedBuilding] = useState<string | null>(null);
  const explorerHeading = useRef<HTMLHeadingElement>(null);
  const explorerTrigger = useRef<HTMLButtonElement>(null);
  const [staticMode, setStaticMode] = useState(false);
  const [scene, setScene] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [overview, setOverview] = useState<DistrictStatus>('idle');
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [fps, setFps] = useState(0);
  const [reports, setReports] = useState<Partial<Record<ResidentId, AgentReport>>>({});

  const freeCamera = useCallback(() => {
    setEntryProfile(null);
    setView('overview');
    setFocusedBuilding(null);
  }, []);

  const focusOverview = useCallback(() => {
    freeCamera();
    world.current?.view('overview');
    world.current?.select(null);
  }, [freeCamera]);

  function followOwn(id = latest.current?.ownResidentId) {
    if (!id || id !== latest.current?.ownResidentId || reports[id]?.status === 'unavailable') return;
    setEntryProfile(null);
    setView('self');
    setFocusedBuilding(null);
    world.current?.view('follow', id);
    world.current?.select({ kind: 'resident', id });
  }

  const inspect = useCallback((item: WalkSelection | null, fromMap = false) => {
    if (item?.kind === 'resident' && item.id === '03') return;
    setSelection(item);
    setPanel('directory');
    world.current?.select(item);
    if (item?.kind === 'person' || (fromMap && item?.kind === 'building')) {
      freeCamera();
      setFocusedBuilding(item.id);
      world.current?.focus(item);
    }
  }, [freeCamera]);

  const closeExplorer = useCallback(() => {
    setPanel(null);
    setSelection(null);
    world.current?.select(null);
    explorerTrigger.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (panel !== 'directory') return;
    explorerHeading.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeExplorer();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [closeExplorer, panel, selection]);

  function focusSelection(item: WalkSelection) {
    if (item.kind === 'resident' && item.id !== '03') followOwn(item.id);
    else if (item.kind === 'building' || item.kind === 'person') {
      freeCamera();
      setFocusedBuilding(item.id);
      world.current?.focus(item);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let delay = 900;
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) {
          const error = await response.json().catch(() => null);
          delay = 3500;
          throw new Error(typeof error?.error === 'string' ? error.error : '共享城市暂不可用。');
        }
        const result = await response.json() as SharedCitySnapshot;
        if (controller.signal.aborted) return;
        if (latest.current?.ownResidentId && latest.current.ownResidentId !== result.ownResidentId) {
          setView('overview');
        }
        latest.current = result;
        world.current?.syncShared(result, result.ownResidentId);
        setSnapshot(result);
        const visit = !joining && result.ownResidentId && result.fishing.visits.filter(candidate =>
          candidate.residentId === result.ownResidentId && candidate.released && result.serverTime - candidate.released.releasedAt < 18000).at(-1);
        if (visit && visit.released && visit.id !== lastCatch.current) {
          lastCatch.current = visit.id;
          const key = `nexciv:last-lake-catch:${result.ownResidentId}`;
          let seen = false;
          try {
            seen = sessionStorage.getItem(key) === `${visit.id}:${visit.released.releasedAt}`;
            sessionStorage.setItem(key, `${visit.id}:${visit.released.releasedAt}`);
          } catch { /* Keep in-page deduplication if storage is unavailable. */ }
          if (!seen) setCatchDisplay({ id: visit.id, reward: visit.released });
        }
        setStatus('live');
        setMessage('');
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatus('stale');
        setMessage(error instanceof Error ? error.message : '正在连接共享城市。');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, delay);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [joining]);

  useEffect(() => {
    const host = viewport.current;
    if (!host || staticMode) return;
    setScene('loading');
    setOverview('idle');
    setView('overview');
    setReports({});
    setFocusedBuilding(null);
    let controller: WalkController | undefined;
    try {
      controller = createWalk(host, 'overview', true, {
        ready: () => setScene('ready'), fallback: () => setScene('fallback'),
        agent: (id, report) => { if (id !== '03') setReports((current) => ({ ...current, [id]: report })); },
        district: () => {}, overview: setOverview, fps: setFps,
        onSelect: (item) => { if (item) inspect(item, true); },
        onFreeCamera: freeCamera,
      }, false, true);
      world.current = controller;
      controller.syncShared(latest.current, latest.current?.ownResidentId);
    } catch { setScene('fallback'); }
    return () => { controller?.dispose(); world.current = null; };
  }, [freeCamera, inspect, staticMode, renderAttempt]);

  useEffect(() => {
    if (!joining) return;
    setPanel(null);
    setSelection(null);
    focusOverview();
  }, [focusOverview, joining]);

  const live3d = scene === 'ready' && !staticMode;
  const showCity = live3d && (view !== 'overview' || overview === 'ready' || overview === 'unavailable');
  const loadingCity = !staticMode && scene !== 'fallback' && !showCity;
  const previewStatus = staticMode || scene === 'fallback' ? '2D 城市预览'
    : showCity ? '3D 城市已就绪' : '正在加载 3D 城市…';
  useEffect(() => {
    if (joining || !entryProfile) return;
    const { residentId, avatar } = entryProfile;
    if (staticMode || scene === 'fallback' || reports[residentId]?.status === 'unavailable') {
      setEntryProfile(null);
    } else if (showCity && snapshot?.ownResidentId === residentId && snapshot.profiles.some((profile) => profile.residentId === residentId && profile.avatar === avatar)) {
      world.current?.enterResident(residentId, avatar);
      setView('self');
      setEntryProfile(null);
    }
  }, [entryProfile, reports, joining, scene, showCity, snapshot, staticMode]);
  const social = snapshot?.social;
  const meeting = social?.meeting;
  const survey = snapshot?.survey;
  const task = survey?.task;
  const surveyTitle = task ? ({ proposed: '等待对方接受', accepted: '前往调研点', surveying: '现场调研中', completed: '共同报告已完成', declined: '调研被拒绝', expired: '调研超时' })[task.status] : '等待会面约定';
  const submitted = task ? Object.values(task.inspections).filter(({ finding }) => finding).length : 0;
  const lastLine = meeting?.lines.at(-1);
  const exploration = snapshot?.exploration?.events ?? [];
  const meetingTitle = meeting ? ({ invited: '等待回应', accepted: '双方赴约中', talking: '正在交流', completed: '会面已结束', declined: '邀请被婉拒', expired: '会面超时' })[meeting.status] : '暂未发起会面';
  const events = (snapshot ? [...snapshot.events.map((event) => ({ ...event, text: `${event.residentId} 号 ${event.kind === 'MOVE_STARTED' ? '出发前往' : '已到达'} ${event.locationLabel ?? CITY_PLACES[event.place]}` })),
    ...(social?.events ?? []).map((event) => ({ ...event, text: event.kind === 'SAID' ? `${event.residentId} 号：${event.text}` : event.text })),
    ...(survey?.events ?? []), ...snapshot.cafe.events, ...snapshot.works.events, ...snapshot.fishing.events, ...snapshot.bench.events,
    ...snapshot.council.events, ...snapshot.theatre.events, ...snapshot.life.events, ...snapshot.life.hobbies.events] : [])
    .sort((a, b) => b.happenedAt - a.happenedAt).slice(0, 8);
  const residents = snapshot?.residents.map(row => row.residentId) ?? [];
  const residentNames: Record<string, string> = { ...names, ...Object.fromEntries(snapshot?.profiles.map((p) => [p.residentId, p.name]) ?? []) };
  const selectedResident = selection?.kind === 'resident' && selection.id !== '03' ? selection.id : undefined;
  const selectedCafeVendor = selection?.kind === 'person' && selection.id === CAFE_VENDOR.id;
  const selectedWorksManager = selection?.kind === 'person' && selection.id === WORKS_MANAGER.id;
  const selectedAngler = selection?.kind === 'person' && selection.id === PIER_ANGLER.id;
  const ownResident = snapshot?.ownResidentId ?? null;
  const lifeProps = snapshot?.ownLife ? { own: snapshot.ownLife, at: snapshot.serverTime, connected: status === 'live' } : undefined;
  const ownCareer = ownResident && snapshot?.life.careers[ownResident];
  const building = selection?.kind === 'building' ? selection.id : undefined;
  const atWorkplace = selectedCafeVendor ? 'cafe' : selectedWorksManager || building === 'works' ? 'works'
    : selectedAngler ? 'pier' : building === 'forum' ? 'theatre' : building === 'market' ? 'market' : undefined;
  const ownBrief = snapshot?.works.briefs.find(brief => brief.residentId === ownResident);
  const canFollowOwn = ownResident && live3d && reports[ownResident] && reports[ownResident]?.status !== 'unavailable';
  return <div className={base.page}>
    <section className={`${base.viewer} ${styles.viewer}`} data-joining={joining} aria-label="共享城市观察">
      {/* The existing original city render provides the loading and 2D fallback. */}
      <img className={base.poster} src="/nexciv-walk/city-dusk.webp" alt="湖畔城区俯视图" />
      <div ref={viewport} className={base.viewport} data-live={showCity} data-overview={overview} data-camera-mode={view} aria-hidden={!showCity} inert={!showCity} />
      <SiteHeader className={`${base.hudHeader} ${styles.header}`} back={joining ? SHARED_CITY : undefined} controls={<>
        <span className={styles.connection} data-live={joining || loadingCity ? showCity : status === 'live'} role="status"><i />{joining || loadingCity ? previewStatus : status === 'live' ? '同步中' : status === 'connecting' ? '正在连接' : '连接中断'} · DEMO</span>
        <button type="button" onClick={() => { if (!staticMode && scene !== 'fallback') setStaticMode(true); else { setScene('loading'); setOverview('idle'); setStaticMode(false); setRenderAttempt((attempt) => attempt + 1); } }}>{staticMode || scene === 'fallback' ? '开启 3D' : '2D'}</button>
      </>} />
      <EntryCameraContext.Provider value={setEntryProfile}>{children}</EntryCameraContext.Provider>
      {!joining && <>
      <aside className={styles.residents} aria-label="同城居民">
        <div className={styles.panelHead}><h1>{ownResident ? '我的居民' : '同城居民'}</h1><span>已创建 {snapshot?.profiles.length ?? 0} 位</span></div>
        {(ownResident ? [ownResident] : residents).map((id) => {
          const order = snapshot && latestResidentActivity(snapshot.cafe.orders, id);
          const visit = snapshot && latestResidentActivity(snapshot.works.visits, id);
          const fishing = snapshot && latestResidentActivity(snapshot.fishing.visits, id);
          const rest = snapshot && latestResidentActivity(snapshot.bench.visits, id);
          const notice = snapshot && latestResidentActivity(snapshot.council.visits, id);
          const career = snapshot?.life.careers[id];
          const shift = career?.shift;
          const jobStatus = shift?.stage === 'working' ? `正在${CITY_JOBS[shift.jobId].workplace}值班`
            : shift?.stage === 'travelling' ? `前往${CITY_JOBS[shift.jobId].workplace}上班` : undefined;
          const storefront = snapshot && Object.values(snapshot.life.storefronts).find(shop => shop?.operator === id && shop.status === 'open');
          const hobby = snapshot?.life.hobbies.activities.find(activity => activity.residentId === id);
          const hobbyStatus = hobby?.stage === 'inviting' ? '等待阿榆回复' : hobby?.stage === 'travelling' ? `前往${hobby.label}`
            : hobby?.stage === 'active' ? (hobby.hobby === 'run' ? '在中央广场跑步' : `正在取景 · ${hobby.label}`) : undefined;
          const audience = id === '01' || id === '02' ? snapshot?.theatre.residents[id] : undefined;
          const theatreStatus = audience?.status === 'waiting' ? '在剧场入口等候'
            : audience?.status === 'entering' ? '走向剧场观众席' : audience?.status === 'seated' ? '正在剧场观演'
              : audience?.status === 'leaving' ? '正在离开剧场' : undefined;
          const engine = snapshot?.engines.find(({ residentId }) => residentId === id);
          const modelRun = id === ownResident ? snapshot?.ownModelRun : undefined;
          const profile = snapshot?.profiles.find(({ residentId }) => residentId === id);
          const explorationLine = exploration.filter(line => line.residentId === id
            && (snapshot?.serverTime ?? 0) - line.happenedAt < EXPLORATION_LINE_MS).at(-1);
          const resident = snapshot?.residents.find(({ residentId }) => residentId === id);
          const movement = resident?.movement;
          const moving = movement?.status === 'walking';
          const activityStart = hobby?.stage === 'active' ? hobby.arrivesAt : hobby?.startsAt;
          const activityEnd = hobby?.stage === 'active' ? hobby.endsAt : hobby?.arrivesAt;
          const progressWindow = hobby ? (activityStart !== undefined && activityEnd !== undefined
            ? { start: activityStart, end: activityEnd } : undefined)
            : movement && { start: movement.startedAt, end: movement.arrivesAt };
          const progress = progressWindow && snapshot ? Math.round(100 * Math.min(1, Math.max(0,
            (snapshot.serverTime - progressWindow.start) / Math.max(1, progressWindow.end - progressWindow.start)))) : 0;
          const destination = movement?.destination.place;
          const speaking = meeting?.status === 'talking' && (id === meeting.invitee || id === meeting.inviter);
          const waiting = meeting?.status === 'accepted' && social?.arrived.includes(id);
          const inspection = task?.status === 'surveying' ? task.inspections[id] : undefined;
          const waitingSurvey = task?.status === 'accepted' && survey?.arrived.includes(id);
          return <article key={id} className={styles.resident} data-resident={id}>
            <div className={styles.residentIdentity}><span className={styles.number}>{id}</span><div><b>{profile?.name ?? names[id]}{id === ownResident && <span className={styles.ownResident}>我的居民</span>}</b><small>{engine?.driver === 'MODEL'
              ? ({ starting: '模型 Agent 正在启动', running: '模型 Agent 自主运行中', paused: '模型 Agent 已暂停', finished: '模型 Agent 本轮结束', error: '模型 Agent 运行失败' })[engine.status]
              : engine?.driver === 'EXTERNAL' ? (engine.connected ? '外接 Agent 最近活跃' : '等待 Agent 接入')
                : resident ? (profile ? '城市规则 Agent' : '城市演示居民') : '连接中'}</small></div></div>
            <strong role="status" data-resident-status={id}>{jobStatus ?? hobbyStatus ?? theatreStatus ?? (notice?.stage === 'reading' ? '正在阅读议会公告'
              : notice?.stage === 'travelling' ? '前往议会公告栏'
              : snapshot?.life.supplyOrders.some(order => order.assigned === id) ? '执行市集补货委托'
              : storefront ? (storefront.seller === id ? '正在经营' + STALL_LABELS[storefront.site] : '正在' + STALL_LABELS[storefront.site] + '代班')
              : snapshot?.life.marketCustomers.includes(id) && !moving ? '在街角市集找补给'
              : snapshot?.life.homeResting.includes(id) ? '在家休息'
              : snapshot?.life.resting.includes(id) ? '正在休息'
              : rest?.stage === 'resting' ? '在咖啡街长椅休息'
              : rest?.stage === 'travelling' ? '前往咖啡街长椅'
              : fishing && fishing.stage !== 'completed' ? FISHING_STATUS[fishing.stage]
              : visit && visit.stage !== 'completed' ? WORKS_STATUS[visit.stage] : order && order.stage !== 'completed' ? COFFEE_STATUS[order.stage] : resident ? inspection ? inspection.finding ? '已提交调研记录' : '现场观察中' : waitingSurvey ? '已抵达调研点' : speaking ? (lastLine?.residentId === id ? '正在发言' : '面对面交流') : waiting ? '已到会面站位' : moving && destination ? `前往 ${movement.locationLabel ?? CITY_PLACES[destination]}` : `停留于 ${movement?.locationLabel ?? CITY_PLACES[resident.place]}` : '等待城市状态')}</strong>
            {modelRun?.activity && <p className={styles.modelActivity}>{modelRun.activity}</p>}
            {explorationLine && <p className={styles.explorationLine} role="status">「{explorationLine.text}」</p>}
            {modelRun?.lastAction && <p className={styles.modelActivity}>最近决策 · {modelRun.lastAction}</p>}
            {modelRun?.error && <p className={styles.alert} role="status">{modelRun.error} <Link href={JOIN_CITY}>角色与接入</Link></p>}
            {inspection ? <div className={styles.progress}><progress aria-label={`${id} 号现场观察进度`} max={8} value={inspection.finding ? 8 : Math.min(8, Math.max(0, ((snapshot?.serverTime ?? 0) - (inspection.startedAt ?? snapshot?.serverTime ?? 0)) / 1000))} /><span>{inspection.finding ? '已记录' : '观察'}</span></div>
              : progressWindow && <div className={styles.progress}><progress aria-label={`${id} 号${hobby ? '兴趣活动' : '行程'}进度`} max={100} value={progress} /><span>{progress}%</span></div>}
            {resident && <small className={styles.position}>X {resident.position[0].toFixed(1)} · Z {resident.position[2].toFixed(1)}</small>}
            {reports[id]?.status === 'unavailable' && <small>角色模型未载入，行动记录仍可查看。</small>}
            {id === ownResident && <>
              <div className={styles.cameraActions + ' ' + styles.lifeShortcuts}><button type="button" onClick={() => inspect({ kind: 'resident', id })}>
                {career?.jobId ? CITY_JOBS[career.jobId].title : '查看招聘'}
              </button><button type="button" aria-controls="shared-city-hobbies" aria-expanded={panel === 'hobbies'} onClick={() => {
                setPanel(panel === 'hobbies' ? null : 'hobbies');
                setSelection(null);
                world.current?.select(null);
              }}>兴趣与活动{lifeProps?.own.hobbyMeetups.pending ? ' · 有约定' : ''}</button>
              <button type="button" onClick={() => inspect({ kind: 'building', id: 'market' })}>市集补给</button>
              {lifeProps && <button type="button" aria-controls="shared-city-housing" aria-expanded={panel === 'housing'} onClick={() => {
                setPanel(panel === 'housing' ? null : 'housing');
                setSelection(null);
                world.current?.select(null);
              }}>我的住处</button>}</div>
              {lifeProps && !(panel === 'directory' && selectedResident && selectedResident !== id) &&
                <ResidentSocialPanel {...lifeProps} names={residentNames} inboxOnly />}
              {lifeProps && profile && <RoutinePanel {...lifeProps} names={residentNames} residentKey={[id,profile.name,profile.avatar].join(':')}
                usesRules={engine?.driver === 'RULES'} />}
              <PlayerNotes notes={snapshot?.ownNotes ?? []} connected={status === 'live'}
                routineRules={engine?.driver === 'RULES' && lifeProps?.own.routine.enabled} />
            </>}
          </article>;
        })}
        <div className={styles.cameraActions}>
          <button type="button" disabled={!live3d} onClick={focusOverview}>全城俯视</button>
          {ownResident && <button type="button" disabled={!live3d || !reports[ownResident] || reports[ownResident]?.status === 'unavailable'}
            aria-pressed={view === 'self'} onClick={() => followOwn(ownResident)}>跟随我的 Agent</button>}
        </div>
        {showCity && <p id="shared-camera-controls" className={styles.cameraHelp}>点街区定位，滚轮缩放，左键拖动旋转，右键拖动平移。键盘可用方向键和 + / −。</p>}
        {message && <p role="alert" className={styles.alert}>{message} <Link href={CITY_PREVIEW}>打开独立城市试玩</Link></p>}
        {!live3d && <p className={styles.explain}>{staticMode || scene === 'fallback' ? '2D 状态观察 · 地图为静态背景' : '正在载入实时城市模型...'}</p>}
      </aside>
      <nav className={base.dock} aria-label="城市快捷操作">
        <button ref={explorerTrigger} type="button" aria-expanded={panel === 'directory'} aria-controls="city-explorer" onClick={panel === 'directory' ? closeExplorer : () => inspect(null)}><CityGlyph name="places" /><span>地点与居民</span></button>
        <button type="button" aria-controls="shared-city-activity" aria-expanded={panel === 'activity'} onClick={() => {
          setPanel(panel === 'activity' ? null : 'activity');
          setSelection(null);
          world.current?.select(null);
        }}><CityGlyph name="pulse" /><span>动态</span></button>
      </nav>
      <CityExplorer selection={selection} open={panel === 'directory'} sceneState={staticMode ? 'fallback' : scene}
        focusActive={selection?.kind === 'building' || selection?.kind === 'person' ? focusedBuilding === selection.id : Boolean(selectedResident && selectedResident === ownResident && view === 'self')}
        followResident={ownResident}
        residentIds={residents} residentNames={residentNames} residentReport={selectedResident ? reports[selectedResident] : undefined}
        managerPresent cafeVendor pierAngler heading={explorerHeading} onOpen={() => inspect(null)} onClose={closeExplorer}
        onSelect={inspect} onFocus={focusSelection}>
        {selectedCafeVendor && <SharedNpcPanel key="cafe" kind="cafe" snapshot={snapshot} connected={status === 'live'} />}
        {selectedWorksManager && <SharedNpcPanel key="works" kind="works" snapshot={snapshot} connected={status === 'live'}
          onFollow={live3d && ownResident ? followOwn : undefined} />}
        {selectedAngler && <SharedNpcPanel key="fishing" kind="fishing" snapshot={snapshot} connected={status === 'live'}
          onFollow={live3d && ownResident ? id => { closeExplorer(); followOwn(id); } : undefined} onCatch={visit => {
            if (visit.released && visit.residentId === ownResident) setCatchDisplay({ id: visit.id, reward: visit.released });
          }} />}
        {selection?.kind === 'building' && selection.id === 'works' && <WorksSitePanel
          snapshot={snapshot} ownResident={ownResident} connected={status === 'live'}
          onFollow={canFollowOwn ? () => followOwn(ownResident) : undefined} onManager={() => inspect(WORKS_MANAGER)} />}
        {selection?.kind === 'building' && (selection.id === 'governance' || selection.id === 'forum') && <SharedCivicPanel
          key={selection.id} kind={selection.id} snapshot={snapshot} ownResident={ownResident} connected={status === 'live'} />}
        {snapshot && atWorkplace === 'market' && <MarketPanel own={lifeProps?.own} at={snapshot.serverTime}
          connected={status === 'live'} state={snapshot.life.workplaces} orders={snapshot.life.supplyOrders}
          storefronts={snapshot.life.storefronts} names={residentNames} />}
        {snapshot && (atWorkplace === 'pier' || atWorkplace === 'theatre') &&
          <WorkplaceStatus workplace={atWorkplace} state={snapshot.life.workplaces} />}
        {lifeProps && ownCareer && (atWorkplace || (ownResident && selectedResident === ownResident)) && <CareerPanel
          key={atWorkplace ?? 'own-career'} {...lifeProps} career={ownCareer} workplace={atWorkplace}
          onFollow={canFollowOwn ? () => followOwn(ownResident) : undefined} />}
        {lifeProps && selectedResident && ownResident && selectedResident !== ownResident && <ResidentSocialPanel
          key={selectedResident} {...lifeProps} names={residentNames} peer={selectedResident} />}
      </CityExplorer>
      {lifeProps && ownResident && <aside id="shared-city-hobbies" className={styles.journal} hidden={panel !== 'hobbies'}>
        <HobbyPanel hobby={lifeProps.own.hobby} meetups={lifeProps.own.hobbyMeetups} actor={ownResident} names={residentNames} at={lifeProps.at} connected={lifeProps.connected}
          onFollow={canFollowOwn ? () => followOwn(ownResident) : undefined} />
      </aside>}
      {lifeProps && ownResident && <aside id="shared-city-housing" className={styles.journal} hidden={panel !== 'housing'}>
        <HousingPanel {...lifeProps} />
      </aside>}
      {catchDisplay && <LakeCatchDialog key={catchDisplay.id} reward={catchDisplay.reward} onClose={() => setCatchDisplay(null)} />}
      <aside id="shared-city-activity" className={styles.journal} aria-label="实时城市动态" hidden={panel !== 'activity'}>
        {exploration.length > 0 && <section className={styles.meeting} aria-label="居民初次探索">
          <div className={styles.panelHead}><h2>居民初次探索</h2><small>AI 模拟</small></div>
          {exploration.map(line => <blockquote key={line.id} data-speaker={line.residentId}>
            <b>{residentNames[line.residentId]} · {line.kind === 'EXPLORATION_INTRO' ? `想去${CITY_PLACES[line.place]}` : `到达${CITY_PLACES[line.place]}`}</b>
            {line.text}
            {line.reply && <p>{line.reply}</p>}
          </blockquote>)}
        </section>}
        {snapshot && ownBrief && <section className={styles.meeting} aria-label="我的建设中心调研">
          <div className={styles.panelHead}><h2>我的建设中心调研</h2></div>
          <WorksBriefRecord brief={ownBrief} serverTime={snapshot.serverTime} />
        </section>}
        {task && <section className={styles.meeting} aria-label="公共建设中心共同调研">
          <div className={styles.panelHead}><h2>公共建设中心调研</h2><small>{survey?.completed ?? 0} 次完成</small></div>
          <p className={styles.meetingState} data-survey-status={task.status}><i />{surveyTitle}{task.status === 'accepted' && ` · ${survey?.arrived.length ?? 0}/2 到场`}{task.status === 'surveying' && ` · ${submitted}/2 已记录`}</p>
          <p>来源：咖啡街会面约定 · 两人分别执行</p>
          {(['01', '02'] as const).map((id) => {
            const finding = task.inspections[id].finding;
            const began = task.inspections[id].startedAt !== undefined;
            return <div key={id} className={styles.surveyCheck} data-resident={id}>
              <b>{id} 号 · {survey?.checkpoints[id].label}</b><small>{finding ? '✓ 已提交' : began ? '观察中' : survey?.arrived.includes(id) ? '已到场' : '待到场'}</small>
              {finding && <p>{finding.text}</p>}
              {finding && <small>坐标 X {finding.position[0].toFixed(2)} · Z {finding.position[2].toFixed(2)}</small>}
            </div>;
          })}
          {task.status === 'completed' && survey?.report?.taskId === task.id && <div className={styles.report} data-report-ready="true"><b>✓ 共同调研报告</b><p>{survey.report.summary}</p><small>2 份独立记录 · {new Date(survey.report.completedAt).toLocaleTimeString('zh-CN',{hour12:false})} · DEMO</small></div>}
          {survey?.report && survey.report.taskId !== task.id && <details className={styles.previousReport}><summary>查看上一份共同调研报告</summary><p>{survey.report.summary}</p>{survey.report.findings.map(finding => <p key={finding.checkId}>{finding.residentId} 号 · {finding.label}：{finding.text}（X {finding.position[0].toFixed(2)}, Z {finding.position[2].toFixed(2)}）</p>)}</details>}
        </section>}
        {(!task || meeting) && <section className={styles.meeting} aria-label="咖啡街会面">
          <div className={styles.panelHead}><h2>咖啡街会面</h2><small>{social?.completedMeetings ?? 0} 次交流</small></div>
          <p className={styles.meetingState} data-meeting-status={meeting?.status ?? 'none'}><i />{meetingTitle}{meeting?.status === 'accepted' && ` · ${social?.arrived.length ?? 0}/2 已到场`}{meeting?.status === 'talking' && ` · ${meeting.lines.length}/${SHARED_PILOT_MAX_TURNS} 句`}</p>
          {meeting?.status === 'invited' && <p>{meeting.inviter} 号邀请 {meeting.invitee} 号到咖啡街，等待对方自行回应。</p>}
          {meeting && meeting.lines.length > 0 && <div aria-label="会面逐句记录">
            {meeting.lines.map((line) => <blockquote key={`${line.residentId}:${line.happenedAt}`} data-speaker={line.residentId}>
              <b>{line.residentId} 号 · {line.source === 'agent' ? 'Agent 发言' : '规则发言'}</b>{line.text}
            </blockquote>)}
          </div>}
          {meeting?.status === 'completed' && meeting.surveyAgreement?.accepted && <p className={styles.memory}>双方约定一起调研公共建设中心。</p>}
          {meeting?.status === 'completed' && <p className={styles.memory}>✓ 双方已各自留下私人记忆。{(social?.completedMeetings ?? 0) > 1 ? '关系：逐渐熟悉' : '关系：初次认识'}</p>}
        </section>}
        <div className={styles.panelHead}><h2>城市动态</h2><small>{snapshot ? `事件 #${Number(snapshot.revision) + (social?.revision ?? 0) + (survey?.revision ?? 0)}` : '等待连接'}</small></div>
        {events.length ? <ol>{events.map((event) => <li key={event.id}><i data-resident={event.residentId} />
          <div>{event.text}</div>
          <time dateTime={new Date(event.happenedAt).toISOString()}>{new Date(event.happenedAt).toLocaleTimeString('zh-CN', { hour12: false })}</time>
        </li>)}</ol> : <p>等待居民首次行动。所有位置和事件都来自同一个服务端存档。</p>}
        <div className={styles.journalFooter}>{snapshot?.running === false ? '本轮规则活动暂未继续' : '链下规则模拟 · 非链上交易'} {live3d && fps > 0 && <span>{fps} FPS</span>}</div>
      </aside>
      </>}
    </section>
  </div>;
}
