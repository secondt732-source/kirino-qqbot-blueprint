const REGISTRATION = new Set(["on", "route", "later", "every", "tool", "context", "rule", "command", "dshTool", "onDispose"]);

export function registrationFor(api) {
  const systems = {};
  const statusRoutes = new Map();

  function start(name, register) {
    const undo = [];
    let registering = true;
    const child = new Proxy(api, {
      get(target, key) {
        const method = Reflect.get(target, key);
        if (!REGISTRATION.has(key) || typeof method !== "function") return method;
        return (...args) => {
          if (key === "onDispose" && registering) {
            const [dispose] = args;
            let disposed = false;
            const once = () => {
              if (disposed) return;
              disposed = true;
              return dispose();
            };
            const result = method.call(target, once);
            undo.push(once);
            return result;
          }
          const cancel = method.apply(target, args);
          if (registering && typeof cancel === "function") undo.push(cancel);
          if (registering && key === "route" && args[0].endsWith("/status")) {
            statusRoutes.set(args[0], args[1]);
            undo.push(() => statusRoutes.delete(args[0]));
          }
          return cancel;
        };
      },
    });
    try {
      const result = register(child);
      systems[name] = { status: "ok" };
      api.log?.info?.("[kirino-chat] " + name + " 注册成功");
      return result;
    } catch (error) {
      for (const cancel of undo.reverse()) {
        try {
          const result = cancel();
          result?.catch?.(() => api.log?.warn?.("[kirino-chat] " + name + " 异步撤销失败"));
        } catch {
          api.log?.warn?.("[kirino-chat] " + name + " 撤销失败");
        }
      }
      const message = String(error?.message || error);
      systems[name] = { status: "failed", error: message };
      (api.log?.error || api.log?.warn)?.("[kirino-chat] " + name + " 注册失败：" + message);
      return undefined;
    } finally {
      registering = false;
    }
  }

  return {
    start,
    systems: () => structuredClone(systems),
    readStatus: (path) => statusRoutes.get(path)?.(),
  };
}
