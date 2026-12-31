/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "@jest/globals";
import {
  DEFAULT_SKY_OFFSETS,
  RoomAnchorsV2,
  computeWindowSkyUvs,
  mapTimeModeToWindowSky,
  resolveGiftSlotAnchors,
} from "../src/features/vrmViewer/roomAnchorsV2";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kirino-roomv2-test-"));
process.env.KIRINO_DATA_DIR = tmpDir;

const dbMod = require("../src/server/kirinoDb") as typeof import("../src/server/kirinoDb");

afterAll(() => {
  try {
    dbMod.db.close();
  } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("room v2 anchors & interactive switches", () => {
  const anchorsPath = path.resolve(__dirname, "../public/rooms/room_anchors_v2.json");
  const anchors = JSON.parse(fs.readFileSync(anchorsPath, "utf8")) as RoomAnchorsV2;

  test("anchors file exposes origin [0,0,0], 5 cameras, 9 hotswap slots, and 8 periods", () => {
    expect(anchors.room.room_offset_required).toEqual([0, 0, 0]);
    expect(Object.keys(anchors.cameras).sort()).toEqual([
      "desktop_default",
      "focus_bed_coffee",
      "focus_closet",
      "focus_desk_window",
      "mobile_portrait",
    ]);
    expect(anchors.hotswap_anchors.length).toBe(9);
    expect(anchors.period_anchors.length).toBe(8);
    expect(anchors.interactive_nodes.pc_screen.maps_db_field).toBe("tvOn");
  });

  test("computeWindowSkyUvs maps all 4 sky quadrants from day without drift", () => {
    const dayBase = [0.5, 0.5, 1.0, 0.5, 1.0, 0.0, 0.5, 0.0];
    expect(Array.from(computeWindowSkyUvs(dayBase, "morning", "day", DEFAULT_SKY_OFFSETS))).toEqual([
      0.0, 0.5, 0.5, 0.5, 0.5, 0.0, 0.0, 0.0,
    ]);
    expect(Array.from(computeWindowSkyUvs(dayBase, "day", "day", DEFAULT_SKY_OFFSETS))).toEqual(
      dayBase,
    );
    expect(Array.from(computeWindowSkyUvs(dayBase, "sunset", "day", DEFAULT_SKY_OFFSETS))).toEqual([
      0.0, 1.0, 0.5, 1.0, 0.5, 0.5, 0.0, 0.5,
    ]);
    expect(Array.from(computeWindowSkyUvs(dayBase, "night", "day", DEFAULT_SKY_OFFSETS))).toEqual([
      0.5, 1.0, 1.0, 1.0, 1.0, 0.5, 0.5, 0.5,
    ]);
  });

  test("mapTimeModeToWindowSky handles explicit modes and Beijing auto hours", () => {
    expect(mapTimeModeToWindowSky("morning", 23)).toBe("morning");
    expect(mapTimeModeToWindowSky("day", 23)).toBe("day");
    expect(mapTimeModeToWindowSky("sunset", 10)).toBe("sunset");
    expect(mapTimeModeToWindowSky("night", 10)).toBe("night");
    expect(mapTimeModeToWindowSky("auto", 7)).toBe("morning");
    expect(mapTimeModeToWindowSky("auto", 12)).toBe("day");
    expect(mapTimeModeToWindowSky("auto", 18)).toBe("sunset");
    expect(mapTimeModeToWindowSky("auto", 22)).toBe("night");
    expect(mapTimeModeToWindowSky("auto", 2)).toBe("night");
  });

  test("resolveGiftSlotAnchors maps existing 4 fixed gifts and ignores unknown ids safely", () => {
    const resolved = resolveGiftSlotAnchors(anchors, [
      "snackbox",
      "flowers",
      "meruru_fig",
      "star_pillow",
      "game_box",
      "flowers",
    ]);
    expect(resolved.map((r) => [r.giftId, r.anchor.id])).toEqual([
      ["flowers", "vanity_gift_8"],
      ["meruru_fig", "manga_tower_19"],
      ["star_pillow", "turtle_pillow_1"],
      ["game_box", "game_console_19"],
    ]);
  });

  test("kirinoDb preserves legacy tvOn=false, defaults missing tvOn to true, and toggles lamp/curtain/pc", () => {
    expect(dbMod.parseRoomState("{}").tvOn).toBe(true);
    expect(dbMod.parseRoomState(JSON.stringify({ tvOn: false })).tvOn).toBe(false);

    const qq = "100022233";
    const invite = dbMod.createInviteCode({ qq, nickname: "房间测试君" });
    const reg = dbMod.registerWithInvite({ qq, password: "room-test-password", code: invite.code });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    expect(dbMod.formatAdoption(reg.adoption, true).roomState.tvOn).toBe(true);

    const lampOff = dbMod.handleInteract(qq, { action: "lamp" });
    expect(lampOff.status).toBe(200);
    expect(lampOff.payload.adoption?.roomState.lampOn).toBe(false);

    const curtainClosed = dbMod.handleInteract(qq, { action: "curtain" });
    expect(curtainClosed.status).toBe(200);
    expect(curtainClosed.payload.adoption?.roomState.curtainOpen).toBe(false);

    const pcOff = dbMod.handleInteract(qq, { action: "pc" });
    expect(pcOff.status).toBe(200);
    expect(pcOff.payload.adoption?.roomState.tvOn).toBe(false);

    const tvOnAlias = dbMod.handleInteract(qq, { action: "tv", on: true });
    expect(tvOnAlias.status).toBe(200);
    expect(tvOnAlias.payload.adoption?.roomState.tvOn).toBe(true);
  });
});
