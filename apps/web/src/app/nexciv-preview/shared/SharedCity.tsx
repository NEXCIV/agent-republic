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
import { SHARED_CITY_PLACES as CITY_PLACES } from '../../../lib/city-movement';
import { createWalk, type AgentReport, type DistrictStatus, type WalkController, type WalkSelection } from '../walk';
import { CityExplorer } from '../CityExplorer';
import { CityLoading } from '../CityLoading';
import { CityExchange } from './CityExchange';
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
import { CareerPanel, DiningPanel, HousingPanel, MarketPanel, ResidentActions, ResidentSocialPanel, ResidentVitals, RoutinePanel, WorkplaceStatus, type OwnLifeView } from './CityLifePanel';
import { CITY_JOBS } from '../../../lib/shared-pilot-life';
import { CAFE_OWNER, CITY_NPCS, PIER_FISHER, cityNpcNames } from '../../../lib/shared-pilot-city-npc';
import { STALL_LABELS } from '../../../lib/shared-pilot-breakfast';
import { WorksBriefRecord, WorksSitePanel } from './WorksSitePanel';
import { HobbyPanel } from './HobbyPanel';
import { ResidentPortrait } from './ResidentPortrait';
import { ResidentReturn } from './ResidentReturn';
import { GatheringPanel } from './GatheringPanel';
import { OUTINGS } from '../../../lib/shared-pilot-hobby-routes';

type ResidentId = SharedPilotProfile['residentId'];
type CameraView = 'overview' | 'self';
type CityPanel = 'directory' | 'activity' | 'hobbies' | 'gatherings' | 'housing' | 'career' | 'routine' | 'notes' | 'exchange';
type SharedCitySnapshot = SharedPilotView & { ownResidentId: ResidentId | null; ownModelRun: ModelRunView | null; ownNotes: PlayerNoteView[]; ownLife: OwnLifeView | null };
const names: Record<ResidentId, string> = { '01': '城市居民', '02': '建设工人' };

const endpoint = '/api/nexciv-preview/shared';
const cityClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const shortcuts = [
  { panel: 'career', icon: 'career', label: '职业', ownerOnly: true },
  { panel: 'routine', icon: 'calendar', label: '日程', ownerOnly: true },
  { panel: 'directory', icon: 'places', label: '地点与居民', ownerOnly: false },
  { panel: 'hobbies', icon: 'camera', label: '兴趣与活动', ownerOnly: true },
  { panel: 'gatherings', icon: 'calendar', label: '街区活动', ownerOnly: false },
  { panel: 'housing', icon: 'home', label: '我的住处', ownerOnly: true },
  { panel: 'activity', icon: 'pulse', label: '动态', ownerOnly: false },
] as const;

