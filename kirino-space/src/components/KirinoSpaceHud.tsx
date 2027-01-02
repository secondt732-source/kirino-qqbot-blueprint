import React, { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Viewer } from "@/features/vrmViewer/viewer";
import { Chat } from "@/features/chat/chat";
import { updateConfig } from "@/utils/config";
import {
  BYOK_PRESETS,
  ByokConfig,
  ByokPreset,
  DEFAULT_BYOK_CONFIG,
  hydrateByokFromPetShell,
  isByokReady,
  isByokVisionReady,
  isKirinoPetShell,
  loadByokConfig,
  saveByokConfig,
} from "@/utils/byokConfig";
import {
  fetchKirinoContext,
  setOnByokTurnSynced,
  syncKirinoTurn,
  webCaptureScreenAndRoast,
} from "@/features/chat/byokChat";

export interface KirinoRoomState {
  lampOn: boolean;
  curtainOpen: boolean;
  tvOn: boolean;
  gifts: string[];
  outfit: "uniform" | "casual" | "maid";
  badges: string[];
}

export interface KirinoAdoption {
  qq: string;
  nickname: string;
  kirinoName: string;
  affection: number;
  mood: number;
  energy: number;
  hunger: number;
  coins?: number;
  closetUnlocked: boolean;
  closetOpen: boolean;
  closetUnlockThreshold: number;
  activeModelId: string;
  vrmUrl: string;
  roomState: KirinoRoomState;
  checkedInToday: boolean;
  lastActiveAt: number;
  createdAt: number;
}

export interface KirinoEvent {
  id: number;
  actor_qq: string;
  actor_name: string;
  type: string;
  text: string;
  created_at: number;
}

export interface KirinoBadge {
  id: string;
  icon: string;
  name: string;
  desc: string;
  hint: string;
}

export interface KirinoOutfit {
  id: "uniform" | "casual" | "maid";
  name: string;
  desc: string;
  vrmUrl: string;
  thumbUrl: string;
  lockedByCloset?: boolean;
}

interface PlazaRoom {
  qq: string;
  nickname: string;
  affection: number;
  mood: number;
  outfit: string;
  closetUnlocked: boolean;
  lastActiveAt: number;
}

const TIME_MOODS: Array<{
  mode: "auto" | "morning" | "day" | "sunset" | "night";
  label: string;
}> = [
  { mode: "auto", label: "🕒 自动" },
  { mode: "morning", label: "🌅 晨曦" },
  { mode: "day", label: "☀️ 晴空" },
  { mode: "sunset", label: "🌇 晚霞" },
  { mode: "night", label: "🌙 深夜" },
];

const ROOM_VIEW_PRESETS: Array<{
  id: "room" | "closeup" | "focus_desk_window" | "focus_bed_coffee" | "focus_closet";
  label: string;
}> = [
  { id: "room", label: "全景" },
  { id: "closeup", label: "近景" },
  { id: "focus_desk_window", label: "书桌窗景" },
  { id: "focus_bed_coffee", label: "床边茶几" },
  { id: "focus_closet", label: "隐藏柜" },
];

const POSE_ACTIONS = [
  { id: "idle", label: "🧍 待机", file: "idle_loop.vrma", expression: "neutral" },
  { id: "greeting", label: "👋 打招呼", file: "greeting.vrma", expression: "happy" },
  { id: "peace", label: "✌️ 比耶", file: "peaceSign.vrma", expression: "happy" },
  { id: "model", label: "💃 模特姿", file: "modelPose.vrma", expression: "blush" },
  { id: "spin", label: "🌀 转圈", file: "spin.vrma", expression: "happy" },
  { id: "dance", label: "🎵 跳舞", file: "dance.vrma", expression: "happy" },
  { id: "fullbody", label: "✨ 展示穿搭", file: "showFullBody.vrma", expression: "relaxed" },
  { id: "shoot", label: "👉 发射爱心", file: "shoot.vrma", expression: "happy" },
  { id: "squat", label: "🏃 田径热身", file: "squat.vrma", expression: "neutral" },
];

const FACE_ACTIONS = [
  ["happy", "开心"], ["angry", "生气"], ["sad", "难过"],
  ["surprised", "惊讶"], ["relaxed", "惬意"], ["blush", "害羞"],
];

const QUICK_CHAT_CHIPS = [
  { label: "夸她可爱", text: "桐乃你今天这身好可爱呀！" },
  { label: "聊梅露露", text: "《梅露露》最新一集作画超神，你看了吗？" },
  { label: "夸她穿搭", text: "不愧是读者模特，这套穿搭品味绝了！" },
  { label: "提醒别熬夜", text: "别熬夜打游戏啦，早点休息！" },
];

const RANDOM_PROMPTS = [
  "桐乃，今天在学校或者杂志拍摄有什么有趣的事吗？",
  "桐乃，你现在心情怎么样呀？",
  "桐乃，快给我安利一部最近超好看的动画吧！",
  "桐乃，待会儿想吃草莓布丁还是马卡龙？",
];

const EMOTION_STICKERS: Record<string, { icon: string; label: string; tone: string }> = {
  happy: { icon: "✨💕", label: "开心", tone: "bg-pink-500/90 text-white border-pink-200" },
  relaxed: { icon: "🌸🎵", label: "惬意", tone: "bg-emerald-500/90 text-white border-emerald-200" },
  angry: { icon: "💢", label: "哼！", tone: "bg-rose-500/90 text-white border-rose-200" },
  surprised: { icon: "❗✨", label: "诶？！", tone: "bg-amber-500/90 text-white border-amber-200" },
  sad: { icon: "💧", label: "唔…", tone: "bg-sky-500/90 text-white border-sky-200" },
  blush: { icon: "💗✨", label: "害羞", tone: "bg-pink-400/90 text-white border-pink-200" },
};

const FEEDBACK_CATEGORIES = ["房间画面", "动作表情", "玩法建议", "Bug 报错"] as const;
type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

const HUD_OUTFIT_NAMES: Record<string, string> = {
  uniform: "夏季水手校服",
  casual: "时尚墨镜私服",
  maid: "精品女仆装",
};

function formatTime(ts: number) {
  try {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return "";
  }
}

