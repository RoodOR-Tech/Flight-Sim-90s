import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { chunkIndices, LOD_STEPS, TerrainMesh } from '../world/TerrainMesh';

const SEGMENTS = 16;
const SIZE = 8;
const stride = SEGMENTS + 1;

/** Signed plan area of a triangle list; positive when wound to face up (+Y). */
function area(indices: number[]) {
  let total = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3).map((v) => [v % stride, Math.floor(v / stride)]);
    const twice = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    expect(twice, 'every triangle faces up').toBeGreaterThan(0);
    total += twice / 2;
  }
  return total;
}

/** Edges used by exactly one triangle: the outline of the chunk, or a crack. */
function openEdges(indices: number[]) {
  const seen = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const key = [indices[i + j], indices[i + ((j + 1) % 3)]].sort((p, q) => p - q).join();
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  return [...seen].filter(([, n]) => n === 1).map(([key]) => key).sort();
}

describe('terrain levels of detail', () => {
  const full = chunkIndices(SEGMENTS, 8, 0, SIZE, 1);

  it.each(LOD_STEPS)('step %i covers the chunk once with an outline that matches full detail', (step) => {
    const indices = chunkIndices(SEGMENTS, 8, 0, SIZE, step);
    expect(area(indices)).toBe(SIZE * SIZE);
    // Identical open edges mean no cracks inside, and none against a neighbour at any other level.
    expect(openEdges(indices)).toEqual(openEdges(full));
  });

  it('gets cheaper with every step', () => {
    const counts = LOD_STEPS.map((step) => chunkIndices(SEGMENTS, 0, 0, SIZE, step).length);
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeLessThan(counts[i - 1]);
  });

  it.each(LOD_STEPS)('step %i keeps the shoreline exactly where full detail puts it', (step) => {
    const sea = (v: number) => Math.hypot((v % stride) - 4, Math.floor(v / stride) - 1) > 5;
    const fullShore = chunkIndices(SEGMENTS, 0, 0, SIZE, 1, sea);
    const coarse = chunkIndices(SEGMENTS, 0, 0, SIZE, step, sea);
    expect(area(coarse)).toBe(area(fullShore));
    expect(openEdges(coarse)).toEqual(openEdges(fullShore));
  });

  it('omits cells that are entirely sea bed', () => {
    expect(chunkIndices(SEGMENTS, 0, 0, SIZE, 1, () => true)).toHaveLength(0);
    expect(chunkIndices(SEGMENTS, 0, 0, SIZE, 1, (v) => v !== 0)).toHaveLength(6);
  });

  it('simplifies with distance and shows only the stand-in while reflecting', () => {
    const surface = new THREE.PlaneGeometry(160, 160, SEGMENTS, SEGMENTS).rotateX(-Math.PI / 2);
    const terrain = new TerrainMesh(surface, new THREE.MeshBasicMaterial(), SEGMENTS, 2, 10, () => false);
    const triangles = () => {
      let n = 0;
      terrain.group.traverseVisible((o) => {
        if (o instanceof THREE.Mesh) n += o.geometry.index.count / 3;
      });
      return n;
    };
    terrain.update(new THREE.Vector3(0, 20, 0));
    const near = triangles();
    expect(near).toBe(SEGMENTS * SEGMENTS * 2);
    terrain.update(new THREE.Vector3(0, 20, 20000));
    expect(triangles()).toBeLessThan(near / 3);
    terrain.update(new THREE.Vector3(0, 20, 0));
    terrain.setReflecting(true);
    expect(triangles()).toBeLessThan(near / 3);
    terrain.setReflecting(false);
    expect(triangles()).toBe(near);
  });
});
