import { CityMark } from '@/components/CityMark';
import styles from './city-loading.module.css';

const STAGE_LABELS = {
  page: '正在打开城市页面',
  scene: '正在加载街区模型与场景',
  overview: '正在加载全城地图',
  sync: '正在同步城市状态',
  resident: '正在加载你的居民',
  failed: '3D 城市加载失败',
};

export function CityLoading({ stage, onUseStatic, onRetry, cafeMode = false }: {
  stage: keyof typeof STAGE_LABELS;
  onUseStatic?: () => void;
  onRetry?: () => void;
  cafeMode?: boolean;
}) {
  return (
    <section aria-label="进城加载" className={styles.loading} data-route={stage === 'page'}>
      <div className={styles.brand}>
        <CityMark className={styles.mark} />
        <p className={styles.wordmark}>NEXCIV CITY</p>
        {stage !== 'failed' && <p className={styles.destination}>{cafeMode ? '正在进入咖啡街' : '正在进入城市'}</p>}
      </div>
      <div className={styles.controls}>
        <div className={styles.stage} role="status">{STAGE_LABELS[stage]}</div>
        {stage !== 'failed' && <div className={styles.track} aria-hidden="true" />}
        {onRetry && <button className={styles.staticButton} type="button" onClick={onRetry}>重试加载 3D</button>}
        {onUseStatic && <button className={styles.staticButton} type="button" onClick={onUseStatic}>切换到 2D</button>}
      </div>
    </section>
  );
}
