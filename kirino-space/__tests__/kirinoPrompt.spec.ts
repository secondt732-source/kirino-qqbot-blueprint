/** @jest-environment node */
import { describe, expect, test } from "@jest/globals";
import {
  assembleKirinoSystemPrompt,
  beijingDay,
  buildL1Snapshot,
  buildL2EventLines,
  createDefaultEmotion,
  decayEmotion,
  describeEmotion,
  estimateTokens,
  getBeijingSlot,
  L0_STATIC_PROMPT,
  L2_HEADER,
  L3_HEADER,
  nextEmotionForChat,
  resolveRelationshipTier,
  STRONG_HALF_LIFE_MS,
  TOKEN_BUDGET,
} from "../src/server/kirinoPrompt";

describe("kirinoPrompt layer assembly & rules", () => {
  test("relationship ladder: owner directly L3, non-owner capped L2+, L2 at 30", () => {
    expect(resolveRelationshipTier(10, true).id).toBe("L3");
    expect(resolveRelationshipTier(10, true).label).toContain("唯一哥哥");

    expect(resolveRelationshipTier(0, false).id).toBe("L0");
    expect(resolveRelationshipTier(19, false).id).toBe("L0");
    expect(resolveRelationshipTier(20, false).id).toBe("L1");
    expect(resolveRelationshipTier(29, false).id).toBe("L1");
    expect(resolveRelationshipTier(30, false).id).toBe("L2");
    expect(resolveRelationshipTier(59, false).id).toBe("L2");
    expect(resolveRelationshipTier(60, false).id).toBe("L2+");
    expect(resolveRelationshipTier(100, false).id).toBe("L2+");
    expect(resolveRelationshipTier(100, false).label).toContain("严禁喊哥哥");
  });

  test("8 Beijing time slots cover all 24 hours", () => {
    const ids = new Set<string>();
    for (let h = 0; h < 24; h++) {
      ids.add(getBeijingSlot(h).id);
    }
    expect(ids.size).toBe(8);
    expect(getBeijingSlot(3).id).toBe("deep_sleep");
    expect(getBeijingSlot(7).id).toBe("early_morning");
    expect(getBeijingSlot(9).id).toBe("morning_class");
    expect(getBeijingSlot(12).id).toBe("noon_break");
    expect(getBeijingSlot(15).id).toBe("afternoon");
    expect(getBeijingSlot(19).id).toBe("evening_home");
    expect(getBeijingSlot(21).id).toBe("otaku_prime");
    expect(getBeijingSlot(23).id).toBe("late_night");
    expect(getBeijingSlot(1).id).toBe("late_night");
  });

  test("L1 discretizes 5-dim values with zero raw numbers and extreme labels", () => {
    const now = Date.UTC(2026, 11, 30, 14, 0, 0); // 22:00 Beijing -> otaku_prime
    const l1 = buildL1Snapshot(
      {
        qq: "123456789",
        affection: 55,
        mood: 30,
        energy: 10,
        hunger: 15,
        coins: 20,
        closetUnlocked: true,
        closetOpen: true,
        roomState: { outfit: "maid" },
      },
      createDefaultEmotion(now),
      false,
      now
    );
    expect(l1).toContain("L2 里世界宅友");
    expect(l1).toContain("精品女仆装");
    expect(l1).toContain("晚间隐宅自由时间");
    expect(l1).toContain("隐藏柜已打开");
    expect(l1).toContain("困得睁不开眼");
    expect(l1).toContain("饿得肚子咕咕叫");
    expect(l1).toContain("钱包快见底");
    expect(l1).toContain("气鼓鼓炸毛");
    expect(l1).not.toMatch(/55|75\/100|affection|\b10\b|\b15\b|\b20\b|\b30\b/);
  });

  test("L0 -> L1 -> L2 -> L3 order and <=900 token budget trims L3 first, then L2, keeping L0/L1 intact", () => {
    const now = Date.UTC(2026, 11, 30, 10, 0, 0);
    const l1 = buildL1Snapshot(
      {
        qq: "100001",
        affection: 45,
        mood: 80,
        energy: 80,
        hunger: 80,
        coins: 200,
        closetUnlocked: true,
        closetOpen: false,
        roomState: { outfit: "casual" },
      },
      createDefaultEmotion(now),
      false,
      now
    );
    const longL2 = Array.from({ length: 5 }, (_, i) => `刚才互动事件编号${i}：陪桐乃做了一件非常非常非常详细的事情并开心收下了限定甜点与礼物`);
    const longL3 = Array.from({ length: 5 }, (_, i) => ({
      kind: i === 0 ? ("promise" as const) : ("fact" as const),
      text: `这是一条非常长非常长的长期记忆测试条目，用来触发九百预算硬上限的逐条裁剪逻辑并验证先裁长期记忆`,
      dueDate: i === 0 ? beijingDay(now) : null,
    }));

    const { systemPrompt, stats } = assembleKirinoSystemPrompt({
      l1Text: l1,
      l2Lines: longL2,
      l3Items: longL3,
      todayBeijing: beijingDay(now),
    });

    expect(stats.totalTokens).toBeLessThanOrEqual(TOKEN_BUDGET.total);
    expect(estimateTokens(L0_STATIC_PROMPT)).toBeLessThanOrEqual(380);
    expect(estimateTokens(systemPrompt)).toBeLessThanOrEqual(TOKEN_BUDGET.total);
    expect(systemPrompt.startsWith(L0_STATIC_PROMPT)).toBe(true);
    expect(systemPrompt.indexOf(L0_STATIC_PROMPT)).toBe(0);
    expect(systemPrompt.indexOf(l1)).toBeGreaterThan(0);

    const l2Idx = systemPrompt.indexOf(L2_HEADER);
    const l3Idx = systemPrompt.indexOf(L3_HEADER);
    if (l2Idx >= 0) expect(l2Idx).toBeGreaterThan(systemPrompt.indexOf(l1));
    if (l3Idx >= 0 && l2Idx >= 0) expect(l3Idx).toBeGreaterThan(l2Idx);

    // L3 trimmed before L2; L0 & L1 untouched
    expect(stats.l3Trimmed).toBeGreaterThan(0);
    expect(systemPrompt).toContain(l1);
  });

  test("L2 event formatting excludes chat and uses dessert itemName without raw deltas", () => {
    const lines = buildL2EventLines([
      { type: "chat", text: "聊天：「你好」→ 嗨" },
      { type: "feed", text: "投喂了限定甜点（饱食 +26，零花钱 -35）", metaJson: JSON.stringify({ itemName: "草莓布丁" }) },
      { type: "outfit", text: "换上了「精品女仆装」", metaJson: JSON.stringify({ outfit: "maid", outfitLabel: "精品女仆装" }) },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("草莓布丁");
    expect(lines[0]).not.toContain("+26");
    expect(lines[0]).not.toContain("-35");
    expect(lines[1]).toContain("精品女仆装");
  });

  test("emotion landmine triggers 6h tail and apology repairs it; 8h idle halves deviation", () => {
    const t0 = Date.UTC(2026, 11, 30, 8, 0, 0);
    const hit = nextEmotionForChat(createDefaultEmotion(t0), "你脸这么圆啊", t0);
    expect(hit.tailLeft).toBe(3);
    expect(hit.halfLifeMs).toBe(STRONG_HALF_LIFE_MS);
    expect(describeEmotion(hit, t0 + 1000)).toContain("余波未消");

    const repaired = nextEmotionForChat(hit, "对不起，我刚才不该说你脸圆", t0 + 5000);
    expect(repaired.tailLeft).toBe(0);
    expect(repaired.dere).toBeGreaterThan(hit.dere);

    const idleDecayed = decayEmotion(hit, t0 + 9 * 3_600_000);
    expect(idleDecayed.idleHalved).toBe(true);
    expect(idleDecayed.tailLeft).toBe(0);
  });
});
