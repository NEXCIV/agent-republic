import * as THREE from 'three';

export { FISHING_SPOT } from '../../lib/cafe-geometry';
import type { CityPoint } from '../../lib/cafe-geometry';
const WATER = new THREE.Vector3(77.15, -1.31, -191.18);
const SIDE = new THREE.Vector3(1, 0, 0);
const WATER_YAW = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.19);
const TIP_HEIGHT = 1.68;
const SEGMENTS = 10;
const { smoothstep, clamp, lerp } = THREE.MathUtils;
type Phase = 'casting' | 'fishing' | 'reeling' | 'landing';
type Outcome = 'released' | 'noCatch';

function addMesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0) {
  const part = new THREE.Mesh(geometry, material);
  part.position.set(x, y, z);
  parent.add(part);
  return part;
}

function makeRod(group: THREE.Group) {
  const rod = new THREE.Group();
  rod.name = 'Fishing rod';
  group.add(rod);
  const metal = new THREE.MeshStandardMaterial({ color: '#dab269', metalness: 0.47, roughness: 0.38 });
  const graphite = new THREE.MeshStandardMaterial({ color: '#253035', roughness: 0.56 });
  const cork = new THREE.MeshStandardMaterial({ color: '#936c45', roughness: 0.88 });
  addMesh(rod, new THREE.CylinderGeometry(0.009, 0.022, 1.56, 10), graphite, 0, 0.88);
  addMesh(rod, new THREE.CylinderGeometry(0.027, 0.034, 0.32, 12), cork, 0, -0.035);
  addMesh(rod, new THREE.CylinderGeometry(0.014, 0.016, 0.038, 10), metal, 0, 1.63);
  const mount = addMesh(rod, new THREE.BoxGeometry(0.057, 0.072, 0.095), graphite, 0, -0.065, 0.047);
  mount.rotation.x = -0.25;
  const reel = addMesh(rod, new THREE.CylinderGeometry(0.065, 0.065, 0.091, 16), metal, 0, -0.10, 0.095);
  reel.rotation.z = Math.PI / 2;
  const crank = new THREE.Group();
  crank.name = 'Reel crank';
  crank.position.set(0.049, -0.10, 0.095);
  rod.add(crank);
  addMesh(crank, new THREE.BoxGeometry(0.025, 0.07, 0.02), metal, 0.019, 0.028);
  const knob = addMesh(crank, new THREE.CylinderGeometry(0.019, 0.019, 0.058, 12), graphite, 0.059, 0.062);
  knob.name = 'Reel knob';
  knob.rotation.z = Math.PI / 2;
  return { rod, crank, knob };
}

function makeCatch(group: THREE.Group) {
  const fish = new THREE.Group();
  fish.name = 'Small lake fish';
  const scale = new THREE.MeshStandardMaterial({ color: '#549d97', metalness: 0.08, roughness: 0.43 });
  const cream = new THREE.MeshStandardMaterial({ color: '#d5edc8', roughness: 0.62 });
  const eye = new THREE.MeshBasicMaterial({ color: '#152320' });
  addMesh(fish, new THREE.SphereGeometry(1, 16, 10), scale, 0, -0.17).scale.set(0.076, 0.164, 0.054);
  addMesh(fish, new THREE.SphereGeometry(1, 12, 8), cream, 0, -0.162, 0.029).scale.set(0.054, 0.137, 0.034);
  for (const side of [-1, 1]) {
    addMesh(fish, new THREE.SphereGeometry(0.013, 8, 6), eye, side * 0.043, -0.076, 0.044);
    const fin = addMesh(fish, new THREE.ConeGeometry(0.047, 0.109, 4), scale, side * 0.026, -0.347);
    fin.rotation.z = side * 0.49;
    fin.rotation.x = Math.PI;
  }
  const ripple = addMesh(group, new THREE.RingGeometry(0.87, 1, 32), new THREE.MeshBasicMaterial({
    color: '#b7e3e1', transparent: true, depthWrite: false, opacity: 0,
  }));
  ripple.rotation.x = -Math.PI / 2;
  group.add(fish);
  fish.visible = ripple.visible = false;
  return { fish, ripple };
}

