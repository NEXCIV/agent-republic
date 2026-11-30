'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import type { SharedPilotResidentId } from '@agent-republic/domain';
import { CITY_JOBS, CITY_SOCIAL, MARKET_TRAINING_SHIFTS, SHIFT_WAGE, WORK_BONUS, type LifeIntent, type ownLife } from '../../../lib/shared-pilot-life';
import { BREAKFAST_MINUTES, BREAKFAST_PRICES, STALL_COST, STALL_LABELS, STALL_SITES, type StallSite } from '../../../lib/shared-pilot-breakfast';
import { HUNGER_THRESHOLD, REST_THRESHOLD } from '../../../lib/shared-pilot-routine';
import { COVER_SECONDS } from '../../../lib/shared-pilot-stall-cover';
import { HOMES, RENT_PERIOD_MS } from '../../../lib/shared-pilot-housing';
import { MEALS, socialMeal } from '../../../lib/shared-pilot-dining';
import { LIFE_GOALS, RUNS_WITH_BUDDY, type LifeGoal } from '../../../lib/shared-pilot-goals';
import { DELIVERY_PAY } from '../../../lib/shared-pilot-supply';
import { MARKET_ITEMS, type MarketFood } from '../../../lib/shared-pilot-workplaces';
import { LAKE_ZONES } from '../../../lib/north-lake';
import { SHARED_CITY_PLACES as CITY_PLACES } from '../../../lib/city-movement';
import { encounterLabel } from '../../../lib/shared-pilot-neighbors';
import { HOBBY_PHOTO_SPOTS } from '../../../lib/shared-pilot-hobby-routes';
import type { SharedPilotView } from '../../../lib/shared-pilot-runtime';
import { CityGlyph } from '../CityGlyph';
import styles from './shared.module.css';

export type OwnLifeView = ReturnType<typeof ownLife>;
type LifeProps = { own: OwnLifeView; at: number; connected: boolean };

export function useLifeAction(at: number, connected: boolean) {
  const sending = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [lastAcceptedAt, setLastAcceptedAt] = useState<number>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const locked = !connected || pending || (lastAcceptedAt !== undefined && at <= lastAcceptedAt);

  async function submit(command: LifeIntent, feedback: string) {
    if (locked || sending.current) return;
    sending.current = true;
    setPending(true);
    setMessage(undefined);
    const key = JSON.stringify(command);
    const request = retry.current?.key === key ? retry.current : { key, id: crypto.randomUUID() };
    retry.current = request;
    try {
      const response = await fetch('/api/nexciv-preview/shared?profile=1', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...command, requestId: request.id }) });
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500) retry.current = null;
        throw new Error(result.error ?? '活动暂时无法提交。');
      }
      retry.current = null;
      setLastAcceptedAt(result.acceptedAt);
      setMessage({ text: feedback });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '连接中断，请重试。', error: true });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  const feedback = message && <p className={message.error ? styles.cafeError : styles.lifeMeta} role={message.error ? 'alert' : 'status'}>{message.text}</p>;
  return { locked, submit, feedback };
}

type ReturnWindow = { from: number; through: number };
type ReturnCursor = { lastSeen: number; window?: ReturnWindow };
const displayTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function useReturnWindow(residentKey: string, at: number) {
  const [window, setWindow] = useState<ReturnWindow>();
  const cursor = useRef<ReturnCursor | undefined>(undefined);
  const returning = useRef(true);

  useEffect(() => {
    function noticeHidden() {
      if (document.hidden) returning.current = true;
    }
    document.addEventListener('visibilitychange', noticeHidden);
    return () => document.removeEventListener('visibilitychange', noticeHidden);
  }, []);

  useEffect(() => {
    if (document.hidden || !at) return;
    let previous = cursor.current;
    if (!previous) {
      try {
        const saved = JSON.parse(localStorage.getItem(residentKey) ?? 'null') as ReturnCursor | null;
        if (saved && Number.isFinite(saved.lastSeen) && saved.lastSeen <= at) previous = saved;
      } catch { /* A browser with blocked storage can still use the live journal. */ }
    }
    if (returning.current) {
      const absence = previous && at - previous.lastSeen >= 5000 ? { from: previous.lastSeen, through: at } : previous?.window;
      setWindow(absence);
      returning.current = false;
      previous = { lastSeen: at, window: absence };
    }
    cursor.current = { lastSeen: at, window: previous?.window };
    try { localStorage.setItem(residentKey, JSON.stringify(cursor.current)); }
    catch { /* Keep this browser session's checkpoint in memory. */ }
  }, [at, residentKey]);

  function markRead() {
    if (!cursor.current) return;
    cursor.current.window = undefined;
    setWindow(undefined);
    try { localStorage.setItem(residentKey, JSON.stringify(cursor.current)); }
    catch { /* The in-page read state is still updated. */ }
  }

  return { window, markRead };
}

export function ResidentVitals({ own }: { own: OwnLifeView }) {
  const { energy, hunger, mood } = own.routine;
  return <div className={styles.vitals} role="group" aria-label="居民状态">
    <div data-vital="energy"><span>精力</span><strong>{energy}<span> / 100</span></strong>
      <meter aria-label="精力" min={0} max={100} low={REST_THRESHOLD} value={energy} /></div>
    <div data-vital="hunger"><span>饱腹</span><strong>{100 - hunger}<span> / 100</span></strong>
      <meter aria-label="饱腹" min={0} max={100} low={100 - HUNGER_THRESHOLD} optimum={100} value={100 - hunger} /></div>
    <div data-vital="mood" title={mood?.reason}><span>心情</span><strong>{mood ? mood.kind === 'pleased' ? '愉快' : '失落' : '平静'}</strong></div>
  </div>;
}

