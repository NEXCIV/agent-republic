import Link from 'next/link';
import type { ReactNode, RefObject } from 'react';
import { CITY_PLACES, SHARED_CITY_PLACES } from '../../lib/city-movement';
import { CITY_NPC } from '../../lib/shared-pilot-city-npc';
import type { AgentReport, FollowId, WalkLandmarkId, WalkSelection } from './walk';
import { WORKS_MANAGER } from './CityVisitPanel';
import { CAFE_VENDOR, CAFE_VENDOR_NAME } from '../../lib/shared-pilot-cafe';
import { PIER_ANGLER, PIER_ANGLER_NAME } from '../../lib/shared-pilot-fishing';
import styles from './preview.module.css';

const LANDMARKS = {
  works: { area: '东区', description: '这里是城市施工与现场巡查的工作点。入口外有等候区和现场管理员。' },
  governance: { area: '北区', description: '居民在这里查阅议事公告，了解正在讨论的公共项目。' },
  market: { area: '中央街区', description: '中央广场旁的街角市集。沿街可以前往咖啡摊和公共座位。' },
  forum: { area: '西区', description: '沿喷泉步道向南，穿过北门就是露天剧场。六层看台环绕中央舞台。' },
  'west-pool': { area: '西区', description: '剧场以北的长水池有七组喷泉。从南端沿池边看，可以看到对街的树和楼映在水里。' },
  registry: { area: '东区', description: '城市的公民登记服务地标，位于公共建设中心以北。' },
  center: { area: '研究区', description: '西北研究街区的地标，毗邻研究步道与阅览室。' },
} satisfies Record<WalkLandmarkId, { area: string; description: string }>;

export function landmarkName(id: WalkLandmarkId, shared = false) {
  return id === 'west-pool' ? '西区喷泉步道' : (shared ? SHARED_CITY_PLACES : CITY_PLACES)[id];
}

const RESIDENTS: Record<FollowId, string> = { '01': '城市居民', '02': '建设工人', '03': '研究人员' };

function residentActivity(report?: AgentReport) {
  const destination = report?.destination ? CITY_PLACES[report.destination] : undefined;
  switch (report?.status) {
    case 'outbound': return destination ? `正在前往${destination}` : '正在街区内移动';
    case 'arrived': return destination ? `已到达${destination}` : '已到达目的地';
    case 'greeting': return '正在和 02 号打招呼';
    case 'loading': return '正在载入居民';
    default: return '居民位置暂不可用';
  }
}

type Props = {
  className?: string;
  shared?: boolean;
  selection: WalkSelection | null;
  open: boolean;
  sceneState: 'loading' | 'ready' | 'fallback';
  focusActive: boolean;
  followResident?: FollowId | null;
  residentReport?: AgentReport;
  residentActivityLabel?: string;
  residentIds: readonly FollowId[];
  residentNames?: Partial<Record<FollowId, string>>;
  cafeLink?: boolean;
  workerStatus?: string;
  managerPresent: boolean;
  cafeVendor?: boolean;
  pierAngler?: boolean;
  children?: ReactNode;
  heading: RefObject<HTMLHeadingElement | null>;
  onOpen: () => void;
  onClose: () => void;
  onSelect: (selection: WalkSelection) => void;
  onFocus: (selection: WalkSelection) => void;
};

