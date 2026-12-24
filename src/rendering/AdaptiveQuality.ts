import {
  ADAPTIVE_COOLDOWN_SECONDS,
  ADAPTIVE_HIGH_FRAME_TIME,
  ADAPTIVE_LOW_FRAME_TIME,
  ADAPTIVE_MAX_SAMPLE,
  ADAPTIVE_MIN_PIXEL_RATIO,
  ADAPTIVE_MIN_SAMPLES,
  ADAPTIVE_PROBE_MAX_SECONDS,
  ADAPTIVE_PROBE_SECONDS,
  ADAPTIVE_PROBE_STEP,
  ADAPTIVE_RATIO_EPSILON,
  ADAPTIVE_SCALE_DOWN_STEP,
  ADAPTIVE_SCALE_UP_STEP,
  FRAME_TIME_RING_SIZE,
} from './RenderConstants';

export interface AdaptiveQualityHost {
  setPixelRatio(ratio: number): void;
}

/**
 * Dynamic-resolution controller.
 *
 * Pattern reference: OpenSkyFlight `js/rendering/AdaptiveQualityManager.js` (MIT) — a frame-time
 * ring buffer with a minimum-sample gate, asymmetric up/down steps and an epsilon deadband so the
 * resolution settles instead of oscillating. Extended here with an explicit cooldown timer, which
 * makes the hysteresis testable and prevents rapid flapping on borderline hardware.
 */
export class AdaptiveQuality {
  private ring = new Float32Array(FRAME_TIME_RING_SIZE);
  private ringIndex = 0;
  private ringFilled = false;
  private cooldown = 0;
  private currentRatio: number;
  /** Seconds of steady frame rate since the last change. */
  private steadyTime = 0;
  private probeInterval = ADAPTIVE_PROBE_SECONDS;
  /** True from a probe until it has either held for a full interval or been undone. */
  private probing = false;

  constructor(private basePixelRatio: number, private host?: AdaptiveQualityHost) {
    this.currentRatio = basePixelRatio;
  }

  /** Highest ratio adaptive scaling may return to (set when the preset or window changes). */
  setBasePixelRatio(ratio: number) {
    this.basePixelRatio = ratio;
    if (this.currentRatio > ratio) {
      this.currentRatio = ratio;
      this.host?.setPixelRatio(ratio);
    }
  }

  /** Returns to full resolution under a new preset, forgetting what was learned about the old one. */
  restart(basePixelRatio: number) {
    this.basePixelRatio = basePixelRatio;
    this.currentRatio = basePixelRatio;
    this.probeInterval = ADAPTIVE_PROBE_SECONDS;
    this.probing = false;
    this.reset();
    this.host?.setPixelRatio(basePixelRatio);
  }

  getPixelRatio(): number {
    return this.currentRatio;
  }

  getAverageFrameTime(): number {
    const count = this.sampleCount();
    if (count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < count; i++) sum += this.ring[i];
    return sum / count;
  }

  private sampleCount(): number {
    return this.ringFilled ? FRAME_TIME_RING_SIZE : this.ringIndex;
  }

  /** Discards timing history. The current resolution is kept. */
  reset() {
    this.ringIndex = 0;
    this.ringFilled = false;
    this.cooldown = 0;
    this.steadyTime = 0;
  }

  /**
   * Records a frame and possibly adjusts resolution.
   * @returns the pixel ratio in force after this update.
   */
  update(frameTimeMs: number, dt: number): number {
    this.ring[this.ringIndex] = Math.min(frameTimeMs, ADAPTIVE_MAX_SAMPLE);
    this.ringIndex = (this.ringIndex + 1) % FRAME_TIME_RING_SIZE;
    if (this.ringIndex === 0) this.ringFilled = true;

    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.sampleCount() < ADAPTIVE_MIN_SAMPLES) return this.currentRatio;
    if (this.cooldown > 0) return this.currentRatio;

    const avg = this.getAverageFrameTime();
    let target = this.currentRatio;
    if (avg > ADAPTIVE_HIGH_FRAME_TIME) {
      target = Math.max(ADAPTIVE_MIN_PIXEL_RATIO, this.currentRatio - ADAPTIVE_SCALE_DOWN_STEP);
      this.steadyTime = 0;
      if (this.probing) {
        this.probing = false;
        this.probeInterval = Math.min(ADAPTIVE_PROBE_MAX_SECONDS, this.probeInterval * 2);
      }
    } else if (avg < ADAPTIVE_LOW_FRAME_TIME) {
      target = Math.min(this.basePixelRatio, this.currentRatio + ADAPTIVE_SCALE_UP_STEP);
    } else {
      this.steadyTime += dt;
      if (this.steadyTime >= this.probeInterval) {
        // Surviving a whole interval means the last probe was affordable.
        if (this.probing) this.probeInterval = ADAPTIVE_PROBE_SECONDS;
        this.steadyTime = 0;
        target = Math.min(this.basePixelRatio, this.currentRatio + ADAPTIVE_PROBE_STEP);
        this.probing = target > this.currentRatio;
      }
    }

    if (Math.abs(target - this.currentRatio) > ADAPTIVE_RATIO_EPSILON) {
      this.currentRatio = target;
      this.host?.setPixelRatio(target);
      this.cooldown = ADAPTIVE_COOLDOWN_SECONDS;
      // Clear history so the next decision is based on the new resolution's cost.
      this.ringIndex = 0;
      this.ringFilled = false;
    }
    return this.currentRatio;
  }
}
