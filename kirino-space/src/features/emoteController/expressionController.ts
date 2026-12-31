import * as THREE from "three";
import type { VRM, VRMExpressionManager } from "@pixiv/three-vrm";
import { AutoLookAt } from "./autoLookAt";
import { AutoBlink } from "./autoBlink";
import { emotionNames } from "../chat/messages";
import { isFullExpr, prepareFullExpr } from "./fullExpr";
import { ReactionPose } from "./reactionPose";

// Seconds to reach the accent, hold it, soften it and finally release it.
// Short, sharp surprise and a much slower downcast look should not read alike.
const curves: Record<string, { rise: number; hold: number; settle: number; level: number; end: number }> =
  {
    happy: { rise: 0.24, hold: 0.86, settle: 1.72, level: 0.59, end: 4.4 },
    angry: { rise: 0.19, hold: 0.67, settle: 1.31, level: 0.79, end: 3.6 },
    sad: { rise: 0.48, hold: 1.21, settle: 2.14, level: 0.74, end: 4.9 },
    relaxed: { rise: 0.49, hold: 1.05, settle: 2.02, level: 0.65, end: 5.1 },
    surprised: { rise: 0.13, hold: 0.43, settle: 0.95, level: 0.51, end: 2.0 },
    blush: { rise: 0.33, hold: 0.92, settle: 1.85, level: 0.65, end: 4.1 },
  };
const smooth = THREE.MathUtils.smoothstep;
const vowels = ["aa", "ih", "ou", "ee", "oh"];

export class ExpressionController {
  private look: AutoLookAt;
  private blink?: AutoBlink;
  private manager?: VRMExpressionManager;
  private pose?: ReactionPose;
  private legacy: boolean;
  private emotion = "neutral";
  private time = 0;
  private weights: Record<string, number> = {};
  private from: Record<string, number> = {};
  private volume = 0;
  private lip = 0;
  private vowel = "aa";
  private eyelids = 0;
  private initialLids = 0;
  private face?: ReturnType<typeof prepareFullExpr>;

  constructor(vrm: VRM, camera: THREE.Object3D) {
    this.look = new AutoLookAt(vrm, camera);
    const name = vrm.meta.metaVersion === "1" ? vrm.meta.name : (vrm.meta.title ?? "");
    this.legacy = /Kosaka Kirino/i.test(name) && !/FullExpr|NativeExpr|VRoid/i.test(name);
    if (!vrm.expressionManager) return;
    this.manager = vrm.expressionManager;
    this.blink = new AutoBlink(this.manager);
    // The loader already registered every custom expression. Registering it
    // twice makes three-vrm sum its bindings twice (noticeable on blush).
    for (const key of Object.keys(this.manager.expressionMap)) {
      if (!emotionNames.includes(key)) emotionNames.push(key);
    }
    if (isFullExpr(vrm)) {
      this.face = prepareFullExpr(vrm);
      this.pose = new ReactionPose(vrm);
    }
    for (const key of [...Object.keys(curves), ...vowels]) this.manager.setValue(key, 0);
  }

  playEmotion(preset: string) {
    const raw = String(preset || "neutral");
    const lower = raw.toLowerCase();
    const map = this.manager?.expressionMap ?? {};
    const alias = this.pose && lower === "shy" ? "blush" : lower;
    const key = Object.hasOwn(map, raw) ? raw : Object.hasOwn(map, alias) ? alias : "neutral";
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("kirino:emotion", {
          detail: { emotion: this.legacy ? lower : key.toLowerCase() },
        }),
      );
    }
    if (this.legacy) return;
    this.from = { ...this.weights };
    this.initialLids = this.eyelids;
    this.emotion = key;
    this.time = 0;
    if (key !== "neutral") this.weights[key] ??= 0;
  }

  lipSync(preset: string, value: number) {
    if (this.legacy) return;
    if (this.vowel !== preset) this.manager?.setValue(this.vowel, 0);
    this.vowel = preset;
    this.volume = THREE.MathUtils.clamp(value, 0, 1);
  }

  update(dt: number, idle = 1) {
    if (!this.manager) return;
    this.time += dt;
    const t = this.time;
    const key = this.emotion;
    const curve = this.pose ? curves[key] : undefined;
    const mix = smooth(t, 0, curve?.rise ?? 0.32);
    const level = curve
      ? (1 - (1 - curve.level) * smooth(t, curve.hold, curve.settle)) *
        (1 - smooth(t, curve.end - 0.88, curve.end))
      : (key === "relaxed" ? 0.9 : 0.95) * (1 - smooth(t, 4.7, 5.3));

    for (const k in this.weights) {
      const weight = (this.from[k] ?? 0) * (1 - mix) + (k === key ? level * mix : 0);
      this.weights[k] = weight;
      this.manager.setValue(k, weight);
    }

    // The source blink travels well below the eye. Stop at first closure.
    const smile = key === "happy" ? smooth(t, 0.23, 0.35) - smooth(t, 0.56, 0.71) : 0;
    const rest = key === "relaxed" ? smooth(t, 0.42, 0.62) - smooth(t, 1.05, 1.31) : 0;
    this.eyelids = this.initialLids * (1 - smooth(t, 0, 0.14)) + smile + rest;
    this.blink?.update(dt, this.pose ? this.eyelids : 0, !!this.pose && key === "surprised" && t < 0.6);
    if (this.legacy) return;
    if (this.pose) {
      const blink = this.manager.getValue("blink") ?? 0;
      const w = this.weights;
      const closing =
        0.93 -
        0.13 * (w.happy || 0) -
        0.18 * (w.angry || 0) -
        0.13 * (w.relaxed || 0) -
        0.12 * (w.sad || 0) -
        0.1 * (w.blush || 0);
      this.manager.setValue("blink", closing * blink);
      if (this.face) {
        const cheeks = this.face.cheeks;
        const tint = (w.blush || 0) + 0.24 * (w.happy || 0) + 0.15 * (w.angry || 0);
        cheeks.value = THREE.MathUtils.damp(cheeks.value, tint, 6, dt);
      }
      this.pose.apply(dt, w, idle, key, t);
    }
    this.lip = THREE.MathUtils.damp(this.lip, this.volume, this.volume > this.lip ? 30 : 16, dt);
    if (this.lip < 0.001) this.lip = 0;
    if (this.lip || !this.weights[this.vowel]) {
      this.manager.setValue(this.vowel, this.lip * (this.pose ? 0.86 : key === "neutral" ? 0.45 : 0.22));
    }
  }

  afterUpdate() {
    this.pose?.restore();
    // Blend speech into the lip patch only, retaining the brow/eye expression.
    const weights = this.face?.mouth?.morphTargetInfluences;
    const names = this.face?.mouth?.morphTargetDictionary;
    if (!this.lip || !weights || !names) return;
    const speech = weights[names[this.vowel]] ?? 0;
    for (const key in curves) weights[names[key]] *= 1 - speech;
  }

  dispose() {
    this.look.dispose();
  }
}
