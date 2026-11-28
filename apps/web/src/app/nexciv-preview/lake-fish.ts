import * as THREE from 'three';
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { LAKE_FISH, LAKE_FISH_IDS, lakeFishAt, type FishSpecies, type LakeCatch } from '../../lib/north-lake';

type FishVisual = {
  surface: THREE.Group; trophy: THREE.Group; ripple: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  swim?: THREE.AnimationMixer; flap?: THREE.AnimationMixer; textures: Set<THREE.Texture>; materials: Set<THREE.Material>; shapes: Set<THREE.BufferGeometry>;
};

export function createLakeFishVisuals(loader: GLTFLoader, anchor: THREE.Group) {
  const group = new THREE.Group();
  group.name = 'North lake fish and ripples';
  const silhouette = new THREE.MeshBasicMaterial({ color: '#223e36', transparent: true, opacity: 0.59, depthWrite: false });
  const ring = new THREE.RingGeometry(0.9, 1, 22);
  const models = new Map<FishSpecies, FishVisual>();
  const fallback = [...anchor.children];
  let requested = false;
  let disposed = false;
  let last: FishSpecies | undefined;

  function load() {
    if (requested) return;
    requested = true;
    for (const species of LAKE_FISH_IDS) void loader.loadAsync(`/nexciv-walk/fish/${species}.glb`).then(({ scene, animations }) => {
      const bounds = new THREE.Box3().setFromObject(scene);
      const size = bounds.getSize(new THREE.Vector3());
      const length = Math.max(size.x, size.z);
      if (length <= 0) return;
      const center = bounds.getCenter(new THREE.Vector3());
      const surface = new THREE.Group();
      const trophy = new THREE.Group();
      surface.name = `Lake fish ${species}`;
      trophy.name = `Catch ${species}`;
      const swimming = clone(scene);
      const shape = new THREE.Group();
      shape.add(swimming);
      swimming.position.sub(center);
      shape.scale.setScalar(LAKE_FISH[species].nominal / (100 * length));
      shape.scale.y *= 0.26;
      surface.add(shape);
      const body = new THREE.Group();
      body.rotation.x = -Math.PI / 2;
      body.add(scene);
      scene.position.sub(center);
      body.scale.setScalar(0.4 / length);
      body.position.y = -0.215;
      trophy.add(body);
      const materials = new Set<THREE.Material>();
      const shapes = new Set<THREE.BufferGeometry>();
      const textures = new Set<THREE.Texture>();
      scene.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        shapes.add(node.geometry);
        for (const material of [node.material].flat()) {
          materials.add(material);
          for (const part of Object.values(material)) if (part instanceof THREE.Texture) textures.add(part);
        }
      });
      const ripple = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: '#b9e6dd', transparent: true, depthWrite: false, opacity: 0 }));
      ripple.rotation.x = -Math.PI / 2;
      surface.visible = trophy.visible = ripple.visible = false;
      swimming.traverse(node => { if (node instanceof THREE.Mesh) node.material = silhouette; });
      const swimClip = animations.find(entry => entry.name.endsWith('Swimming_Normal'));
      const swim = swimClip && new THREE.AnimationMixer(swimming);
      if (swim && swimClip) swim.clipAction(swimClip).play();
      const flapClip = animations.find(entry => entry.name.endsWith('Out_Of_Water'));
      const flap = flapClip && new THREE.AnimationMixer(scene);
      if (flap && flapClip) {
        // The rig's jump moves its root away from the hook. The line supplies that motion here.
        const held = new THREE.AnimationClip(flapClip.name, flapClip.duration, flapClip.tracks.filter(track => !track.name.endsWith('.position')));
        flap.clipAction(held).play();
      }
      const model = { surface, trophy, ripple, swim, flap, materials, shapes, textures };
      if (disposed) { release(model); return; }
      models.set(species, model);
      group.add(surface, ripple);
      anchor.add(trophy);
    }).catch(() => { /* The line, float, and original catch mesh remain available. */ });
  }

  function release(model: FishVisual) {
    model.surface.removeFromParent();
    model.trophy.removeFromParent();
    model.ripple.removeFromParent();
    model.swim?.stopAllAction();
    model.flap?.stopAllAction();
    model.surface.traverse(node => { if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose(); });
    model.trophy.traverse(node => { if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose(); });
    model.ripple.material.dispose();
    model.shapes.forEach(shape => shape.dispose());
    model.materials.forEach(material => material.dispose());
    model.textures.forEach(texture => texture.dispose());
  }

  return {
    group,
    load,
    animate(at: number, dt: number, visible: boolean) {
      group.visible = visible;
      if (!visible) return;
      for (const [species, model] of models) {
        const school = lakeFishAt(species, at);
        const ahead = lakeFishAt(species, at + 160);
        const [x, , z] = school.position;
        model.surface.visible = model.ripple.visible = true;
        model.surface.position.set(x, -1.305, z);
        model.surface.rotation.y = Math.atan2(ahead.position[0] - x, ahead.position[2] - z);
        model.swim?.update(dt);
        const pulse = Math.min(1, Math.max(0, (at - school.observedAt) / 1900));
        model.ripple.visible = school.nearby && pulse < 1;
        model.ripple.position.set(x, -1.295, z);
        model.ripple.scale.setScalar(0.18 + pulse * 0.41);
        model.ripple.material.opacity = 0.5 * (1 - pulse);
      }
    },
    caught(fish: LakeCatch | null, dt: number) {
      const species = fish && !fish.escaped && models.has(fish.species) ? fish.species : undefined;
      if (last !== species) {
        if (last) models.get(last)!.trophy.visible = false;
        if (species) models.get(species)!.trophy.visible = true;
        fallback.forEach(node => { node.visible = !species; });
        last = species;
      }
      if (species) models.get(species)!.flap?.update(dt);
    },
    dispose() {
      disposed = true;
      models.forEach(release);
      models.clear();
      group.removeFromParent();
      ring.dispose();
      silhouette.dispose();
    },
  };
}