export function ResidentActions({ own, at, connected, hasJob, onCareer }: LifeProps & { hasJob: boolean; onCareer: (trigger: HTMLButtonElement) => void }) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const shift = own.careerActions.find(({ command }) => command.action === 'startShift');
  const canStartShift = shift && !shift.reason;

  return <>
    <div className={styles.residentActions}>
      <button type="button" className={styles.featureAction} disabled={Boolean(canStartShift && locked)} onClick={event => {
        if (canStartShift) void submit(shift.command, '已开始上班行程。');
        else onCareer(event.currentTarget);
      }}><CityGlyph name="career" />{canStartShift ? shift.label : hasJob ? '查看工作' : '查看招聘'}</button>
      <button type="button" disabled={locked || !own.freeToTravel || own.routine.energy >= 100}
        onClick={() => void submit({ action: 'restHere' }, '开始休息。')}><CityGlyph name="coffee" />休息一会儿</button>
    </div>
    {feedback}
  </>;
}

export function RoutinePanel({ own, at, connected, residentKey, usesRules, names }: LifeProps & {
  residentKey: string; usesRules: boolean; names: Record<string, string>;
}) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const { mood, enabled, restUntil, benchUntil, entries, next } = own.routine;
  const away = useReturnWindow('nexciv:routine:' + residentKey, at);
  const recent = [...entries].sort((a,b) => b.at - a.at || b.id - a.id);
  const duringAbsence = away.window ? recent.filter(entry => entry.at > away.window!.from && entry.at <= away.window!.through) : [];
  const resting = (restUntil ?? 0) > at;
  const bench = (benchUntil ?? 0) > at;

  return <section className={styles.routinePanel} aria-label="居民日程">
    <div className={styles.cameraActions}>
      <button type="button" aria-pressed={enabled} disabled={locked} onClick={() => void submit({ action: 'setRoutine', enabled: !enabled },
        enabled ? '自主日程已关闭。' : '自主日程已开启。')}>自主日程</button>
    </div>
    {mood && <p className={styles.lifeMeta}>{mood.reason}</p>}
    <details>
      <summary>生活目标 · {LIFE_GOALS[own.goal.current]}</summary>
      <div className={styles.lifeCard}>
        <div className={styles.stallFields}>
          <label>生活目标<select aria-label="生活目标" value={own.goal.current} disabled={locked}
            onChange={event => void submit({ action: 'setLifeGoal', goal: event.target.value as LifeGoal }, '生活目标已保存。')}>
            {Object.entries(LIFE_GOALS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        </div>
        <GoalProgress own={own} names={names} usesRules={usesRules} />
      </div>
    </details>
    {feedback}
    {(resting || bench) && <p className={styles.lifeMeta}>正在休息 · 结束后恢复精力</p>}
    {enabled && usesRules && next && <p className={styles.lifeMeta}><strong>接下来</strong>{' '}{next.label}
      {next.reason && <small className={styles.routineReason}>{next.reason}</small>}</p>}
    {away.window && <div className={styles.lifeCard} aria-label="离开期间" role="region">
      <strong>离开期间</strong>
      {duringAbsence.length ? <RoutineEntries entries={duringAbsence} /> : <p>这段时间没有新的日程记录。</p>}
      <button type="button" onClick={away.markRead}>标记已读</button>
    </div>}
    {recent.length > 0 && <details><summary>最近日程</summary><RoutineEntries entries={recent} /></details>}
  </section>;
}

function GoalProgress({ own, names, usesRules }: { own: OwnLifeView; names: Record<string, string>; usesRules: boolean }) {
  const { current, rent, running, requiredRent } = own.goal;
  if (current === 'firstHome') {
    const house = own.housing.homes.find(home => home.owned);
    return <small>{house ? '已拥有' + house.label : `首套花园住宅 ${HOMES.garden.price} 券 · 另留两份热餐钱 ${MEALS.lunch.price * 2} 券 · 当前 ${own.budget.balance} 券`}</small>;
  }
  if (current === 'rent') {
    if (rent.paid) return <small>已用经营盈利支付 {rent.paid.amount} 张租金 · {HOMES[rent.paid.homeId].label}</small>;
    return <>
      <strong>已预留 {rent.reserved} / {requiredRent} 张租金</strong>
      <small>开启目标后新开的早餐摊，收摊盈利会留出一部分付房租。切换目标会退回预留的生活券。</small>
      {usesRules && (!own.routine.enabled || !own.stall.auto) && <small>开启自主日程和自主摆摊，让居民自己经营。</small>}
    </>;
  }
  if (current === 'runningBuddy') {
    if (running.buddy) return <small>固定跑友 · {names[running.buddy.peer] ?? running.buddy.peer}</small>;
    return <>
      <small>和同一位居民完成 {RUNS_WITH_BUDDY} 次约跑。</small>
      {Object.entries(running.runs).map(([peer, count]) =>
        <small key={peer}>{names[peer] ?? peer} · {count} / {RUNS_WITH_BUDDY} 次</small>)}
      {usesRules && (!own.routine.enabled || !own.hobby.auto || own.hobby.preference !== 'run') &&
        <small>开启自主日程，在兴趣与活动中选择城市跑步并开启自主安排。</small>}
    </>;
  }
  return null;
}

export function HousingPanel({ own, at, connected, names }: LifeProps & { names: Record<string, string> }) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const { lease, rest, homes, options } = own.housing;
  const current = homes.find(home => home.current);
  const restOption = options.find(option => option.command.action === 'restAtHome');
  const remaining = lease ? Math.ceil((lease.paidThrough - at) / 1000) : 0;

  return <div className={styles.housingPanel}>
    {current ? <p>现住 {current.label} · {current.owned ? '自有住宅' : `租期剩 ${Math.floor(remaining / 60)} 分 ${remaining % 60} 秒`}</p>
      : <p>可用 {own.budget.balance} 张生活券 · 选择住处</p>}
    {rest && <p role="status">{at < rest.arrivesAt ? '正在回家' : '在家休息'} · 精力将在休息结束后恢复</p>}
    {own.homePhoto && <section className={styles.lifeCard} aria-label="家中的明信片">
      <strong>{HOBBY_PHOTO_SPOTS[own.homePhoto.site].label}</strong>
      <small>家中的明信片 · 作者 {names[own.homePhoto.author]}</small>
      <details className={styles.postcard}><summary>查看展示的明信片</summary>
        <Image unoptimized width={640} height={360} src={'/nexciv-walk/postcards/' + own.homePhoto.site + '.webp'} alt="家中展示的城市明信片" />
      </details>
      <button type="button" disabled={locked} onClick={() => void submit({ action: 'setHomePhoto', photoId: null }, '已从住处取下。')}>取下展示</button>
    </section>}
    {restOption && <div className={styles.cameraActions}>
      <button type="button" disabled={locked} onClick={() => void submit(restOption.command, '已安排回家休息。')}>{restOption.label}</button>
    </div>}
    <ul className={styles.housingList}>
      {homes.map(home => {
        const option = options.find(item => item.command.action === 'rentHome' && item.command.homeId === home.id);
        const purchase = options.find(item => item.command.action === 'buyHome' && item.command.homeId === home.id);
        const move = options.find(item => item.command.action === 'moveHome' && item.command.homeId === home.id);
        return <li key={home.id} className={styles.lifeCard}>
          <div className={styles.panelHead}><strong>{home.label}</strong>{home.current && <small>现住</small>}</div>
          <small>{home.tier} · 回家休息最多恢复 {home.recovery} 精力{home.id === 'skyline' && ' · 好心情'}</small>
          <small>房租 {home.rent} 张 / {RENT_PERIOD_MS / 60_000} 分钟{home.commuteSeconds === undefined
            ? ' · 入职后可比较通勤' : ' · 单程步行约 ' + home.commuteSeconds + ' 秒'}</small>
          {home.reason && <small>{home.reason}</small>}
          {option && own.goal.current === 'rent' && own.goal.rent.reserved >= home.rent &&
            <small>将用预留的经营盈利付租金</small>}
          {option && <div className={styles.cameraActions}>
            <button type="button" disabled={locked} onClick={() => void submit(option.command, '已确认租住' + home.label + '。')}>
              {option.label}
            </button>
          </div>}
          {move && <button type="button" disabled={locked} onClick={() => void submit(move.command, '已安排搬回自有住宅。')}>搬回自有住宅</button>}
          {!home.owned && <button type="button" disabled={locked || !purchase} onClick={() =>
            purchase && void submit(purchase.command, '已购入' + home.label + '。')}>全款买入 · {home.price.toLocaleString('zh-CN')} 券</button>}
          {!home.owned && own.budget.balance < home.price && <small>距全款还差 {(home.price - own.budget.balance).toLocaleString('zh-CN')} 券</small>}
        </li>;
      })}
    </ul>
    {lease && <p>租期最后一分钟可续租。搬家会结束当前租约。</p>}
    {feedback}
  </div>;
}

