import * as THREE from "three";

// Times refer to the bundled takes, never to arbitrary user-supplied clips.
// The idle and interaction clips were captured with different stage origins.
export function prepareRoomClip(clip: THREE.AnimationClip, file: string, hips: string) {
  const greeting = file === "greeting.vrma" && Math.abs(clip.duration - 7.267) < 0.02;
  const peace = file === "peaceSign.vrma" && Math.abs(clip.duration - 11.684) < 0.02;
  for (const track of clip.tracks) {
    // The greeting starts on the floor. Enter on the standing wave.
    if (greeting) track.trim(2.9, clip.duration).shift(-2.9);
    if (peace) {
      // Keep both matching ends of the long still pose, letting the original
      // quaternion interpolator connect them. Keep the full hand release.
      const { times, values } = track,
        stride = track.getValueSize();
      let count = 0;
      for (let i = 0; i < times.length; i++) {
        const t = times[i];
        if (t > 2.105 && t < 9.095) continue;
        times[count] = t >= 9.095 ? t - 6.35 : t;
        values.copyWithin(count * stride, i * stride, (i + 1) * stride);
        count++;
      }
      track.times = times.slice(0, count);
      track.values = values.slice(0, count * stride);
    }
    if (track.name !== hips + ".position") continue;
    const v = track.values,
      x0 = v[0],
      z0 = v[2];
    for (let i = 0; i < v.length; i += 3) {
      v[i] -= x0;
      v[i + 2] -= z0;
    }
  }
  if (peace || greeting) clip.resetDuration();
}

type Layer = { action: THREE.AnimationAction; from: number };

// A single transition can be interrupted at any frame. All weights come from
// the same clock, so they always sum to one (no bind-pose flashes).
export class MotionPlayer {
  private idle?: THREE.AnimationAction;
  private layers: Layer[] = [];
  private elapsed = 0;
  private duration = 0;
  public current?: THREE.AnimationAction;

  constructor(private mixer: THREE.AnimationMixer) {}

  get hasIdle() {
    return !!this.idle;
  }

  get idleWeight() {
    return this.idle?.getEffectiveWeight() ?? 0;
  }

  setIdle(clip: THREE.AnimationClip) {
    this.idle = this.mixer.clipAction(clip).setLoop(THREE.LoopRepeat, Infinity);
    this.transition(this.idle, 0.4);
  }

  play(clip: THREE.AnimationClip, name: string) {
    const action = this.mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.reset();
    this.transition(action, name === "greeting.vrma" ? 0.43 : 0.34);
    return clip.duration + 0.42;
  }

  returnToIdle() {
    if (this.idle && this.current !== this.idle) this.transition(this.idle, 0.42);
  }

  private transition(target: THREE.AnimationAction, seconds: number) {
    for (const layer of this.layers) layer.from = layer.action.getEffectiveWeight();
    if (!this.layers.some((layer) => layer.action === target)) {
      const from = this.layers.length ? 0 : 1;
      target.setEffectiveWeight(from).play();
      this.layers.push({ action: target, from });
    }
    this.current = target;
    this.elapsed = 0;
    this.duration = seconds;
  }

  update(dt: number) {
    if (this.elapsed < this.duration) {
      this.elapsed += dt;
      const t = Math.min(1, this.elapsed / this.duration);
      const mix = t * t * (3 - 2 * t);
      for (const { action, from } of this.layers) {
        action.setEffectiveWeight(THREE.MathUtils.lerp(from, action === this.current ? 1 : 0, mix));
      }
      if (t === 1) {
        this.layers = this.layers.filter(({ action }) => {
          if (action === this.current || action === this.idle) return true;
          action.stop();
          this.mixer.uncacheAction(action.getClip());
          return false;
        });
      }
    }
    this.mixer.update(dt);
    if (this.current?.paused && this.current.time >= this.current.getClip().duration) {
      this.returnToIdle();
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    this.layers = [];
    this.idle = this.current = undefined;
  }
}
