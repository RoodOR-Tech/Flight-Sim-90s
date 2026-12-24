import * as THREE from 'three';

/**
 * Layer for things the main camera draws but the water reflection skips.
 *
 * Three's `Water` renders its mirror image with a private camera that only sees the default layer 0,
 * so moving an object here removes it from the reflection pass and changes nothing else.
 */
export const DETAIL_LAYER = 1;

/** Excludes an object and its descendants from the water reflection. */
export function hideFromReflection(root: THREE.Object3D) {
  root.traverse((o) => o.layers.set(DETAIL_LAYER));
}