function RoutineEntries({ entries }: { entries: OwnLifeView['routine']['entries'] }) {
  return <ol className={styles.routineEntries}>
    {entries.slice(0, 8).map(entry => <li key={entry.id}>
      <time dateTime={new Date(entry.at).toISOString()}>{displayTime.format(entry.at)}</time>
      <div>{entry.text}{entry.energyChange !== 0 && <span> · 精力 {entry.energyChange > 0 ? '+' : ''}{entry.energyChange}</span>}
        {Boolean(entry.hungerChange) && <span> · 饥饿 {entry.hungerChange}</span>}
        {Boolean(entry.ticketChange) && <span> · 生活券 {(entry.ticketChange ?? 0) > 0 ? '+' : ''}{entry.ticketChange}</span>}
        {entry.reason && <small className={styles.routineReason}>{entry.reason}</small>}</div>
    </li>)}
  </ol>;
}

export function CareerPanel({ own, at, connected, career, workplace, onFollow }: LifeProps & {
  career: SharedPilotView['life']['careers'][SharedPilotResidentId]; workplace?: keyof typeof CITY_JOBS; onFollow?: () => void;
}) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const shift = career.shift;
  const working = shift?.stage === 'working';
  const travelling = shift?.stage === 'travelling';
  const showCurrent = career.jobId && (!workplace || workplace === career.jobId);
  const jobs = (Object.keys(CITY_JOBS) as (keyof typeof CITY_JOBS)[]).filter(id => id !== career.jobId && (!workplace || workplace === id));
  const { marketShifts, currentMarketDuties, commute } = own.careerDevelopment;
  const presentCommute = career.jobId ? commute[career.jobId] : undefined;

  return <section className={`${styles.cafeVendor} ${styles.lifePanel}`} aria-label={workplace ? `${CITY_JOBS[workplace].workplace}招聘` : '职业与招聘'}>
    <h3>{showCurrent ? '当前工作' : workplace ? '现场招聘' : '职业与招聘'}</h3>
    {feedback}
    {showCurrent && career.jobId && <div className={`${styles.lifeCard} ${styles.currentJob}`}>
      <div className={styles.jobTitle}><CityGlyph name="career" /><strong>{CITY_JOBS[career.jobId].title}</strong></div>
      <small>{career.rank} · 已完成 {career.experience} 班 · {career.completedTasks} 项工作</small>
      <small>每班 {SHIFT_WAGE} 张生活券 · 完成当班工作另加 {WORK_BONUS} 张</small>
      {presentCommute !== undefined && <small>从住处步行单程约 {presentCommute} 秒</small>}
      {career.jobId === 'market' && (marketShifts >= MARKET_TRAINING_SHIFTS
        ? <small>已可在同一班次处理两类补货</small>
        : <small>补货培训 {marketShifts} / {MARKET_TRAINING_SHIFTS} 班 · 每班完成一次补货后计入</small>)}
      {(working || travelling) && <p data-shift={shift.stage} role="status">{working ? '正在值班' : '正在去上班'}</p>}
      {working && <>
        <progress aria-label="当班进度" max={shift.endsAt - shift.arrivesAt} value={Math.max(0, at - shift.arrivesAt)} />
        <small>{shift.tasksDone > 0 ? `当班已处理 ${shift.tasksDone} 项工作` : '查看现场情况后选择当班工作。'}</small>
        {shift.jobId === 'cafe' && !own.careerActions.some(option => option.command.action === 'workShift') && <small>有新订单时可以接手制作。</small>}
        {shift.jobId === 'market' && currentMarketDuties > 1 && <small>本班可补 {currentMarketDuties} 类商品</small>}
      </>}
      {!working && !travelling && career.readyAt > at && <small>下一班还有 {Math.ceil((career.readyAt - at) / 1000)} 秒</small>}
      {(working || travelling) && onFollow && <button type="button" onClick={onFollow}>跟看工作</button>}
      <div className={styles.lifeButtons}>
        {own.careerActions.filter(option => option.command.action !== 'switchJob').map(option => <button type="button" key={option.label} disabled={locked || Boolean(option.reason)}
          title={option.reason} onClick={() => void submit(option.command, option.command.action === 'startShift' ? '已开始上班行程。'
            : option.command.action === 'workStep' || option.command.action === 'workShift' ? `已处理「${option.label.split(' · ')[0]}」。` : '职业安排已更新。')}>
          {option.label}
        </button>)}
      </div>
    </div>}
    {jobs.map(jobId => {
      const job = CITY_JOBS[jobId];
      const option = own.careerActions.find(({ command }) =>
        (command.action === 'applyJob' || command.action === 'switchJob') && command.jobId === jobId);
      const seconds = commute[jobId];
      return <div key={jobId} className={styles.lifeCard}>
        <strong>{job.title}</strong><p>{job.description}</p>
        <small>{job.workplace} · 已积累 {own.experience[jobId] ?? 0} 班经验</small>
        {seconds !== undefined && <small>从住处步行单程约 {seconds} 秒</small>}
        {option && <button type="button" disabled={locked || Boolean(option.reason)} title={option.reason}
          onClick={() => void submit(option.command, option.command.action === 'switchJob' ? `已转任${job.title}。` : `已入职${job.title}。`)}>
          {option.label}
        </button>}
      </div>;
    })}
  </section>;
}

