// Reuse Aurabot's supported builtin-module replacement and storage interfaces.
const ignored = () => () => {};

export default {
  id: "memory",
  name: "记忆（四层作用域）",
  version: "1.0.0",
  api: 1,
  setup(api) {
    const builtin = api.lib("modules/memory/index.js").default;
    const storage = api.lib("features/memory-store.js").createMemoryStorage({ log: api.log });
    const memoryConfig = () => {
      const cfg = api.config();
      return { ...cfg, memory: { ...cfg.memory, crossContext: false, isolateMemberProfiles: true, mergeGroups: false } };
    };
    const memory = builtin.setup({
      ...api,
      config: memoryConfig,
      context: ignored,
      on: (event, fn) => event === "prompt" ? ignored() : api.on(event, fn),
    });
    api.onDispose(() => storage.close());
    api.route("/memory/scopes", (req) => {
      const remote = req?.socket?.remoteAddress;
      if (!["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(remote) ||
          req.headers?.forwarded || req.headers?.["x-forwarded-for"]) {
        return { ok: false, code: 403, message: "请从管理端 SSH 隧道访问" };
      }
      return api.use("kirino-chat")?.memoryScopes?.() || { ok: false, message: "记忆打包器尚未就绪" };
    });

    // Edits must remain synchronous between load/save. Bump the same revision used
    // by the host so the next recall sees deletions and changes to existing IDs.
    return Object.assign(memory, {
      scopedPack: true,
      scopedState: () => storage.load(),
      editScopedState(edit) {
        const state = storage.load();
        const result = edit(state);
        if (typeof result?.then === "function") throw new Error("记忆变更必须同步");
        if (result?.changed) {
          state.rev = (state.rev || 0) + 1;
          storage.save(state);
        }
        return result;
      },
    });
  },
};
