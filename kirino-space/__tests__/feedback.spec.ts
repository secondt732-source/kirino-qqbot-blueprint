/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NextApiRequest, NextApiResponse } from "next";
import { afterAll, describe, expect, test } from "@jest/globals";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kirino-feedback-test-"));
process.env.KIRINO_DATA_DIR = tmpDir;

const dbMod = require("../src/server/kirinoDb") as typeof import("../src/server/kirinoDb");
const feedbackApi = require("../src/pages/api/kirino/feedback").default as (
  req: NextApiRequest,
  res: NextApiResponse
) => void;

function mockRes() {
  const state: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(data: any) {
      state.body = data;
      return res;
    },
  } as unknown as NextApiResponse;
  return { res, state };
}

afterAll(() => {
  try {
    dbMod.db.close();
  } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("kirino feedback server storage & rate limit", () => {
  test("rejects non-POST requests and unauthenticated POST requests", () => {
    const getRes = mockRes();
    feedbackApi({ method: "GET", headers: {} } as NextApiRequest, getRes.res);
    expect(getRes.state.statusCode).toBe(405);

    const unauthRes = mockRes();
    feedbackApi(
      { method: "POST", headers: {}, body: { category: "房间画面", content: "测试" } } as NextApiRequest,
      unauthRes.res
    );
    expect(unauthRes.state.statusCode).toBe(401);
  });

  test("persists feedback to SQLite with outfit/viewport and enforces cooldown", () => {
    const qq = "100012345";
    const invite = dbMod.createInviteCode({ qq, nickname: "测试君" });
    const reg = dbMod.registerWithInvite({ qq, password: "test-password-1", code: invite.code });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    // Validate empty / overlong / bad category rejection
    const emptyRes = mockRes();
    feedbackApi(
      {
        method: "POST",
        headers: { authorization: `Bearer ${reg.token}` },
        body: { category: "房间画面", content: "   ", viewport: "390x844" },
      } as NextApiRequest,
      emptyRes.res
    );
    expect(emptyRes.state.statusCode).toBe(400);

    const badCatRes = mockRes();
    feedbackApi(
      {
        method: "POST",
        headers: { authorization: `Bearer ${reg.token}` },
        body: { category: "不存在分类", content: "你好", viewport: "390x844" },
      } as NextApiRequest,
      badCatRes.res
    );
    expect(badCatRes.state.statusCode).toBe(400);

    const overlongRes = mockRes();
    feedbackApi(
      {
        method: "POST",
        headers: { authorization: `Bearer ${reg.token}` },
        body: { category: "玩法建议", content: "a".repeat(301), viewport: "390x844" },
      } as NextApiRequest,
      overlongRes.res
    );
    expect(overlongRes.state.statusCode).toBe(400);

    // Valid submission
    const okRes = mockRes();
    feedbackApi(
      {
        method: "POST",
        headers: { authorization: `Bearer ${reg.token}` },
        body: { category: "房间画面", content: "手机竖屏下沙发有点挡鞋子", viewport: "390x844" },
      } as NextApiRequest,
      okRes.res
    );
    expect(okRes.state.statusCode).toBe(200);
    expect(okRes.state.body.ok).toBe(true);
    expect(typeof okRes.state.body.id).toBe("number");

    const saved = dbMod.db.prepare("SELECT * FROM feedback WHERE id = ?").get(okRes.state.body.id);
    expect(saved.qq).toBe(qq);
    expect(saved.nickname).toBe("测试君");
    expect(saved.category).toBe("房间画面");
    expect(saved.content).toBe("手机竖屏下沙发有点挡鞋子");
    expect(saved.outfit).toBe("夏季水手校服(uniform)");
    expect(saved.viewport).toBe("390x844");
    expect(typeof saved.created_at).toBe("number");

    // Immediate second submission triggers server anti-spam cooldown (429)
    const spamRes = mockRes();
    feedbackApi(
      {
        method: "POST",
        headers: { authorization: `Bearer ${reg.token}` },
        body: { category: "Bug 报错", content: "连续点击测试", viewport: "390x844" },
      } as NextApiRequest,
      spamRes.res
    );
    expect(spamRes.state.statusCode).toBe(429);
    expect(spamRes.state.body.ok).toBe(false);
    expect(spamRes.state.body.error).toContain("秒后再试");
  });
});