function StallCoverCard({ stall, active, names, at, connected }: {
  stall?: OwnLifeView['stall']; active: NonNullable<SharedPilotView['life']['breakfastStall']>;
  names: Record<string, string>; at: number; connected: boolean;
}) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  type CoverTarget = NonNullable<OwnLifeView['stall']['coverage']['target']>;
  const [draft, setDraft] = useState<{ wage?: number; seconds?: typeof COVER_SECONDS[number]; target?: CoverTarget | '' }>({});
  const view = stall?.coverage;
  const isOwner = stall?.isSeller;
  const cover = stall?.active?.cover ?? active.cover;
  const target = draft.target ?? view?.target ?? '';
  const selected = view?.candidates.find(candidate => candidate.residentId === target);
  const pending = cover?.stage === 'offered' ? cover : undefined;
  const helper = cover?.helper ? names[cover.helper] ?? cover.helper : undefined;
  const duration = draft.seconds ?? pending?.seconds ?? COVER_SECONDS[1];
  const seconds = view?.durations.includes(duration) ? duration : view?.durations[0];
  const wage = Math.min(view?.maxWage ?? 0, draft.wage ?? pending?.wage ?? 3);
  if (!cover && (!isOwner || active.status !== 'open')) return null;

  return <section className={styles.lifeCard} aria-label="早餐摊代班">
    <strong>代班委托</strong>
    {pending && <p role="status">{pending.seconds} 秒 · 工钱 {pending.wage} 张 · 还可接单 {Math.ceil(Math.max(0, pending.expiresAt - at) / 1000)} 秒</p>}
    {pending && view?.target && <small>{isOwner ? '已邀请' + (names[view.target] ?? view.target) : '摊主邀请你代班'}</small>}
    {cover?.stage === 'declined' && <p role="status">{isOwner ? '对方婉拒，预留工钱已退回。' : '已婉拒这次代班。'}</p>}
    {cover?.stage === 'expired' && <p role="status">委托已到期，摊主继续营业。</p>}
    {cover?.stage === 'cancelled' && <p role="status">摊主已撤回委托。</p>}
    {cover?.stage === 'travelling' && <p role="status">{helper}正前往摊位，摊主继续营业。</p>}
    {cover?.stage === 'covering' && <p role="status">{helper}正在代班{isOwner && '，你可以离开'}。{Math.ceil(Math.max(0, (cover.endsAt ?? at) - at) / 1000)} 秒后收摊并发工钱。</p>}
    {view?.accept && <div className={styles.lifeButtons}>
      <button type="button" disabled={locked} onClick={() => {
        if (view.accept) void submit(view.accept, '已接班，前往早餐摊。');
      }}>接下代班</button>
      {view.walkSeconds !== undefined && <small>预计步行 {view.walkSeconds} 秒</small>}
    </div>}
    {view?.decline && <div className={styles.lifeButtons}>
      <button type="button" disabled={locked} onClick={() => {
        if (view.decline) void submit(view.decline, '已婉拒代班。');
      }}>婉拒代班</button>
      {!view.accept && <small>当前安排或剩余时间不允许接班。</small>}
    </div>}
    {isOwner && view && seconds && <details>
      <summary>{pending ? '调整工钱和时长' : '找人代班'}</summary>
      <form className={styles.stallSettings} onSubmit={event => {
        event.preventDefault();
        void submit({ action: 'offerStallCover', stallId: active.id, previousOfferId: pending?.id, wage, seconds, target: target || undefined },
          pending ? '已更新代班委托。' : '已发布委托并预留工钱。');
      }}>
        <div className={styles.stallFields}>
          <label>工钱<select aria-label="代班工钱" value={wage} onChange={event => setDraft({ ...draft, wage: Number(event.target.value) })}>
            {Array.from({ length: view.maxWage }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} 张</option>)}
          </select></label>
          <label>代班时长<select aria-label="代班时长" value={seconds}
            onChange={event => setDraft({ ...draft, seconds: event.target.value === '15' ? 15 : 30 })}>
            {view.durations.map(value => <option key={value} value={value}>{value} 秒</option>)}
          </select></label>
        </div>
        {view.candidates.length > 0 && <div className={styles.stallFields}>
          <label>发给<select aria-label="代班邀请对象" value={target}
            onChange={event => setDraft({ ...draft, target: event.target.value as CoverTarget | '' })}>
            <option value="">公开委托</option>
            {view.candidates.map(candidate => <option key={candidate.residentId} value={candidate.residentId}>
              {names[candidate.residentId] ?? candidate.residentId}{!candidate.available && ' · 暂时没空'}
            </option>)}
          </select></label>
          {selected && <small>{selected.reason.replace('替我', '替你')}</small>}
        </div>}
        <small>发布时预留工钱，到期无人接单会退回。代班完成后自动收摊。</small>
        <div className={styles.lifeButtons}>
          <button type="submit" disabled={locked}>{pending ? '更新代班委托' : '发布代班委托'}</button>
        </div>
      </form>
    </details>}
    {view?.cancel && <div className={styles.lifeButtons}><button type="button" disabled={locked} onClick={() => {
      if (view.cancel) void submit(view.cancel, '委托已撤回，预留工钱已退回。');
    }}>撤回委托</button></div>}
    {isOwner && !seconds && !helper && <small>有货、余额和剩余营业时间充足时可以发布委托。</small>}
    {feedback}
  </section>;
}

