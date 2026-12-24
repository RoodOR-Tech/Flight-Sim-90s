import * as THREE from 'three';

/** Level-of-detail steps, in grid cells per edge of a triangle. */
export const LOD_STEPS = [1, 2, 4, 8];
/** A level is used once its cells are this many times their own size away from the camera. */
const LOD_DISTANCE_PER_CELL = 60;
/** Extra distance change needed to switch back, so a chunk on the boundary does not flicker. */
const LOD_HYSTERESIS = 0.1;

/**
 * Triangle indices for one square chunk of a `(segments + 1)²` vertex grid.
 *
 * Coarser levels skip interior vertices but keep every vertex on the chunk's outer edge, so
 * neighbouring chunks at different levels always share an identical border and never crack.
 *
 * Cells for which `isEmpty` returns true at all their vertices (sea bed) are left out. Cells where it
 * is true at only some are kept at full detail at every level, so the coastline does not move.
 */
export function chunkIndices(
  segments: number,
  startX: number,
  startZ: number,
  size: number,
  step: number,
  isEmpty: (vertex: number) => boolean = () => false,
): number[] {
  const stride = segments + 1;
  const at = (x: number, z: number) => (startZ + z) * stride + startX + x;
  const out: number[] = [];

  /** How many of a cell's vertices are empty: all of them, none, or some (a shoreline). */
  const classify = (x: number, z: number, cell: number): 'empty' | 'land' | 'shore' => {
    let empty = 0;
    for (let j = 0; j <= cell; j++) for (let i = 0; i <= cell; i++) if (isEmpty(at(x + i, z + j))) empty += 1;
    return empty === 0 ? 'land' : empty === (cell + 1) ** 2 ? 'empty' : 'shore';
  };
  const quad = (x: number, z: number, cell: number) => {
    const a = at(x, z);
    const b = at(x, z + cell);
    const c = at(x + cell, z + cell);
    const d = at(x + cell, z);
    out.push(a, b, d, b, c, d);
  };

  const cells = size / step;
  const kinds: string[] = [];
  for (let z = 0; z < size; z += step) for (let x = 0; x < size; x += step) kinds.push(classify(x, z, step));
  /** True if the neighbour in that direction needs this cell's shared edge at full resolution. */
  const fine = (cx: number, cz: number) =>
    cx < 0 || cz < 0 || cx >= cells || cz >= cells || kinds[cz * cells + cx] === 'shore';

  for (let cz = 0; cz < cells; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      const kind = kinds[cz * cells + cx];
      const x = cx * step;
      const z = cz * step;
      if (kind === 'empty') continue;
      if (step === 1) {
        quad(x, z, 1);
        continue;
      }
      if (kind === 'shore') {
        for (let j = 0; j < step; j++) {
          for (let i = 0; i < step; i++) if (classify(x + i, z + j, 1) !== 'empty') quad(x + i, z + j, 1);
        }
        continue;
      }

      const west = fine(cx - 1, cz);
      const east = fine(cx + 1, cz);
      const north = fine(cx, cz - 1);
      const south = fine(cx, cz + 1);
      if (!(west || east || north || south)) {
        quad(x, z, step);
        continue;
      }

      // Fan out from the centre vertex, keeping every vertex along the edges that need them.
      const ring: number[] = [];
      for (let i = 0; i < step; i += west ? 1 : step) ring.push(at(x, z + i));
      for (let i = 0; i < step; i += south ? 1 : step) ring.push(at(x + i, z + step));
      for (let i = 0; i < step; i += east ? 1 : step) ring.push(at(x + step, z + step - i));
      for (let i = 0; i < step; i += north ? 1 : step) ring.push(at(x + step - i, z));
      const centre = at(x + step / 2, z + step / 2);
      for (let i = 0; i < ring.length; i++) out.push(centre, ring[i], ring[(i + 1) % ring.length]);
    }
  }
  return out;
}

interface Chunk {
  mesh: THREE.Mesh;
  levels: THREE.BufferGeometry[];
  level: number;
  centre: THREE.Vector3;
  radius: number;
}

/**
 * One island's surface, split into chunks that are culled and simplified independently.
 *
 * Every chunk and level indexes the same vertex buffers, so the extra levels cost only their indices.
 */
