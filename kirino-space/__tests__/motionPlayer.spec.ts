import { describe, test, expect } from "@jest/globals";
import * as THREE from "three";
import { MotionPlayer, prepareRoomClip } from "../src/features/vrmViewer/motionPlayer";

function take(value: number, duration = 1) {
  return new THREE.AnimationClip("clip", duration, [
    new THREE.NumberKeyframeTrack(".position[x]", [0, duration], [value, value]),
  ]);
}

describe("VRM motion transitions", () => {
  test.each([30, 60, 120])("keeps an interrupted pose and returns only to idle at %i fps", (fps) => {
    const root = new THREE.Object3D();
    const mixer = new THREE.AnimationMixer(root);
    const player = new MotionPlayer(mixer);
    player.setIdle(take(1));
    const idle = player.current;
    for (let frame = 0; frame < fps * 4; frame++) {
      if (frame === 2) player.play(take(2, 0.24), "first");
      if (frame === 5) player.play(take(3), "second");
      if (frame === 7) player.play(take(4), "last");
      player.update(1 / fps);
      expect(root.position.x).toBeGreaterThanOrEqual(0.9999);
      expect(root.position.x).toBeLessThanOrEqual(4.0001);
      if (frame === fps) expect(root.position.x).toBeCloseTo(4);
    }
    expect(player.current).toBe(idle);
    expect(root.position.x).toBeCloseTo(1);
    expect(mixer.existingAction(idle!.getClip())).toBe(idle);
  });

  test("keeps the end gesture, sample ordering and horizontal foot travel", () => {
    const clip = new THREE.AnimationClip("clip", 11.684, [
      new THREE.VectorKeyframeTrack(
        "hips.position",
        [0, 2.1, 5, 9.1, 11.684],
        [1, 2, 3, 1.1, 2, 3, 1, 2, 3, 1.1, 2, 3, 1, 2, 3.05],
      ),
    ]);
    prepareRoomClip(clip, "peaceSign.vrma", "hips");
    expect(clip.duration).toBeCloseTo(5.334);
    expect(clip.tracks[0].times.length).toBe(4);
    expect(clip.tracks[0].times[2]).toBeCloseTo(2.75);
    expect(clip.tracks[0].values[3]).toBeCloseTo(0.1);
    expect(clip.tracks[0].values[11]).toBeCloseTo(0.05);
  });
});
