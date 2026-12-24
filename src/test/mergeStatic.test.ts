import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { mergeStaticMeshes } from '../rendering/MergeStatic';
import { buildAircraftModel } from '../rendering/models/AircraftModel';
import { buildCarrierModel } from '../rendering/models/CarrierModel';
import { buildRadarSiteModel } from '../rendering/models/RadarSiteModel';
import { PRESETS } from '../rendering/GraphicsPresets';

const countMeshes = (root: THREE.Object3D) => {
  let n = 0;
  root.traverse((o) => { if (o instanceof THREE.Mesh) n += 1; });
  return n;
};

describe('mergeStaticMeshes', () => {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshBasicMaterial();

  it('combines same-material meshes without moving them', () => {
    const root = new THREE.Group();
    root.position.set(50, 0, 0);
    for (const x of [-3, 3]) {
      const holder = new THREE.Group();
      holder.position.x = x;
      holder.add(new THREE.Mesh(box, mat));
      root.add(holder);
    }
    const before = new THREE.Box3().setFromObject(root);
    expect(mergeStaticMeshes(root)).toHaveLength(1);
    expect(countMeshes(root)).toBe(1);
    expect(new THREE.Box3().setFromObject(root)).toEqual(before);
  });

  it('leaves moving parts alone and merges their children beneath them', () => {
    const root = new THREE.Group();
    const arm = new THREE.Group();
    arm.position.y = 5;
    arm.add(new THREE.Mesh(box, mat), new THREE.Mesh(box, mat));
    const flap = new THREE.Mesh(box, mat);
    root.add(arm, flap, new THREE.Mesh(box, mat), new THREE.Mesh(box, mat));
    mergeStaticMeshes(root, [arm, flap]);
    expect(flap.parent).toBe(root);
    expect(arm.children).toHaveLength(1);
    arm.position.y = 20;
    expect(new THREE.Box3().setFromObject(arm).min.y).toBe(19.5);
  });

  it('keeps faces pointing outward for mirrored parts', () => {
    const root = new THREE.Group();
    const mirrored = new THREE.Mesh(box, mat);
    mirrored.scale.x = -1;
    root.add(mirrored, new THREE.Mesh(box, mat));
    const [geometry] = mergeStaticMeshes(root);
    const p = geometry.attributes.position;
    const index = geometry.index!;
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(p, index.getX(i));
      b.fromBufferAttribute(p, index.getX(i + 1));
      c.fromBufferAttribute(p, index.getX(i + 2));
      const facing = b.clone().sub(a).cross(c.clone().sub(a)).dot(a.clone().add(b).add(c));
      expect(facing).toBeGreaterThan(0);
    }
  });

  it('does not mix meshes with different shadow flags', () => {
    const root = new THREE.Group();
    const caster = new THREE.Mesh(box, mat);
    caster.castShadow = true;
    root.add(caster, new THREE.Mesh(box, mat));
    expect(mergeStaticMeshes(root)).toHaveLength(0);
  });
});

describe('model draw-call budgets', () => {
  it.each([
    ['sea-viper', () => buildAircraftModel('sea-viper').group, 40],
    ['kestrel-9', () => buildAircraftModel('kestrel-9').group, 35],
    ['carrier', () => buildCarrierModel(PRESETS.high).group, 30],
    ['radar site', () => buildRadarSiteModel().group, 15],
  ] as Array<[string, () => THREE.Object3D, number]>)('%s stays within budget', (_name, build, budget) => {
    expect(countMeshes(build())).toBeLessThanOrEqual(budget);
  });

  it('keeps animated aircraft parts attached and movable', () => {
    const m = buildAircraftModel('sea-viper');
    for (const part of [m.leftFlap, m.rightFlap, m.leftAileron, m.rightAileron, ...m.rudders, ...m.navLights]) {
      expect(part.parent).toBe(m.group);
    }
    for (const door of m.gearDoors) expect(door.parent).toBe(m.gearGroup);
  });
});