export class TerrainMesh {
  group = new THREE.Group();
  private chunks: Chunk[] = [];
  private proxy: THREE.Mesh;
  private detail = new THREE.Group();

  /**
   * @param surface full-resolution grid geometry with `segments` cells per side, in island-local space
   * @param chunksPerSide must divide `segments` into chunks whose size is a multiple of the coarsest step
   */
  constructor(
    private surface: THREE.BufferGeometry,
    material: THREE.Material,
    segments: number,
    chunksPerSide: number,
    private cellSize: number,
    isSeabed: (vertex: number) => boolean,
  ) {
    const size = segments / chunksPerSide;
    const share = (indices: number[]) => {
      const geometry = new THREE.BufferGeometry();
      for (const [name, attribute] of Object.entries(surface.attributes)) geometry.setAttribute(name, attribute);
      geometry.setIndex(indices);
      return geometry;
    };
    const position = surface.attributes.position;
    const point = new THREE.Vector3();

    for (let cz = 0; cz < chunksPerSide; cz++) {
      for (let cx = 0; cx < chunksPerSide; cx++) {
        const full = chunkIndices(segments, cx * size, cz * size, size, 1, isSeabed);
        if (full.length === 0) continue; // entirely under the sea

        // Bounds must come from this chunk's own vertices, not the whole shared buffer.
        const box = new THREE.Box3();
        for (const i of full) box.expandByPoint(point.fromBufferAttribute(position, i));
        const sphere = box.getBoundingSphere(new THREE.Sphere());

        const levels = LOD_STEPS.filter((step) => size % step === 0).map((step) => {
          const geometry = share(
            step === 1 ? full : chunkIndices(segments, cx * size, cz * size, size, step, isSeabed),
          );
          geometry.boundingBox = box;
          geometry.boundingSphere = sphere;
          return geometry;
        });
        const mesh = new THREE.Mesh(levels[0], material);
        this.detail.add(mesh);
        this.chunks.push({ mesh, levels, level: 0, centre: sphere.center, radius: sphere.radius });
      }
    }

    // A single coarse mesh for the water reflection, which is blurred by waves anyway.
    const proxyGeometry = share(chunkIndices(segments, 0, 0, segments, 4, isSeabed));
    surface.computeBoundingSphere();
    proxyGeometry.boundingSphere = surface.boundingSphere;
    this.proxy = new THREE.Mesh(proxyGeometry, material);
    this.proxy.visible = false;
    this.group.add(this.detail, this.proxy);
  }

  /** Picks each chunk's level of detail from its distance to the camera. */
  update(cameraPosition: THREE.Vector3) {
    const { x, z } = this.group.position;
    for (const chunk of this.chunks) {
      const dx = cameraPosition.x - x - chunk.centre.x;
      const dy = cameraPosition.y - chunk.centre.y;
      const dz = cameraPosition.z - z - chunk.centre.z;
      const distance = Math.max(0, Math.hypot(dx, dy, dz) - chunk.radius);
      const threshold = (level: number) => LOD_STEPS[level] * this.cellSize * LOD_DISTANCE_PER_CELL;

      let level = chunk.level;
      while (level + 1 < chunk.levels.length && distance > threshold(level + 1) * (1 + LOD_HYSTERESIS)) level += 1;
      while (level > 0 && distance < threshold(level) * (1 - LOD_HYSTERESIS)) level -= 1;
      if (level !== chunk.level) {
        chunk.level = level;
        chunk.mesh.geometry = chunk.levels[level];
      }
    }
  }

  /** Swaps in the coarse stand-in while the water reflection is being drawn. */
  setReflecting(reflecting: boolean) {
    this.detail.visible = !reflecting;
    this.proxy.visible = reflecting;
  }

  setReceiveShadow(receive: boolean) {
    for (const chunk of this.chunks) chunk.mesh.receiveShadow = receive;
  }

  dispose() {
    this.group.removeFromParent();
    for (const chunk of this.chunks) for (const level of chunk.levels) level.dispose();
    this.proxy.geometry.dispose();
    this.surface.dispose();
  }
}
