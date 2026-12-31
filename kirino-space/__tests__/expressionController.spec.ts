import { describe, test, expect } from "@jest/globals";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { ExpressionController } from "../src/features/emoteController/expressionController";

function fixture(name = "Kosaka Kirino Uniform FullExpr") {
  const values: Record<string, number> = {};
  const head = new THREE.Object3D();
  const camera = new THREE.Object3D();
  const manager = {
    expressionMap: { angry: {}, happy: {}, surprised: {}, blush: {}, neutral: {} },
    setValue(key: string, w: number) {
      values[key] = w;
    },
    getValue(key: string) {
      return values[key];
    },
  };
  const controller = new ExpressionController(
    {
      scene: new THREE.Group(),
      meta: { name, metaVersion: "1" },
      humanoid: { getNormalizedBoneNode: (k: string) => (k === "head" ? head : null) },
      expressionManager: manager,
    } as unknown as VRM,
    camera,
  );
  return { controller, head, camera, values };
}

describe("Expression blending", () => {
  test("interrupts a smile without overshooting or leaving the head rotated", () => {
    const { controller, values, head, camera } = fixture();
    controller.playEmotion("happy");
    for (let i = 0; i < 240; i++) {
      if (i === 24) controller.playEmotion("angry");
      controller.update(1 / 60);
      expect(values.angry + values.happy).toBeLessThanOrEqual(1.00001);
      if (i === 23) expect(values.blink).toBeGreaterThan(0.7);
      if (i === 60) expect(values.angry).toBeGreaterThan(0.8);
      controller.afterUpdate();
      expect(head.quaternion.w).toBe(1);
    }
    expect(values.angry).toBe(0);
    expect(values.happy).toBe(0);
    controller.dispose();
    expect(camera.children.length).toBe(0);
  });

  test("maps chat tags, clears speech, and preserves the legacy single-blink model", () => {
    const { controller, values } = fixture();
    controller.playEmotion("Shy");
    controller.lipSync("aa", 1);
    for (let i = 0; i < 30; i++) controller.update(1 / 60);
    expect(values.blush).toBeCloseTo(1);
    expect(values.aa).toBeGreaterThan(0.5);
    controller.lipSync("aa", 0);
    controller.playEmotion("Surprised");
    for (let i = 0; i < 30; i++) controller.update(1 / 60);
    expect(values.aa).toBe(0);
    expect(values.surprised).toBeGreaterThan(0.9);
    const old = fixture("Kosaka Kirino");
    old.controller.playEmotion("happy");
    old.controller.lipSync("aa", 1);
    old.controller.update(0.5);
    expect(old.values.happy + old.values.aa).toBe(0);
  });
});
