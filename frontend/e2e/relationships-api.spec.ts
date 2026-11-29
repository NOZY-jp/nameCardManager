/**
 * 所属（relationships）API の E2E。`tree` は再帰 CTE で親子を返す。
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
  prefix = "e2e-rel",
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

type Node = {
  id: number;
  name: string;
  parent_id: number | null;
  full_path: string;
  created_at: string;
  updated_at: string;
};

async function createNode(
  request: APIRequestContext,
  name: string,
  parentId: number | null = null,
): Promise<Node> {
  const response = await request.post("/api/v1/relationships", {
    data: { name, parent_id: parentId },
  });
  expect(response.status()).toBe(201);
  return (await response.json()) as Node;
}

test.describe("所属 API", () => {
  test("未認証は 401", async ({ request }) => {
    for (const path of [
      "/api/v1/relationships",
      "/api/v1/relationships/tree",
      "/api/v1/relationships/1",
    ]) {
      expect((await request.get(path)).status()).toBe(401);
    }
  });

  test("作成 → 一覧（ルートのみ）→ ツリー → 改名 → 削除", async ({
    request,
  }) => {
    await signup(request);
    const root = await createNode(request, "ダミー商事");
    const child = await createNode(request, "営業部", root.id);
    const grand = await createNode(request, "第一課", child.id);
    const other = await createNode(request, "ダミー財団");

    // 既存 FastAPI と同じキー・形式（時刻は +00:00 の ISO）
    expect(root).toMatchObject({
      id: expect.any(Number),
      name: "ダミー商事",
      parent_id: null,
      full_path: "ダミー商事",
    });
    expect(child.full_path).toBe("ダミー商事/営業部");
    expect(grand.full_path).toBe("ダミー商事/営業部/第一課");
    expect(root.created_at).toMatch(/\+00:00$/);
    expect(root.updated_at).toMatch(/\+00:00$/);

    const list = await request.get("/api/v1/relationships");
    expect(list.status()).toBe(200);
    const roots = (await list.json()) as Node[];
    expect(roots.map((node) => node.id).sort()).toEqual(
      [root.id, other.id].sort(),
    );

    const treeResponse = await request.get("/api/v1/relationships/tree");
    expect(treeResponse.status()).toBe(200);
    type TreeNode = Node & { children: TreeNode[] };
    const tree = (await treeResponse.json()) as TreeNode[];
    const node = tree.find((entry) => entry.id === root.id);
    expect(node).toBeTruthy();
    expect(node?.full_path).toBe("ダミー商事");
    expect(node?.children.map((entry) => entry.name)).toEqual(["営業部"]);
    expect(node?.children[0].full_path).toBe("ダミー商事/営業部");
    expect(node?.children[0].children[0]).toMatchObject({
      name: "第一課",
      full_path: "ダミー商事/営業部/第一課",
      parent_id: child.id,
      children: [],
    });

    // 改名すると子の full_path も変わる
    const renamed = await request.patch(`/api/v1/relationships/${child.id}`, {
      data: { name: "営業本部" },
    });
    expect(renamed.status()).toBe(200);
    expect((await renamed.json()).full_path).toBe("ダミー商事/営業本部");
    const grandAfter = await request.get(`/api/v1/relationships/${grand.id}`);
    expect((await grandAfter.json()).full_path).toBe(
      "ダミー商事/営業本部/第一課",
    );

    // 子を持つノードは削除できない
    const deleteParent = await request.delete(
      `/api/v1/relationships/${child.id}`,
    );
    expect(deleteParent.status()).toBe(400);
    expect(await deleteParent.json()).toEqual({
      detail: "Cannot delete node with children",
    });

    // リーフは削除できる
    expect(
      (await request.delete(`/api/v1/relationships/${grand.id}`)).status(),
    ).toBe(204);
    expect(
      (await request.get(`/api/v1/relationships/${grand.id}`)).status(),
    ).toBe(404);
  });

  test("循環参照・不正な親・空の名前は 400/422", async ({ request }) => {
    await signup(request);
    const root = await createNode(request, "ダミー商事");
    const child = await createNode(request, "営業部", root.id);

    const selfParent = await request.patch(`/api/v1/relationships/${root.id}`, {
      data: { parent_id: root.id },
    });
    expect(selfParent.status()).toBe(400);
    expect(await selfParent.json()).toEqual({
      detail: "Circular reference detected",
    });

    // 子を親の親にすると循環する
    const descendantParent = await request.patch(
      `/api/v1/relationships/${root.id}`,
      { data: { parent_id: child.id } },
    );
    expect(descendantParent.status()).toBe(400);
    expect(await descendantParent.json()).toEqual({
      detail: "Circular reference detected",
    });

    const invalidParent = await request.patch(
      `/api/v1/relationships/${child.id}`,
      { data: { parent_id: 99999999 } },
    );
    expect(invalidParent.status()).toBe(400);
    expect(await invalidParent.json()).toEqual({
      detail: "Invalid parent_id",
    });

    const blankName = await request.post("/api/v1/relationships", {
      data: { name: "  " },
    });
    expect(blankName.status()).toBe(422);
    expect(await blankName.json()).toEqual({
      detail: "Name must not be empty",
    });

    // parent_id を null にするとルートへ戻る
    const toRoot = await request.patch(`/api/v1/relationships/${child.id}`, {
      data: { parent_id: null },
    });
    expect(toRoot.status()).toBe(200);
    expect((await toRoot.json()).parent_id).toBeNull();
  });

  test("他ユーザーのノードは 404", async ({ request }) => {
    await signup(request, "e2e-rel-a");
    const owned = await createNode(request, "ダミーA専用");
    await signup(request, "e2e-rel-b");
    expect(
      (await request.get(`/api/v1/relationships/${owned.id}`)).status(),
    ).toBe(404);
    expect(
      (await request.delete(`/api/v1/relationships/${owned.id}`)).status(),
    ).toBe(404);
  });
});
