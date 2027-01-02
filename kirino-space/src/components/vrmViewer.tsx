import * as THREE from "three";
import { useContext, useCallback, useEffect, useRef, useState } from "react";
import { ViewerContext } from "@/features/vrmViewer/viewerContext";
import { buildUrl } from "@/utils/buildUrl";
import { config } from "@/utils/config";
import { useVrmStoreContext } from "@/features/vrmStore/vrmStoreContext";
import isTauri from "@/utils/isTauri";
import { invoke } from "@tauri-apps/api/tauri";
import { ChatContext } from "@/features/chat/chatContext";
import clsx from "clsx";

export default function VrmViewer({ chatMode, petMode = false }: { chatMode: boolean; petMode?: boolean }) {
  const { chat: bot } = useContext(ChatContext);
  const { viewer } = useContext(ViewerContext);
  const { getCurrentVrm, vrmList, vrmListAddFile, isLoadingVrmList } =
    useVrmStoreContext();
  const [isLoading, setIsLoading] = useState(true);
  const [loadingProgress, setLoadingProgress] = useState("");
  const [loadingError, setLoadingError] = useState(false);
  const isVrmLocal = "local" == config("vrm_save_type");
  const roomRequestedRef = useRef(false);
  const mountPetRef = useRef(
    typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("mode") === "pet",
  );

  useEffect(() => {
    if (petMode) {
      mountPetRef.current = false;
    }
    viewer.setPetMode(Boolean(petMode));
  }, [viewer, petMode]);

  useEffect(() => {
    viewer.resizeChatMode(chatMode);
    const onResize = () => {
      viewer.resizeChatMode(chatMode);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
    };
  }, [viewer, chatMode]);

  useEffect(() => {
    if (
      petMode ||
      mountPetRef.current ||
      !viewer.isReady ||
      viewer.hasRoom() ||
      roomRequestedRef.current
    ) {
      return;
    }
    roomRequestedRef.current = true;
    void viewer
      .loadCozyRoom(buildUrl("/rooms/kirino_room_v2.glb?v=2"), (progress) => {
        console.log(`loading room ${progress}`);
      })
      .catch((e) => {
        roomRequestedRef.current = false;
        console.error("room loading error", e);
      });
  }, [viewer, petMode]);

  const canvasRef = useCallback(
    (canvas: HTMLCanvasElement) => {
      if (canvas && (!isVrmLocal || !isLoadingVrmList)) {
        const initialPetMode = Boolean(petMode) || mountPetRef.current;
        new Promise(async (resolve, reject) => {
          await viewer.setup(canvas);
          viewer.setPetMode(initialPetMode);

          try {
            const currentVrm = getCurrentVrm();
            if (!currentVrm) {
              setIsLoading(true);
              resolve(false);
            } else {
              // Temp Disable : WebXR
              // await viewer.loadScenario(config('scenario_url'));
              const loadTasks: Promise<unknown>[] = [
                viewer.loadVrm(buildUrl(currentVrm.url), (progress) => {
                  console.log(`loading model ${progress}`);
                }),
              ];
              if (!initialPetMode && !viewer.isPetMode()) {
                roomRequestedRef.current = true;
                loadTasks.push(
                  viewer
                    .loadCozyRoom(
                      buildUrl("/rooms/kirino_room_v2.glb?v=2"),
                      (progress) => {
                        console.log(`loading room ${progress}`);
                      },
                    )
                    .catch((e) => {
                      roomRequestedRef.current = false;
                      throw e;
                    }),
                );
              }
              await Promise.all(loadTasks);
              resolve(true);
            }
          } catch (e) {
            reject(e);
          }
        })
          .then((loaded) => {
            if (loaded) {
              console.log("vrm loaded");
              setLoadingError(false);
              setIsLoading(false);
              if (isTauri()) invoke("close_splashscreen");
            }
          })
          .catch((e) => {
            console.error("vrm loading error", e);
            setLoadingError(true);
            setIsLoading(false);
            if (isTauri()) invoke("close_splashscreen");
          });

        // Replace VRM with Drag and Drop
        canvas.addEventListener("dragover", function (event) {
          event.preventDefault();
        });

        canvas.addEventListener("drop", function (event) {
          event.preventDefault();

          const files = event.dataTransfer?.files;
          if (!files) {
            return;
          }

          const file = files[0];
          if (!file) {
            return;
          }

          const file_type = file.name.split(".").pop();
          if (file_type === "vrm") {
            vrmListAddFile(file, viewer);
          }/* else if (file_type === "glb") {
            viewer.loadRoom(URL.createObjectURL(file));
          }*/
        });
      }
    },
    [
      vrmList.findIndex((value) =>
        value.hashEquals(getCurrentVrm()?.getHash() || ""),
      ) < 0,
      viewer,
    ],
  );

  return (
    <div
      className={clsx(
        "z-1 fixed left-0 top-0 h-full w-full",
        chatMode ? "left-[65%] top-[50%]" : "left-0 top-0",
      )}>
      <canvas ref={canvasRef} className={"h-full w-full"}></canvas>
      {isLoading && (
        <div
          className={
            petMode
              ? "pointer-events-none absolute left-0 top-0 flex h-full w-full items-center justify-center bg-transparent"
              : "absolute left-0 top-0 flex h-full w-full items-center justify-center bg-black bg-opacity-50"
          }>
          <div className={petMode ? "rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-pink-600 shadow" : "text-2xl text-white"}>{loadingProgress || (petMode ? "桐乃加载中…" : "")}</div>
        </div>
      )}
      {loadingError && (
        <div
          className={
            petMode
              ? "absolute left-0 top-0 flex h-full w-full items-center justify-center bg-transparent"
              : "absolute left-0 top-0 flex h-full w-full items-center justify-center bg-black bg-opacity-50"
          }>
          <div className={petMode ? "rounded-xl bg-white/90 px-3 py-2 text-xs font-bold text-rose-600 shadow" : "text-2xl text-white"}>
            Error loading VRM model...
          </div>
        </div>
      )}
    </div>
  );
}
