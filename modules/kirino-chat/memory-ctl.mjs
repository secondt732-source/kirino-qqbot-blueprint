import { readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { activeFact, DAY, groupScope, memberScope, memoryMetadata, normalizedText, qqId } from "./memory-scope.mjs";
import { safeMemoryText } from "./profile-learner.mjs";

function logDir(api) {
  return join(dirname(dirname(api.dataDir())), "chatlog");
}

export function cleanupOldChatlogs(log, directory = "/home/ubuntu/.dsh/plugins-data/aurabot/chatlog") {
  let removed = 0;
  try {
    const cutoff = Date.now() - 60 * DAY;
    for (const file of readdirSync(directory)) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file) || Date.parse(file.slice(0, 10) + "T00:00:00+08:00") >= cutoff) continue;
      unlinkSync(join(directory, file));
      removed++;
    }
  } catch (error) {
    if (error.code !== "ENOENT") log?.warn?.("[memory-ctl] 流水清理未完成");
  }
  return removed;
}

function markEvidence(directory, group, uid, matches, now) {
  let files;
  try { files = readdirSync(directory); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  for (const file of files.filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))) {
    const path = join(directory, file);
    let changed = false;
    const lines = readFileSync(path, "utf8").split("\n").map((line) => {
      if (!line) return line;
      let row;
      try { row = JSON.parse(line); } catch { return line; }
      if (row.chatId !== group || String(row.uid || "") !== uid || row.forgottenAt || !matches(row.text, row)) return line;
      row.forgottenAt = now;
      changed = true;
      return JSON.stringify(row);
    });
    if (changed) {
      const temp = path + ".memory-v2.tmp";
      writeFileSync(temp, lines.join("\n"), { mode: 0o600 });
      renameSync(temp, path);
    }
  }
}

export function forgetGroupState(state, group, uid, ownerQQ, predicate = () => true, removeProfile = true) {
  const scope = memberScope(group, uid, ownerQQ);
  let changed = false;
  const removedIds = new Set();
  state.items = (state.items || []).filter((row) => {
    const remove = memoryMetadata(row, ownerQQ).scope === scope && predicate(row);
    if (remove) removedIds.add(row.id);
    return !remove;
  });
  if (removedIds.size) {
    for (const row of state.items) if (Array.isArray(row.related)) row.related = row.related.filter((id) => !removedIds.has(id));
    changed = true;
  }
  if (removeProfile && Object.hasOwn(state.groupProfiles?.[group] || {}, uid)) {
    delete state.groupProfiles[group][uid];
    changed = true;
  }
  if (Array.isArray(state.gists)) {
    const before = state.gists.length;
    state.gists = state.gists.filter((row) => !(row.chatId === group && String(row.about || "") === uid && predicate(row)));
    changed ||= before !== state.gists.length;
  }
  if (Array.isArray(state.relations) && removeProfile) {
    const before = state.relations.length;
    state.relations = state.relations.filter((r) =>
      !(r.chatId === group && [r.subjQQ, r.objQQ, r.subj_qq, r.obj_qq].some((id) => String(id) === uid)));
    changed ||= before !== state.relations.length;
  }
  return { changed, removed: removedIds.size };
}

async function quotedOwnMessage(api, msg, uid, group) {
  const id = Number(msg.raw?.message?.find?.((segment) => segment?.type === "reply")?.data?.id ?? msg.replyId);
  if (!Number.isSafeInteger(id) || !id) return "";
  const response = await api.onebot("get_msg", { message_id: id }, { timeoutMs: 3000 });
  const raw = response?.data || response;
  const source = raw?.message_type === "group" ? "group:" + raw.group_id : "";
  if (source !== group || qqId(raw?.sender?.user_id || raw?.user_id) !== uid) return "";
  const text = Array.isArray(raw.message) ? raw.message.filter((s) => s.type === "text").map((s) => s.data?.text || "").join(" ") :
    String(raw.raw_message || raw.message || "");
  return text.length <= 1000 ? text.trim() : "";
}

