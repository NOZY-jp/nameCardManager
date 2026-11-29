/**
 * タグ API の E2E（既存 FastAPI と同じパス・ステータス・エラー形）。
 * 前提: 隔離 PostgreSQL（DATABASE_URL）、AUTH_SECRET、SECRET_KEY が設定されていること。
 */

import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "@playwright/test";

const PASSWORD = "DummyPass123!";

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

async function signup(
  request: APIRequestContext,
  prefix = "e2e-tag",
): Promise<void> {
  const email = uniqueEmail(prefix);
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password: PASSWORD },
  });
  expect(registered.status()).toBe(201);
  const login = await request.post("/api/v1/auth/login", {
    data: { email, password: PASSWORD },
  });
  expect(login.status()).toBe(200);
}

test.describe("タグ API", () => {
  test("未認証は 401", async ({ request }) => {
    for (const path of ["/api/v1/tags", "/api/v1/tags/1"]) {
      expect((await request.get(path)).status()).toBe(401);
    }
    expect(
      (await request.post("/api/v1/tags", { data: { name: "x" } })).status(),
    ).toBe(401);
    expect(
      (await request.patch("/api/v1/tags/1", { data: { name: "x" } })).status(),
    ).toBe(401);
    expect((await request.delete("/api/v1/tags/1")).status()).toBe(401);
  });

  test("作成 → 一覧 → 詳細 → 改名 → 削除（既存と同じ形）", async ({
    request,
  }) => {
    await signup(request);

    const created = await request.post("/api/v1/tags", {
      data: { name: "ダミー取引先" },
    });
    expect(created.status()).toBe(201);
    const tag = await created.json();
    expect(tag).toEqual({ id: expect.any(Number), name: "ダミー取引先" });

    const list = await request.get("/api/v1/tags");
    expect(list.status()).toBe(200);
    const tags = await list.json();
    expect(Array.isArray(tags)).toBe(true);
    expect(tags.every((row: object) => Object.keys(row).length === 2)).toBe(
      true,
    );
    expect(tags).toEqual(
      expect.arrayContaining([{ id: tag.id, name: "ダミー取引先" }]),
    );

    const detail = await request.get(`/api/v1/tags/${tag.id}`);
    expect(detail.status()).toBe(200);
    expect(await detail.json()).toEqual({ id: tag.id, name: "ダミー取引先" });

    const renamed = await request.patch(`/api/v1/tags/${tag.id}`, {
      data: { name: "ダミー重要" },
    });
    expect(renamed.status()).toBe(200);
    expect(await renamed.json()).toEqual({ id: tag.id, name: "ダミー重要" });

    const removed = await request.delete(`/api/v1/tags/${tag.id}`);
    expect(removed.status()).toBe(204);
    expect((await request.get(`/api/v1/tags/${tag.id}`)).status()).toBe(404);
  });

  test("重複は 409・空白のみは 422（detail は文字列）・name 欠落は 422（配列）", async ({
    request,
  }) => {
    await signup(request);
    const first = await request.post("/api/v1/tags", {
      data: { name: "ダミー重複" },
    });
    expect(first.status()).toBe(201);

    const duplicate = await request.post("/api/v1/tags", {
      data: { name: "ダミー重複" },
    });
    expect(duplicate.status()).toBe(409);
    expect(await duplicate.json()).toEqual({ detail: "Tag already exists" });

    const blank = await request.post("/api/v1/tags", {
      data: { name: "   " },
    });
    expect(blank.status()).toBe(422);
    expect(await blank.json()).toEqual({
      detail: "Tag name must not be empty",
    });

    const missing = await request.post("/api/v1/tags", { data: {} });
    expect(missing.status()).toBe(422);
    const missingBody = await missing.json();
    expect(Array.isArray(missingBody.detail)).toBe(true);
    expect(missingBody.detail[0]).toMatchObject({
      loc: ["body", "name"],
      msg: expect.any(String),
      type: expect.any(String),
    });

    const tag = await first.json();
    const duplicateOnPatch = await request.patch(`/api/v1/tags/${tag.id}`, {
      data: { name: "ダミー重複" },
    });
    // 自分自身と同じ名前は重複にしない
    expect(duplicateOnPatch.status()).toBe(200);
  });

  test("他ユーザーのタグは 404（存在を漏らさない）", async ({ request }) => {
    await signup(request, "e2e-tag-a");
    const created = await request.post("/api/v1/tags", {
      data: { name: "ダミーA専用" },
    });
    expect(created.status()).toBe(201);
    const tag = await created.json();

    // 別ユーザーでログインし直す（Cookie は同じ request context）
    await signup(request, "e2e-tag-b");
    expect((await request.get(`/api/v1/tags/${tag.id}`)).status()).toBe(404);
    expect(
      (
        await request.patch(`/api/v1/tags/${tag.id}`, { data: { name: "x" } })
      ).status(),
    ).toBe(404);
    expect((await request.delete(`/api/v1/tags/${tag.id}`)).status()).toBe(404);
  });
});
