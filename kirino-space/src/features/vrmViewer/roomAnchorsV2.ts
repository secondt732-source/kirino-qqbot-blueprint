export type WindowSkyMood = "morning" | "day" | "sunset" | "night";
export type TimeAtmosphereMode = "auto" | WindowSkyMood;
export type RoomCameraPreset =
  | "desktop_default"
  | "mobile_portrait"
  | "focus_closet"
  | "focus_desk_window"
  | "focus_bed_coffee";
export type CameraPresetName = "room" | "closeup" | RoomCameraPreset;

export interface CameraSpec {
  position: [number, number, number];
  target: [number, number, number];
  fov_v_deg: number;
  lens_mm?: number;
  sensor_width_mm?: number;
}

export interface HiddenClosetPartSpec {
  closed_position: [number, number, number];
  open_offset: [number, number, number];
  motion: string;
  distance_m: number;
}

export interface HotswapAnchorSpec {
  id: string;
  item: number;
  name: string;
  node: string;
  position: [number, number, number];
  rotation_y_deg: number;
  surface: string;
  clearance_m: number;
  recommended_size_m: [number, number, number];
  max_tris: number;
  focus_camera?: CameraSpec;
  notes?: string;
}

export interface PeriodAnchorSpec {
  period_id: string;
  time_range: string;
  anchor_id: string;
  position: [number, number, number];
  rotation_y_deg: number;
  pose: string;
  lampOn: boolean;
  curtainOpen: boolean;
  pcOn: boolean;
  closetOpen: boolean;
  windowSky: WindowSkyMood;
}

export interface RoomAnchorsV2 {
  version: string;
  room: {
    name: string;
    width_m: number;
    depth_m: number;
    wall_height_m: number;
    floor_y: number;
    room_offset_required: [number, number, number];
    default_camera: CameraSpec;
  };
  cameras: Record<RoomCameraPreset, CameraSpec>;
  hidden_closet: {
    state_in_glb: string;
    parts: {
      HiddenCloset_ShelfFront: HiddenClosetPartSpec;
      HiddenCloset_ShelfSlide: HiddenClosetPartSpec;
      HiddenCloset_FusumaDoor: HiddenClosetPartSpec;
      HiddenCloset_Interior?: HiddenClosetPartSpec;
    };
  };
  hotswap_anchors: HotswapAnchorSpec[];
  period_anchors: PeriodAnchorSpec[];
  interactive_nodes: {
    lamp: {
      node: string;
      material: string;
      point_light_pos: [number, number, number];
      color_hex: string;
      on_intensity: number;
      on_emissive_intensity: number;
      distance: number;
      decay: number;
    };
    curtains: {
      left_node: string;
      right_node: string;
      open_scale_z: number;
      closed_scale_z: number;
    };
    pc_screen: {
      node: string;
      material: string;
      on_emissive_intensity: number;
      off_emissive_intensity: number;
      off_color_hex: string;
      maps_db_field: string;
    };
    window_sky: {
      node: string;
      material: string;
      atlas_grid: [number, number];
      repeat: [number, number];
      default_state: WindowSkyMood;
      three_flipY_false_offsets: Record<WindowSkyMood, [number, number]>;
    };
    hidden_closet_light: {
      point_light_pos: [number, number, number];
      color_hex: string;
      on_intensity: number;
      distance: number;
    };
  };
}

export const FIXED_GIFT_TO_ANCHOR_ID: Record<string, string> = {
  flowers: "vanity_gift_8",
  meruru_fig: "manga_tower_19",
  star_pillow: "turtle_pillow_1",
  game_box: "game_console_19",
};

export const DEFAULT_SKY_OFFSETS: Record<WindowSkyMood, [number, number]> = {
  morning: [0.0, 0.0],
  day: [0.5, 0.0],
  sunset: [0.0, 0.5],
  night: [0.5, 0.5],
};

