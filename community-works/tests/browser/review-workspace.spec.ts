import { expect, test } from "@playwright/test";
const reviewer = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const first = "10000000-0000-4000-8000-000000000001",
  second = "10000000-0000-4000-8000-000000000002";
async function login(page: import("@playwright/test").Page) {
  const payload = {
    sub: reviewer,
    aud: "authenticated",
    role: "authenticated",
    aal: "aal2",
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const token = [
    Buffer.from('{"alg":"HS256"}').toString("base64url"),
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    Buffer.from("fixture-signature").toString("base64url"),
  ].join(".");
  await page.addInitScript(
    (session) =>
      localStorage.setItem(
        "storyforge-community-works-auth-v1",
        JSON.stringify(session),
      ),
    {
      access_token: token,
      refresh_token: "fixture-refresh",
      expires_at: payload.exp,
      expires_in: 3600,
      token_type: "bearer",
      user: {
        id: reviewer,
        aud: "authenticated",
        role: "authenticated",
        email: "fixture@example.invalid",
      },
    },
  );
  await page.route("https://community-fixture.invalid/auth/v1/user", (route) =>
    route.fulfill({
      json: {
        id: reviewer,
        aud: "authenticated",
        role: "authenticated",
        factors: [
          { id: "fixture-factor", factor_type: "totp", status: "verified" },
        ],
      },
    }),
  );
}
test("review workspace keeps long evidence readable, notes local to each task and actions single-flight", async ({
  page,
}, info) => {
  await page.request.get("/__fixture/reset");
  await login(page);
  let items = [first, second].map((id, i) => ({
    id,
    publication_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    author_uid: reviewer,
    display_name: `读者 ${i + 1}`,
    body: i ? "第二条评论" : "第一条评论。".repeat(200),
    status: "pending",
    created_at: `2026-12-01T0${i}:00:00Z`,
  }));
  await page.route("**/api/community/v1/comments?scope=queue", (route) =>
    route.fulfill({ json: { items } }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const decisions: unknown[] = [];
  await page.route("**/api/community/v1/comment-decision", async (route) => {
    decisions.push(route.request().postDataJSON());
    await gate;
    items = items.filter((item) => item.id !== second);
    await route.fulfill({ json: { status: "approved" } });
  });
  await page.goto("/community-works/review");
  await expect(page.locator(".review-task-row")).toHaveCount(2);
  await page.locator(".review-task-row").filter({ hasText: "读者 1" }).click();
  await page.getByLabel("内部审核备注").fill("第一条专属意见");
  await expect(
    page.getByRole("button", { name: "批准评论", exact: true }),
  ).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({ path: info.outputPath("review-long-evidence.png") });
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  await page.locator(".review-task-row").filter({ hasText: "读者 2" }).click();
  await expect(page.getByLabel("内部审核备注")).toHaveValue("");
  await page.getByLabel("内部审核备注").fill("第二条审核意见");
  await page.getByRole("button", { name: "批准评论", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "批准评论", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "返回列表", exact: true }),
  ).toBeDisabled();
  expect(decisions).toEqual([
    {
      commentId: second,
      decision: "approve",
      reasonCode: "reviewed_content",
      privateNote: "第二条审核意见",
    },
  ]);
  release();
  await expect(page.locator(".review-task-row")).toHaveCount(1);
  await expect(
    page.getByText("评论已处理：approved", { exact: true }),
  ).toBeVisible();
  await page.route("**/api/community/v1/reports?scope=queue", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.getByRole("button", { name: "刷新待办", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "当前不能执行审核" }),
  ).toBeVisible();
  await expect(page.locator(".review-task-row")).toHaveCount(0);
  await expect(
    page.getByText("当前没有待处理任务", { exact: true }),
  ).toHaveCount(0);
});