function BreakfastStall({ own, active, site, names, at, connected }: {
  own?: OwnLifeView; active: SharedPilotView['life']['breakfastStall']; site: StallSite; names: Record<string, string>; at: number; connected: boolean;
}) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const [quantity, setQuantity] = useState(3);
  const [selectedFood, selectFood] = useState<MarketFood>('bread');
  const [price, setPrice] = useState(3);
  const [minutes, setMinutes] = useState<1 | 2>(2);
  const [draft, setDraft] = useState<{ id: string; price: number }>();
  const stall = own?.storefronts[site];
  const label = STALL_LABELS[site];
  const product = active?.item === 'bread' && site === 'market' ? '早餐面包' : MARKET_ITEMS[active?.item ?? 'bread'].label;
  const foods = ['bread', 'fruit'] as const;
  const available = stall?.maxBatchByItem[selectedFood] ? selectedFood : foods.find(item => stall?.maxBatchByItem[item]) ?? selectedFood;
  const maxBatch = stall?.maxBatchByItem[available] ?? 0;
  const batch = Math.min(quantity, maxBatch);
  const opening = own?.storeOpening?.site === site ? own.storeOpening : undefined;
  const report = stall?.report && (stall.report.site ?? 'market') === site ? stall.report : undefined;
  const purchase = stall?.purchase && (stall.purchase.site ?? 'market') === site ? stall.purchase : undefined;
  const coverResult = stall?.coverResult && (stall.coverResult.site ?? 'market') === site ? stall.coverResult : undefined;
  const changedPrice = active && draft?.id === active.id ? draft.price : active?.price ?? 3;
  const order = stall?.order;

  return <section className={styles.lifeCard} aria-label={label}>
    <strong>{label}</strong>
    {active ? <>
      <p role="status">{names[active.operator] ?? active.operator} · {active.status === 'travelling' ? '正前往摊位' : '营业中'}</p>
      <small role="status">{product} {active.stock} 份 · 每份 {active.price} 张生活券</small>
      {active.status === 'open' && <small>距收摊 {Math.ceil(Math.max(0, active.closesAt - at) / 1000)} 秒</small>}
      <StallCoverCard stall={stall} active={active} names={names} at={at} connected={connected} />
      {stall?.isSeller && <>
        {stall.pendingRevenue !== undefined && <small>待收摊结算 · 营业款 {stall.pendingRevenue} 张</small>}
        <div className={styles.stallFields}>
          <label>调整售价<select aria-label="调整售价" value={changedPrice} onChange={event => setDraft({ id: active.id, price: Number(event.target.value) })}>
            {BREAKFAST_PRICES.map(value => <option key={value} value={value}>{value} 张</option>)}
          </select></label>
        </div>
        <div className={styles.lifeButtons}>
          <button type="button" disabled={locked || changedPrice === active.price} onClick={() =>
            void submit({ action: 'priceStall', stallId: active.id, revision: active.revision, price: changedPrice }, '摊位已更新售价。')}>更新售价</button>
          <button type="button" disabled={locked || Boolean(active.cover?.helper)} onClick={() =>
            void submit({ action: 'closeStall', stallId: active.id, revision: active.revision }, '已收摊，账目已结算。')}>收摊并结算</button>
        </div>
      </>}
      {stall?.visitArrival && <small role="status">正前往{label}</small>}
      {stall && !stall.isSeller && active.status === 'open' && active.stock > 0 && !stall.visitArrival &&
        (!stall.budgetFits || !stall.needsFood) && <small>{!stall.budgetFits ? '生活券不足' : '目前无需补给'}</small>}
      {order && <div className={styles.lifeButtons}><button type="button" disabled={locked} onClick={() =>
        void submit(order, order.action === 'buyStall' ? '已购买' + product + '。' : '已出发去' + label + '。')}>
        {order.action === 'buyStall' ? '购买' + product + ' · ' + active.price + ' 张' : '前往' + label}
      </button>{order.action === 'visitStall' && stall?.walkSeconds !== undefined &&
        <small>步行约 {stall.walkSeconds} 秒</small>}</div>}
    </> : <p>摊位空闲</p>}
    {coverResult && <p role="status">{coverResult.status === 'completed'
      ? (coverResult.role === 'helper' ? '代班完成 · 收到 ' : '代班完成 · 已付 ') + coverResult.wage + ' 张工钱'
      : coverResult.role === 'owner' ? '预留工钱已退回 · ' + coverResult.wage + ' 张' : '上次代班未开始'}</p>}
    {purchase && <small>最近购买 · {MARKET_ITEMS[purchase.item ?? 'bread'].label} · 支出 {purchase.paid} 张 · 精力恢复 {purchase.recovered}
      {Boolean(purchase.hungerRecovered) && ' · 饥饿减少 ' + purchase.hungerRecovered}</small>}
    {report && <div className={styles.lifeCard} role="region" aria-label="上次摆摊账目">
      <strong>上次摆摊账目 · {MARKET_ITEMS[report.item ?? 'bread'].label}</strong>
      <small>卖出 {report.sold} / {report.quantity} 份 · 剩余 {report.leftover} 份</small>
      <small>进货 {report.cost} 张 · 营收 {report.revenue} 张{Boolean(report.wages) && ' · 工钱 ' + report.wages + ' 张'}</small>
      {Boolean(report.returning) && <small>{report.returning} 位回头客</small>}
      <p>{report.balance === 0 ? '收支相抵' : (report.balance > 0 ? '赚了 ' : '亏了 ') + Math.abs(report.balance) + ' 张生活券'}</p>
    </div>}
    {opening && <small>下一场计划 · {opening.quantity} 份{MARKET_ITEMS[opening.item].label} · 每份 {opening.price} 张</small>}
    {stall && (!active || stall.isSeller) && <details>
      <summary>摆摊设置</summary>
      <div className={styles.stallSettings}>
        {!active && (stall.startIssue ? <small>{stall.startIssue}</small> : <form className={styles.stallSettings} onSubmit={event => {
          event.preventDefault();
          void submit({ action: 'openStall', site, item: available, quantity: batch, price, minutes }, '已进货，正前往' + label + '。');
        }}>
          <div className={styles.stallFields}>
            <label>商品<select aria-label="商品" value={available} onChange={event => {
              const item = event.target.value as MarketFood;
              selectFood(item);
              setPrice(STALL_COST[item] + (item === 'bread' ? 1 : 2));
            }}>
              {foods.map(item => <option key={item} value={item} disabled={stall.maxBatchByItem[item] === 0}>
                {MARKET_ITEMS[item].label} · 进价 {STALL_COST[item]} 张
              </option>)}
            </select></label>
            <label>进货数量<select aria-label="进货数量" value={batch} onChange={event => setQuantity(Number(event.target.value))}>
              {Array.from({ length: maxBatch }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} 份</option>)}
            </select></label>
            <label>售价<select aria-label="售价" value={price} onChange={event => setPrice(Number(event.target.value))}>
              {BREAKFAST_PRICES.map(value => <option key={value} value={value}>{value} 张</option>)}
            </select></label>
            <label>营业时长<select aria-label="营业时长" value={minutes} onChange={event => setMinutes(event.target.value === '1' ? 1 : 2)}>
              {BREAKFAST_MINUTES.map(value => <option key={value} value={value}>{value} 分钟</option>)}
            </select></label>
          </div>
          <small>向后仓支付 {batch * STALL_COST[available]} 张生活券。收摊按整批进货结算。</small>
          <div className={styles.lifeButtons}><button type="submit" disabled={locked}>进货并开摊</button></div>
        </form>)}
      </div>
    </details>}
    {feedback}
  </section>;
}