export const DEFAULT_ROOM_ANCHORS_V2: RoomAnchorsV2 = {
  version: "2.0",
  room: {
    name: "高坂桐乃 扩宽精装版小屋 v2",
    width_m: 4.8,
    depth_m: 4.2,
    wall_height_m: 2.65,
    floor_y: 0.0,
    room_offset_required: [0.0, 0.0, 0.0],
    default_camera: {
      position: [0.0, 1.56, 4.12],
      target: [0.06, 1.02, -0.55],
      fov_v_deg: 43.5,
    },
  },
  cameras: {
    desktop_default: {
      position: [0.0, 1.56, 4.12],
      target: [0.06, 1.02, -0.55],
      fov_v_deg: 43.5,
    },
    mobile_portrait: {
      position: [0.0, 1.52, 4.35],
      target: [0.0, 0.96, -0.35],
      fov_v_deg: 56.0,
    },
    focus_closet: {
      position: [0.35, 1.48, 1.65],
      target: [-0.68, 0.96, -2.15],
      fov_v_deg: 42.0,
    },
    focus_desk_window: {
      position: [0.05, 1.38, 0.82],
      target: [2.05, 0.96, -0.15],
      fov_v_deg: 46.0,
    },
    focus_bed_coffee: {
      position: [0.45, 1.48, 2.55],
      target: [-1.45, 0.62, 0.35],
      fov_v_deg: 44.0,
    },
  },
  hidden_closet: {
    state_in_glb: "closed",
    parts: {
      HiddenCloset_ShelfFront: {
        closed_position: [-1.42, 0.0, -1.85],
        open_offset: [0.0, 0.0, 0.55],
        motion: "pull_forward_south(+Z)",
        distance_m: 0.55,
      },
      HiddenCloset_ShelfSlide: {
        closed_position: [-0.62, 0.0, -1.85],
        open_offset: [-0.74, 0.0, 0.0],
        motion: "slide_west(-X)",
        distance_m: 0.74,
      },
      HiddenCloset_FusumaDoor: {
        closed_position: [-1.02, 0.0, -2.14],
        open_offset: [1.6, 0.0, 0.0],
        motion: "slide_east(+X)_into_wall_pocket",
        distance_m: 1.6,
      },
    },
  },
  hotswap_anchors: [],
  period_anchors: [],
  interactive_nodes: {
    lamp: {
      node: "Lamp_Main",
      material: "Mat_LampShade",
      point_light_pos: [2.08, 1.0, -1.28],
      color_hex: "#FFD2A0",
      on_intensity: 2.4,
      on_emissive_intensity: 1.35,
      distance: 5.8,
      decay: 2,
    },
    curtains: {
      left_node: "Curtain_Left",
      right_node: "Curtain_Right",
      open_scale_z: 0.42,
      closed_scale_z: 1.0,
    },
    pc_screen: {
      node: "PC_Screen",
      material: "Mat_PCScreen",
      on_emissive_intensity: 0.5,
      off_emissive_intensity: 0.0,
      off_color_hex: "#1B1E28",
      maps_db_field: "tvOn",
    },
    window_sky: {
      node: "Window_Sky",
      material: "Mat_WindowSky",
      atlas_grid: [2, 2],
      repeat: [0.5, 0.5],
      default_state: "day",
      three_flipY_false_offsets: DEFAULT_SKY_OFFSETS,
    },
    hidden_closet_light: {
      point_light_pos: [-1.02, 1.72, -2.28],
      color_hex: "#FFD9A6",
      on_intensity: 1.6,
      distance: 2.8,
    },
  },
};

export function mapTimeModeToWindowSky(
  mode: TimeAtmosphereMode,
  beijingHour?: number,
): WindowSkyMood {
  if (mode !== "auto") return mode;
  const hour =
    typeof beijingHour === "number" && Number.isFinite(beijingHour)
      ? ((Math.floor(beijingHour) % 24) + 24) % 24
      : new Date(Date.now() + 8 * 3600 * 1000).getUTCHours();
  if (hour >= 6 && hour < 9) return "morning";
  if (hour >= 9 && hour < 17) return "day";
  if (hour >= 17 && hour < 20) return "sunset";
  return "night";
}

