import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

type Offset = {
  node: THREE.Object3D;
  rest: THREE.Quaternion;
};

// Arm poses sampled from the room's existing modelPose (1.9s/3.6s),
// greeting (4.2s) and shoot (0.85s) takes, in normalized bone space.
const arm = (x: number, y: number, z: number) =>
  new THREE.Quaternion().setFromEuler(
    new THREE.Euler((x * Math.PI) / 180, (y * Math.PI) / 180, (z * Math.PI) / 180),
  );
const hip = [arm(89, -32, -10), arm(48, -29, 77), arm(20, -4, 51)];
const liftHand = [arm(5, -10, -43), arm(-148, -77, -129), arm(2, -11, -11)];
const wave = [arm(-72, -16, 34), arm(125, 37, -139), arm(-3, -3, -41)];
const startle = [arm(-44, -10, 68), arm(116, 64, -119), arm(6, 4, -55)];

// Apply small local offsets *after* sampling the source take. Restore the
// normalized bones once VRM has copied them to the skin, including bones
// missing in the idle take. Otherwise offsets on those bones accumulate.
export class ReactionPose {
  private bones = new Map<VRMHumanBoneName, Offset>();
  private rotation = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private clock = 0;
  private amount: Record<string, number> = {};
  private reach: Record<string, number> = {};

  // A facial accent can arrive in 130 ms. A hand needs its own longer arc.
  private gesture(key: string, active: boolean, rise: number, fall: number, dt: number) {
    const phase = THREE.MathUtils.clamp(
      (this.reach[key] || 0) + dt * (active ? 1 / rise : -1 / fall),
      0,
      1,
    );
    this.reach[key] = phase;
    return THREE.MathUtils.smoothstep(phase, 0, 1);
  }

  private clearance: number;

  constructor(private vrm: VRM) {
    this.clearance = vrm.meta.metaVersion === "1" && vrm.meta.name.includes("Maid") ? 7 : 1;
  }

  private rotate(name: VRMHumanBoneName, x: number, y: number, z: number) {
    let entry = this.bones.get(name);
    if (!entry) {
      const node = this.vrm.humanoid.getNormalizedBoneNode(name);
      if (!node) return;
      entry = { node, rest: new THREE.Quaternion() };
      this.bones.set(name, entry);
    }
    entry.rest.copy(entry.node.quaternion);
    const d = THREE.MathUtils.DEG2RAD;
    this.rotation.setFromEuler(this.euler.set(x * d, y * d, z * d, "YXZ"));
    entry.node.quaternion.multiply(this.rotation);
  }

  private arm(side: "left" | "right", target: THREE.Quaternion[], weight: number) {
    if (weight < 0.001) return;
    this.bones.get(`${side}UpperArm`)?.node.quaternion.slerp(target[0], weight);
    this.bones.get(`${side}LowerArm`)?.node.quaternion.slerp(target[1], weight);
    this.bones.get(`${side}Hand`)?.node.quaternion.slerp(target[2], weight);
  }

  apply(dt: number, face: Record<string, number>, idle: number, mood: string, age: number) {
    this.clock += dt;
    const t = this.clock;
    for (const key of ["happy", "angry", "sad", "relaxed", "surprised", "blush"]) {
      const previous = this.amount[key] || 0;
      const speed = key === "surprised" ? 18 : key === "sad" ? 5 : 9;
      this.amount[key] = THREE.MathUtils.damp(previous, face[key] || 0, speed, dt);
    }
    const { happy, angry, sad, relaxed, surprised, blush } = this.amount;
    const breath = Math.sin(t * 1.78) * 0.7 + Math.sin(t * 2.21) * 0.3;
    const settle = Math.sin(t * 0.82) * Math.sin(t * 0.47);
    const pitch = 4 * happy - 6 * angry + 12 * sad + 4 * relaxed - 9 * surprised + 8 * blush;
    const turn = -4 * happy + 11 * angry - 6 * sad - 14 * blush + 3 * settle;
    const tilt = 7 * happy - 4 * angry - 6 * sad + 9 * relaxed - 5 * blush + 1.7 * settle;
    // Let an authored gesture lead. Avoid doubling a tilt during a wave or turn.
    const strength = 0.18 + 0.82 * idle;
    this.rotate("head", strength * (pitch + 0.65 * breath), strength * turn, strength * tilt);
    this.rotate(
      "chest",
      idle * (pitch * 0.38 - 0.85 * breath),
      idle * (turn * 0.46),
      idle * (tilt * 0.35),
    );

    for (const side of ["left", "right"] as const) {
      const sign = side === "left" ? 1 : -1;
      const lift = 5 * surprised + 2 * angry - 3 * sad + breath * 0.65;
      this.rotate(`${side}Shoulder`, 0, -sign * idle * (sad * 5 + blush * 3), sign * idle * lift);
      this.rotate(
        `${side}UpperArm`,
        0,
        sign * idle * (angry * 7 - 5 * surprised),
        sign * idle * (this.clearance + 11 * surprised + 4 * angry + 2 * happy + 4.5 * sad),
      );
      const bend = 5 + 17 * surprised + 11 * angry + (side === "right" ? 14 * blush + 8 * happy : 0);
      this.rotate(`${side}LowerArm`, 0, -sign * idle * bend, 0);
      this.rotate(`${side}Hand`, 0, 0, 0);
      for (const [i, finger] of (["Index", "Middle", "Ring", "Little"] as const).entries()) {
        const curl = -sign * idle * (1 - surprised * 0.8 + 1.4 * angry);
        this.rotate(`${side}${finger}Proximal`, 0, 0, curl * (5 + i * 2));
        this.rotate(`${side}${finger}Intermediate`, 0, 0, curl * (9 + i * 3));
      }
    }
    const handOnHip = this.gesture("hip", mood === "angry" && age < 2.9, 0.37, 0.57, dt);
    const shy = this.gesture("shy", mood === "blush" && age < 1.95, 0.54, 0.68, dt);
    const hello = this.gesture("wave", mood === "happy" && age < 1.3, 0.46, 0.55, dt);
    const recoil = this.gesture("recoil", mood === "surprised" && age < 0.59, 0.29, 0.53, dt);
    this.arm("left", hip, idle * handOnHip);
    this.arm("left", liftHand, idle * shy);
    this.arm("right", wave, idle * hello * 0.94);
    if (hello > 0) {
      const sway = Math.sin(t * 12) * idle * hello;
      this.bones.get("rightHand")?.node.rotateZ(0.17 * sway);
      this.bones.get("rightLowerArm")?.node.rotateZ(0.052 * sway);
    }
    this.arm("right", startle, idle * recoil * 0.86);
  }

  restore() {
    this.bones.forEach(({ node, rest }) => node.quaternion.copy(rest));
  }
}