export function DiningPanel({ own, at, connected }: LifeProps) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const { order, menu } = own.dining;
  return <section className={styles.lifeCard} aria-label="咖啡街餐桌">
    <div className={styles.panelHead}><strong>咖啡街餐桌</strong><small>余额 {own.budget.balance} 券</small></div>
    <small>单人餐费到店结算。双人聚餐可从对方的居民卡发起。</small>
    {order && <p role="status">正在前往咖啡街 · {MEALS[order.meal].label}</p>}
    {menu.map(item => <div key={item.id} className={styles.lifeCard}>
      <div className={styles.panelHead}><strong>{item.label}</strong><small>{item.price} 券</small></div>
      <small>饱腹 +{item.satiety} · 精力 +{item.energy}{item.id === 'supper' && ' · 好心情'}</small>
      <button type="button" disabled={locked || !item.available} onClick={() => void submit(
        { action: 'orderMeal', meal: item.id }, '已安排前往咖啡街。'
      )}>{own.budget.balance < item.price ? '余额不足' : '前往用餐'}</button>
    </div>)}
    {feedback}
  </section>;
}

export function MarketPanel({ own, at, connected, state, orders, storefronts, names }: {
  own?: OwnLifeView; at: number; connected: boolean; state: SharedPilotView['life']['workplaces'];
  orders: SharedPilotView['life']['supplyOrders'];
  storefronts: SharedPilotView['life']['storefronts']; names: Record<string, string>;
}) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const market = own?.market;
  const visit = market?.visit;
  const travelling = market?.stage === 'travelling';
  const atMarket = market?.stage === 'atMarket';
  const delivery = own?.delivery.current;
  const deliveryOptions = own?.delivery.options ?? [];
  const atPier = deliveryOptions.some(({ command }) => command.action === 'loadSupplyDelivery');

  return <section className={styles.lifeCard} aria-label="市集补给">
    <strong>市集补给</strong>
    {own && <div className={styles.lifeButtons}>
      <p>余额 <strong>{own.budget.balance} 张生活券</strong></p>
      <button type="button" disabled={locked} aria-pressed={own.stall.auto} onClick={() =>
        void submit({ action: 'setStallAuto', enabled: !own.stall.auto }, own.stall.auto ? '已关闭自主摆摊。' : '已允许自主摆摊。')}>自主摆摊</button>
    </div>}
    {own?.stall.auto && !own.routine.enabled && <small>开启自主日程后，规则 Agent 会根据上场账目安排摆摊。</small>}
    {STALL_SITES.map(site => <BreakfastStall key={site} site={site} own={own} active={storefronts[site]}
      names={names} at={at} connected={connected} />)}
    <ul className={styles.marketShelves} aria-label="货架库存">
      {state.market.map(item => <li key={item.id}>
        <span>{item.label}{item.price !== undefined && <small> · {item.price} 张生活券</small>}</span>
        <small>{item.stock === 0 ? '缺货' : item.stock + ' / ' + item.capacity}
          {item.waiting > 0 && ' · ' + item.waiting + ' 人等候'}</small>
        {item.reserve !== undefined && <small className={styles.marketReserve}>后仓 {item.reserve} 份</small>}
      </li>)}
    </ul>
    {feedback}
    {travelling && <p role="status">正在前往街角市集</p>}
    {atMarket && visit && <>
      <p role="status">{visit.price ? '想买' : '想领'}{MARKET_ITEMS[visit.item].label} · 还可等 {Math.ceil(Math.max(0, visit.deadline - at) / 1000)} 秒</p>
      {visit.waitUntil && visit.waitUntil > at && <small>正在等补货</small>}
      <div className={styles.lifeButtons}>{market.choices.map(option => <button type="button" key={option.command.choice}
        disabled={locked} title={option.reason} onClick={() => void submit(option.command, '已更新市集安排。')}>{option.label}</button>)}</div>
    </>}
    {market?.stage === 'idle' && <>
      {visit?.result === 'supplied' && <small role="status">{visit.paid ? '已购买' : '已领取'}{MARKET_ITEMS[visit.item].label}{visit.paid ? ' · 支出 ' + visit.paid + ' 张' : ''} · 精力恢复 {visit.recovered}{Boolean(visit.hungerRecovered) && ' · 饥饿减少 ' + visit.hungerRecovered}</small>}
      {(visit?.result === 'left' || visit?.result === 'expired') && <small>这次已离开市集</small>}
      {market.canVisit ? <div className={styles.lifeButtons}>
        {(['bread','fruit'] as const).map(item => <button type="button" key={item} disabled={locked || !market.affordableFoods.includes(item)}
          title={!market.affordableFoods.includes(item) ? '生活券不足' : undefined}
          onClick={() => void submit({ action: 'goToMarket', item }, '已安排市集行程。')}>前往买{MARKET_ITEMS[item].label}</button>)}
      </div> : <small>{!market.needsFood ? '目前无需补给' : !market.affordableFoods.length ? '生活券不足。可以在居民面板免费休息。' : market.readyAt > at
        ? '下次可购买还有 ' + Math.ceil((market.readyAt - at) / 1000) + ' 秒' : '完成手头的安排后可前往'}</small>}
    </>}
    <section className={styles.lifeCard} aria-label="补货委托">
      <strong>补货委托</strong>
      {orders.length === 0 && <small>目前没有待运的货。</small>}
      {orders.map(order => <small key={order.item}>{MARKET_ITEMS[order.item].label} · {order.assigned
        ? order.assigned + ' 号' + (order.stage === 'toPier' ? '去码头提货' : '正送往市集') : '待接单 · 报酬 ' + order.pay + ' 张'}</small>)}
      {delivery && <p role="status">{MARKET_ITEMS[delivery.item].label} · {{
        toPier: atPier ? '已到北岸码头' : '前往北岸码头提货',
        toMarket: '运往街角市集',
        delivered: '已送达后仓 · 收到 ' + DELIVERY_PAY + ' 张生活券',
        expired: '委托已超时',
        cancelled: '已放弃委托',
      }[delivery.stage]}</p>}
      {delivery?.stage === 'toPier' && atPier && <small>提货还剩 {Math.ceil(Math.max(0, delivery.deadline - at) / 1000)} 秒</small>}
      {deliveryOptions.length > 0 && <div className={styles.lifeButtons}>
        {deliveryOptions.map(option => <button key={option.label} type="button" disabled={locked}
          onClick={() => void submit(option.command, option.command.action === 'acceptSupplyDelivery'
            ? '已接单，前往北岸码头。' : option.command.action === 'loadSupplyDelivery' ? '已提货。' : '已放弃委托。')}>{option.label}</button>)}
      </div>}
    </section>
  </section>;
}

