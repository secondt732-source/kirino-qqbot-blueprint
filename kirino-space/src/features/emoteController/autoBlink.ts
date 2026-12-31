import type { VRMExpressionManager } from "@pixiv/three-vrm";
import { MathUtils } from "three";

export class AutoBlink {
  private time = -(2.4 + Math.random() * 2.2);
  private double = false;

  constructor(private manager: VRMExpressionManager) {}

  // Preserve overshoot across phases at 30/60/120 Hz. A deliberate eyelid
  // gesture takes the place of the next blink, never stacks on top of it.
  update(dt: number, deliberate = 0, openEyes = false) {
    this.time += dt;
    if (this.time >= 0.205 || deliberate > 0 || (openEyes && this.time < 0.01)) {
      this.double = !this.double && !deliberate && !openEyes && Math.random() < 0.12;
      this.time = this.double ? -0.18 : -(2.8 + Math.random() * 2.8);
    }
    const close = MathUtils.smoothstep(this.time, 0, 0.066);
    const open = MathUtils.smoothstep(this.time, 0.098, 0.205);
    this.manager.setValue("blink", Math.max(deliberate, close - open));
  }
}