function readArm(actor: THREE.Object3D, side: 'L' | 'R') {
  const shoulder = actor.getObjectByName(`UpperArm${side}`);
  const elbow = actor.getObjectByName(`Forearm${side}`);
  const hand = actor.getObjectByName(`Hand${side}`);
  if (!shoulder?.parent || !elbow?.parent || !hand?.parent) return;
  const bones = [shoulder, elbow, hand];
  return { bones, shoulder, elbow, hand, saved: bones.map(() => new THREE.Quaternion()),
    upperAxis: elbow.position.clone().normalize(), lowerAxis: hand.position.clone().normalize(),
    upperLength: elbow.position.length(), lowerLength: hand.position.length() };
}

export function createFishingGear() {
  const group = new THREE.Group();
  group.name = 'Fishing rod and float';
  group.visible = false;
  const { rod, crank, knob } = makeRod(group);
  const { fish, ripple } = makeCatch(group);
  const float = addMesh(group, new THREE.SphereGeometry(0.068, 12, 10),
    new THREE.MeshStandardMaterial({ color: '#ffb72f', emissive: '#f08416', emissiveIntensity: 0.24, roughness: 0.5 }));
  float.name = 'Fishing float';
  float.scale.set(0.61, 1.18, 0.61);
  const hook = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.10, 0), new THREE.Vector3(0.023, -0.128, 0),
    new THREE.Vector3(0.057, -0.117, 0), new THREE.Vector3(0.063, -0.077, 0),
  ]), new THREE.LineBasicMaterial({ color: '#f1e0ae', depthWrite: false }));
  hook.name = 'Fishing hook';
  group.add(hook);
  const linePositions = new THREE.BufferAttribute(new Float32Array((SEGMENTS + 1) * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const line = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', linePositions),
    new THREE.LineBasicMaterial({ color: '#e7e1cf', transparent: true, opacity: 0.78, depthWrite: false }));
  line.name = 'Fishing line';
  line.frustumCulled = false;
  group.add(line);

  const rigs = new WeakMap<THREE.Object3D, { right: NonNullable<ReturnType<typeof readArm>>; left: ReturnType<typeof readArm> }>();
  let posed: ReturnType<typeof rigs.get>;
  const start = new THREE.Vector3();
  const joint = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const target = new THREE.Vector3();
  const reachAxis = new THREE.Vector3();
  const bend = new THREE.Vector3();
  const scratch = new THREE.Vector3();
  const localX = new THREE.Vector3();
  const localY = new THREE.Vector3();
  const localZ = new THREE.Vector3();
  const tip = new THREE.Vector3();
  const linePoint = new THREE.Vector3();
  const broughtIn = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const local = new THREE.Quaternion();
  const swing = new THREE.Quaternion();
  const gripRotation = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  const rightContact = new THREE.Vector3(0.026, 0.054, 0);
  const leftContact = new THREE.Vector3(-0.028, 0.049, 0);
  const releasePosition = new THREE.Vector3(WATER.x - 0.24, WATER.y, WATER.z);

  function orient(bone: THREE.Object3D, world: THREE.Quaternion, weight: number) {
    bone.parent!.getWorldQuaternion(local).invert().multiply(world);
    bone.quaternion.slerp(local, weight);
  }

  function solveArm(arm: NonNullable<ReturnType<typeof readArm>>, actor: THREE.Object3D, side: number, weight: number) {
    if (weight <= 0) return;
    arm.shoulder.getWorldPosition(start);
    reachAxis.subVectors(target, start);
    const { upperLength: upper, lowerLength: lower } = arm;
    const reach = clamp(reachAxis.length(), Math.abs(upper - lower) + 0.002, upper + lower - 0.002);
    reachAxis.normalize();
    wrist.copy(start).addScaledVector(reachAxis, reach);
    bend.set(side * 0.63, -1, -0.15).applyQuaternion(actor.quaternion);
    bend.addScaledVector(reachAxis, -bend.dot(reachAxis)).normalize();
    const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
    joint.copy(start).addScaledVector(reachAxis, along).addScaledVector(bend, Math.sqrt(Math.max(0, upper * upper - along * along)));
    for (const [bone, axis, from, to] of [
      [arm.shoulder, arm.upperAxis, start, joint], [arm.elbow, arm.lowerAxis, joint, wrist],
    ] as const) {
      bone.getWorldQuaternion(rotation);
      scratch.copy(axis).applyQuaternion(rotation);
      localY.subVectors(to, from).normalize();
      orient(bone, swing.setFromUnitVectors(scratch, localY).multiply(rotation), weight);
    }
    orient(arm.hand, gripRotation, weight);
  }

  function aimGrip(actor: THREE.Object3D, rodAngle: number) {
    localY.set(0.02, Math.sin(rodAngle), Math.cos(rodAngle)).applyQuaternion(actor.quaternion).normalize();
    localX.set(1, 0, 0).applyQuaternion(actor.quaternion);
    localX.addScaledVector(localY, -localX.dot(localY)).normalize();
    localZ.crossVectors(localX, localY);
    gripRotation.setFromRotationMatrix(matrix.makeBasis(localX, localY, localZ));
  }

  function reset() {
    for (const arm of [posed?.right, posed?.left]) {
      arm?.bones.forEach((bone, index) => bone.quaternion.copy(arm.saved[index]!));
    }
    posed = undefined;
    group.visible = false;
  }

  return {
    group,
    fishAnchor: fish,
    reset,
    update(actor: THREE.Object3D, phase: Phase, progress: number, moving: boolean, outcome?: Outcome | null,
      cast?: { target?: CityPoint; bite?: string; elapsedMs?: number; lengthCm?: number; pull?: number; escaped?: boolean }) {
      const water = cast?.target ? linePoint.fromArray(cast.target) : WATER;
      releasePosition.set(water.x - 0.24, water.y, water.z);
      if (cast?.target) releasePosition.set(actor.position.x + 1.28, water.y, actor.position.z);
      let arms = rigs.get(actor);
      if (!arms) {
        const right = readArm(actor, 'R');
        if (!right) return;
        arms = { right, left: readArm(actor, 'L') };
        rigs.set(actor, arms);
      }
      posed = arms;
      for (const arm of [arms.right, arms.left]) arm?.bones.forEach((bone, index) => arm.saved[index]!.copy(bone.quaternion));
      group.visible = true;

      const back = phase === 'casting' && moving ? smoothstep(progress, 0, 0.33) * (1 - smoothstep(progress, 0.33, 0.58)) : 0;
      const flick = phase === 'casting' && moving ? smoothstep(progress, 0.40, 0.58) * (1 - smoothstep(progress, 0.58, 0.99)) : 0;
      const retrieve = phase === 'reeling' ? smoothstep(progress, 0, 0.94) : phase === 'landing' ? 1 : 0;
      const lower = phase === 'landing' && moving ? smoothstep(progress, cast?.lengthCm ? 0.70 : 0.40, 1) : 0;
      const lift = retrieve * (1 - lower);
      const ready = phase === 'fishing' ? smoothstep(progress, 0.90, 1)
        : phase === 'casting' ? 0 : 1 - lower;
      const emptyFlick = phase === 'landing' && outcome === 'noCatch' && moving
        ? Math.sin(Math.PI * progress) * Math.sin(2 * Math.PI * progress) * 0.11 : 0;
      const tug = moving && phase === 'reeling' && cast?.pull
        ? 0.006 * cast.pull * Math.sin(progress * Math.PI * 7) * Math.sin(progress * Math.PI) : 0;
      const angle = 0.28 + back * 1.78 - flick * 0.32 + lift * (cast?.lengthCm ? 0.48 : 0.22) + emptyFlick + tug;
      aimGrip(actor, angle * 0.51 + 0.14);
      arms.right.shoulder.getWorldPosition(target);
      target.add(scratch.set(-0.007 - 0.13 * back + 0.070 * ready + 0.023 * lift,
        -0.202 + 0.117 * back + 0.033 * ready + 0.040 * lift,
        0.162 - 0.044 * back + 0.061 * flick + 0.025 * ready).applyQuaternion(actor.quaternion));
      solveArm(arms.right, actor, -1, 1);
      arms.right.hand.localToWorld(rod.position.copy(rightContact));
      rod.quaternion.copy(actor.quaternion);
      if (!cast?.target) rod.quaternion.multiply(WATER_YAW);
      rod.quaternion.multiply(rotation.setFromAxisAngle(SIDE, Math.PI / 2 - angle));
      rod.localToWorld(tip.set(0, TIP_HEIGHT, 0));

      const turns = phase === 'reeling' && moving ? 2 * smoothstep(progress, 0.07, 0.92) : 0;
      crank.rotation.x = -turns * 2 * Math.PI;
      if (arms.left) {
        const support = phase === 'casting' ? 1 - smoothstep(progress, 0.01, 0.30) : 1;
        const changing = phase === 'landing' ? 1 : ready;
        const supportWeight = phase === 'fishing' ? smoothstep(progress, 0, 0.12)
          : phase === 'landing' ? 1 - smoothstep(progress, 0.16, 0.78) : support;
        aimGrip(actor, lerp(angle * 0.63 + 0.12, 0.19 + 0.19 * Math.sin(crank.rotation.x), changing));
        rod.localToWorld(target.set(0.039, 0.068, 0.012));
        target.lerp(knob.getWorldPosition(scratch), changing);
        target.sub(scratch.copy(leftContact).applyQuaternion(gripRotation));
        solveArm(arms.left, actor, 1, supportWeight);
      }

      broughtIn.copy(tip).add(scratch.set(0.11, cast?.lengthCm ? -0.28 : -0.65, 0));
      const bobEnvelope = phase === 'fishing' && moving ? Math.sin(Math.PI * progress) ** 2 : 0;
      const bob = cast?.bite === 'bite' ? -0.15 : cast?.bite === 'nibble' && moving
        ? -0.064 * Math.sin((cast.elapsedMs ?? 0) / 246) ** 2 : bobEnvelope * 0.026 * Math.sin(progress * 23);
      const flying = phase === 'casting' ? moving ? smoothstep(progress, 0.53, 0.98) : 1 : 0;
      if (phase === 'casting') {
        float.position.copy(tip).lerp(water, flying);
        float.position.y += 0.95 * Math.sin(Math.PI * flying);
      } else {
        float.position.copy(water).lerp(broughtIn, retrieve);
        float.position.y += bob - (cast?.escaped && phase === 'reeling' && moving ? 0.23 * Math.sin(Math.PI * smoothstep(progress, 0.82, 1)) : 0);
      }

      hook.position.copy(float.position);
      hook.visible = (phase === 'reeling' || phase === 'landing') && float.position.y > water.y + 0.13;
      const releaseFrom = cast?.lengthCm ? 0.70 : 0.26;
      const falling = phase === 'landing' && moving ? smoothstep(progress, releaseFrom, cast?.lengthCm ? 0.91 : 0.80) : 0;
      fish.visible = outcome === 'released' && hook.visible && falling < 0.995;
      fish.position.copy(hook.position).lerp(releasePosition, falling);
      fish.rotation.set(0.15, 2.8, moving ? 0.18 * (1 - falling) * Math.sin(progress * 33) : 0);
      fish.scale.setScalar((cast?.lengthCm ?? 40) / 40);
      const splashAt = cast?.lengthCm ? 0.86 : 0.67;
      ripple.visible = outcome === 'released' && phase === 'landing' && moving && progress >= splashAt;
      if (ripple.visible) {
        const spread = smoothstep(progress, splashAt, 1);
        ripple.position.copy(releasePosition);
        ripple.position.y += 0.038;
        ripple.scale.setScalar(lerp(0.15, 0.59, spread));
        ripple.material.opacity = 0.64 * (1 - spread);
      }
      const sag = phase === 'casting' ? 0.16 * flying : lerp(0.16, 0.025, retrieve) + (cast?.escaped ? 0.13 * retrieve : 0);
      for (let step = 0; step <= SEGMENTS; step += 1) {
        const fraction = step / SEGMENTS;
        linePoint.copy(tip).lerp(float.position, fraction);
        linePoint.y -= sag * Math.sin(Math.PI * fraction);
        linePositions.setXYZ(step, linePoint.x, linePoint.y, linePoint.z);
      }
      linePositions.needsUpdate = true;
    },
    dispose() {
      reset();
      const geometry = new Set<THREE.BufferGeometry>();
      const material = new Set<THREE.Material>();
      group.traverse((part) => {
        if (!(part instanceof THREE.Mesh || part instanceof THREE.Line)) return;
        geometry.add(part.geometry);
        for (const surface of [part.material].flat()) material.add(surface);
      });
      geometry.forEach(part => part.dispose());
      material.forEach(part => part.dispose());
    },
  };
}