export function registerMemoryControls(api, { store, relationship, bond, pack, now = Date.now }) {
  const directory = logDir(api);
  api.later(5000, () => cleanupOldChatlogs(api.log, directory));
  api.every(DAY, () => cleanupOldChatlogs(api.log, directory), "chatlog-60d-cleanup");

  function purge(scope) {
    const match = /^(group:\d+):user:(\d+)$/.exec(scope);
    const memory = api.use("memory");
    if (!match || !memory?.editScopedState) return false;
    const [, group, uid] = match;
    relationship.forget(scope);
    bond.forget(scope);
    pack.dropCooldown(scope);
    markEvidence(directory, group, uid, () => true, now());
    memory.editScopedState((state) => forgetGroupState(state, group, uid, api.config().ownerQQ));
    return true;
  }

  api.on("message", async (msg) => {
    const command = String(msg?.text || msg?.wakeText || "").trim().replace(/^@\S+\s+/, "").match(/^[/／]记忆(?:\s+(.*))?$/);
    if (!command) return false;
    const cfg = api.config();
    const uid = qqId(msg.userId);
    const group = groupScope(msg.chatId);
    const scope = memberScope(msg.chatId, uid, cfg.ownerQQ);
    if (!scope || (group && !(cfg.allow?.groups || []).map(String).includes(group.slice(6)))) return true;
    const memory = api.use("memory");
    if (!memory?.editScopedState) {
      await api.reply(msg, "记忆模块还没准备好");
      return true;
    }
    const arg = String(command[1] || "查看").trim();
    const rows = () => memory.scopedState().items.filter((row) => {
      const meta = memoryMetadata(row, cfg.ownerQQ);
      if (scope === "private:owner") return true;
      if (group) return meta.scope === scope;
      return meta.scope === scope || meta.scope === "user:" + uid;
    });

    try {
      if (arg === "忘掉本群" || (group && /^(清空|clear)$/i.test(arg))) {
        if (!group) {
          await api.reply(msg, "到想清理的群里发 /记忆 忘掉本群");
          return true;
        }
        store.forget(scope);
        purge(scope);
        await api.reply(msg, "已清理你在本群的记忆");
        return true;
      }

      if (arg === "别记这个") {
        if (!group) {
          await api.reply(msg, "请在本群引用你自己的那条消息");
          return true;
        }
        const quoted = await quotedOwnMessage(api, msg, uid, group);
        const needle = normalizedText(quoted);
        if (!needle) {
          await api.reply(msg, "只能引用你在本群发过的文字消息");
          return true;
        }
        const time = now();
        store.block(scope, quoted);
        pack.dropCooldown(scope);
        const matches = (text) => normalizedText(text) === needle || store.blockedText(scope, text);
        markEvidence(directory, group, uid, matches, time);
        memory.editScopedState((state) => {
          let changed = false;
          for (const row of state.items || []) {
            const meta = memoryMetadata(row, cfg.ownerQQ);
            if (meta.scope !== scope || !matches(row.text)) continue;
            row.memoryV2 = { ...meta, confidence: 0, blockedAt: time };
            row.invalidAt = time;
            row.validUntil = Number(row.validFrom || row.saidAt || time);
            changed = true;
          }
          if (Object.hasOwn(state.groupProfiles?.[group] || {}, uid)) {
            delete state.groupProfiles[group][uid];
            changed = true;
          }
          return { changed };
        });
        await api.reply(msg, "已标记这条内容，后续不会从它学回去");
        return true;
      }

      if (/^(查看|列表|list|本群)$/i.test(arg)) {
        if (arg === "本群" && !group) {
          await api.reply(msg, "到对应群里发 /记忆 本群");
          return true;
        }
        const entries = rows().filter((row) => activeFact(row, memoryMetadata(row, cfg.ownerQQ), now()))
          .sort((a, b) => (b.saidAt || b.at || 0) - (a.saidAt || a.at || 0));
        const profile = group ? store.entries(scope) : null;
        const profileLines = profile ? [
          profile.role, ...(profile.likes || []), ...(profile.taboos || []).map((v) => typeof v === "string" ? v : v.text),
          ...(profile.threads || []).map((v) => v.topic), ...(profile.promises || []).map((v) => v.text),
          ...(profile.insideJokes || []), ...(profile.milestones || []).map((v) => v.title),
        ].map((text) => safeMemoryText(text)).filter(Boolean) : [];
        const report = [
          group ? "你在这个群的记忆" : "记忆列表",
          ...profileLines,
          ...entries.slice(0, 12).map((row) => String(row.id).slice(0, 12) + " | " + String(row.text).replace(/\s+/g, " ").slice(0, 48)),
        ];
        if (group && report.length > 1) {
          await api.sendText("private:" + uid, report.join("\n"));
          await api.reply(msg, "已私发你在本群的记忆");
        } else await api.reply(msg, report.length > 1 ? report.join("\n") : "目前没有可查看的记忆");
        return true;
      }

      const remove = arg.match(/^(?:删除|删|del|rm)\s+(.+)$/i);
      const clear = /^(?:清空|clear)(?:\s+确认)?$/i.test(arg);
      if (remove || clear) {
        if (clear && scope === "private:owner" && !arg.endsWith("确认")) {
          await api.reply(msg, "确认清空请发 /记忆 清空 确认");
          return true;
        }
        const choose = rows().filter((row) => clear || String(row.id).startsWith(remove[1]) || String(row.text).includes(remove[1]));
        const targets = new Set((clear ? choose : choose.slice(0, 10)).map((row) => row.id));
        if (group && targets.size) {
          for (const row of choose.slice(0, 10)) store.block(scope, row.text);
          markEvidence(directory, group, uid, (text) => store.blockedText(scope, text), now());
        }
        memory.editScopedState((state) => {
          if (group) return forgetGroupState(state, group, uid, cfg.ownerQQ, (row) => targets.has(row.id), targets.size > 0);
          state.items = (state.items || []).filter((row) => !targets.has(row.id));
          return { changed: targets.size > 0 };
        });
        pack.dropCooldown(scope);
        await api.reply(msg, "已删除 " + targets.size + " 条记忆");
        return true;
      }
      await api.reply(msg, "用法：/记忆 查看 | 删除 <编号或关键词> | 清空 | 本群 | 忘掉本群 | 别记这个");
      return true;
    } catch (error) {
      api.log.warn("[memory-ctl] 记忆操作未完成", error?.code || "error");
      await api.reply(msg, "这次操作没完成 请稍后重试");
      return true;
    }
  });
  return { purge };
}
