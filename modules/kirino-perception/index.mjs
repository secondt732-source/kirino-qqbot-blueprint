import { readFileSync } from "node:fs";
import { exactAcgTitle } from "./acg-entities.mjs";

const { version } = JSON.parse(readFileSync(new URL("./module.json", import.meta.url), "utf8"));
const SUBSYSTEMS = [
  ["img-bridge", "registerImgBridge"],
  ["link-reader", "registerLinkReader"],
  ["bili-parser", "registerBiliParser"],
  ["forward-reader", "registerForwardReader"],
  ["voice-stt", "registerVoiceStt"],
  ["world-facts", "registerWorldFacts"],
];

const loaded = await Promise.allSettled(SUBSYSTEMS.map(([file]) => import("./" + file + ".mjs")));
const modules = new Map(SUBSYSTEMS.map(([file], index) => [file, loaded[index]]));

// The host loads each plugin from its own versioned cache. Other plugins use
// this read-only, optional public interface instead of importing a sibling path.
export function discussionCardFor(term) {
  const item = exactAcgTitle(term);
  if (!item?.focus || !item.official || !["anime", "vn", "game"].includes(item.kind)) return null;
  return { title: item.title, kind: item.kind, aliases: [...item.aliases], focus: item.focus, official: item.official };
}

export default {
  id: "kirino-perception",
  name: "桐乃多模态感知桥",
  version,
  api: 1,
  setup(api) {
    const systems = {};
    const statusRoutes = new Map();

    for (const [name, handler] of SUBSYSTEMS) {
      const undo = [];
      let registering = true;
      const child = new Proxy(api, {
        get(target, key) {
          const method = Reflect.get(target, key);
          if (typeof method !== "function") return method;
          if (!["on", "route", "later", "every", "tool", "context", "rule", "command", "onDispose"].includes(key)) {
            return method;
          }
          return (...args) => {
            const cancel = method.apply(target, args);
            if (registering && typeof cancel === "function") undo.push(cancel);
            if (registering && key === "route" && typeof args[0] === "string" && args[0].endsWith("/status")) {
              statusRoutes.set(args[0], args[1]);
              undo.push(() => statusRoutes.delete(args[0]));
            }
            return cancel;
          };
        },
      });
      try {
        const mod = modules.get(name);
        if (mod.status === "rejected") throw mod.reason;
        mod.value[handler](child);
        systems[name] = { status: "ok" };
        api.log?.info?.("[kirino-perception] " + name + " 注册成功");
      } catch (error) {
        for (const cancel of undo.reverse()) {
          try { cancel(); } catch {}
        }
        systems[name] = { status: "failed", error: String(error?.message || error) };
        (api.log?.error || api.log?.warn)?.("[kirino-perception] " + name + " 注册失败：" + systems[name].error);
      } finally {
        registering = false;
      }
    }

    return {
      registrationStatus: () => structuredClone(systems),
      discussionCard: term => systems["world-facts"]?.status === "ok" &&
        api.config()?.ext?.["kirino-perception"]?.worldFactsEnabled === true ? discussionCardFor(term) : null,
      readStatus: (path) => statusRoutes.get(path)?.(),
    };
  },
};
