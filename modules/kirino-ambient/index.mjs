import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("./module.json", import.meta.url), "utf8"));
const SUBSYSTEMS = [
  ["herd-echo", "registerHerdEcho"],
  ["social-radar", "registerSocialRadar"],
  ["active-poke", "registerActivePoke"],
  ["gal-bgm", "registerGalBgm"],
];

const loaded = await Promise.allSettled(SUBSYSTEMS.map(([file]) => import("./" + file + ".mjs")));
const modules = new Map(SUBSYSTEMS.map(([file], index) => [file, loaded[index]]));

export default {
  id: "kirino-ambient",
  name: "桐乃群聊氛围与整活",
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
        api.log?.info?.("[kirino-ambient] " + name + " 注册成功");
      } catch (error) {
        for (const cancel of undo.reverse()) {
          try { cancel(); } catch {}
        }
        systems[name] = { status: "failed", error: String(error?.message || error) };
        (api.log?.error || api.log?.warn)?.("[kirino-ambient] " + name + " 注册失败：" + systems[name].error);
      } finally {
        registering = false;
      }
    }

    return {
      registrationStatus: () => structuredClone(systems),
      readStatus: (path) => statusRoutes.get(path)?.(),
    };
  },
};
