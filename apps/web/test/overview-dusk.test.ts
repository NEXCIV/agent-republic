import * as THREE from 'three';
import { expect, it } from 'vitest';
import { lightStreetSurfaces } from '../src/app/nexciv-preview/overview-dusk';

it.each([true, false])('uses one pass for fountain jets in both views (overview: %s)', (overview) => {
  const jets = new THREE.MeshPhysicalMaterial({
    name: 'MAT_CIVIC_Jet.001', transmission: 0.52, emissive: '#56bce0', side: THREE.DoubleSide,
  });
  const glazing = new THREE.MeshPhysicalMaterial({ name: 'Building glass', transmission: 0.5 });
  const emissive = jets.emissive.clone();
  try {
    lightStreetSurfaces(new Set([jets, glazing]), { value: null }, overview, { value: null }, { value: 0 });
    expect(jets).toMatchObject({ transmission: 0, transparent: true, depthWrite: false, forceSinglePass: true });
    expect(jets.opacity).toBeGreaterThan(0);
    expect(jets.opacity).toBeLessThan(1);
    expect(jets.emissive.equals(emissive)).toBe(true);
    expect(glazing.transmission).toBe(0.5);
  } finally {
    jets.dispose();
    glazing.dispose();
  }
});