export function computeWindowSkyUvs(
  baseUvs: ArrayLike<number>,
  targetSky: WindowSkyMood,
  defaultState: WindowSkyMood = "day",
  offsets: Record<WindowSkyMood, [number, number]> = DEFAULT_SKY_OFFSETS,
): Float32Array {
  const src = offsets[defaultState] || DEFAULT_SKY_OFFSETS.day;
  const dst = offsets[targetSky] || DEFAULT_SKY_OFFSETS.day;
  const du = dst[0] - src[0];
  const dv = dst[1] - src[1];
  const next = new Float32Array(baseUvs.length);
  for (let i = 0; i < baseUvs.length; i += 2) {
    next[i] = baseUvs[i] + du;
    next[i + 1] = baseUvs[i + 1] + dv;
  }
  return next;
}

export function resolveGiftSlotAnchors(
  anchors: RoomAnchorsV2 | null | undefined,
  ownedGifts: string[] | null | undefined,
): Array<{ giftId: string; anchor: HotswapAnchorSpec }> {
  if (!anchors?.hotswap_anchors?.length || !Array.isArray(ownedGifts) || !ownedGifts.length) {
    return [];
  }
  const byId = new Map(anchors.hotswap_anchors.map((a) => [a.id, a]));
  const result: Array<{ giftId: string; anchor: HotswapAnchorSpec }> = [];
  const seen = new Set<string>();
  for (const giftId of ownedGifts) {
    if (seen.has(giftId)) continue;
    const anchorId = FIXED_GIFT_TO_ANCHOR_ID[giftId];
    if (!anchorId) continue;
    const anchor = byId.get(anchorId);
    if (!anchor) continue;
    seen.add(giftId);
    result.push({ giftId, anchor });
  }
  return result;
}

export async function loadRoomAnchorsV2(
  url = "/rooms/room_anchors_v2.json?v=2",
): Promise<RoomAnchorsV2> {
  if (typeof fetch !== "function") return DEFAULT_ROOM_ANCHORS_V2;
  try {
    const res = await fetch(url);
    if (!res.ok) return DEFAULT_ROOM_ANCHORS_V2;
    const data = (await res.json()) as Partial<RoomAnchorsV2>;
    if (!data?.cameras || !data?.interactive_nodes || !data?.hidden_closet) {
      return DEFAULT_ROOM_ANCHORS_V2;
    }
    return {
      ...DEFAULT_ROOM_ANCHORS_V2,
      ...data,
      room: {
        ...DEFAULT_ROOM_ANCHORS_V2.room,
        ...(data.room || {}),
      },
      cameras: {
        ...DEFAULT_ROOM_ANCHORS_V2.cameras,
        ...(data.cameras || {}),
      },
      hidden_closet: {
        ...DEFAULT_ROOM_ANCHORS_V2.hidden_closet,
        ...(data.hidden_closet || {}),
        parts: {
          ...DEFAULT_ROOM_ANCHORS_V2.hidden_closet.parts,
          ...(data.hidden_closet?.parts || {}),
        },
      },
      hotswap_anchors: Array.isArray(data.hotswap_anchors) ? data.hotswap_anchors : [],
      period_anchors: Array.isArray(data.period_anchors) ? data.period_anchors : [],
      interactive_nodes: {
        ...DEFAULT_ROOM_ANCHORS_V2.interactive_nodes,
        ...(data.interactive_nodes || {}),
        window_sky: {
          ...DEFAULT_ROOM_ANCHORS_V2.interactive_nodes.window_sky,
          ...(data.interactive_nodes?.window_sky || {}),
          three_flipY_false_offsets: {
            ...DEFAULT_SKY_OFFSETS,
            ...(data.interactive_nodes?.window_sky?.three_flipY_false_offsets || {}),
          },
        },
      },
    };
  } catch {
    return DEFAULT_ROOM_ANCHORS_V2;
  }
}
