import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Copy of `source` in indexed form, transformed by `matrix`. */
function bake(source: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const geometry = source.clone();
  geometry.morphAttributes = {};
  if (!geometry.index) {
    geometry.setIndex(Array.from({ length: geometry.attributes.position.count }, (_, i) => i));
  }
  geometry.applyMatrix4(matrix);
  // A mirroring transform reverses the winding; Three compensates per object, so a bake must too.
  if (matrix.determinant() < 0) {
    const index = geometry.index!;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      index.setX(i, index.getX(i + 2));
      index.setX(i + 2, a);
    }
  }
  return geometry;
}

/**
 * Merges the meshes under `root` that never move relative to it, one mesh per material, so a model
 * built from many small parts costs a handful of draw calls.
 *
 * Objects in `moving` keep their identity and transform. The static parts beneath each of them are
 * merged too, but only with one another, so they still follow their parent. Meshes are only combined
 * when they agree on material, shadow flags, render order and layers, so set those first.
 *
 * @returns the geometries created, which the caller owns and should dispose of with the model.
 */
export function mergeStaticMeshes(root: THREE.Object3D, moving: THREE.Object3D[] = []): THREE.BufferGeometry[] {
  root.updateMatrixWorld(true);
  const pinned = new Set(moving);
  const created: THREE.BufferGeometry[] = [];

  for (const scope of [root, ...moving]) {
    const groups = new Map<string, THREE.Mesh[]>();
    const collect = (object: THREE.Object3D) => {
      for (const child of object.children) {
        if (pinned.has(child)) continue;
        if (child instanceof THREE.Mesh && child.children.length === 0 && child.visible && !Array.isArray(child.material)) {
          const key = [
            child.material.uuid, child.castShadow, child.receiveShadow, child.renderOrder, child.layers.mask,
            Object.keys(child.geometry.attributes).sort().join(),
          ].join('|');
          const group = groups.get(key);
          if (group) group.push(child);
          else groups.set(key, [child]);
        } else {
          collect(child);
        }
      }
    };
    collect(scope);

    const toScope = scope.matrixWorld.clone().invert();
    for (const meshes of groups.values()) {
      if (meshes.length < 2) continue;
      const parts = meshes.map((m) => bake(m.geometry, new THREE.Matrix4().multiplyMatrices(toScope, m.matrixWorld)));
      const geometry = mergeGeometries(parts);
      if (!geometry) continue; // incompatible attributes: leave the originals in place

      const first = meshes[0];
      const merged = new THREE.Mesh(geometry, first.material);
      merged.castShadow = first.castShadow;
      merged.receiveShadow = first.receiveShadow;
      merged.renderOrder = first.renderOrder;
      merged.layers.mask = first.layers.mask;
      for (const m of meshes) m.removeFromParent();
      scope.add(merged);
      created.push(geometry);
    }
  }
  return created;
}