export function CityExplorer({ className, shared = false, selection, open, sceneState, focusActive, followResident, residentReport, residentActivityLabel, residentIds, residentNames, cafeLink = false, workerStatus, managerPresent, cafeVendor, pierAngler, children, heading, onOpen, onClose, onSelect, onFocus }: Props) {
  if (!open) return null;

  const landmark = selection?.kind === 'building' ? LANDMARKS[selection.id] : undefined;
  const manager = selection?.kind === 'person' && selection.id === WORKS_MANAGER.id;
  const vendor = selection?.kind === 'person' && selection.id === CAFE_VENDOR.id;
  const angler = selection?.kind === 'person' && selection.id === PIER_ANGLER.id;
  const person = manager ? { name: '现场管理员', place: '公共建设中心', action: '聚焦管理员', present: managerPresent }
    : vendor ? { name: CAFE_VENDOR_NAME, place: '咖啡街', action: '查看摊位', present: cafeVendor }
      : angler ? { name: PIER_ANGLER_NAME, place: '北岸码头', action: '查看钓位', present: pierAngler } : undefined;
  const name = selection?.kind === 'building' ? landmarkName(selection.id, shared)
    : selection?.kind === 'resident' ? residentNames?.[selection.id] ?? `${selection.id} 号居民` : person?.name ?? '地点与居民';
  const marketGuest = selection?.kind === 'resident' && selection.id === '02' && workerStatus !== undefined;
  const canFocus = sceneState === 'ready' && (selection?.kind === 'building' || person?.present || (marketGuest && workerStatus)
    || (residentReport !== undefined && residentReport.status !== 'unavailable'));
  const residentStatus = residentActivityLabel ?? (sceneState === 'fallback' ? '静态预览中无法获取实时位置'
    : marketGuest ? workerStatus ?? '在街角市集活动' : residentActivity(residentReport));
  const showFocus = selection?.kind !== 'resident' || followResident === undefined || selection.id === followResident;

  return <aside id="city-explorer" className={className ? `${styles.explorer} ${className}` : styles.explorer} aria-labelledby="city-explorer-title">
    <header className={styles.explorerHeader}>
      {selection && <button className={styles.explorerBack} type="button" onClick={onOpen}>‹ 地点与居民</button>}
      <button className={styles.explorerClose} type="button" onClick={onClose} aria-label="关闭地点与居民面板">×</button>
    </header>
    <h2 ref={heading} id="city-explorer-title" tabIndex={-1} className={styles.explorerTitle}>{name}</h2>
    {selection ? <div className={styles.explorerDetail}>
      <p className={styles.explorerMeta}>{landmark ? landmark.area : selection.kind === 'resident' ? (selection.id === CITY_NPC.id ? '常驻居民 · NPC' : `${selection.id} 号居民 · 模拟行为`) : `${person?.place} · 模拟居民`}</p>
      {landmark ? <p className={styles.explorerDescription}>{landmark.description}</p> : (!person || residentActivityLabel) && <p className={styles.explorerDescription} aria-live="polite">
        {residentStatus}
      </p>}
      {showFocus && <div className={styles.explorerActions}>
        <button type="button" disabled={!canFocus} aria-pressed={focusActive} onClick={() => onFocus(selection)}>
          {selection.kind === 'building' ? (selection.id === 'west-pool' ? '查看水景' : '聚焦建筑') : person?.action ?? '跟随居民'}
        </button>
        {cafeLink && selection.kind === 'building' && selection.id === 'market' && <Link href="/nexciv-preview/cafe" prefetch={false}>打开咖啡街试玩</Link>}
      </div>}
      {children}
    </div> : <div className={styles.explorerDirectory}>
      <h3>地标</h3>
      <ul aria-label="地标">
        {(Object.keys(LANDMARKS) as WalkLandmarkId[]).map((id) => <li key={id}>
          <button type="button" aria-label={landmarkName(id, shared)} onClick={() => onSelect({ kind: 'building', id })}>
            <span>{landmarkName(id, shared)}</span><small>{LANDMARKS[id].area}</small>
          </button>
        </li>)}
      </ul>
      <h3>居民</h3>
      <ul aria-label="居民">
        {residentIds.map((id) => <li key={id}>
          <button type="button" aria-label={id === CITY_NPC.id ? CITY_NPC.name : `${id} 号居民`} onClick={() => onSelect({ kind: 'resident', id })}>
            {id === CITY_NPC.id ? <><span>{CITY_NPC.name}</span><small>常驻居民 · NPC</small></>
              : <><span>{id} 号居民</span><small>{residentNames?.[id] ?? RESIDENTS[id]}</small></>}
          </button>
        </li>)}
        {managerPresent && <li>
          <button type="button" aria-label="现场管理员" onClick={() => onSelect(WORKS_MANAGER)}>
            <span>现场管理员</span><small>公共建设中心</small>
          </button>
        </li>}
        {cafeVendor && <li>
          <button type="button" onClick={() => onSelect(CAFE_VENDOR)}>
            <span>{CAFE_VENDOR_NAME}</span><small>咖啡街</small>
          </button>
        </li>}
        {pierAngler && <li>
          <button type="button" aria-label={PIER_ANGLER_NAME} onClick={() => onSelect(PIER_ANGLER)}>
            <span>{PIER_ANGLER_NAME}</span><small>北岸码头</small>
          </button>
        </li>}
      </ul>
    </div>}
  </aside>;
}