function HudPanel({ id, title, open, onClose, children }: {
  id: Exclude<CityPanel, 'directory'>; title: string; open: boolean; onClose: () => void; children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = `shared-city-${id}-title`;
  useEffect(() => { if (open) heading.current?.focus({ preventScroll: true }); }, [open]);

  return <aside id={`shared-city-${id}`} className={styles.sidePanel} aria-labelledby={headingId} hidden={!open}>
    <div className={styles.drawerHead}>
      <h2 ref={heading} id={headingId} tabIndex={-1}>{title}</h2>
      <button type="button" onClick={onClose} aria-label={`关闭${title}`}><CityGlyph name="close" /></button>
    </div>
    {children}
  </aside>;
}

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
  const [panel, setPanel] = useState<CityPanel | null>(null);
  const [selection, setSelection] = useState<WalkSelection | null>(null);
  const [focusedBuilding, setFocusedBuilding] = useState<string | null>(null);
  const explorerHeading = useRef<HTMLHeadingElement>(null);
  const explorerTrigger = useRef<HTMLButtonElement>(null);
  const panelTrigger = useRef<HTMLButtonElement | null>(null);
  const [staticMode, setStaticMode] = useState(false);
  const modeControl = useRef<HTMLButtonElement>(null);
  const [albumFocus, setAlbumFocus] = useState(0);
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
    const exchange = item?.kind === 'building' && item.id === 'governance';
    setSelection(item);
    setPanel(exchange ? 'exchange' : 'directory');
    world.current?.select(exchange ? null : item);
    if (item?.kind === 'person' || (item?.kind === 'building' && fromMap && !exchange)) {
      freeCamera();
      setFocusedBuilding(item.id);
      world.current?.focus(item);
    }
  }, [freeCamera]);

  const closeExplorer = useCallback(() => {
    setPanel(null);
    setSelection(null);
    world.current?.select(null);
    const trigger = panelTrigger.current ?? explorerTrigger.current;
    window.requestAnimationFrame(() => trigger?.focus({ preventScroll: true }));
    panelTrigger.current = null;
  }, []);

  function togglePanel(target: CityPanel, trigger?: HTMLButtonElement) {
    if (panel === target) { closeExplorer(); return; }
    panelTrigger.current = trigger ?? null;
    if (target === 'directory') { inspect(null); return; }
    setPanel(target);
    setSelection(null);
    world.current?.select(null);
  }

  function openAlbum(trigger: HTMLButtonElement) {
    if (panel !== 'hobbies') togglePanel('hobbies', trigger);
    setAlbumFocus(value => value + 1);
  }

  useEffect(() => {
    if (panel === 'directory') explorerHeading.current?.focus({ preventScroll: true });
  }, [panel, selection]);

  useEffect(() => {
    if (!panel || panel === 'exchange') return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeExplorer();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [closeExplorer, panel]);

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
        onEntryReady: () => { setView('self'); setEntryProfile(null); },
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

  const live3d = scene === 'ready' && overview === 'ready' && !staticMode;
  const failed3d = scene === 'fallback' || overview === 'unavailable'
    || (entryProfile !== null && reports[entryProfile.residentId]?.status === 'unavailable');
  const loadStage = staticMode ? null : failed3d ? 'failed' : scene !== 'ready' ? 'scene'
    : overview !== 'ready' ? 'overview' : !snapshot ? 'sync' : entryProfile && !joining ? 'resident' : null;
  const showLoading = !joining && loadStage !== null;
  const previewStatus = staticMode ? '2D 城市预览' : ({
    failed: '3D 城市加载失败', scene: '正在加载 3D 城市…', overview: '正在加载全城地图…',
    sync: '正在同步城市状态…', resident: '正在加载你的居民…', ready: '3D 城市已就绪',
  })[loadStage ?? 'ready'];
  const entryMatches = Boolean(entryProfile && snapshot?.ownResidentId === entryProfile.residentId
    && snapshot.profiles.some(profile => profile.residentId === entryProfile.residentId && profile.avatar === entryProfile.avatar));
  useEffect(() => {
    if (!joining && live3d && !failed3d && entryProfile && entryMatches) {
      world.current?.enterResident(entryProfile.residentId, entryProfile.avatar);
    }
  }, [entryProfile, entryMatches, failed3d, joining, live3d]);

  function useStatic() {
    setEntryProfile(null);
    setStaticMode(true);
    window.requestAnimationFrame(() => modeControl.current?.focus({ preventScroll: true }));
  }

  function start3D() {
    setScene('loading');
    setOverview('idle');
    setStaticMode(false);
    setRenderAttempt(attempt => attempt + 1);
  }
  const social = snapshot?.social;
  const meeting = social?.meeting;
  const survey = snapshot?.survey;
  const task = survey?.task;
  const surveyTitle = task ? ({ proposed: '等待对方接受', accepted: '前往调研点', surveying: '现场调研中', completed: '共同报告已完成', declined: '调研被拒绝', expired: '调研超时' })[task.status] : '等待会面约定';
  const submitted = task ? Object.values(task.inspections).filter(({ finding }) => finding).length : 0;
  const lastLine = meeting?.lines.at(-1);
  const exploration = snapshot?.exploration?.events ?? [];
  const meetingTitle = meeting ? ({ invited: '等待回应', accepted: '双方赴约中', talking: '正在交流', completed: '会面已结束', declined: '邀请被婉拒', expired: '会面超时' })[meeting.status] : '暂未发起会面';
  const orderedEvents = (snapshot ? [...snapshot.events.map((event) => ({ ...event, text: `${event.residentId} 号 ${event.kind === 'MOVE_STARTED' ? '出发前往' : '已到达'} ${event.locationLabel ?? CITY_PLACES[event.place]}` })),
    ...(social?.events ?? []).map((event) => ({ ...event, text: event.kind === 'SAID' ? `${event.residentId} 号：${event.text}` : event.text })),
    ...(survey?.events ?? []), ...snapshot.cafe.events, ...snapshot.works.events, ...snapshot.fishing.events, ...snapshot.bench.events,
    ...snapshot.theatre.events, ...snapshot.life.events, ...snapshot.life.hobbies.events] : [])
    .sort((a, b) => b.happenedAt - a.happenedAt);
  const events = orderedEvents.slice(0, 8);
  const residents = snapshot?.residents.map(row => row.residentId).filter(id => id !== CAFE_OWNER.id && id !== PIER_FISHER.id) ?? [];
  const residentNames: Record<string, string> = { ...names, ...Object.fromEntries(CITY_NPCS.map(npc => [npc.id, npc.name])),
    ...Object.fromEntries(snapshot?.profiles.map((p) => [p.residentId, p.name]) ?? []) };
  const selectedResident = selection?.kind === 'resident' && selection.id !== '03' ? selection.id : undefined;
  const selectedCafeVendor = selection?.kind === 'person' && selection.id === CAFE_VENDOR.id;
  const selectedWorksManager = selection?.kind === 'person' && selection.id === WORKS_MANAGER.id;
  const selectedAngler = selection?.kind === 'person' && selection.id === PIER_ANGLER.id;
  const inspectedId = selectedCafeVendor ? CAFE_OWNER.id : selectedAngler ? PIER_FISHER.id : selectedResident;
  const selected = snapshot?.residents.find(({ residentId }) => residentId === inspectedId);
  const npc = selected?.npc;
  const ownResident = snapshot?.ownResidentId ?? null;
  const lifeProps = snapshot?.ownLife ? { own: snapshot.ownLife, at: snapshot.serverTime, connected: status === 'live' } : undefined;
  const ownPhotoPlan = lifeProps?.own.hobbyMeetups.plans.find(plan =>
    plan.outing.endsWith('-photo') && (plan.status === 'invited' || plan.status === 'agreed' || plan.status === 'active'));
  const newestPhotoGift = lifeProps?.own.photoAlbum.received[0];
  const welcome = lifeProps?.own.welcome;
  const tradeoff = lifeProps?.own.tradeoff;
  const ownCareer = ownResident && snapshot?.life.careers[ownResident];
  const ownProfile = ownResident && snapshot?.profiles.find(profile => profile.residentId === ownResident);
  const ownEngine = ownResident && snapshot?.engines.find(engine => engine.residentId === ownResident);
  const building = selection?.kind === 'building' ? selection.id : undefined;
  const atWorkplace = selectedCafeVendor ? 'cafe' : selectedWorksManager || building === 'works' ? 'works'
    : selectedAngler ? 'pier' : building === 'forum' ? 'theatre' : building === 'market' ? 'market' : undefined;
  const ownBrief = snapshot?.works.briefs.find(brief => brief.residentId === ownResident);
  const npcEvents = npc ? orderedEvents.filter(event => event.residentId === inspectedId).slice(0, 3) : [];
  let npcActivity: string | undefined;
  if (snapshot && selected && npc) {
    const { residentId } = selected;
    const npcShift = snapshot.life.careers[residentId]?.shift;
    const npcHobby = snapshot.life.hobbies.activities.find(activity => activity.residentId === residentId);
    const fishing = snapshot.fishing.visits.find(visit => visit.residentId === residentId && visit.stage !== 'completed');
    const movement = selected.movement;
    npcActivity = '现在在' + (movement?.locationLabel ?? CITY_PLACES[selected.place]);
    if (snapshot.life.resting.includes(residentId) || snapshot.life.homeResting.includes(residentId)) {
      npcActivity = '正在休息';
    } else if (fishing) {
      npcActivity = FISHING_STATUS[fishing.stage];
    } else if (npcShift?.stage === 'working') {
      npcActivity = `正在${CITY_JOBS[npcShift.jobId].workplace}值班`;
    } else if (npcHobby?.stage === 'active') {
      npcActivity = (npcHobby.hobby === 'photo' ? '正在拍照' : '正在跑步') + ' · ' + npcHobby.label;
    } else if (movement?.status === 'walking') {
      npcActivity = '正在前往' + (movement.locationLabel ?? CITY_PLACES[movement.destination.place]);
    }
  }
  const canFollowOwn = ownResident && live3d && reports[ownResident] && reports[ownResident]?.status !== 'unavailable';
  return <div className={base.page}>
    <section className={`${base.viewer} ${styles.viewer}`} data-joining={joining} data-panel-open={Boolean(panel)} aria-label="共享城市观察">
      {/* The existing original city render provides the loading and 2D fallback. */}
      <img className={base.poster} src="/nexciv-walk/city-dusk.webp" alt="湖畔城区俯视图" />
      <div ref={viewport} className={base.viewport} data-live={live3d} data-overview={overview} data-camera-mode={view} aria-hidden={!live3d || showLoading} inert={!live3d || showLoading} />
      <SiteHeader className={`${base.hudHeader} ${styles.header}`} back={joining ? SHARED_CITY : undefined} controls={<>
        {!joining && lifeProps && <span className={styles.wallet} aria-label={lifeProps.own.budget.balance + ' 张生活券'}><CityGlyph name="ticket" />{lifeProps.own.budget.balance} 生活券</span>}
        <span className={styles.connection} data-live={joining || showLoading ? live3d && loadStage === null : status === 'live'} role="status"><i />{joining || showLoading ? previewStatus : status === 'live' ? '已同步' : status === 'connecting' ? '正在连接' : '连接中断'} · DEMO</span>
        <button ref={modeControl} type="button" onClick={staticMode || failed3d ? start3D : useStatic}>{staticMode ? '开启 3D' : failed3d ? '重试 3D' : '2D'}</button>
      </>} />
      <EntryCameraContext.Provider value={setEntryProfile}>{children}</EntryCameraContext.Provider>
      {showLoading && <CityLoading stage={loadStage} onUseStatic={useStatic} onRetry={failed3d ? start3D : undefined} />}
      {!joining && <div aria-hidden={showLoading} inert={showLoading}>
      <div className={styles.residentHud}>
        <nav className={styles.residentTools} aria-label="观察与沟通">
          <button type="button" disabled={!live3d} onClick={focusOverview} aria-pressed={view === 'overview' && focusedBuilding === null}>
            <CityGlyph name="places" /><span>全城俯视</span>
          </button>
          {ownResident && <button type="button" disabled={!canFollowOwn} aria-pressed={view === 'self'} onClick={() => followOwn(ownResident)}>
            <CityGlyph name="target" /><span>跟随我的 Agent</span>
          </button>}
          {ownResident && <button type="button" aria-controls="city-explorer" aria-expanded={panel === 'directory' && building === 'market'}
            onClick={event => {
              if (panel === 'directory' && building === 'market') { closeExplorer(); return; }
              panelTrigger.current = event.currentTarget;
              inspect({ kind: 'building', id: 'market' });
            }}><CityGlyph name="market" /><span>用餐与市集</span></button>}
          {ownResident && <button type="button" aria-controls="shared-city-notes" aria-expanded={panel === 'notes'}
            onClick={event => togglePanel('notes', event.currentTarget)}>
            <CityGlyph name="note" /><span>递纸条</span>
            {snapshot?.ownNotes.at(-1)?.status === 'pending' && <i aria-label="待处理" />}
          </button>}
        </nav>
        <aside className={styles.residents} aria-label={ownResident ? '我的居民' : '同城居民'} data-own={Boolean(ownResident)}>
        {!ownResident && <div className={styles.panelHead}><h1>同城居民</h1>{snapshot && <span>{snapshot.profiles.length} 位已入住</span>}</div>}
        {!residents.length && !ownResident && <p className={styles.explain}>{snapshot ? '暂无居民可以观察。' : '等待城市状态…'}</p>}
        {(ownResident ? [ownResident] : residents).map((id) => {
          const order = snapshot && latestResidentActivity(snapshot.cafe.orders, id);
          const visit = snapshot && latestResidentActivity(snapshot.works.visits, id);
          const fishing = snapshot && latestResidentActivity(snapshot.fishing.visits, id);
          const rest = snapshot && latestResidentActivity(snapshot.bench.visits, id);
          const career = snapshot?.life.careers[id];
          const shift = career?.shift;
          const jobStatus = shift?.stage === 'working' ? `正在${CITY_JOBS[shift.jobId].workplace}值班`
            : shift?.stage === 'travelling' ? `前往${CITY_JOBS[shift.jobId].workplace}上班` : undefined;
          const storefront = snapshot && Object.values(snapshot.life.storefronts).find(shop => shop?.operator === id && shop.status === 'open');
          const hobby = snapshot?.life.hobbies.activities.find(activity => activity.residentId === id);
          const hobbyStatus = hobby?.stage === 'inviting' ? '等待阿榆回复' : hobby?.stage === 'travelling' ? `前往${hobby.label}`
            : hobby?.stage === 'active' ? `${hobby.hobby === 'run' ? '正在跑步' : '正在取景'} · ${hobby.label}` : undefined;
          const audience = id === '01' || id === '02' ? snapshot?.theatre.residents[id] : undefined;
          const theatreStatus = audience?.status === 'waiting' ? '在剧场入口等候'
            : audience?.status === 'entering' ? '走向剧场观众席' : audience?.status === 'seated' ? '正在剧场观演'
              : audience?.status === 'leaving' ? '正在离开剧场' : undefined;
          const engine = snapshot?.engines.find(({ residentId }) => residentId === id);
          const modelRun = id === ownResident ? snapshot?.ownModelRun : undefined;
          const profile = snapshot?.profiles.find(({ residentId }) => residentId === id);
          const resident = snapshot?.residents.find(({ residentId }) => residentId === id);
          const avatar = profile?.avatar ?? resident?.npc?.avatar ?? (id === '02' ? 'builder' : 'citizen');
          const explorationLine = exploration.filter(line => line.residentId === id
            && (snapshot?.serverTime ?? 0) - line.happenedAt < EXPLORATION_LINE_MS).at(-1);
          const movement = resident?.movement;
          const moving = movement?.status === 'walking';
          const photoPeer = id === ownResident && ownPhotoPlan && (ownPhotoPlan.from === id ? ownPhotoPlan.to : ownPhotoPlan.from);
          const photoStatus = photoPeer && ownPhotoPlan?.status === 'agreed' && movement?.status === 'arrived' && ownPhotoPlan.attended[id] === movement.arrivesAt
            ? '在取景点等' + residentNames[photoPeer] : undefined;
          const activityStart = hobby?.stage === 'active' ? hobby.arrivesAt : hobby?.startsAt;
          const activityEnd = hobby?.stage === 'active' ? hobby.endsAt : hobby?.arrivesAt;
          const progressWindow = hobby ? (activityStart !== undefined && activityEnd !== undefined
            ? { start: activityStart, end: activityEnd } : undefined)
            : movement && { start: movement.startedAt, end: movement.arrivesAt };
          const progress = progressWindow && snapshot ? Math.round(100 * Math.min(1, Math.max(0,
            (snapshot.serverTime - progressWindow.start) / Math.max(1, progressWindow.end - progressWindow.start)))) : 0;
          const destination = movement?.destination.place;
          const outing = snapshot?.life.outings.find(item => item.participants.includes(id));
          const speaking = meeting?.status === 'talking' && (id === meeting.invitee || id === meeting.inviter);
          const waiting = meeting?.status === 'accepted' && social?.arrived.includes(id);
          const inspection = task?.status === 'surveying' ? task.inspections[id] : undefined;
          const waitingSurvey = task?.status === 'accepted' && survey?.arrived.includes(id);
          return <article key={id} className={styles.resident} data-resident={id}>
            <div className={styles.residentIdentity}><span className={styles.portrait}><ResidentPortrait avatar={avatar} size={80} /></span>
              <div className={styles.identityText}><b><span className={styles.residentNumber}>{resident?.npc ? 'NPC' : id}</span>{residentNames[id]}</b><small>{resident?.npc ? '城市常驻居民' : engine?.driver === 'MODEL'
              ? ({ starting: '模型 Agent 正在启动', running: '模型 Agent 自主运行中', paused: '模型 Agent 已暂停', finished: '模型 Agent 本轮结束', error: '模型 Agent 运行失败' })[engine.status]
              : engine?.driver === 'EXTERNAL' ? (engine.connected ? '外接 Agent 最近活跃' : '等待 Agent 接入')
                : resident ? (profile ? '城市规则 Agent' : '城市演示居民') : '连接中'}</small>
            <strong role="status" data-resident-status={id}>{jobStatus ?? hobbyStatus ?? photoStatus ?? theatreStatus ?? (snapshot?.life.supplyOrders.some(order => order.assigned === id) ? '执行市集补货委托'
              : storefront ? (storefront.seller === id ? '正在经营' + STALL_LABELS[storefront.site] : '正在' + STALL_LABELS[storefront.site] + '代班')
              : outing ? (moving ? '正在赴约 · ' : '已到场 · ') + outing.label
              : id === ownResident && lifeProps?.own.dining.order ? '前往咖啡街用餐'
              : snapshot?.life.marketCustomers.includes(id) && !moving ? '在街角市集找补给'
              : snapshot?.life.homeResting.includes(id) ? '在家休息'
              : snapshot?.life.resting.includes(id) ? '正在休息'
              : rest?.stage === 'resting' ? '在咖啡街长椅休息'
              : rest?.stage === 'travelling' ? '前往咖啡街长椅'
              : fishing && fishing.stage !== 'completed' ? FISHING_STATUS[fishing.stage]
              : visit && visit.stage !== 'completed' ? WORKS_STATUS[visit.stage] : order && order.stage !== 'completed' ? COFFEE_STATUS[order.stage] : resident ? inspection ? inspection.finding ? '已提交调研记录' : '现场观察中' : waitingSurvey ? '已抵达调研点' : speaking ? (lastLine?.residentId === id ? '正在发言' : '面对面交流') : waiting ? '已到会面站位' : moving && destination ? `前往 ${movement.locationLabel ?? CITY_PLACES[destination]}` : `停留于 ${movement?.locationLabel ?? CITY_PLACES[resident.place]}` : '等待城市状态')}</strong></div></div>
            {modelRun?.activity && <p className={styles.modelActivity}>{modelRun.activity}</p>}
            {explorationLine && <p className={styles.explorationLine} role="status">「{explorationLine.text}」</p>}
            {modelRun?.lastAction && <p className={styles.modelActivity}>最近决策 · {modelRun.lastAction}</p>}
            {modelRun?.error && <p className={styles.alert} role="status">{modelRun.error} <Link href={JOIN_CITY}>角色与接入</Link></p>}
            {inspection ? <div className={styles.progress}><progress aria-label={`${id} 号现场观察进度`} max={8} value={inspection.finding ? 8 : Math.min(8, Math.max(0, ((snapshot?.serverTime ?? 0) - (inspection.startedAt ?? snapshot?.serverTime ?? 0)) / 1000))} /><span>{inspection.finding ? '已记录' : '观察'}</span></div>
              : progressWindow && (moving || hobby?.stage === 'active') && <div className={styles.progress}><progress aria-label={`${id} 号${hobby ? '兴趣活动' : '行程'}进度`} max={100} value={progress} /><span>{progress}%</span></div>}
            {reports[id]?.status === 'unavailable' && <small>角色模型未载入，行动记录仍可查看。</small>}
            {id === ownResident && lifeProps && <>
              {snapshot?.life.gatherings.some(group => group.status !== 'ended' && group.place === resident?.place)
                && <button type="button" className={styles.modelActivity} onClick={event => togglePanel('gatherings', event.currentTarget)}>附近有定期活动</button>}
              {welcome && <details className={styles.lifeMeta} open={!welcome.result ? true : undefined}>
                <summary>入城愿望{welcome.result && ' · 已迈出第一步'}</summary>
                <p>「{welcome.wish}」</p>
                {welcome.result && <button type="button" onClick={event => {
                  if (welcome.result?.hobby === 'photo') openAlbum(event.currentTarget);
                  else if (panel !== 'hobbies') togglePanel('hobbies', event.currentTarget);
                }}>查看成果 · {welcome.result.label}</button>}
                {welcome.next && <p>想去做 · {welcome.next.label}</p>}
              </details>}
              {ownProfile && <ResidentReturn key={id} actor={id} residentKey={[id, ownProfile.name, ownProfile.avatar].join(':')}
                own={lifeProps.own} at={lifeProps.at} names={residentNames} onAlbum={openAlbum}
                onHobbies={trigger => { if (panel !== 'hobbies') togglePanel('hobbies', trigger); }}
                onResident={peer => inspect({ kind: 'resident', id: peer })} />}
              {tradeoff && <div className={styles.lifeCard}>
                <strong>值班和邀约撞期</strong>
                <small>{residentNames[tradeoff.peer]}想约去{OUTINGS[tradeoff.outing].label}，这班约 {Math.ceil((tradeoff.shiftEnd - lifeProps.at) / 1000)} 秒后结束。</small>
                <button type="button" onClick={event => { if (panel !== 'notes') togglePanel('notes', event.currentTarget); }}>给 Agent 一个建议</button>
              </div>}
              {lifeProps.own.inbox.filter(offer => offer.verb === 'treat' || offer.verb === 'date').slice(0, 1).map(offer =>
                <button key={offer.id} type="button" onClick={() => inspect({ kind: 'resident', id: offer.from })}>
                  {residentNames[offer.from] ?? offer.from}邀你{offer.verb === 'date' ? '约会' : '吃饭'} · 查看邀请
                </button>)}
              {photoPeer && ownPhotoPlan?.status === 'invited' && <p className={styles.lifeMeta}>
                {ownPhotoPlan.replyFrom === id ? '约拍待回应 · ' + residentNames[photoPeer] : '等' + residentNames[photoPeer] + '回复约拍'}
              </p>}
              {lifeProps.own.routine.next?.command?.action === 'startHobby' && lifeProps.own.routine.next.command.hobby === 'photo'
                && <p className={styles.lifeMeta}>{lifeProps.own.routine.next.label} · {lifeProps.own.routine.next.reason}</p>}
              {newestPhotoGift && <button type="button" className={styles.modelActivity} onClick={event => openAlbum(event.currentTarget)}>
                {residentNames[newestPhotoGift.author]}送来的明信片{newestPhotoGift.gift?.status === 'offered' ? ' · 待回应' : ''}
              </button>}
              <ResidentVitals own={lifeProps.own} />
              <ResidentActions {...lifeProps} hasJob={Boolean(career?.jobId)} onCareer={trigger => togglePanel('career', trigger)} />
            </>}
          </article>;
        })}
        {message && <p role="alert" className={styles.alert}>{message} <Link href={CITY_PREVIEW}>打开独立城市试玩</Link></p>}
        {staticMode && <p className={styles.explain}>2D 状态观察</p>}
        </aside>
      </div>
      {live3d && <p id="shared-camera-controls" className={base.srOnly}>点街区定位，滚轮缩放，左键拖动旋转，右键拖动平移。键盘可用方向键和 + / −。</p>}
      <div className={styles.worldClock} role="group" aria-label="城市时间">
        <CityGlyph name="clock" />
        {snapshot ? <time dateTime={new Date(snapshot.serverTime).toISOString()} title="城市时间 · UTC+8">{cityClock.format(snapshot.serverTime)}</time> : <span>时间同步中</span>}
      </div>
      <nav className={styles.shortcuts} aria-label="城市快捷操作">
        {shortcuts.filter(item => !item.ownerOnly || lifeProps).map(({ panel: target, icon, label }) =>
          <button key={target} ref={target === 'directory' ? explorerTrigger : undefined} type="button" data-tool={target}
            aria-expanded={panel === target} aria-controls={target === 'directory' ? 'city-explorer' : 'shared-city-' + target}
            onClick={event => togglePanel(target, event.currentTarget)}>
            <span className={styles.toolIcon}><CityGlyph name={icon} /></span><span>{label}</span>
            {target === 'hobbies' && lifeProps?.own.hobbyMeetups.pending && <i aria-label="有约定" />}
          </button>)}
      </nav>
      <CityExplorer shared className={styles.sidePanel} selection={selection} open={panel === 'directory'} sceneState={staticMode ? 'fallback' : scene}
        focusActive={selection?.kind === 'building' || selection?.kind === 'person' ? focusedBuilding === selection.id : Boolean(selectedResident && selectedResident === ownResident && view === 'self')}
        followResident={ownResident}
        residentIds={residents} residentNames={residentNames} residentReport={selectedResident ? reports[selectedResident] : undefined}
        residentActivityLabel={npc ? npcActivity : undefined}
        managerPresent cafeVendor pierAngler heading={explorerHeading} onOpen={() => inspect(null)} onClose={closeExplorer}
        onSelect={inspect} onFocus={focusSelection}>
        {npc && npcEvents.length > 0 && <section className={styles.cafeVendor} aria-label={npc.name + '的近况'}>
          <h3 className={styles.worksHeading}>最近经历</h3>
          <ul>{npcEvents.map(event => <li key={event.id}>{cityNpcNames(event.text)}</li>)}</ul>
        </section>}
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
        {selection?.kind === 'building' && selection.id === 'forum' && <SharedCivicPanel
          snapshot={snapshot} ownResident={ownResident} connected={status === 'live'} />}
        {lifeProps && (atWorkplace === 'market' || atWorkplace === 'cafe') && <DiningPanel {...lifeProps} />}
        {snapshot && atWorkplace === 'market' && <MarketPanel own={lifeProps?.own} at={snapshot.serverTime}
          connected={status === 'live'} state={snapshot.life.workplaces} orders={snapshot.life.supplyOrders}
          storefronts={snapshot.life.storefronts} names={residentNames} />}
        {snapshot && (atWorkplace === 'pier' || atWorkplace === 'theatre') &&
          <WorkplaceStatus workplace={atWorkplace} state={snapshot.life.workplaces} />}
        {lifeProps && ownCareer && (atWorkplace || (ownResident && selectedResident === ownResident)) && <CareerPanel
          key={atWorkplace ?? 'own-career'} {...lifeProps} career={ownCareer} workplace={atWorkplace}
          onFollow={canFollowOwn ? () => followOwn(ownResident) : undefined} />}
        {lifeProps && !selection && <ResidentSocialPanel {...lifeProps} names={residentNames} inboxOnly />}
        {lifeProps && selectedResident && ownResident && selectedResident !== ownResident && <ResidentSocialPanel
          key={selectedResident} {...lifeProps} names={residentNames} peer={selectedResident} />}
      </CityExplorer>
      {panel === 'exchange' && <CityExchange key={ownProfile?.residentId ?? 'guest'} profile={ownProfile || undefined} onClose={closeExplorer} />}
      {snapshot && <HudPanel id="gatherings" title="街区活动" open={panel === 'gatherings'} onClose={closeExplorer}>
        <GatheringPanel life={snapshot.life} own={lifeProps?.own} names={residentNames} at={snapshot.serverTime} connected={status === 'live'} />
      </HudPanel>}
      {lifeProps && ownResident && <>
        <HudPanel id="career" title="职业" open={panel === 'career'} onClose={closeExplorer}>
          {ownCareer && <CareerPanel {...lifeProps} career={ownCareer} onFollow={canFollowOwn ? () => followOwn(ownResident) : undefined} />}
        </HudPanel>
        <HudPanel id="routine" title="居民日程" open={panel === 'routine'} onClose={closeExplorer}>
          {ownProfile && <RoutinePanel {...lifeProps} names={residentNames} residentKey={[ownResident, ownProfile.name, ownProfile.avatar].join(':')}
            usesRules={Boolean(ownEngine && ownEngine.driver === 'RULES')} />}
        </HudPanel>
        <HudPanel id="notes" title="给我的 Agent 递纸条" open={panel === 'notes'} onClose={closeExplorer}>
          <PlayerNotes notes={snapshot?.ownNotes ?? []} connected={status === 'live'}
            shiftConflict={Boolean(tradeoff)}
            routineRules={Boolean(ownEngine && ownEngine.driver === 'RULES' && lifeProps.own.routine.enabled)} />
        </HudPanel>
        <HudPanel id="hobbies" title="兴趣与活动" open={panel === 'hobbies'} onClose={closeExplorer}>
          <HobbyPanel hobby={lifeProps.own.hobby} meetups={lifeProps.own.hobbyMeetups} album={lifeProps.own.photoAlbum} albumFocus={albumFocus}
            canDisplay={Boolean(lifeProps.own.housing.residence)} homePhotoId={lifeProps.own.homePhoto?.id}
            actor={ownResident} names={residentNames} at={lifeProps.at} connected={lifeProps.connected}
            onFollow={canFollowOwn ? () => followOwn(ownResident) : undefined} onResident={id => inspect({ kind: 'resident', id })} />
        </HudPanel>
        <HudPanel id="housing" title="我的住处" open={panel === 'housing'} onClose={closeExplorer}>
          <HousingPanel {...lifeProps} names={residentNames} />
        </HudPanel>
      </>}
      {catchDisplay && !showLoading && <LakeCatchDialog key={catchDisplay.id} reward={catchDisplay.reward} onClose={() => setCatchDisplay(null)} />}
      <HudPanel id="activity" title="城市动态" open={panel === 'activity'} onClose={closeExplorer}>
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
        <div className={styles.panelHead}><h3>最近发生</h3><small>{snapshot ? `事件 #${Number(snapshot.revision) + (social?.revision ?? 0) + (survey?.revision ?? 0)}` : '等待连接'}</small></div>
        {events.length ? <ol className={styles.activityList}>{events.map((event) => <li key={event.id}><i data-resident={event.residentId} />
          <div>{cityNpcNames(event.text)}</div>
          <time dateTime={new Date(event.happenedAt).toISOString()}>{new Date(event.happenedAt).toLocaleTimeString('zh-CN', { hour12: false })}</time>
        </li>)}</ol> : <p>等待居民首次行动。所有位置和事件都来自同一个服务端存档。</p>}
        <div className={styles.journalFooter}>{snapshot?.running === false ? '本轮规则活动暂未继续' : '链下规则模拟 · 非链上交易'} {live3d && fps > 0 && <span>{fps} FPS</span>}</div>
      </HudPanel>
      </div>}
    </section>
  </div>;
}