export function WorkplaceStatus({ workplace, state }: {
  workplace: 'pier' | 'theatre';
  state: SharedPilotView['life']['workplaces'];
}) {
  if (workplace === 'theatre') return state.theatre ? <section className={styles.lifeCard} aria-label="场务记录">
    <strong>上次场务记录</strong><p>{state.theatre.text}</p>
  </section> : null;
  const report = state.pier;
  return report ? <section className={styles.lifeCard} aria-label="巡护记录">
    <strong>{report.fresh ? '最新巡护记录' : '历史巡护记录'}</strong>
    <p>{LAKE_ZONES[report.zone].name} · {report.spotName}{report.cue}</p>
    <small>{report.occupied ? `巡查时有居民垂钓 · ${report.queued} 位等候` : '巡查时钓位空闲'}</small>
    {report.latestCatch && <small>{report.latestCatch}</small>}
  </section> : null;
}

const offerStatus = { pending: '等待对方回应', declined: '对方婉拒', expired: '已过期', accepted: '对方已接受', meeting: '双方赴约中' } as const;

function replyTime(deadline: number, at: number) {
  const seconds = Math.max(0, Math.ceil((deadline - at) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`;
}

export function ResidentSocialPanel({ own, at, connected, names, peer, inboxOnly = false }: LifeProps & { names: Record<string, string>; peer?: OwnLifeView['socialActions'][number]['command']['target']; inboxOnly?: boolean }) {
  const { locked, submit, feedback } = useLifeAction(at, connected);
  const { familiarity, trust, tension } = (peer && own.relationships[peer]) || own.relationship;
  const neighbor = peer ? own.neighbors[peer] : undefined;
  const relation = tension >= 16 ? '有些紧张' : trust >= 16 ? '朋友' : familiarity >= 3 ? '认识' : neighbor?.first ? '见过面' : '陌生';
  const invites = Object.values(own.storefronts).flatMap(({ active, coverage }) =>
    active?.cover && coverage.decline && (!peer || peer === active.seller)
      ? [{ seller: active.seller, site: active.site, offer: active.cover, accept: coverage.accept, decline: coverage.decline }] : []);
  const lastOffer = own.outbox.filter(offer => !peer || offer.to === peer).at(-1);
  const lastMemory = own.socialMemories.filter(memory => !peer || memory.peer === peer).at(-1);
  const withPeer = ({ from, to }: { from: string; to: string }) => !peer || from === peer || to === peer;
  const lines = own.conversations.filter(withPeer).slice(peer ? -16 : -3);
  const plans = own.plans.filter(withPeer).slice(-3);

  if (inboxOnly && !own.inbox.length && !lastMemory && !lastOffer && !lines.length && !plans.length && !invites.length) return null;
  return <section className={`${styles.cafeVendor} ${styles.lifePanel}`} aria-label={inboxOnly ? '社交收件' : '居民社交'}>
    <h3>{inboxOnly ? '社交收件' : `与${peer && (names[peer] ?? peer)}互动`}</h3>
    {!inboxOnly && <>
      <div className={styles.lifeCard}>
        <strong>关系 · {relation}</strong>
        <small>熟悉 {familiarity} · 信任 {trust}{tension > 0 ? ` · 摩擦 ${tension}` : ''}</small>
        {neighbor?.first && <small>在{encounterLabel(neighbor.first.place)}遇见</small>}
        {neighbor?.greeted && <small>见面时打过招呼</small>}
        {neighbor?.talkedAt !== undefined && <small>当面聊过天</small>}
        {neighbor?.activity && <small>一起完成 · {neighbor.activity.label}</small>}
        {neighbor && neighbor.coveredForMe > 0 && <small>对方替你完成了 {neighbor.coveredForMe} 次代班</small>}
        {neighbor && neighbor.coveredForThem > 0 && <small>你替对方完成了 {neighbor.coveredForThem} 次代班</small>}
      </div>
      <div className={styles.lifeSocialOptions}>
        {own.socialActions.filter(option => option.command.target === peer).map(option => <div key={option.label}>
          <button type="button" disabled={locked || Boolean(option.reason)} title={option.reason}
            onClick={() => void submit(option.command, ['greet', 'disagree'].includes(option.command.verb) ? '互动已记录。' : '已发送，等待对方回应。')}>
            {option.label}
          </button>
          {option.reason && <small>{option.reason}</small>}
        </div>)}
      </div>
    </>}
    {invites.map(({ seller, site, offer, accept, decline }) => <div key={offer.id} className={styles.lifeCard}>
      <strong>{names[seller] ?? seller}邀请你代班</strong>
      <small>{STALL_LABELS[site]} · {offer.seconds} 秒 · 工钱 {offer.wage} 张 · {replyTime(offer.expiresAt, at)}内回应</small>
      {!accept && <small>当前安排或剩余时间不允许接班。</small>}
      <div className={styles.lifeButtons}>
        {accept && <button type="button" disabled={locked}
          onClick={() => void submit(accept, '已接班，前往' + STALL_LABELS[site] + '。')}>接下代班</button>}
        <button type="button" disabled={locked} onClick={() => void submit(decline, '已婉拒代班。')}>婉拒代班</button>
      </div>
    </div>)}
    {lastOffer && <p className={styles.lifeMeta}>{names[lastOffer.to] ?? lastOffer.to} · {CITY_SOCIAL[lastOffer.verb]} · {
      lastOffer.status === 'accepted' && socialMeal(lastOffer.verb) ? '已聚餐，由你结账'
        : lastOffer.verb === 'invite' && lastOffer.status === 'accepted' ? '已见面' : offerStatus[lastOffer.status]
    }</p>}
    {lastMemory && <div className={styles.lifeCard}>
      <strong>居民回忆</strong>
      <p>在咖啡街和{names[lastMemory.peer] ?? lastMemory.peer}{lastMemory.occasion === 'date' ? '共进了约会晚餐'
        : lastMemory.occasion === 'treat' ? '一起吃了热餐' : '见了面'}。</p>
      <time dateTime={new Date(lastMemory.happenedAt).toISOString()}>{new Date(lastMemory.happenedAt).toLocaleString('zh-CN')}</time>
    </div>}
    {lines.length > 0 && <div className={styles.lifeCard}>
      <strong>最近交谈</strong>
      {lines.map(line => <p key={line.id}><small>{names[line.from] ?? line.from} 对 {names[line.to] ?? line.to}</small> {line.text}</p>)}
    </div>}
    {plans.map(plan => <div key={plan.id} className={styles.lifeCard}>
      <strong>{CITY_PLACES[plan.place]} · {({ proposed: '等待回应', agreed: '已约定', fulfilled: '双方已赴约', expired: '已过期', declined: '已婉拒' })[plan.status]}</strong>
      <small>{names[plan.from] ?? plan.from} 与 {names[plan.to] ?? plan.to}</small>
    </div>)}
    {own.inbox.filter(offer => !peer || offer.from === peer).map(offer => <div key={offer.id} className={styles.lifeCard}>
      <strong>{names[offer.from] ?? offer.from}发来「{CITY_SOCIAL[offer.verb]}」</strong>
      {socialMeal(offer.verb) && <small>由对方请客 · 双方到咖啡街用餐后结账</small>}
      <small>还可回应 {replyTime(offer.deadline, at)}{!offer.canAccept && ' · 在相关地点空闲时可接受'}</small>
      <div className={styles.lifeButtons}>
        <button type="button" disabled={locked || !offer.canAccept} onClick={() => void submit({ action: 'socialReply', offerId: offer.id, decision: 'accept' }, '已接受。')}>接受</button>
        <button type="button" disabled={locked} onClick={() => void submit({ action: 'socialReply', offerId: offer.id, decision: 'decline' }, '已婉拒。')}>婉拒</button>
      </div>
    </div>)}
    {feedback}
  </section>;
}