export function KirinoSpaceHud({
  viewer,
  bot,
  assistantMessage,
  chatProcessing,
  isAdminMode,
  showAdminTools,
  petMode = false,
  onTogglePetMode,
  onToggleAdminTools,
  onSecretAdminTap,
  onServerAdminStatus,
}: {
  viewer: Viewer;
  bot: Chat;
  assistantMessage: string;
  chatProcessing: boolean;
  isAdminMode: boolean;
  showAdminTools: boolean;
  petMode?: boolean;
  onTogglePetMode?: (next?: boolean) => void;
  onToggleAdminTools: () => void;
  onSecretAdminTap: () => void;
  onServerAdminStatus: (isAdmin: boolean) => void;
}) {
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [demoBotButton, setDemoBotButton] = useState(false);
  const [myAdoption, setMyAdoption] = useState<KirinoAdoption | null>(null);
  const [viewingAdoption, setViewingAdoption] = useState<KirinoAdoption | null>(null);
  const [isVisiting, setIsVisiting] = useState(false);
  const [events, setEvents] = useState<KirinoEvent[]>([]);
  const [outfits, setOutfits] = useState<KirinoOutfit[]>([]);
  const [badgeCatalog, setBadgeCatalog] = useState<KirinoBadge[]>([]);

  // Auth form states (default to password login in desktop pet compact mode)
  const [authTab, setAuthTab] = useState<"register" | "login" | "reset">(
    petMode ? "login" : "register"
  );
  const [inputQq, setInputQq] = useState("");
  const [inputPassword, setInputPassword] = useState("");
  const [inputConfirmPassword, setInputConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [inputCode, setInputCode] = useState("");
  const [authErr, setAuthErr] = useState("");
  const [demoReply, setDemoReply] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  // UI panels & interactive states
  const [cameraMode, setCameraMode] = useState<"room" | "closeup">("room");
  const [timeMoodIdx, setTimeMoodIdx] = useState(0);
  const [showPoseBar, setShowPoseBar] = useState(false);
  const [showChatBar, setShowChatBar] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [speechText, setSpeechText] = useState("");
  const [speechSource, setSpeechSource] = useState<"interact" | "chat">("interact");
  const [drawerMode, setDrawerMode] = useState<null | "outfits" | "plaza" | "events" | "photo">(null);
  const [showMobileStats, setShowMobileStats] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [showRoomPanel, setShowRoomPanel] = useState(false);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [byokCfg, setByokCfg] = useState<ByokConfig>({ ...DEFAULT_BYOK_CONFIG });
  const [byokDraft, setByokDraft] = useState<ByokConfig>({ ...DEFAULT_BYOK_CONFIG });
  const [showByokModal, setShowByokModal] = useState(false);
  const [showByokKey, setShowByokKey] = useState(false);
  const [byokNotice, setByokNotice] = useState("");
  const [visionBusy, setVisionBusy] = useState(false);
  const [petPoseMenu, setPetPoseMenu] = useState(false);
  const [windowLayer, setWindowLayer] = useState<"top" | "bottom" | "normal">("top");
  const byokActiveRef = useRef(false);
  const showByokModalRef = useRef(false);
  const showChatBarRef = useRef(false);
  const authenticatedModalRef = useRef(false);
  const [feedbackCategory, setFeedbackCategory] = useState<FeedbackCategory>("房间画面");
  const [feedbackContent, setFeedbackContent] = useState("");
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackErr, setFeedbackErr] = useState("");
  const feedbackInFlightRef = useRef(false);
  const [bubbleLayout, setBubbleLayout] = useState<{
    left: number;
    top: number;
    tail: "left" | "right" | "bottom";
    tailOffset: number;
    visible: boolean;
  }>({ left: 24, top: 76, tail: "bottom", tailOffset: 40, visible: true });
  const [stickerPos, setStickerPos] = useState<{ left: number; top: number; visible: boolean }>({
    left: 200,
    top: 160,
    visible: true,
  });
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [plazaRooms, setPlazaRooms] = useState<PlazaRoom[]>([]);
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoFlash, setPhotoFlash] = useState(false);
  const [toastBadges, setToastBadges] = useState<KirinoBadge[]>([]);
  const [emotionSticker, setEmotionSticker] = useState<{
    id: number;
    icon: string;
    label: string;
    tone: string;
  } | null>(null);
  const [switchingVrm, setSwitchingVrm] = useState(false);

  const reactionRef = useRef(0);
  const roomRef = useRef(0);
  const outfitRef = useRef(0);
  const speechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emotionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPokeRef = useRef<{ part: string; combo: number; time: number }>({
    part: "",
    combo: 0,
    time: 0,
  });
  const lastChatUserMsgRef = useRef<string>("");
  const recordedChatReplyRef = useRef<string>("");
  const authenticatedRef = useRef(false);
  const isVisitingRef = useRef(false);
  const myAdoptionRef = useRef<KirinoAdoption | null>(null);

  authenticatedRef.current = authenticated;
  isVisitingRef.current = isVisiting;
  myAdoptionRef.current = myAdoption;
  byokActiveRef.current = isByokReady(byokCfg);
  showByokModalRef.current = showByokModal;
  showChatBarRef.current = showChatBar;
  authenticatedModalRef.current = loadingAuth || !authenticated;

  const activeAdoption = viewingAdoption || myAdoption;

  function showBubble(text: string, source: "interact" | "chat" = "interact", durationMs = 7500) {
    const clean = (text || "").replace(/\[(.*?)\]/g, "").trim();
    if (!clean) return;
    setSpeechSource(source);
    setSpeechText(clean);
    if (speechTimerRef.current) clearTimeout(speechTimerRef.current);
    if (durationMs > 0) {
      speechTimerRef.current = setTimeout(() => {
        setSpeechText((cur) => (cur === clean ? "" : cur));
      }, durationMs);
    }
  }

  function pushBadgeToasts(ids: string[] | undefined, catalogOverride?: KirinoBadge[]) {
    if (!Array.isArray(ids) || !ids.length) return;
    const cat = catalogOverride || badgeCatalog;
    const found = ids.map(
      (id) =>
        cat.find((b) => b.id === id) || {
          id,
          icon: "🏆",
          name: id,
          desc: "解锁了新的成就徽章",
          hint: "",
        }
    );
    setToastBadges((prev) => [...prev, ...found]);
    setTimeout(() => {
      setToastBadges((prev) => prev.filter((item) => !ids.includes(item.id)));
    }, 4500);
  }

  async function syncVrmForAdoption(adoption: KirinoAdoption | null) {
    if (!adoption?.vrmUrl || !viewer) return;
    const outfit = ++outfitRef.current;
    if (viewer.modelUrl === adoption.vrmUrl) {
      viewer.cancelPendingVrm();
      setSwitchingVrm(false);
      return;
    }
    setSwitchingVrm(true);
    try {
      if (!await viewer.loadVrm(adoption.vrmUrl, () => {})) return;
      updateConfig("vrm_save_type", "web");
      updateConfig("vrm_hash", "");
      updateConfig("vrm_url", adoption.vrmUrl);
    } catch (e) {
      console.error("syncVrmForAdoption failed", e);
    } finally {
      if (outfit === outfitRef.current) setSwitchingVrm(false);
    }
  }

  // Sync streaming Amica LLM replies directly into our Kirino speech bubble + log stats when finished
  useEffect(() => {
    const clean = (assistantMessage || "").replace(/\[(.*?)\]/g, "").trim();
    if (clean) {
      showBubble(clean, "chat", 12000);
    }
  }, [assistantMessage]);

  // Hydrate BYOK local config (browser localStorage or desktop pet native config) + sync callback
  useEffect(() => {
    const initial = loadByokConfig();
    setByokCfg(initial);
    setByokDraft(initial);
    void hydrateByokFromPetShell().then((merged) => {
      setByokCfg(merged);
      setByokDraft(merged);
    });
    if (isKirinoPetShell()) {
      const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
      if (typeof invoke === "function") {
        void invoke("load_local_config")
          .then((cfg: any) => {
            if (cfg?.windowLayer === "top" || cfg?.windowLayer === "bottom" || cfg?.windowLayer === "normal") {
              setWindowLayer(cfg.windowLayer);
            }
          })
          .catch(() => {});
      }
    }
    const onUpdated = (ev: Event) => {
      const next = (ev as CustomEvent<ByokConfig>).detail;
      if (next) {
        setByokCfg(next);
        setByokDraft(next);
      }
    };
    window.addEventListener("kirino:byok-updated", onUpdated);
    setOnByokTurnSynced((data) => {
      if (isVisitingRef.current) return;
      if (data?.adoption) {
        setMyAdoption(data.adoption);
        setViewingAdoption(data.adoption);
      }
      if (Array.isArray(data?.events)) setEvents(data.events);
      if (Array.isArray(data?.newBadges) && data.newBadges.length) pushBadgeToasts(data.newBadges);
    });
    return () => {
      window.removeEventListener("kirino:byok-updated", onUpdated);
      setOnByokTurnSynced(null);
    };
  }, []);

  // Desktop Pet Shell bridge (hit-test for click-through + tray actions)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const bridge = {
      isPointInteractive: (x: number, y: number): boolean => {
        if (authenticatedModalRef.current || showByokModalRef.current) return true;
        const el = document.elementFromPoint(x, y);
        if (el) {
          if (
            el.closest?.(
              '[data-pet-interactive="true"], button, input, textarea, select, a, [role="dialog"]'
            )
          ) {
            return true;
          }
        }
        return Boolean(viewer?.isPointerOverKirino?.(x, y));
      },
      setPetMode: (mode: "pet" | "room") => {
        window.dispatchEvent(new CustomEvent("kirino:set-mode", { detail: { mode } }));
      },
      openByokSettings: () => {
        const cur = loadByokConfig();
        setByokDraft(cur);
        setByokNotice("");
        setShowByokModal(true);
      },
      setWindowLayer: (layer: "top" | "bottom" | "normal") => {
        if (layer === "top" || layer === "bottom" || layer === "normal") {
          setWindowLayer(layer);
        }
      },
      triggerScreenRoast: () => {
        void handleLookAtScreenRef.current?.();
      },
    };
    (window as any).__kirinoPetBridge = bridge;
    return () => {
      if ((window as any).__kirinoPetBridge === bridge) {
        delete (window as any).__kirinoPetBridge;
      }
    };
  }, [viewer]);

  const handleLookAtScreenRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (
      !chatProcessing &&
      authenticated &&
      !isVisiting &&
      lastChatUserMsgRef.current &&
      assistantMessage.trim()
    ) {
      if (byokActiveRef.current) {
        // BYOK mode already synced text turn via /api/kirino/turn-sync
        lastChatUserMsgRef.current = "";
        return;
      }
      const cleanReply = assistantMessage.replace(/\[(.*?)\]/g, "").trim();
      if (cleanReply && cleanReply !== recordedChatReplyRef.current) {
        recordedChatReplyRef.current = cleanReply;
        const msgToSave = lastChatUserMsgRef.current;
        lastChatUserMsgRef.current = "";
        const room = roomRef.current;
        fetch("/api/kirino/interact", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "chat_record",
            message: msgToSave,
            reply: cleanReply,
          }),
        })
          .then((r) => r.json())
          .then((data) => {
            if (room !== roomRef.current || isVisitingRef.current) return;
            if (data?.ok && data.adoption) {
              setMyAdoption(data.adoption);
              setViewingAdoption(data.adoption);
              if (data.events) setEvents(data.events);
              pushBadgeToasts(data.newBadges);
            }
          })
          .catch(() => {});
      }
    }
  }, [chatProcessing, assistantMessage, authenticated, isVisiting]);

  // Initial auth bootstrap
  useEffect(() => {
    try {
      if (
        typeof window !== "undefined" &&
        (window.localStorage.getItem("kirino_has_account") === "1" ||
          new URLSearchParams(window.location.search).get("mode") === "pet")
      ) {
        setAuthTab("login");
      }
    } catch {}
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then(async (data) => {
        setDemoBotButton(Boolean(data.demoBotButton));
        if (Array.isArray(data.outfits)) setOutfits(data.outfits);
        if (Array.isArray(data.badgeCatalog)) setBadgeCatalog(data.badgeCatalog);
        onServerAdminStatus(Boolean(data.isAdmin));
        if (data.authenticated && data.adoption) {
          setAuthenticated(true);
          setMyAdoption(data.adoption);
          setViewingAdoption(data.adoption);
          setEvents(data.events || []);
          pushBadgeToasts(data.newBadges, data.badgeCatalog);
          try {
            window.localStorage.setItem("kirino_has_account", "1");
          } catch {}
          await syncVrmForAdoption(data.adoption);
        }
      })
      .catch((e) => console.error("auth/me failed", e))
      .finally(() => setLoadingAuth(false));
  }, []);

  // Adaptive 3D-tracked positioning for manga speech bubble & emotion sticker beside Kirino
  useEffect(() => {
    if (!authenticated || (!speechText && !emotionSticker) || !viewer) return;
    let rafId = 0;
    const syncAnchor = () => {
      const anchor = viewer.getKirinoScreenAnchor?.();
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const vh = typeof window !== "undefined" ? window.innerHeight : 720;
      const isMobile = vw < 640;

      if (anchor && anchor.visible) {
        // Position emotion sticker cleanly at top-right of Kirino's head
        const sx = Math.max(12, Math.min(vw - 88, anchor.x + anchor.headRadiusPx * 0.72));
        const sy = Math.max(petMode ? 10 : 58, Math.min(vh - (petMode ? 88 : 140), anchor.headTopY - 8));
        setStickerPos((prev) =>
          Math.abs(prev.left - sx) > 1.5 || Math.abs(prev.top - sy) > 1.5 || !prev.visible
            ? { left: sx, top: sy, visible: true }
            : prev
        );

        // Measure current manga bubble box for collision-free clamping
        const bw =
          bubbleRef.current?.offsetWidth ||
          (petMode ? Math.min(252, vw - 24) : isMobile ? Math.min(268, vw * 0.78) : 300);
        const bh = bubbleRef.current?.offsetHeight || (petMode ? 72 : 84);
        const topSafe = petMode ? 8 : isMobile ? 58 : 68;
        const bottomSafe = petMode ? 78 : isMobile ? 128 : 138;

        let left = 16;
        let top = topSafe;
        let tail: "left" | "right" | "bottom" = "left";
        let tailOffset = 28;

        if (petMode) {
          // Desktop pet compact window: always sit cleanly ABOVE Kirino's head without overlapping her face
          const idealTop = anchor.headTopY - bh - 12;
          top = Math.max(topSafe, Math.min(vh - bottomSafe - bh, idealTop));
          left = Math.max(10, Math.min(vw - bw - 10, anchor.x - bw * 0.5));
          tail = "bottom";
          tailOffset = Math.max(20, Math.min(bw - 32, anchor.x - left - 11));
        } else if (!isMobile) {
          // Desktop: float right beside Kirino's head (flip left if right edge is tight)
          const rightSpace = vw - (anchor.x + anchor.headRadiusPx + 20);
          if (rightSpace >= bw + 12) {
            left = anchor.x + anchor.headRadiusPx + 18;
            tail = "left";
          } else {
            left = Math.max(14, anchor.x - anchor.headRadiusPx - 18 - bw);
            tail = "right";
          }
          top = Math.max(topSafe, Math.min(vh - bottomSafe - bh, anchor.y - bh * 0.45));
          tailOffset = Math.max(18, Math.min(bh - 22, anchor.y - top - 6));
        } else {
          // Mobile portrait: float cleanly above-right of her head without blocking face or top bar
          const aboveTop = anchor.headTopY - bh - 18;
          if (aboveTop >= topSafe) {
            top = aboveTop;
            left = Math.max(12, Math.min(vw - bw - 12, anchor.x - bw * 0.35));
            tail = "bottom";
            tailOffset = Math.max(24, Math.min(bw - 32, anchor.x - left - 8));
          } else {
            // If zoomed closely, tuck neatly to her right or top-right margin
            const rightLeft = anchor.x + anchor.headRadiusPx * 0.65;
            if (rightLeft + bw <= vw - 10) {
              left = rightLeft;
              tail = "left";
              top = Math.max(topSafe, Math.min(vh - bottomSafe - bh, anchor.y - bh * 0.35));
              tailOffset = Math.max(16, Math.min(bh - 20, anchor.y - top - 6));
            } else {
              top = topSafe;
              left = Math.max(12, Math.min(vw - bw - 12, vw - bw - 12));
              tail = "bottom";
              tailOffset = Math.max(24, Math.min(bw - 32, anchor.x - left - 8));
            }
          }
        }

        setBubbleLayout((prev) =>
          Math.abs(prev.left - left) > 1.5 ||
          Math.abs(prev.top - top) > 1.5 ||
          prev.tail !== tail ||
          Math.abs(prev.tailOffset - tailOffset) > 2 ||
          !prev.visible
            ? { left, top, tail, tailOffset, visible: true }
            : prev
        );
      }
      rafId = window.requestAnimationFrame(syncAnchor);
    };
    rafId = window.requestAnimationFrame(syncAnchor);
    return () => window.cancelAnimationFrame(rafId);
  }, [authenticated, speechText, emotionSticker, viewer, petMode]);

  // Sync hidden closet, lamp, curtains, PC screen, and owned gifts with room v2 model
  useEffect(() => {
    viewer?.setHiddenClosetOpen?.(Boolean(activeAdoption?.closetOpen));
    viewer?.setLampOn?.(activeAdoption ? Boolean(activeAdoption.roomState?.lampOn) : true);
    viewer?.setCurtainOpen?.(activeAdoption ? Boolean(activeAdoption.roomState?.curtainOpen) : true);
    viewer?.setPcScreenOn?.(activeAdoption ? Boolean(activeAdoption.roomState?.tvOn) : true);
    viewer?.setRoomGifts?.(activeAdoption?.roomState?.gifts || []);
  }, [
    viewer,
    activeAdoption?.closetOpen,
    activeAdoption?.roomState?.lampOn,
    activeAdoption?.roomState?.curtainOpen,
    activeAdoption?.roomState?.tvOn,
    activeAdoption?.roomState?.gifts,
  ]);

  // Listen to model emotion events for Blue Archive-style overhead anime emotion stickers
  useEffect(() => {
    const onEmotion = (ev: Event) => {
      const detail = (ev as CustomEvent<{ emotion?: string }>).detail;
      const key = String(detail?.emotion || "").toLowerCase();
      const spec = EMOTION_STICKERS[key];
      if (!spec) {
        setEmotionSticker(null);
        return;
      }
      setEmotionSticker({ id: Date.now(), ...spec });
      if (emotionTimerRef.current) clearTimeout(emotionTimerRef.current);
      emotionTimerRef.current = setTimeout(() => {
        setEmotionSticker(null);
      }, 2600);
    };
    window.addEventListener("kirino:emotion", onEmotion);
    return () => {
      window.removeEventListener("kirino:emotion", onEmotion);
      if (emotionTimerRef.current) clearTimeout(emotionTimerRef.current);
    };
  }, []);

  // Wire 3D click interactions (Kirino head/face/body + room furniture)
  useEffect(() => {
    if (!viewer) return;
    viewer.setClickHandler((hit) => {
      if (!authenticatedRef.current) return;
      if (hit.type === "kirino") {
        if (isVisitingRef.current) {
          reactTo("surprised");
          showBubble("喂，串门归串门，别随便戳我啦！");
          return;
        }
        const now = Date.now();
        const prev = lastPokeRef.current;
        const combo =
          prev.part === hit.part && now - prev.time < 6500 ? (prev.combo % 3) + 1 : 1;
        lastPokeRef.current = { part: hit.part, combo, time: now };
        triggerInteract("poke", { part: hit.part, combo });
      } else if (hit.type === "furniture") {
        if (isVisitingRef.current) {
          showBubble("喂，这是别人的房间，参观归参观可不许乱动东西哦！");
          reactTo("angry");
          return;
        }
        if (hit.item === "closet") {
          triggerInteract("closet");
          return;
        }
        if (hit.item === "lamp") {
          triggerInteract("lamp");
          return;
        }
        if (hit.item === "curtain") {
          triggerInteract("curtain");
          return;
        }
        if (hit.item === "pc") {
          triggerInteract("pc");
          return;
        }
        triggerInteract("furniture", { item: hit.item });
      }
    });
    return () => {
      viewer.setClickHandler(null);
    };
  }, [viewer]);

  function reactTo(expression: string, file = "") {
    reactionRef.current++;
    viewer?.playVrmaByFile(file, expression).catch(() => {
      showBubble("动作加载失败，请再试一次。", "interact", 2500);
    });
  }

  async function triggerInteract(action: string, extra: Record<string, any> = {}) {
    // The canvas listener lives longer than the initial signed-out render.
    if (!authenticatedRef.current || isVisitingRef.current) return;
    const room = roomRef.current;
    const reaction = ++reactionRef.current;
    try {
      const res = await fetch("/api/kirino/interact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (room !== roomRef.current || isVisitingRef.current) return;
      if (data.adoption) {
        const wasClosetOpen = Boolean(myAdoptionRef.current?.closetOpen);
        setMyAdoption(data.adoption);
        setViewingAdoption(data.adoption);
        if (action === "closet" && !data.closetLocked) {
          const isNowOpen = Boolean(data.adoption.closetOpen);
          if (isNowOpen && !wasClosetOpen) {
            viewer?.setCameraPreset("focus_closet");
          } else if (!isNowOpen && wasClosetOpen) {
            setCameraMode("room");
            viewer?.setCameraPreset("room");
          }
        }
        if (action === "outfit") {
          await syncVrmForAdoption(data.adoption);
          if (room !== roomRef.current) return;
        }
      }
      if (data.events) setEvents(data.events);
      if (reaction !== reactionRef.current || !authenticatedRef.current || isVisitingRef.current) return;
      if (data.expression || data.vrma) reactTo(data.expression || "neutral", data.vrma);
      if (data.reply) {
        showBubble(data.reply, "interact");
      } else if (data.error) {
        showBubble(data.error, "interact");
      }
      if (data.newlyUnlockedCloset) {
        showBubble("亲近度达到 30！桐乃对你开放了「梅露露隐藏收藏」✨", "interact", 9000);
      }
      pushBadgeToasts(data.newBadges);
    } catch (e) {
      console.error("interact failed", e);
      showBubble("网络开了个小差，稍后再试试吧。");
    }
  }

  async function handleSendChat(textOverride?: string) {
    const msg = (textOverride ?? chatInput).trim();
    if (!msg || chatProcessing) return;
    setChatInput("");
    lastChatUserMsgRef.current = msg;
    await bot.receiveMessageFromUser(msg, false);
  }

  function handleOpenByokModal(
    notice = "",
    opts?: { forceByok?: boolean; preferVision?: boolean }
  ) {
    setShowMobileMenu(false);
    setShowRoomPanel(false);
    setDrawerMode(null);
    const cur = loadByokConfig();
    let draft = { ...cur };
    if (opts?.forceByok) {
      draft.enabled = true;
    }
    if (opts?.preferVision && !draft.visionModel.trim() && draft.preset === "deepseek") {
      draft = {
        ...draft,
        preset: "siliconflow",
        baseUrl: BYOK_PRESETS.siliconflow.baseUrl,
        model: BYOK_PRESETS.siliconflow.model,
        visionModel: BYOK_PRESETS.siliconflow.visionModel,
      };
    }
    setByokDraft(draft);
    setByokNotice(notice);
    setShowByokModal(true);
  }

  async function handleSetWindowLayer(layer: "top" | "bottom" | "normal") {
    const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== "function") return;
    try {
      await invoke("set_window_layer", { layer });
      setWindowLayer(layer);
      const label =
        layer === "top" ? "窗口已置顶（浮在最前）" : layer === "bottom" ? "窗口已沉底（贴在桌面层）" : "窗口已恢复普通层级";
      showBubble(label, "interact", 3500);
    } catch (err: any) {
      showBubble(String(err || "切换窗口层级失败"), "interact", 4500);
    }
  }

  function handleSelectByokPreset(preset: ByokPreset) {
    const spec = BYOK_PRESETS[preset];
    setByokDraft((prev) => ({
      ...prev,
      preset,
      baseUrl: spec.baseUrl || prev.baseUrl,
      model: spec.model || prev.model,
      visionModel: spec.visionModel,
    }));
  }

  async function handleSaveByok(e: React.FormEvent) {
    e.preventDefault();
    const cleaned: ByokConfig = {
      ...byokDraft,
      baseUrl: byokDraft.baseUrl.trim(),
      apiKey: byokDraft.apiKey.trim(),
      model: byokDraft.model.trim(),
      visionModel: byokDraft.visionModel.trim(),
    };
    if (cleaned.enabled && !isByokReady(cleaned)) {
      setByokNotice("请填写有效的 Base URL、模型名与 API Key（本机 Ollama 可不填 Key）。");
      return;
    }
    try {
      const saved = await saveByokConfig(cleaned);
      setByokCfg(saved);
      setByokDraft(saved);
      setShowByokModal(false);
      setByokNotice("");
      showBubble(
        saved.enabled
          ? isByokVisionReady(saved)
            ? `已保存「自带 API · ${saved.model}」，现在点 👀 就可以让我看屏幕吐槽啦！`
            : `已切换到「自带 API 档 · ${saved.model}」！Key 只存本机，绝不上传服务器～`
          : "已切回「官方托管档」啦！",
        "interact",
        6000
      );
    } catch (err: any) {
      setByokNotice(`保存本机设置失败：${String(err?.message || err || "未知错误")}`);
    }
  }

  async function handleLookAtScreen() {
    if (visionBusy) return;
    const latest = loadByokConfig();
    if (!isByokReady(latest)) {
      handleOpenByokModal(
        "首次使用「看屏幕吐槽」需先配好支持看图的自带 API（下面已自动展开配置，填好保存后再点 👀 即可直接触发）。",
        { forceByok: true, preferVision: true }
      );
      return;
    }
    if (!isByokVisionReady(latest)) {
      handleOpenByokModal(
        "当前预设还没填「视觉模型」，请填写支持看图的模型（如硅基流动 Qwen/Qwen2.5-VL-72B-Instruct 或 Ollama llava）并保存后再点 👀。",
        { forceByok: true, preferVision: true }
      );
      return;
    }
    if (!authenticatedRef.current) {
      showBubble("先登录一下桐乃小屋，我才能带上咱俩的记忆看你屏幕哦！", "interact", 5000);
      return;
    }
    setVisionBusy(true);
    showBubble("嗯……让我凑近看看你屏幕上在干嘛！", "interact", 10000);
    try {
      const ctx = await fetchKirinoContext("看看我屏幕", "vision");
      let reply = "";
      if (isKirinoPetShell()) {
        const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
        if (typeof invoke !== "function") throw new Error("桌宠客户端接口未就绪");
        reply = String(
          await invoke("byok_vision_roast", {
            systemPrompt: ctx.systemPrompt,
            userPrompt: "看看我现在屏幕上在干嘛，用桐乃的口吻吐槽 1～2 句（句首带表情标签）。",
          })
        );
      } else {
        reply = await webCaptureScreenAndRoast(latest, ctx.systemPrompt);
      }
      const tagMatch = reply.match(/^\[(happy|angry|sad|relaxed|surprised|neutral)\]/i);
      const emotion = tagMatch ? tagMatch[1].toLowerCase() : "surprised";
      reactTo(emotion, "peaceSign.vrma");
      showBubble(reply, "chat", 12000);
      await syncKirinoTurn("看看我屏幕", reply, "byok-vision", ctx.scope).catch(() => {});
    } catch (err: any) {
      showBubble(String(err?.message || "截屏吐槽失败啦，请检查权限和视觉模型设置"), "interact", 8000);
    } finally {
      setVisionBusy(false);
    }
  }
  handleLookAtScreenRef.current = handleLookAtScreen;

  function handleCyclePetOutfit() {
    const order: Array<"uniform" | "casual" | "maid"> = ["uniform", "casual", "maid"];
    const cur = activeAdoption?.roomState?.outfit || "uniform";
    const next = order[(order.indexOf(cur) + 1) % order.length];
    void triggerInteract("outfit", { outfit: next });
  }

  function handlePetStartDrag() {
    const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") {
      void invoke("start_window_drag").catch(() => {});
    }
  }

  async function handleDemoInvite() {
    const qq = (inputQq || "").trim() || "100861234";
    setInputQq(qq);
    setAuthErr("");
    setAuthBusy(true);
    try {
      const res = await fetch("/api/bot/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ qq, nickname: `群友${qq.slice(-4)}`, demo: true }),
      });
      const data = await res.json();
      if (!data.ok) {
        setAuthErr(data.error || "生成邀请码失败");
      } else {
        setInputCode(data.code);
        setDemoReply(data.replyText);
        if (authTab === "login") {
          setAuthTab(data.alreadyAdopted && data.hasPassword ? "reset" : "register");
        }
      }
    } catch {
      setAuthErr("请求本地邀请服务失败");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthErr("");

    const qq = inputQq.trim();
    if (!/^\d{5,15}$/.test(qq)) {
      setAuthErr("请输入正确的 QQ 号（5-15 位数字）");
      return;
    }

    if (authTab === "register" || authTab === "reset") {
      if (inputPassword.length < 6 || inputPassword.length > 32) {
        setAuthErr("自设密码长度需在 6～32 位之间（切勿使用真实 QQ 密码）");
        return;
      }
      if (inputPassword !== inputConfirmPassword) {
        setAuthErr("两次输入的密码不一致，请检查一下");
        return;
      }
      if (!inputCode.trim()) {
        setAuthErr("请先在群里 @桐乃 领养桐乃 获取一次性邀请码");
        return;
      }
    } else if (!inputPassword) {
      setAuthErr("请输入你设置的本站密码");
      return;
    }

    const endpoint =
      authTab === "login"
        ? "/api/auth/login"
        : authTab === "reset"
          ? "/api/auth/reset"
          : "/api/auth/register";

    const payload =
      authTab === "login"
        ? { qq, password: inputPassword }
        : { qq, password: inputPassword, code: inputCode.trim() };

    setAuthBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) {
        setAuthErr(data.error || "操作失败，请重试");
        if (data.alreadyRegistered && authTab === "register") {
          setAuthTab("login");
        } else if (data.needsPasswordSetup && authTab === "login") {
          setAuthTab("reset");
        }
        return;
      }
      try {
        window.localStorage.setItem("kirino_has_account", "1");
      } catch {}
      clearCurrentChat();
      setAuthenticated(true);
      setInputPassword("");
      setInputConfirmPassword("");
      setInputCode("");
      setDemoReply("");
      setMyAdoption(data.adoption);
      setViewingAdoption(data.adoption);
      setEvents(data.events || []);
      if (Array.isArray(data.outfits)) setOutfits(data.outfits);
      if (Array.isArray(data.badgeCatalog)) setBadgeCatalog(data.badgeCatalog);
      onServerAdminStatus(Boolean(data.isAdmin));
      pushBadgeToasts(data.newBadges, data.badgeCatalog);
      await syncVrmForAdoption(data.adoption);
      reactTo("happy", "greeting.vrma");
      showBubble(
        authTab === "reset"
          ? "好啦，新密码已经帮你记好咯！下次直接用 QQ 号和自设密码进屋就行，别再忘啦！"
          : data.isNew
            ? "哼，勉为其难让你进我的房间吧！以后直接用 QQ 号和你刚设的密码就能回来找我，别乱翻我书架上的收藏哦！"
            : "欢迎回来！今天也记得陪我聊聊《梅露露》和甜点哦！"
      );
    } catch {
      setAuthErr("网络异常，请重试");
    } finally {
      setAuthBusy(false);
    }
  }

  function clearCurrentChat() {
    lastChatUserMsgRef.current = "";
    recordedChatReplyRef.current = "";
    setChatInput("");
    bot.setMessageList([]);
  }

  async function handleLogout() {
    clearCurrentChat();
    roomRef.current++;
    viewer?.cancelPendingVrm();
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setAuthenticated(false);
    setAuthTab("login");
    setAuthErr("");
    setMyAdoption(null);
    setViewingAdoption(null);
    setIsVisiting(false);
    setDrawerMode(null);
    setShowRoomPanel(false);
    setShowFeedbackModal(false);
    setFeedbackContent("");
    setFeedbackErr("");
    setSpeechText("");
  }

  function handleOpenFeedback() {
    setDrawerMode(null);
    setShowRoomPanel(false);
    setShowMobileStats(false);
    setShowMobileMenu(false);
    setFeedbackErr("");
    setShowFeedbackModal(true);
  }

  async function handleSubmitFeedback(e: React.FormEvent) {
    e.preventDefault();
    if (feedbackBusy || feedbackInFlightRef.current) return;
    const clean = feedbackContent.trim();
    if (!clean) {
      setFeedbackErr("请先填写想要反馈的内容哦");
      return;
    }
    if (clean.length > 300) {
      setFeedbackErr("反馈内容请控制在 300 字以内");
      return;
    }
    const viewport =
      typeof window !== "undefined"
        ? `${window.innerWidth}x${window.innerHeight}`
        : "unknown";
    feedbackInFlightRef.current = true;
    setFeedbackBusy(true);
    setFeedbackErr("");
    try {
      const res = await fetch("/api/kirino/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: feedbackCategory,
          content: clean,
          viewport,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFeedbackErr(data.error || "提交失败，请稍后再试");
        return;
      }
      setFeedbackContent("");
      setFeedbackErr("");
      setShowFeedbackModal(false);
      reactTo("happy");
      showBubble("收到你的反馈啦！我已经帮你直传给服务器记下来了，感谢你的建议～", "interact", 6500);
    } catch {
      setFeedbackErr("网络异常，请稍后再试");
    } finally {
      feedbackInFlightRef.current = false;
      setFeedbackBusy(false);
    }
  }

  function handleCycleCamera() {
    const next = cameraMode === "room" ? "closeup" : "room";
    setCameraMode(next);
    viewer?.setCameraPreset(next);
  }

  function handleCycleTimeMood() {
    const nextIdx = (timeMoodIdx + 1) % TIME_MOODS.length;
    setTimeMoodIdx(nextIdx);
    viewer?.setTimeAtmosphere(TIME_MOODS[nextIdx].mode);
  }

  function handleSelectTimeMood(idx: number) {
    setTimeMoodIdx(idx);
    viewer?.setTimeAtmosphere(TIME_MOODS[idx].mode);
  }

  function handleSelectRoomView(
    preset: "room" | "closeup" | "focus_desk_window" | "focus_bed_coffee" | "focus_closet",
  ) {
    if (preset === "room" || preset === "closeup") {
      setCameraMode(preset);
    }
    viewer?.setCameraPreset(preset);
  }

  async function handleOpenPlaza() {
    setDrawerMode("plaza");
    try {
      const res = await fetch("/api/plaza");
      const data = await res.json();
      if (data.ok && Array.isArray(data.rooms)) {
        setPlazaRooms(data.rooms);
      }
    } catch (e) {
      console.error("load plaza failed", e);
    }
  }

  async function handleVisitFriend(targetQq: string) {
    if (myAdoption && targetQq === myAdoption.qq) {
      handleBackHome();
      return;
    }
    const room = ++roomRef.current;
    try {
      const res = await fetch(`/api/space/${targetQq}`);
      const data = await res.json();
      if (room !== roomRef.current) return;
      if (!data.ok) {
        showBubble(data.error || "无法进入该房间");
        return;
      }
      setViewingAdoption(data.adoption);
      setEvents(data.events || []);
      setIsVisiting(true);
      setDrawerMode(null);
      await syncVrmForAdoption(data.adoption);
      if (room !== roomRef.current) return;
      reactTo("happy", "greeting.vrma");
      showBubble(`欢迎参观 ${data.adoption.nickname} 的桐乃小屋！`);
    } catch {
      showBubble("串门失败，稍后再试");
    }
  }

  async function handleVisitSayHi() {
    if (!viewingAdoption) return;
    const room = roomRef.current;
    try {
      const res = await fetch(`/api/space/${viewingAdoption.qq}/visit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "来串门给桐乃打了招呼！" }),
      });
      const data = await res.json();
      if (room !== roomRef.current) return;
      if (data.ok) {
        if (data.events) setEvents(data.events);
        if (data.expression || data.vrma) reactTo(data.expression || "happy", data.vrma);
        showBubble(data.reply || "欢迎串门！");
      }
    } catch {
      showBubble("打招呼失败啦");
    }
  }

  async function handleBackHome() {
    if (!myAdoption) return;
    const room = ++roomRef.current;
    setIsVisiting(false);
    setViewingAdoption(myAdoption);
    setDrawerMode(null);
    await syncVrmForAdoption(myAdoption);
    if (room !== roomRef.current) return;
    reactTo("neutral");
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => {
        if (room !== roomRef.current) return;
        if (d.adoption) {
          setMyAdoption(d.adoption);
          setViewingAdoption(d.adoption);
        }
        if (d.events) setEvents(d.events);
      })
      .catch(() => {});
    showBubble("回到自己的小屋啦！");
  }

  async function handleTakePhoto() {
    if (!viewer) return;
    setPhotoFlash(true);
    setTimeout(() => setPhotoFlash(false), 260);
    viewer.getScreenshotBlob((blob) => {
      if (!blob) return;
      const img = new Image();
      const objUrl = URL.createObjectURL(blob);
      img.onload = () => {
        const pad = 28;
        const bottomPad = 96;
        const targetW = 960;
        const ratio = img.height / Math.max(1, img.width);
        const targetH = Math.round(targetW * ratio);
        const canvas = document.createElement("canvas");
        canvas.width = targetW + pad * 2;
        canvas.height = targetH + pad + bottomPad;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#fffdf9";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, pad, pad, targetW, targetH);
          ctx.strokeStyle = "#f2dfe8";
          ctx.lineWidth = 2;
          ctx.strokeRect(pad, pad, targetW, targetH);
          ctx.fillStyle = "#c94b83";
          ctx.font = "bold 26px sans-serif";
          const ownerLabel = activeAdoption?.nickname
            ? `${activeAdoption.nickname} 的桐乃小屋`
            : "高坂桐乃的小屋";
          ctx.fillText(`🌸 ${ownerLabel}`, pad + 8, targetH + pad + 44);
          ctx.fillStyle = "#8a7a85";
          ctx.font = "18px sans-serif";
          const nowStr = formatTime(Date.now());
          ctx.fillText(`Kirino Space · ${nowStr}`, pad + 8, targetH + pad + 76);
          setPhotoDataUrl(canvas.toDataURL("image/png"));
          setDrawerMode("photo");
        }
        URL.revokeObjectURL(objUrl);
      };
      img.src = objUrl;
    });
    if (!isVisiting) {
      triggerInteract("photo_badge");
    }
  }

  return (
    <>
      {/* Camera shutter flash */}
      {photoFlash && (
        <div className="pointer-events-none fixed inset-0 z-50 bg-white/85 transition-opacity duration-200" />
      )}

      {/* Top HUD: Desktop Full Bar + Mobile 1-Row Compact Bar (hidden in pet mode) */}
      {!petMode && authenticated && activeAdoption && (
        <>
          {/* Mobile 1-Row Airy Top Bar (< 768px) */}
          <div className="pointer-events-none fixed top-2.5 left-2.5 right-2.5 z-20 flex items-center justify-between gap-1.5 md:hidden">
            <div className="pointer-events-auto flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onSecretAdminTap}
                className="max-w-[122px] truncate rounded-full bg-white/90 px-2.5 py-1.5 text-[11px] font-bold text-pink-600 shadow-sm ring-1 ring-pink-200/80 backdrop-blur-md"
                title="桐乃小屋"
              >
                🏠 {activeAdoption.nickname}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMobileStats((v) => !v);
                  setShowMobileMenu(false);
                }}
                className="shrink-0 rounded-full bg-white/90 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md"
              >
                💗<span className="font-bold text-pink-600">{activeAdoption.affection}</span>
                {!isVisiting && typeof activeAdoption.coins === "number" && (
                  <>
                    <span className="mx-1 text-slate-300">·</span>
                    🪙<span className="font-bold text-amber-600">{activeAdoption.coins}</span>
                  </>
                )}
                <span className="ml-0.5 text-[9px] text-slate-400">▾</span>
              </button>
            </div>

            <div className="pointer-events-auto flex shrink-0 items-center gap-1">
              {!isVisiting && (
                <button
                  onClick={() => {
                    setDrawerMode(drawerMode === "outfits" ? null : "outfits");
                    setShowMobileMenu(false);
                    setShowMobileStats(false);
                  }}
                  className="rounded-full bg-white/90 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md"
                >
                  👗
                </button>
              )}
              <button
                onClick={handleCycleCamera}
                className="rounded-full bg-white/90 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md"
                title={cameraMode === "room" ? "近看桐乃" : "小屋全景"}
              >
                📷
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMobileMenu((v) => !v);
                  setShowMobileStats(false);
                }}
                className={clsx(
                  "rounded-full px-2.5 py-1.5 text-[11px] font-bold shadow-sm backdrop-blur-md transition",
                  showMobileMenu
                    ? "bg-pink-500 text-white"
                    : "bg-white/90 text-slate-700 ring-1 ring-white/80"
                )}
              >
                ⋯ 更多
              </button>
            </div>
          </div>

          {/* Mobile Stats Popover */}
          {showMobileStats && (
            <div className="fixed top-12 left-2.5 z-30 w-64 rounded-2xl border border-pink-100 bg-white/95 p-3 shadow-xl backdrop-blur-md md:hidden">
              <div className="mb-2 flex items-center justify-between text-xs font-bold text-pink-600">
                <span>🏠 {activeAdoption.nickname} 的桐乃小屋</span>
                <button
                  onClick={() => setShowMobileStats(false)}
                  className="text-[11px] text-slate-400"
                >
                  收起
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-xs text-slate-700">
                <div className="rounded-xl bg-pink-50/70 px-2.5 py-1.5">
                  💗 亲近 <strong className="text-pink-600">{activeAdoption.affection}/100</strong>
                </div>
                <div className="rounded-xl bg-amber-50/70 px-2.5 py-1.5">
                  ✨ 心情 <strong className="text-amber-600">{activeAdoption.mood}</strong>
                </div>
                <div className="rounded-xl bg-sky-50/70 px-2.5 py-1.5">
                  ⚡ 精力 <strong className="text-sky-600">{activeAdoption.energy}</strong>
                </div>
                <div className="rounded-xl bg-orange-50/70 px-2.5 py-1.5">
                  🍰 饱食 <strong className="text-orange-500">{activeAdoption.hunger}</strong>
                </div>
                {!isVisiting && typeof activeAdoption.coins === "number" && (
                  <div className="col-span-2 rounded-xl bg-amber-50/80 px-2.5 py-1.5">
                    🪙 零花钱 <strong className="text-amber-600">{activeAdoption.coins}</strong>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Mobile More Menu Popover */}
          {showMobileMenu && (
            <div className="fixed top-12 right-2.5 z-30 w-48 rounded-2xl border border-pink-100 bg-white/95 p-2 shadow-xl backdrop-blur-md md:hidden">
              <div className="grid grid-cols-1 gap-1 text-xs font-semibold text-slate-700">
                <button
                  onClick={() => {
                    handleCycleCamera();
                    setShowMobileMenu(false);
                  }}
                  className="flex items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  <span>📷 {cameraMode === "room" ? "近看桐乃" : "小屋全景"}</span>
                </button>
                <button
                  onClick={() => {
                    handleCycleTimeMood();
                  }}
                  className="flex items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  <span>{TIME_MOODS[timeMoodIdx].label}</span>
                  <span className="text-[10px] text-slate-400">切换</span>
                </button>
                <button
                  onClick={() => {
                    handleTakePhoto();
                    setShowMobileMenu(false);
                  }}
                  className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  📸 拍立得拍照
                </button>
                <button
                  onClick={() => {
                    handleOpenPlaza();
                    setShowMobileMenu(false);
                  }}
                  className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  🚪 串门广场
                </button>
                <button
                  onClick={() => {
                    setDrawerMode(drawerMode === "events" ? null : "events");
                    setShowMobileMenu(false);
                  }}
                  className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  📖 小屋回忆与徽章
                </button>
                <button
                  onClick={() => {
                    setShowRoomPanel((v) => !v);
                    setShowMobileMenu(false);
                  }}
                  className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  🛋️ 房间陈设与灯光
                </button>
                <button
                  onClick={() => handleOpenByokModal("")}
                  className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  🔑 API 档位（{isByokReady(byokCfg) ? "自带" : "官方"}）
                </button>
                {onTogglePetMode && (
                  <button
                    onClick={() => {
                      setShowMobileMenu(false);
                      onTogglePetMode(true);
                    }}
                    className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                  >
                    🐾 切换桌宠模式
                  </button>
                )}
                <button
                  onClick={handleOpenFeedback}
                  className="rounded-xl px-3 py-2 text-left hover:bg-pink-50"
                >
                  📝 意见反馈
                </button>
                {isAdminMode && (
                  <button
                    onClick={() => {
                      onToggleAdminTools();
                      setShowMobileMenu(false);
                    }}
                    className="rounded-xl bg-slate-800 px-3 py-2 text-left text-white"
                  >
                    ⚙️ 管理员设置
                  </button>
                )}
                <button
                  onClick={() => {
                    setShowMobileMenu(false);
                    handleLogout();
                  }}
                  className="rounded-xl px-3 py-2 text-left text-rose-600 hover:bg-rose-50"
                >
                  退出登录
                </button>
              </div>
            </div>
          )}

          {/* Desktop Full Top Bar (>= 768px) */}
          <div className="pointer-events-none fixed top-3 left-3 right-3 z-20 hidden flex-wrap items-start justify-between gap-2 md:flex">
            {/* Left: Owner + 5 companion stats */}
            <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onSecretAdminTap}
                className="rounded-full bg-white/85 px-3.5 py-1.5 text-xs font-bold text-pink-600 shadow-sm ring-1 ring-pink-200/80 backdrop-blur-md transition hover:bg-white"
                title="桐乃小屋"
              >
                🏠 {activeAdoption.nickname} 的桐乃小屋
              </button>
              <div className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md">
                💗 亲近 <span className="font-bold text-pink-600">{activeAdoption.affection}/100</span>
              </div>
              <div className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md">
                ✨ 心情 <span className="font-bold text-amber-600">{activeAdoption.mood}</span>
              </div>
              <div className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md">
                ⚡ 精力 <span className="font-bold text-sky-600">{activeAdoption.energy}</span>
              </div>
              <div className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md">
                🍰 饱食 <span className="font-bold text-orange-500">{activeAdoption.hunger}</span>
              </div>
              {!isVisiting && typeof activeAdoption.coins === "number" && (
                <div className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md">
                  🪙 零花钱 <span className="font-bold text-amber-600">{activeAdoption.coins}</span>
                </div>
              )}
            </div>

            {/* Right: Feature buttons */}
            <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
              <button
                onClick={handleCycleCamera}
                className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
              >
                📷 {cameraMode === "room" ? "近看桐乃" : "小屋全景"}
              </button>
              <button
                onClick={handleCycleTimeMood}
                className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
                title="切换房间时间氛围"
              >
                {TIME_MOODS[timeMoodIdx].label}
              </button>
              <button
                onClick={() => {
                  setShowRoomPanel((v) => !v);
                  setDrawerMode(null);
                }}
                className={clsx(
                  "rounded-full px-3 py-1.5 text-xs font-semibold shadow-sm ring-1 backdrop-blur-md transition",
                  showRoomPanel
                    ? "bg-pink-500 text-white ring-pink-300"
                    : "bg-white/85 text-slate-700 ring-white/80 hover:bg-pink-50 hover:text-pink-600"
                )}
                title="台灯 / 窗帘 / 电脑亮屏 / 天色 / 机位"
              >
                🛋️ 陈设
              </button>
              <button
                onClick={handleTakePhoto}
                className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
              >
                📸 拍照
              </button>
              <button
                onClick={handleOpenPlaza}
                className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
              >
                🚪 串门广场
              </button>
              {!isVisiting && (
                <button
                  onClick={() => setDrawerMode(drawerMode === "outfits" ? null : "outfits")}
                  className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
                >
                  👗 换装
                </button>
              )}
              <button
                onClick={() => setDrawerMode(drawerMode === "events" ? null : "events")}
                className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
              >
                📖 回忆
              </button>
              <button
                onClick={() => handleOpenByokModal("")}
                className={clsx(
                  "rounded-full px-3 py-1.5 text-xs font-semibold shadow-sm ring-1 backdrop-blur-md transition",
                  isByokReady(byokCfg)
                    ? "bg-emerald-500/90 text-white ring-emerald-300"
                    : "bg-white/85 text-slate-700 ring-white/80 hover:bg-pink-50 hover:text-pink-600"
                )}
                title="切换官方托管 / 自带 API（Key 仅存本机）"
              >
                🔑 {isByokReady(byokCfg) ? "自带API" : "API"}
              </button>
              {onTogglePetMode && (
                <button
                  onClick={() => onTogglePetMode(true)}
                  className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
                  title="切换透明背景桌宠模式"
                >
                  🐾 桌宠
                </button>
              )}
              <button
                onClick={handleOpenFeedback}
                className="rounded-full bg-white/85 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-white/80 backdrop-blur-md transition hover:bg-pink-50 hover:text-pink-600"
              >
                📝 反馈
              </button>
              {isAdminMode && (
                <button
                  onClick={onToggleAdminTools}
                  className={clsx(
                    "rounded-full px-3 py-1.5 text-xs font-semibold shadow-sm backdrop-blur-md transition",
                    showAdminTools
                      ? "bg-slate-800 text-amber-300"
                      : "bg-slate-800/75 text-white hover:bg-slate-800"
                  )}
                >
                  ⚙️ 管理员
                </button>
              )}
              <button
                onClick={handleLogout}
                className="rounded-full bg-white/75 px-3 py-1.5 text-xs font-semibold text-slate-500 shadow-sm ring-1 ring-white/70 backdrop-blur-md transition hover:bg-rose-50 hover:text-rose-600"
              >
                退出
              </button>
            </div>
          </div>
        </>
      )}

      {/* Room v2 Lighting, Curtain, PC Screen, Sky & View Controls Popover */}
      {!petMode && authenticated && activeAdoption && showRoomPanel && (
        <div className="fixed top-12 right-2.5 z-30 w-[min(300px,calc(100vw-20px))] rounded-2xl border border-pink-100 bg-white/95 p-3 shadow-xl backdrop-blur-md md:top-14 md:right-3">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-xs font-extrabold text-slate-800">🛋️ 房间陈设与灯光</span>
            <button
              type="button"
              onClick={() => setShowRoomPanel(false)}
              className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500 hover:bg-slate-200"
            >
              收起
            </button>
          </div>

          <div className="grid grid-cols-1 gap-1.5 text-xs">
            <button
              type="button"
              disabled={isVisiting}
              onClick={() => triggerInteract("lamp")}
              className="flex items-center justify-between rounded-xl bg-amber-50/75 px-3 py-2 font-semibold text-slate-700 transition hover:bg-amber-100/80 disabled:opacity-60"
            >
              <span>💡 台灯暖光</span>
              <span
                className={clsx(
                  "rounded-full px-2 py-0.5 text-[10px] font-bold",
                  activeAdoption.roomState.lampOn
                    ? "bg-amber-400 text-white"
                    : "bg-slate-200 text-slate-500"
                )}
              >
                {activeAdoption.roomState.lampOn ? "已开" : "已关"}
              </span>
            </button>

            <button
              type="button"
              disabled={isVisiting}
              onClick={() => triggerInteract("curtain")}
              className="flex items-center justify-between rounded-xl bg-pink-50/75 px-3 py-2 font-semibold text-slate-700 transition hover:bg-pink-100/80 disabled:opacity-60"
            >
              <span>🪟 双扇窗帘</span>
              <span
                className={clsx(
                  "rounded-full px-2 py-0.5 text-[10px] font-bold",
                  activeAdoption.roomState.curtainOpen
                    ? "bg-pink-500 text-white"
                    : "bg-slate-200 text-slate-500"
                )}
              >
                {activeAdoption.roomState.curtainOpen ? "拉开" : "合上"}
              </span>
            </button>

            <button
              type="button"
              disabled={isVisiting}
              onClick={() => triggerInteract("pc")}
              className="flex items-center justify-between rounded-xl bg-sky-50/75 px-3 py-2 font-semibold text-slate-700 transition hover:bg-sky-100/80 disabled:opacity-60"
            >
              <span>🖥️ 电脑亮屏</span>
              <span
                className={clsx(
                  "rounded-full px-2 py-0.5 text-[10px] font-bold",
                  activeAdoption.roomState.tvOn
                    ? "bg-sky-500 text-white"
                    : "bg-slate-200 text-slate-500"
                )}
              >
                {activeAdoption.roomState.tvOn ? "《梅露露》桌面" : "已熄屏"}
              </span>
            </button>
          </div>

          <div className="mt-2.5 border-t border-pink-100 pt-2">
            <div className="mb-1.5 text-[11px] font-bold text-slate-500">🌤️ 窗外天色</div>
            <div className="flex flex-wrap gap-1">
              {TIME_MOODS.map((m, idx) => (
                <button
                  key={m.mode}
                  type="button"
                  onClick={() => handleSelectTimeMood(idx)}
                  className={clsx(
                    "rounded-full px-2 py-1 text-[11px] font-semibold transition",
                    timeMoodIdx === idx
                      ? "bg-pink-500 text-white shadow-sm"
                      : "bg-slate-100 text-slate-600 hover:bg-pink-50 hover:text-pink-600"
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-2.5 border-t border-pink-100 pt-2">
            <div className="mb-1.5 text-[11px] font-bold text-slate-500">🎥 房间视角</div>
            <div className="flex flex-wrap gap-1">
              {ROOM_VIEW_PRESETS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => handleSelectRoomView(v.id)}
                  className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition hover:bg-pink-50 hover:text-pink-600"
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Visitor Banner */}
      {!petMode && authenticated && isVisiting && viewingAdoption && (
        <div className="fixed top-16 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded-full bg-pink-600/90 px-4 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md">
          <span>正在参观 {viewingAdoption.nickname} 的小屋</span>
          <button
            onClick={handleVisitSayHi}
            className="rounded-full bg-white px-3 py-1 text-pink-600 shadow-sm transition hover:bg-pink-50"
          >
            👋 打个招呼
          </button>
          <button
            onClick={handleBackHome}
            className="rounded-full bg-pink-800/70 px-3 py-1 text-white transition hover:bg-pink-800"
          >
            回自己家
          </button>
        </div>
      )}

      {/* Blue Archive-style Overhead Anime Emotion Sticker (3D-tracked beside Kirino's head) */}
      {authenticated && emotionSticker && stickerPos.visible && !speechText && (
        <div
          key={emotionSticker.id}
          style={{ left: `${Math.round(stickerPos.left)}px`, top: `${Math.round(stickerPos.top)}px` }}
          className="pointer-events-none fixed z-20 animate-bounce"
        >
          <div
            className={clsx(
              "flex items-center gap-1 rounded-full border-2 px-3 py-1 text-xs font-extrabold shadow-lg backdrop-blur-md",
              emotionSticker.tone
            )}
          >
            <span className="text-sm leading-none">{emotionSticker.icon}</span>
            <span>{emotionSticker.label}</span>
          </div>
        </div>
      )}

      {/* Adaptive Manga Speech Bubble (3D-tracked beside Kirino with comic tail) */}
      {authenticated && speechText && bubbleLayout.visible && (
        <div
          ref={bubbleRef}
          data-pet-interactive="true"
          style={{
            left: `${Math.round(bubbleLayout.left)}px`,
            top: `${Math.round(bubbleLayout.top)}px`,
          }}
          className={clsx(
            "pointer-events-auto fixed z-20 transition-[left,top] duration-75 ease-out",
            petMode
              ? "max-w-[min(256px,calc(100vw-20px))]"
              : "max-w-[min(280px,78vw)] sm:max-w-[min(340px,42vw)]"
          )}
        >
          <div
            className={clsx(
              "relative rounded-[20px] border-[2.5px] border-slate-800 bg-[#fffdf8]/95 text-left shadow-[4px_4px_0_rgba(244,114,182,0.55)] backdrop-blur-md",
              petMode ? "px-3 py-2" : "px-4 py-3"
            )}
          >
            {/* Comic Speaker Pill */}
            <div className="mb-1 flex items-center gap-1.5">
              <span className="inline-block rounded-full bg-pink-500 px-2 py-0.5 text-[10px] font-extrabold tracking-wide text-white">
                高坂桐乃
              </span>
              {speechSource === "chat" && chatProcessing && (
                <span className="text-[10px] font-bold text-pink-500">思考中…</span>
              )}
              {emotionSticker && (
                <span className="text-xs leading-none">{emotionSticker.icon}</span>
              )}
            </div>

            <div
              className={clsx(
                "overflow-y-auto font-semibold leading-relaxed text-slate-800",
                petMode ? "max-h-20 text-xs" : "max-h-36 text-[13px]"
              )}
            >
              {speechText}
            </div>

            {/* Manga Tail pointing Left */}
            {bubbleLayout.tail === "left" && (
              <svg
                width="16"
                height="20"
                viewBox="0 0 16 20"
                style={{ top: `${Math.round(bubbleLayout.tailOffset)}px` }}
                className="absolute -left-[14px]"
              >
                <path
                  d="M15 2 L2 10 L15 18"
                  fill="#fffdf8"
                  stroke="#1e293b"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
                <path d="M14.5 3.5 L14.5 16.5" stroke="#fffdf8" strokeWidth="3" />
              </svg>
            )}

            {/* Manga Tail pointing Right */}
            {bubbleLayout.tail === "right" && (
              <svg
                width="16"
                height="20"
                viewBox="0 0 16 20"
                style={{ top: `${Math.round(bubbleLayout.tailOffset)}px` }}
                className="absolute -right-[14px]"
              >
                <path
                  d="M1 2 L14 10 L1 18"
                  fill="#fffdf8"
                  stroke="#1e293b"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
                <path d="M1.5 3.5 L1.5 16.5" stroke="#fffdf8" strokeWidth="3" />
              </svg>
            )}

            {/* Manga Tail pointing Down (Mobile portrait above head) */}
            {bubbleLayout.tail === "bottom" && (
              <svg
                width="22"
                height="16"
                viewBox="0 0 22 16"
                style={{ left: `${Math.round(bubbleLayout.tailOffset)}px` }}
                className="absolute -bottom-[14px]"
              >
                <path
                  d="M2 1 L11 14 L20 1"
                  fill="#fffdf8"
                  stroke="#1e293b"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
                <path d="M3.5 1.5 L18.5 1.5" stroke="#fffdf8" strokeWidth="3" />
              </svg>
            )}
          </div>
        </div>
      )}

      {/* Desktop Pet Minimal Floating HUD (?mode=pet) */}
      {petMode && authenticated && activeAdoption && (
        <div className="pointer-events-none fixed bottom-2.5 left-0 right-0 z-30 flex flex-col items-center gap-1.5 px-2">
          {petPoseMenu && (
            <div
              data-pet-interactive="true"
              className="pointer-events-auto flex max-w-[calc(100vw-20px)] flex-wrap justify-center gap-1 rounded-2xl border border-pink-200/80 bg-white/95 px-2 py-1.5 shadow-lg backdrop-blur-md"
            >
              {POSE_ACTIONS.slice(0, 6).map((pose) => (
                <button
                  key={pose.id}
                  onClick={() => {
                    reactTo(pose.expression, pose.file);
                    setPetPoseMenu(false);
                  }}
                  className="rounded-full bg-pink-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-pink-500 hover:text-white"
                >
                  {pose.label}
                </button>
              ))}
            </div>
          )}

          {showChatBar && (
            <div
              data-pet-interactive="true"
              className="pointer-events-auto w-full max-w-[340px] rounded-2xl border border-pink-200/90 bg-white/95 p-2 shadow-xl backdrop-blur-md"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  maxLength={120}
                  value={chatInput}
                  disabled={chatProcessing}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) handleSendChat();
                  }}
                  placeholder={isByokReady(byokCfg) ? "自带API对话…" : "跟桐乃聊两句…"}
                  className="min-w-0 flex-1 rounded-xl border border-pink-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-pink-400 focus:outline-none"
                />
                <button
                  disabled={chatProcessing || !chatInput.trim()}
                  onClick={() => handleSendChat()}
                  className="shrink-0 rounded-xl bg-pink-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-pink-600 disabled:opacity-50"
                >
                  {chatProcessing ? "…" : "发送"}
                </button>
              </div>
            </div>
          )}

          <div
            data-pet-interactive="true"
            className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/90 bg-white/95 px-2 py-1 shadow-xl backdrop-blur-md"
          >
            <button
              type="button"
              onMouseDown={handlePetStartDrag}
              title="按住拖动窗口"
              className="cursor-move rounded-full px-1.5 py-1 text-xs text-slate-500 hover:bg-slate-100"
            >
              ⠿
            </button>
            <button
              type="button"
              onClick={() => {
                setShowChatBar((v) => !v);
                setPetPoseMenu(false);
              }}
              title="聊两句"
              className={clsx(
                "rounded-full px-2 py-1 text-xs font-bold transition",
                showChatBar ? "bg-pink-500 text-white" : "hover:bg-pink-100"
              )}
            >
              💬
            </button>
            <button
              type="button"
              onClick={handleCyclePetOutfit}
              title="切换穿搭（校服/私服/女仆）"
              className="rounded-full px-2 py-1 text-xs hover:bg-pink-100"
            >
              👗
            </button>
            <button
              type="button"
              onClick={() => {
                setPetPoseMenu((v) => !v);
                setShowChatBar(false);
              }}
              title="切换动作"
              className={clsx(
                "rounded-full px-2 py-1 text-xs transition",
                petPoseMenu ? "bg-sky-500 text-white" : "hover:bg-sky-100"
              )}
            >
              🎭
            </button>
            <button
              type="button"
              onClick={() => triggerInteract("feed")}
              title="投喂甜点 (-35)"
              className="rounded-full px-2 py-1 text-xs hover:bg-amber-100"
            >
              🍰
            </button>
            <button
              type="button"
              disabled={visionBusy}
              onClick={handleLookAtScreen}
              title="看看我屏幕（仅自带 API 档可用，截图不传云端）"
              className={clsx(
                "rounded-full px-2 py-1 text-xs transition",
                isByokVisionReady(byokCfg) ? "hover:bg-purple-100" : "opacity-55 hover:bg-slate-100"
              )}
            >
              {visionBusy ? "⏳" : "👀"}
            </button>
            {isKirinoPetShell() && (
              <button
                type="button"
                onClick={() => handleSetWindowLayer(windowLayer === "top" ? "bottom" : "top")}
                title={
                  windowLayer === "top"
                    ? "当前置顶（点击切到沉底）"
                    : windowLayer === "bottom"
                      ? "当前沉底（点击切回置顶）"
                      : "当前普通层级（点击切到置顶）"
                }
                className={clsx(
                  "rounded-full px-1.5 py-1 text-xs transition",
                  windowLayer === "bottom"
                    ? "bg-sky-500/90 text-white"
                    : windowLayer === "top"
                      ? "bg-pink-100 text-pink-700"
                      : "hover:bg-slate-100"
                )}
              >
                {windowLayer === "bottom" ? "⬇️" : "📌"}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleOpenByokModal("")}
              title={isByokReady(byokCfg) ? "桌宠与 API 设置（当前：自带 API）" : "桌宠与 API 设置（当前：官方托管）"}
              className={clsx(
                "rounded-full px-2 py-1 text-xs transition",
                isByokReady(byokCfg) ? "bg-emerald-500/90 text-white" : "hover:bg-slate-100"
              )}
            >
              ⚙️
            </button>
            {onTogglePetMode && (
              <button
                type="button"
                onClick={() => onTogglePetMode(false)}
                title="展开完整房间 v2"
                className="rounded-full bg-pink-50 px-2 py-1 text-xs font-bold text-pink-600 hover:bg-pink-500 hover:text-white"
              >
                🏠
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bottom Action Dock (full room mode) */}
      {!petMode && authenticated && activeAdoption && !isVisiting && (
        <div className="pointer-events-none fixed bottom-2.5 left-0 right-0 z-20 flex flex-col items-center gap-1.5 px-2.5 sm:bottom-3 sm:gap-2 sm:px-3">
          <div className="hidden rounded-full bg-white/75 px-3.5 py-1 text-[11px] font-medium text-slate-600 backdrop-blur-sm md:block">
            拖动可环绕小屋 · 点桐乃头/脸/身有不同反应 · 点台灯/窗帘/电脑亮屏/隐藏柜/书架/CD架也能互动
          </div>

          {/* Expandable Pose / VRMA Bar */}
          {showPoseBar && (
            <div className="pointer-events-auto max-w-[calc(100vw-20px)] rounded-2xl border border-white/80 bg-white/95 px-2.5 py-2 shadow-lg backdrop-blur-md">
              <div role="group" aria-label="表情" className="flex justify-center gap-1 border-b border-pink-100 pb-1.5 sm:gap-2">
                {FACE_ACTIONS.map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => reactTo(key)}
                    className="rounded-full px-1.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 focus-visible:ring-2 focus-visible:ring-rose-400 sm:px-3"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="动作" className="mt-1.5 flex gap-1.5 overflow-x-auto sm:max-w-3xl sm:flex-wrap sm:justify-center">
                {POSE_ACTIONS.map((pose) => (
                  <button
                    key={pose.id}
                    onClick={() => reactTo(pose.expression, pose.file)}
                    className="shrink-0 whitespace-nowrap rounded-full bg-pink-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-pink-500 hover:text-white"
                  >
                    {pose.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Expandable Real DeepSeek Chat Bar */}
          {showChatBar && (
            <div className="pointer-events-auto w-full max-w-2xl rounded-2xl border border-pink-200/80 bg-white/95 p-2 shadow-xl backdrop-blur-md sm:p-2.5">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <input
                  type="text"
                  maxLength={120}
                  value={chatInput}
                  disabled={chatProcessing}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      handleSendChat();
                    }
                  }}
                  placeholder="跟桐乃聊点什么…"
                  className="min-w-0 flex-1 rounded-xl border border-pink-200 bg-white px-3 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-pink-400 focus:outline-none sm:px-3.5 sm:py-2"
                />
                <button
                  disabled={chatProcessing || !chatInput.trim()}
                  onClick={() => handleSendChat()}
                  className="shrink-0 rounded-xl bg-pink-500 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-pink-600 disabled:opacity-50 sm:px-4 sm:py-2"
                >
                  {chatProcessing ? "…" : "发送"}
                </button>
                <button
                  disabled={chatProcessing}
                  onClick={() =>
                    handleSendChat(RANDOM_PROMPTS[Math.floor(Math.random() * RANDOM_PROMPTS.length)])
                  }
                  className="shrink-0 rounded-xl bg-amber-100 px-2.5 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-200 disabled:opacity-50 sm:px-3 sm:py-2"
                  title="听桐乃随口聊聊"
                >
                  🎲
                </button>
              </div>
              <div className="mt-1.5 flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5 sm:mt-2 sm:flex-wrap">
                {QUICK_CHAT_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    disabled={chatProcessing}
                    onClick={() => handleSendChat(chip.text)}
                    className="shrink-0 whitespace-nowrap rounded-full bg-pink-50 px-2.5 py-1 text-[11px] font-medium text-pink-700 transition hover:bg-pink-100 disabled:opacity-50 sm:text-xs"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Main 7-Button Companion Dock: Strictly 1 clean horizontal swipeable strip on mobile */}
          <div className="pointer-events-auto flex max-w-[calc(100vw-16px)] flex-nowrap items-center justify-start gap-1.5 overflow-x-auto rounded-full border border-white/85 bg-white/92 px-2.5 py-1.5 shadow-xl backdrop-blur-md sm:max-w-none sm:flex-wrap sm:justify-center sm:px-3 sm:py-2">
            <button
              onClick={() => triggerInteract("checkin")}
              className={clsx(
                "shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-bold transition sm:px-3.5 sm:text-xs",
                activeAdoption.checkedInToday
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-pink-500 text-white hover:bg-pink-600"
              )}
            >
              {activeAdoption.checkedInToday ? "✅ 已签" : "📅 签到"}
            </button>
            <button
              onClick={() => triggerInteract("pat", { part: "head", combo: 1 })}
              className="shrink-0 whitespace-nowrap rounded-full bg-slate-100/90 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-pink-100 hover:text-pink-700 sm:px-3.5 sm:text-xs"
            >
              🤚 摸头
            </button>
            <button
              onClick={() => triggerInteract("feed")}
              className="shrink-0 whitespace-nowrap rounded-full bg-slate-100/90 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-amber-100 hover:text-amber-800 sm:px-3.5 sm:text-xs"
            >
              🍰 投喂 <span className="ml-0.5 rounded bg-amber-200/80 px-1 py-0.5 text-[10px] font-bold text-amber-800">35</span>
            </button>
            <button
              onClick={() => triggerInteract("gift")}
              className="shrink-0 whitespace-nowrap rounded-full bg-slate-100/90 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-rose-100 hover:text-rose-700 sm:px-3.5 sm:text-xs"
            >
              🎁 送礼 <span className="ml-0.5 rounded bg-rose-200/80 px-1 py-0.5 text-[10px] font-bold text-rose-800">80</span>
            </button>
            <button
              onClick={() => {
                setShowChatBar((v) => !v);
                setShowPoseBar(false);
              }}
              className={clsx(
                "shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-semibold transition sm:px-3.5 sm:text-xs",
                showChatBar
                  ? "bg-pink-500 text-white"
                  : "bg-slate-100/90 text-slate-700 hover:bg-pink-100 hover:text-pink-700"
              )}
            >
              💬 聊两句
            </button>
            <button
              onClick={() => triggerInteract("closet")}
              className="shrink-0 whitespace-nowrap rounded-full bg-slate-100/90 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-purple-100 hover:text-purple-700 sm:px-3.5 sm:text-xs"
            >
              {activeAdoption.closetUnlocked
                ? activeAdoption.closetOpen
                  ? "🔒 收好"
                  : "✨ 收藏"
                : "🚪 隐藏柜"}
            </button>
            <button
              onClick={() => {
                setShowPoseBar((v) => !v);
                setShowChatBar(false);
              }}
              className={clsx(
                "shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-semibold transition sm:px-3.5 sm:text-xs",
                showPoseBar
                  ? "bg-sky-500 text-white"
                  : "bg-slate-100/90 text-slate-700 hover:bg-sky-100 hover:text-sky-700"
              )}
            >
              🎭 动作
            </button>
          </div>
        </div>
      )}

      {/* Right Side Drawer (Outfits / Plaza / Memories & Badges / Photo) */}
      {!petMode && authenticated && drawerMode && (
        <div className="fixed top-16 right-3 bottom-20 z-30 flex w-[min(360px,92vw)] flex-col overflow-hidden rounded-2xl border border-pink-200/80 bg-white/95 shadow-2xl backdrop-blur-lg">
          <div className="flex items-center justify-between border-b border-pink-100 px-4 py-3">
            <span className="text-sm font-bold text-slate-800">
              {drawerMode === "outfits" && "👗 桐乃衣柜（5.5 头身精模换装）"}
              {drawerMode === "plaza" && "🚪 串门广场"}
              {drawerMode === "events" && "📖 小屋回忆与成就徽章"}
              {drawerMode === "photo" && "📸 拍立得纪念照"}
            </span>
            <button
              onClick={() => setDrawerMode(null)}
              className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-200"
            >
              关闭
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {/* Outfits */}
            {drawerMode === "outfits" && (
              <div className="space-y-3">
                {(outfits.length
                  ? outfits
                  : [
                      { id: "uniform", name: "夏季水手校服", desc: "日常水手校服", vrmUrl: "/vrm/kirino_uniform.vrm", thumbUrl: "/vrm/thumb-kirino_uniform.vrm.jpg" },
                      { id: "casual", name: "时尚墨镜私服", desc: "针织背心与过膝靴", vrmUrl: "/vrm/kirino_casual.vrm", thumbUrl: "/vrm/thumb-kirino_casual.vrm.jpg" },
                      { id: "maid", name: "精品女仆装", desc: "荷叶边女仆装", vrmUrl: "/vrm/kirino_maid.vrm", thumbUrl: "/vrm/thumb-kirino_maid.vrm.jpg" },
                    ]
                ).map((o) => {
                  const isCurrent = activeAdoption?.roomState?.outfit === o.id;
                  return (
                    <div
                      key={o.id}
                      className={clsx(
                        "flex items-center gap-3 rounded-xl border p-2.5 transition",
                        isCurrent
                          ? "border-pink-400 bg-pink-50/70"
                          : "border-slate-200 bg-white hover:border-pink-200"
                      )}
                    >
                      <img
                        src={o.thumbUrl}
                        alt={o.name}
                        className="h-16 w-24 rounded-lg object-cover bg-slate-100"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold text-slate-800">{o.name}</div>
                        <div className="mt-0.5 text-xs text-slate-500">{o.desc}</div>
                        <button
                          disabled={switchingVrm || isCurrent}
                          onClick={() => triggerInteract("outfit", { outfit: o.id })}
                          className={clsx(
                            "mt-2 rounded-full px-3 py-1 text-xs font-bold transition",
                            isCurrent
                              ? "bg-pink-200 text-pink-700"
                              : "bg-pink-500 text-white hover:bg-pink-600 disabled:opacity-50"
                          )}
                        >
                          {isCurrent ? "穿戴中" : switchingVrm ? "换装中..." : "换上这套"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Plaza */}
            {drawerMode === "plaza" && (
              <div className="space-y-2.5">
                {plazaRooms.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">暂无其他群友小屋</div>
                ) : (
                  plazaRooms.map((room) => (
                    <div
                      key={room.qq}
                      className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3"
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-800">
                          🏠 {room.nickname}
                          {myAdoption?.qq === room.qq && (
                            <span className="ml-1.5 rounded bg-pink-100 px-1.5 py-0.5 text-[10px] text-pink-600">
                              我自己
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          💗 亲近 {room.affection} · ✨ 心情 {room.mood}
                          {room.closetUnlocked ? " · 🔐 已开隐藏收藏" : ""}
                        </div>
                      </div>
                      <button
                        onClick={() => handleVisitFriend(room.qq)}
                        className="rounded-full bg-pink-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-pink-600"
                      >
                        {myAdoption?.qq === room.qq ? "回家" : "去串门"}
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Memories & Badges */}
            {drawerMode === "events" && (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-xs font-bold text-slate-600">
                    🏆 成就徽章（{activeAdoption?.roomState?.badges?.length || 0}/{badgeCatalog.length || 8}）
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {badgeCatalog.map((b) => {
                      const unlocked = activeAdoption?.roomState?.badges?.includes(b.id);
                      return (
                        <div
                          key={b.id}
                          className={clsx(
                            "rounded-xl border p-2 text-xs",
                            unlocked
                              ? "border-pink-200 bg-pink-50/70 text-slate-800"
                              : "border-slate-100 bg-slate-50 text-slate-400"
                          )}
                        >
                          <div className="font-bold">
                            {b.icon} {b.name}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-snug">
                            {unlocked ? b.desc : b.hint}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-xs font-bold text-slate-600">📝 最近回忆记录</div>
                  <div className="space-y-2">
                    {events.length === 0 ? (
                      <div className="text-xs text-slate-400">还没有互动记录，快摸摸桐乃或签个到吧！</div>
                    ) : (
                      events.map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2 text-xs text-slate-700"
                        >
                          <div className="leading-relaxed">{ev.text}</div>
                          <div className="mt-1 text-[10px] text-slate-400">
                            {formatTime(ev.created_at)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Polaroid Photo Preview */}
            {drawerMode === "photo" && photoDataUrl && (
              <div className="flex flex-col items-center gap-3">
                <img
                  src={photoDataUrl}
                  alt="桐乃拍立得纪念照"
                  className="w-full rounded-xl border border-pink-100 shadow-md"
                />
                <a
                  href={photoDataUrl}
                  download={`kirino-space-${Date.now()}.png`}
                  className="w-full rounded-full bg-pink-500 py-2 text-center text-xs font-bold text-white shadow hover:bg-pink-600"
                >
                  ⬇️ 保存这张拍立得照片
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      {/* BYOK Local API Settings Modal (API key strictly stays on user's device) */}
      {showByokModal && (
        <div
          data-pet-interactive="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-sm"
        >
          <div
            role="dialog"
            className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl border border-pink-200 bg-white/95 p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-pink-100 pb-2.5">
              <div>
                <h2 className="text-sm font-extrabold text-slate-800">⚙️ 桌宠与 API 模型设置</h2>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  窗口置顶/沉底、官方托管或自带 API（零云端模型扣费）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowByokModal(false)}
                className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-200"
              >
                关闭
              </button>
            </div>

            {isKirinoPetShell() && (
              <div className="mt-2.5 rounded-2xl border border-pink-100 bg-pink-50/55 p-2.5">
                <div className="mb-1.5 text-[11px] font-bold text-slate-700">🪟 桌宠窗口层级</div>
                <div className="grid grid-cols-3 gap-1.5 text-[11px] font-bold">
                  {(
                    [
                      ["top", "📌 置顶"],
                      ["normal", "🪟 普通"],
                      ["bottom", "⬇️ 沉底"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleSetWindowLayer(key)}
                      className={clsx(
                        "rounded-xl py-1.5 transition",
                        windowLayer === key
                          ? "bg-pink-500 text-white shadow-sm"
                          : "bg-white text-slate-600 hover:bg-pink-50"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50/90 px-3 py-2 text-[11px] leading-relaxed text-emerald-800">
              🔒 <strong>隐私承诺：</strong>你的 API Key 只保存在本机，永不上传桐乃小屋服务器；开启「看屏幕吐槽」时，截图也绝不经过桐乃小屋服务器，仅直发给你自己填写的视觉模型（选本机 Ollama 则完全不出本机）。
            </div>

            {byokNotice && (
              <div className="mt-2.5 rounded-xl bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
                {byokNotice}
              </div>
            )}

            <form onSubmit={handleSaveByok} className="mt-3 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setByokDraft((p) => ({ ...p, enabled: false }))}
                  className={clsx(
                    "rounded-xl py-1.5 font-bold transition",
                    !byokDraft.enabled ? "bg-white text-pink-600 shadow-sm" : "text-slate-600"
                  )}
                >
                  官方托管档（默认）
                </button>
                <button
                  type="button"
                  onClick={() => setByokDraft((p) => ({ ...p, enabled: true }))}
                  className={clsx(
                    "rounded-xl py-1.5 font-bold transition",
                    byokDraft.enabled ? "bg-emerald-500 text-white shadow-sm" : "text-slate-600"
                  )}
                >
                  自带 API 档
                </button>
              </div>

              {byokDraft.enabled && (
                <>
                  <div>
                    <div className="mb-1 text-[11px] font-bold text-slate-600">快速预设</div>
                    <div className="grid grid-cols-4 gap-1">
                      {(["deepseek", "siliconflow", "ollama", "custom"] as ByokPreset[]).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => handleSelectByokPreset(p)}
                          className={clsx(
                            "rounded-xl px-1.5 py-1.5 text-[11px] font-bold transition",
                            byokDraft.preset === p
                              ? "bg-pink-500 text-white"
                              : "bg-slate-100 text-slate-600 hover:bg-pink-50"
                          )}
                        >
                          {BYOK_PRESETS[p].label}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1 text-[10px] text-slate-500">{BYOK_PRESETS[byokDraft.preset].hint}</p>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700">Base URL（OpenAI 兼容）</label>
                    <input
                      type="url"
                      value={byokDraft.baseUrl}
                      onChange={(e) => setByokDraft((p) => ({ ...p, baseUrl: e.target.value }))}
                      placeholder="https://api.deepseek.com/v1"
                      className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-800 focus:border-pink-400 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="flex items-center justify-between text-[11px] font-bold text-slate-700">
                      <span>API Key（仅存本机）</span>
                      {BYOK_PRESETS[byokDraft.preset].keyOptional ? (
                        <span className="text-[10px] font-normal text-slate-400">本机 Ollama 可留空</span>
                      ) : isKirinoPetShell() && byokCfg.apiKey === "__STORED_IN_SHELL__" ? (
                        <span className="text-[10px] font-semibold text-emerald-600">已安全保存在桌宠本机</span>
                      ) : null}
                    </label>
                    <div className="relative mt-1">
                      <input
                        type={showByokKey ? "text" : "password"}
                        autoComplete="off"
                        value={byokDraft.apiKey === "__STORED_IN_SHELL__" ? "" : byokDraft.apiKey}
                        onChange={(e) => setByokDraft((p) => ({ ...p, apiKey: e.target.value }))}
                        placeholder={byokDraft.apiKey === "__STORED_IN_SHELL__" ? "已保存在本机（留空保持不变，填新值则覆盖）" : "sk-..."}
                        className="w-full rounded-xl border border-slate-200 px-3 py-1.5 pr-12 text-xs text-slate-800 focus:border-pink-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowByokKey((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100"
                      >
                        {showByokKey ? "隐藏" : "显示"}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700">对话模型</label>
                      <input
                        type="text"
                        value={byokDraft.model}
                        onChange={(e) => setByokDraft((p) => ({ ...p, model: e.target.value }))}
                        placeholder="deepseek-chat"
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-800 focus:border-pink-400 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700">视觉模型（可选，看屏幕用）</label>
                      <input
                        type="text"
                        value={byokDraft.visionModel}
                        onChange={(e) => setByokDraft((p) => ({ ...p, visionModel: e.target.value }))}
                        placeholder="Qwen/Qwen2.5-VL-72B-Instruct"
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-800 focus:border-pink-400 focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const cleared = { ...DEFAULT_BYOK_CONFIG };
                    setByokDraft(cleared);
                    void saveByokConfig(cleared, true);
                    setByokCfg(cleared);
                  }}
                  className="text-[11px] font-semibold text-rose-500 hover:underline"
                >
                  清除本机 Key 并切回官方
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-pink-500 px-4 py-2 text-xs font-bold text-white shadow hover:bg-pink-600"
                >
                  保存本机设置
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Feedback Modal (Server-only storage, zero browser persistence) */}
      {!petMode && authenticated && activeAdoption && showFeedbackModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl border border-pink-200/80 bg-white/95 p-5 shadow-2xl backdrop-blur-lg">
            <div className="flex items-center justify-between border-b border-pink-100 pb-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-800">📝 意见反馈</h2>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  直接发送到服务器记录，不会保存在网页本地。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!feedbackBusy) {
                    setShowFeedbackModal(false);
                    setFeedbackErr("");
                  }
                }}
                className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-200"
              >
                关闭
              </button>
            </div>

            <form onSubmit={handleSubmitFeedback} className="mt-4 space-y-3.5">
              <div>
                <div className="mb-1.5 text-xs font-bold text-slate-700">反馈分类</div>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {FEEDBACK_CATEGORIES.map((cat) => {
                    const active = feedbackCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        disabled={feedbackBusy}
                        onClick={() => setFeedbackCategory(cat)}
                        className={clsx(
                          "rounded-xl px-2.5 py-2 text-xs font-bold transition",
                          active
                            ? "bg-pink-500 text-white shadow-sm"
                            : "bg-slate-100 text-slate-600 hover:bg-pink-50 hover:text-pink-600"
                        )}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs font-bold text-slate-700">
                  <span>具体描述</span>
                  <span
                    className={clsx(
                      "text-[11px] font-semibold",
                      feedbackContent.length >= 280 ? "text-rose-500" : "text-slate-400"
                    )}
                  >
                    {feedbackContent.length}/300
                  </span>
                </div>
                <textarea
                  rows={4}
                  maxLength={300}
                  value={feedbackContent}
                  disabled={feedbackBusy}
                  onChange={(e) => setFeedbackContent(e.target.value)}
                  placeholder="请描述你遇到的问题、画面细节或想要的玩法建议（300 字内）…"
                  className="w-full resize-none rounded-2xl border border-pink-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-pink-400 focus:outline-none"
                />
              </div>

              <div className="rounded-xl bg-pink-50/75 px-3 py-2 text-[11px] text-slate-600">
                自动附带排查信息：穿搭「
                {HUD_OUTFIT_NAMES[myAdoption?.roomState?.outfit || activeAdoption.roomState.outfit] ||
                  activeAdoption.roomState.outfit}
                」· 画面尺寸「
                {typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "-"}」
              </div>

              {feedbackErr && (
                <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600 ring-1 ring-rose-200">
                  {feedbackErr}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={feedbackBusy}
                  onClick={() => {
                    setShowFeedbackModal(false);
                    setFeedbackErr("");
                  }}
                  className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={feedbackBusy || !feedbackContent.trim()}
                  className="rounded-xl bg-pink-500 px-5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-pink-600 disabled:opacity-50"
                >
                  {feedbackBusy ? "提交中..." : "提交反馈"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Badge Unlock Toast */}
      {toastBadges.length > 0 && (
        <div className="fixed right-4 bottom-24 z-40 flex flex-col gap-2">
          {toastBadges.map((b) => (
            <div
              key={b.id}
              className="flex items-center gap-2.5 rounded-2xl border border-amber-200 bg-white/95 px-4 py-2.5 shadow-xl backdrop-blur-md"
            >
              <span className="text-xl">{b.icon}</span>
              <div>
                <div className="text-xs font-bold text-amber-700">解锁成就「{b.name}」</div>
                <div className="text-[11px] text-slate-500">{b.desc}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Auth / Invite Register + Password Login Overlay */}
      {!loadingAuth && !authenticated && (
        <div
          data-pet-interactive="true"
          className={clsx(
            "fixed inset-0 z-40 flex items-center justify-center p-3",
            petMode ? "bg-transparent" : "bg-slate-900/45 backdrop-blur-sm"
          )}
        >
          <div
            className={clsx(
              "max-h-[94vh] w-full max-w-md overflow-y-auto rounded-3xl border border-pink-100 bg-white/95 shadow-2xl",
              petMode ? "p-4" : "p-6"
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h1 className={clsx("font-extrabold text-pink-600", petMode ? "text-base" : "text-xl")}>
                  🌸 桐乃小屋 · 高坂桐乃的房间
                </h1>
                {!petMode && (
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">
                    QQ 小圈子专属云端小屋，每位群友拥有独立房间、养成进度与回忆记录。
                  </p>
                )}
              </div>
              {petMode && onTogglePetMode && (
                <button
                  type="button"
                  onClick={() => onTogglePetMode(false)}
                  className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-pink-50 hover:text-pink-600"
                >
                  🏠 展开窗口
                </button>
              )}
            </div>

            {/* Mode Switcher */}
            <div className={clsx("grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-100 p-1", petMode ? "mt-2.5" : "mt-4")}>
              <button
                type="button"
                onClick={() => {
                  setAuthTab("register");
                  setAuthErr("");
                }}
                className={clsx(
                  "rounded-xl py-2 text-xs font-bold transition",
                  authTab === "register"
                    ? "bg-white text-pink-600 shadow-sm"
                    : "text-slate-600 hover:text-slate-800"
                )}
              >
                ✨ 邀请码注册
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab("login");
                  setAuthErr("");
                }}
                className={clsx(
                  "rounded-xl py-2 text-xs font-bold transition",
                  authTab === "login"
                    ? "bg-white text-pink-600 shadow-sm"
                    : "text-slate-600 hover:text-slate-800"
                )}
              >
                🔑 QQ 号密码登录
              </button>
            </div>

            {authTab === "reset" && (
              <div className="mt-3 flex items-center justify-between rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 ring-1 ring-amber-200">
                <span>🔄 使用一次性邀请码重置密码（存档完整保留）</span>
                <button
                  type="button"
                  onClick={() => {
                    setAuthTab("login");
                    setAuthErr("");
                  }}
                  className="text-pink-600 underline hover:text-pink-700"
                >
                  返回登录
                </button>
              </div>
            )}

            {/* Prominent Password Safety Warning (Always highlighted on Register & Reset) */}
            {(authTab === "register" || authTab === "reset") && (
              <div className="mt-3.5 rounded-2xl border-2 border-rose-400 bg-rose-50 px-3.5 py-2.5 text-xs leading-relaxed text-rose-800 shadow-sm">
                <div className="font-extrabold text-rose-700">
                  ⚠️ 重要提醒：切勿使用真实 QQ 密码或常用密码！
                </div>
                <div className="mt-0.5 text-[11px] font-medium text-rose-700/95">
                  QQ 号仅作为本站账号标识，请务必<strong>自己单独设置一个本站专用密码</strong>（6～32 位），不要填写你的真实 QQ 密码！
                </div>
              </div>
            )}

            {/* Invite Code How-to Hint */}
            {(authTab === "register" || authTab === "reset") && (
              <div className="mt-3 rounded-2xl bg-pink-50/85 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700 ring-1 ring-pink-100">
                <strong className="text-pink-600">🎫 一次性注册邀请码获取方式：</strong>
                <br />
                在 QQ 群里发送 <strong>@桐乃 领养桐乃</strong>（或私聊发 <strong>领养桐乃</strong>）获取专属邀请码。
                <span className="text-slate-500">
                  （仅限本人 QQ 号使用、30 分钟内有效、<strong>一次性用完即作废</strong>；注册后日常直接用 QQ 号 + 自设密码登录）
                </span>
              </div>
            )}

            {authTab === "login" && (
              <div className="mt-3 rounded-2xl bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200/70">
                已注册的群友直接输入 <strong>QQ 号 + 你在本站自设的密码</strong> 进屋即可。
                <span className="block mt-0.5 text-[11px] text-rose-600 font-semibold">
                  ⚠️ 请输入你在本站注册时自设的密码，切勿输入真实 QQ 密码。
                </span>
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className={clsx(petMode ? "mt-2.5 space-y-2" : "mt-4 space-y-3")}>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  账号（你的 QQ 号）
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={inputQq}
                  onChange={(e) => setInputQq(e.target.value)}
                  placeholder="请输入 QQ 号，例如 100861234"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm text-slate-800 focus:border-pink-400 focus:outline-none"
                />
              </div>

              {(authTab === "register" || authTab === "reset") && (
                <div>
                  <label className="flex items-center justify-between text-xs font-semibold text-slate-700">
                    <span>一次性注册邀请码</span>
                    <span className="text-[11px] font-bold text-pink-600">
                      群里 @桐乃 领养桐乃 获取
                    </span>
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    value={inputCode}
                    onChange={(e) => setInputCode(e.target.value)}
                    placeholder="例如 KRN-8A4B2C（一次性 · 领养桐乃获取）"
                    className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm uppercase text-slate-800 focus:border-pink-400 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span>
                    {authTab === "login"
                      ? "本站自设密码"
                      : authTab === "reset"
                        ? "设置新的本站密码"
                        : "自设本站密码（6～32 位）"}
                  </span>
                  <span className="text-[11px] font-extrabold text-rose-600">
                    不要用真实 QQ 密码！
                  </span>
                </label>
                <div className="relative mt-1">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    autoComplete={authTab === "login" ? "current-password" : "new-password"}
                    value={inputPassword}
                    onChange={(e) => setInputPassword(e.target.value)}
                    placeholder={
                      authTab === "login"
                        ? "输入注册时自设的本站密码"
                        : "自己设置 6-32 位密码（切勿填真实 QQ 密码）"
                    }
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2 pr-14 text-sm text-slate-800 focus:border-pink-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                  >
                    {showPassword ? "隐藏" : "显示"}
                  </button>
                </div>
              </div>

              {(authTab === "register" || authTab === "reset") && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    确认自设密码
                  </label>
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    autoComplete="new-password"
                    value={inputConfirmPassword}
                    onChange={(e) => setInputConfirmPassword(e.target.value)}
                    placeholder="再次输入上面设置的本站密码"
                    className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm text-slate-800 focus:border-pink-400 focus:outline-none"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full rounded-xl bg-pink-500 py-2.5 text-sm font-bold text-white shadow-md transition hover:bg-pink-600 disabled:opacity-50"
              >
                {authBusy
                  ? "处理中..."
                  : authTab === "login"
                    ? "登录我的桐乃小屋"
                    : authTab === "reset"
                      ? "验证邀请码并重置密码"
                      : "完成注册并领养桐乃"}
              </button>

              {authErr && (
                <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600 ring-1 ring-rose-200">
                  {authErr}
                </div>
              )}
            </form>

            <div className="mt-3.5 flex items-center justify-between text-[11px] text-slate-500">
              {authTab === "login" ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab("register");
                      setAuthErr("");
                    }}
                    className="font-semibold text-pink-600 hover:underline"
                  >
                    首次领养？去邀请码注册
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab("reset");
                      setAuthErr("");
                    }}
                    className="font-semibold text-slate-600 hover:text-pink-600 hover:underline"
                  >
                    忘记密码？用邀请码重置
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab("login");
                      setAuthErr("");
                    }}
                    className="font-semibold text-pink-600 hover:underline"
                  >
                    已有账号？直接用密码登录
                  </button>
                  {authTab === "register" && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthTab("reset");
                        setAuthErr("");
                      }}
                      className="font-semibold text-slate-600 hover:text-pink-600 hover:underline"
                    >
                      旧号设密码 / 忘记密码
                    </button>
                  )}
                </>
              )}
            </div>

            {(demoBotButton || isAdminMode) && (
              <div className="mt-4 border-t border-slate-100 pt-3.5">
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={handleDemoInvite}
                  className="w-full rounded-xl border border-dashed border-pink-300 bg-pink-50/50 py-2 text-xs font-semibold text-pink-600 transition hover:bg-pink-50"
                >
                  🤖 本地体验：模拟群里「@桐乃 领养桐乃」生成一次性邀请码
                </button>
                {demoReply && (
                  <div className="mt-2 rounded-xl bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-600">
                    {demoReply}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
