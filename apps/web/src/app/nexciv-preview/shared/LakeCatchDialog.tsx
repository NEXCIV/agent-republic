'use client';

import { useEffect, useRef, useState } from 'react';
import { LAKE_FISH, LAKE_SPOTS } from '../../../lib/north-lake';
import type { SharedPilotView } from '../../../lib/shared-pilot-runtime';
import type { createAvatarTurntable } from './join/avatar-turntable';
import styles from './shared.module.css';

export type LakeReward = NonNullable<SharedPilotView['fishing']['visits'][number]['released']>;

export function LakeCatchDialog({ reward, onClose }: { reward: LakeReward; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const preview = useRef<ReturnType<typeof createAvatarTurntable> | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const { species, lengthCm } = reward.fish;
  const fish = LAKE_FISH[species];

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    const controller = new AbortController();
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncMotion = () => preview.current?.play(!media.matches);
    media.addEventListener('change', syncMotion);
    void import('./join/avatar-turntable').then(async ({ createAvatarTurntable }) => {
      if (controller.signal.aborted || !host.current) return;
      preview.current = createAvatarTurntable(host.current, () => { setReady(false); setFailed(true); }, 'fish');
      await preview.current.show(`fish/${species}.glb`, controller.signal);
      if (controller.signal.aborted) return;
      setReady(true);
      syncMotion();
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      media.removeEventListener('change', syncMotion);
      preview.current?.dispose();
      preview.current = null;
    };
  }, [species]);

  return <dialog ref={dialog} onClose={onClose} onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
    aria-labelledby="lake-reward-title" className={styles.catchDialog}>
    <header className={styles.catchHeader}>
      <p>北岸渔获 · {LAKE_SPOTS[reward.spotId].name}</p>
      <h2 id="lake-reward-title">钓到了{fish.name}</h2>
    </header>
    <div className={styles.catchStage}>
      <div ref={host} role="img" aria-label={`${fish.name}的 3D 模型`} aria-hidden={!ready} data-ready={ready} />
      {!ready && <span role="status">{failed ? '3D 鱼模暂不可用' : '正在加载鱼模…'}</span>}
    </div>
    <div className={styles.catchStats}><strong>{lengthCm} <small>厘米</small></strong><span>已放生</span></div>
    <form method="dialog"><button type="submit" autoFocus>继续观看</button></form>
  </dialog>;
}
