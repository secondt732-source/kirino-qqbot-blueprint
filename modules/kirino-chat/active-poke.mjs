// 仿 happycola233/maibot-poke-plugin：给桐乃增加带冷却的「主动戳一戳」能力
// 傲娇别扭、催回消息或想叫哥哥/群友时可以主动发起 QQ 戳一戳。

import { gatewayExtensionsEnabled } from "./runtime.mjs";
export function registerActivePoke(api) {
  const lastPokeAt = new Map(); // chatId -> timestamp
  let pokeCount = 0;

  async function doPoke(chat, targetQQ) {
    if (!gatewayExtensionsEnabled(api)) return { ok: false, message: '当前网关仅启用 OneBot 标准动作' };
    const uid = Number(String(targetQQ || '').replace(/\D/g, ''));
    if (!uid) return { ok: false, message: 'QQ号无效' };
    const chatId = String(chat?.chatId || '');
    if (Date.now() - (lastPokeAt.get(chatId) || 0) < 45_000) {
      return { ok: false, message: '刚戳过人家了，先别连戳' };
    }

    const attempts = chat?.kind === 'group'
      ? [
          ['group_poke', { group_id: Number(chat.groupId || chatId.slice(6)), user_id: uid }],
          ['send_poke', { group_id: Number(chat.groupId || chatId.slice(6)), user_id: uid }],
        ]
      : [
          ['friend_poke', { user_id: uid }],
          ['send_poke', { user_id: uid }],
        ];

    for (const [action, params] of attempts) {
      try {
        await api.onebot(action, params, { timeoutMs: 5000 });
        lastPokeAt.set(chatId, Date.now());
        pokeCount++;
        api.log.info(`[active-poke] 桐乃主动戳了 ${uid} (${action}) in ${chatId}`);
        return { ok: true, message: `已经戳了 QQ ${uid} 一下` };
      } catch {}
    }
    return { ok: false, message: '戳一戳接口暂时没响应' };
  }

  api.tool(({ chat }) => {
    if (!gatewayExtensionsEnabled(api) || !chat || chat.kind === 'system') return [];
    return [
      api.defineTool({
        name: 'poke_user',
        description: '主动在 QQ 里「戳一戳」某个群友或哥哥。只在傲娇别扭、气呼呼催人、或者对方叫你戳他时偶尔使用，绝不频繁连戳。',
        properties: {
          target_qq: { type: 'string', description: '要戳的对方 QQ 号' },
        },
        required: ['target_qq'],
        execute: async ({ target_qq }) => doPoke(chat, target_qq),
      }),
    ];
  });

  // Rule removed to save per-turn prompt tokens; usage constraint lives directly in poke_user tool description.

  api.route('/poke/status', () => ({ ok: true, pokeCount }));
}
