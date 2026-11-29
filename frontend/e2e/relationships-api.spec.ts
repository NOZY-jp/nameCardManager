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

  test("並行 PATCH でも循環を作れない（A↔B の同時付け替え）", async ({
    request,
  }) => {
    await signup(request);
    const a = await createNode(request, "並行A");
    const b = await createNode(request, "並行B");

    // 同時に「A.parent=B」「B.parent=A」を投げる。直列化していないと両方成功して循環する。
    const [r1, r2] = await Promise.all([
      request.patch(`/api/v1/relationships/${a.id}`, {
        data: { parent_id: b.id },
      }),
      request.patch(`/api/v1/relationships/${b.id}`, {
        data: { parent_id: a.id },
      }),
    ]);
    const statuses = [r1.status(), r2.status()].sort();
    // 片方だけが成功し、もう片方は循環として拒否される
    expect(statuses).toEqual([200, 400]);
    const rejected = r1.status() === 400 ? r1 : r2;
    expect(await rejected.json()).toEqual({
      detail: "Circular reference detected",
    });

    // 循環していれば tree から両方消える（ルートから辿れない）
    const treeResponse = await request.get("/api/v1/relationships/tree");
    type TreeNode = { name: string; children: TreeNode[] };
    const collect = (nodes: TreeNode[]): string[] =>
      nodes.flatMap((node) => [node.name, ...collect(node.children)]);
    const names = collect((await treeResponse.json()) as TreeNode[]).sort();
    expect(names).toEqual(["並行A", "並行B"].sort());

    // 循環が無いので、後続の付け替えも成功する（循環があると応答が返らない）
    const c = await createNode(request, "並行C");
    const reparent = await request.patch(`/api/v1/relationships/${a.id}`, {
      data: { parent_id: c.id },
    });
    expect(reparent.status()).toBe(200);
    expect((await reparent.json()).full_path).toBe("並行C/並行A");
  });

  test("50段の階層は全てツリーに出て、末端を根にするのは拒否", async ({
    request,
  }) => {
    await signup(request);
    const nodes: Node[] = [];
    let parentId: number | null = null;
    for (let depth = 0; depth < 50; depth += 1) {
      const node = await createNode(request, `階層${depth}`, parentId);
      nodes.push(node);
      parentId = node.id;
    }
    expect(nodes[49].full_path.split("/")).toHaveLength(50);

    type TreeNode = Node & { children: TreeNode[] };
    const tree = (await (
      await request.get("/api/v1/relationships/tree")
    ).json()) as TreeNode[];
    let node: TreeNode | undefined = tree.find(
      (entry) => entry.name === "階層0",
    );
    let depthCount = 0;
    while (node) {
      depthCount += 1;
      node = node.children[0];
    }
    expect(depthCount).toBe(50);

    // 根を末端の下へ付けると循環（子孫を親にする）
    const cyclic = await request.patch(`/api/v1/relationships/${nodes[0].id}`, {
      data: { parent_id: nodes[49].id },
    });
    expect(cyclic.status()).toBe(400);
    expect(await cyclic.json()).toEqual({
      detail: "Circular reference detected",
    });

    // 循環していないので、末端の削除はリーフとして成功する
    expect(
      (await request.delete(`/api/v1/relationships/${nodes[49].id}`)).status(),
    ).toBe(204);
  });

  test("深さは100段まで（101段目は 400・最深への付け替えは循環で 400）", async ({
    request,
  }) => {
    test.setTimeout(180_000);
    await signup(request);
    // 根を深さ 0 として 100 段（100 ノード）まで作れる
    const nodes: Node[] = [];
    let parentId: number | null = null;
    for (let depth = 0; depth < 100; depth += 1) {
      const node = await createNode(request, `深${depth}`, parentId);
      nodes.push(node);
      parentId = node.id;
    }
    expect(nodes[99].full_path.split("/")).toHaveLength(100);

    // 101 段目は書き込み時に拒否される
    const tooDeep = await request.post("/api/v1/relationships", {
      data: { name: "深100", parent_id: nodes[99].id },
    });
    expect(tooDeep.status()).toBe(400);
    expect(await tooDeep.json()).toEqual({
      detail: "Maximum nesting depth exceeded",
    });

    // 再現手順（深い階層の根を最深ノードの下へ）: 循環として拒否される
    const cyclic = await request.patch(`/api/v1/relationships/${nodes[0].id}`, {
      data: { parent_id: nodes[99].id },
    });
    expect(cyclic.status()).toBe(400);
    expect(await cyclic.json()).toEqual({
      detail: "Circular reference detected",
    });

    // 循環していないので tree に 100 段すべて出る
    type TreeNode = Node & { children: TreeNode[] };
    const tree = (await (
      await request.get("/api/v1/relationships/tree")
    ).json()) as TreeNode[];
    let node: TreeNode | undefined = tree.find((entry) => entry.name === "深0");
    let depthCount = 0;
    while (node) {
      depthCount += 1;
      node = node.children[0];
    }
    expect(depthCount).toBe(100);
  });

  test("サブツリーの移動で深さが上限を超える場合は 400（循環ではない）", async ({
    request,
  }) => {
    test.setTimeout(180_000);
    await signup(request);
    const buildChain = async (prefix: string, count: number) => {
      const chain: Node[] = [];
      let parentId: number | null = null;
      for (let depth = 0; depth < count; depth += 1) {
        const node = await createNode(request, `${prefix}${depth}`, parentId);
        chain.push(node);
        parentId = node.id;
      }
      return chain;
    };
    // 60 段の鎖を2本（各鎖の高さは 59）
    const chainA = await buildChain("A", 60);
    const chainB = await buildChain("B", 60);

    // B の根（高さ 59）を A の最深（深さ 59）へ付けると 59+1+59 = 119 段 → 400
    const moved = await request.patch(`/api/v1/relationships/${chainB[0].id}`, {
      data: { parent_id: chainA[59].id },
    });
    expect(moved.status()).toBe(400);
    expect(await moved.json()).toEqual({
      detail: "Maximum nesting depth exceeded",
    });

    // 浅い位置（A の根の下）への移動は成功する
    const ok = await request.patch(`/api/v1/relationships/${chainB[0].id}`, {
      data: { parent_id: chainA[0].id },
    });
    expect(ok.status()).toBe(200);
    expect((await ok.json()).full_path.split("/")).toHaveLength(2);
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
