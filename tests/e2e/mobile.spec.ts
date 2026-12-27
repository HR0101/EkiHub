import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Page } from "@playwright/test";

/** 新宿・横浜から集まる条件の共有リンク */
const RESULTS_PATH = `/results?${new URLSearchParams({
  o: "新宿,横浜",
  people: "1,1",
  mode: "A",
  w: "60",
  fw: "0",
})}`;

/** 外部へ接続せず、画面で起きた例外を失敗として扱う */
const test = base.extend<{ guardPage: void }>({
  guardPage: [
    async ({ page, baseURL }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      // 地図のタイルなど、外部の都合でテストが揺れないようにする
      await page.route(
        (url) => url.origin !== baseURL && url.protocol.startsWith("http"),
        (route) => route.abort(),
      );
      await use();
      expect(errors, "画面で例外が起きていない").toEqual([]);
    },
    { auto: true },
  ],
});

/** 候補の一覧から駅を選ぶ */
async function pickStation(page: Page, index: number, query: string, name: string) {
  const input = page.getByRole("combobox", { name: `最寄駅 ${index}`, exact: true });
  await input.tap();
  await input.pressSequentially(query);
  await page
    .getByRole("option")
    .filter({ hasText: new RegExp(`^${name}`) })
    .first()
    .tap();
  await expect(input).toHaveValue(name);
}

async function fillStations(page: Page) {
  // 候補は駅一覧を受け取ってから出る
  const stations = page.waitForResponse((response) =>
    response.url().endsWith("/api/stations"),
  );
  await page.goto("/");
  await (await stations).finished();
  await pickStation(page, 1, "しんじゅく", "新宿");
  await pickStation(page, 2, "よこはま", "横浜");
}

const submitButton = (page: Page) =>
  page.getByRole("button", { name: "中心駅を検索する" });
const stationName = (page: Page) => page.locator(".result-card__name");

/** 横にはみ出していないこと */
async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("駅を入れて検索し、候補を比べて共有できる", async ({ page }) => {
  await page.addInitScript(() => {
    const shared: ShareData[] = [];
    Object.assign(window, { shared });
    navigator.share = async (data) => void shared.push(data ?? {});
  });
  await fillStations(page);
  await submitButton(page).tap();
  await expect(page).toHaveURL(/\/results\?o=/);
  await expect(stationName(page)).toBeVisible();

  // 結果のすぐ後に比較がある
  const candidates = page.locator(".ranking-mobile__row");
  const mapTop = (await page.locator("#result-map").boundingBox())!.y;
  expect((await candidates.first().boundingBox())!.y).toBeLessThan(mapTop);

  const picked = await candidates
    .nth(2)
    .locator(".ranking-mobile__name")
    .innerText();
  await candidates.nth(2).tap();
  await expect(stationName(page)).toHaveText(picked);
  await expect(stationName(page)).toBeInViewport();

  await page.getByRole("button", { name: "共有", exact: true }).tap();
  const shared = await page.evaluate(
    () => (window as unknown as { shared: ShareData[] }).shared,
  );
  expect(shared).toHaveLength(1);
  expect(shared[0]!.text).toContain(picked);
  expect(new URL(shared[0]!.url!).searchParams.get("station")).toBe(picked);

  // 共有されたURLを開いた人にも、同じ駅が出る
  await page.goto(shared[0]!.url!);
  await expect(stationName(page)).toHaveText(picked);
});

test("短縮リンクを作ると共有に使われ、駅を変えると使われない", async ({ page }) => {
  await page.addInitScript(() => {
    const shared: ShareData[] = [];
    Object.assign(window, { shared });
    navigator.share = async (data) => void shared.push(data ?? {});
  });
  const share = async () => {
    await page.getByRole("button", { name: "共有", exact: true }).tap();
    return page.evaluate(
      () => (window as unknown as { shared: ShareData[] }).shared.at(-1)!.url!,
    );
  };
  await page.goto(RESULTS_PATH);
  const first = await stationName(page).innerText();
  await page.locator(".result-actions__more > summary").tap();
  await page.getByRole("button", { name: "短縮リンクを作る" }).tap();
  await expect(page.getByText("短縮リンクを作りました")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await expectNoOverflow(page);
  const shortUrl = await share();
  expect(new URL(shortUrl).pathname).toMatch(/^\/s\/[\w-]{12}$/);

  await page.locator(".ranking-mobile__row").nth(1).tap();
  await expect(stationName(page)).not.toHaveText(first);
  expect(new URL(await share()).pathname).toBe("/results");

  await page.goto(shortUrl);
  await expect(page).toHaveURL(/\/results\?o=/);
  await expect(stationName(page)).toHaveText(first);
});

test("短縮リンクを作れなくても、長いURLで共有できる", async ({ page }) => {
  await page.route("**/api/share", (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto(RESULTS_PATH);
  await page.locator(".result-actions__more > summary").tap();
  await page.getByRole("button", { name: "短縮リンクを作る" }).tap();
  await expect(page.getByText("短縮リンクを作れませんでした")).toBeVisible();
  await expect(page.getByRole("button", { name: "短縮リンクを作る" })).toBeEnabled();
});

test("使えない短縮リンクは、理由と次の操作を示す", async ({ page }) => {
  const response = await page.goto("/s/expired00000");
  expect(response!.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "このリンクは使えません" })).toBeVisible();
  await expect(page.getByRole("link", { name: "← ホームに戻る" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-design", "violet");
});

test("オフラインなら理由を示し、つながったら検索できる", async ({ page, context }) => {
  await fillStations(page);
  await context.setOffline(true);
  await submitButton(page).tap();
  await expect(page.getByText(/通信できませんでした/)).toBeVisible();
  await context.setOffline(false);
  await submitButton(page).tap();
  await expect(stationName(page)).toBeVisible();
});

test("共有リンクの表示に失敗しても、再試行で復帰できる", async ({ page }) => {
  let isDown = true;
  await page.route("**/api/center", (route) =>
    isDown && route.request().method() === "POST"
      ? route.fulfill({ status: 502, contentType: "text/html", body: "<html>" })
      : route.fallback(),
  );
  await page.goto(RESULTS_PATH);
  const retry = page.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  isDown = false;
  await retry.tap();
  await expect(stationName(page)).toBeVisible();
});

test("駅一覧を取得できなくても、再読み込みせずに復旧できる", async ({ page }) => {
  let isDown = true;
  await page.route("**/api/stations", (route) =>
    isDown ? route.fulfill({ status: 500, body: "" }) : route.fallback(),
  );
  await page.goto("/");
  const retry = page.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  isDown = false;
  await retry.tap();
  await expect(retry).toBeHidden();
  await pickStation(page, 1, "しんじゅく", "新宿");
});

test("集合時刻から出発時刻を出せる", async ({ page }) => {
  await page.goto(RESULTS_PATH);
  await page.getByText("集合時刻から出発時刻を計算").tap();
  await page.getByLabel(/集合する日時/).fill("2030-01-01T00:05");
  await expect(page.locator(".departure-plan__list li").first()).toContainText(
    /12\/31 23:\d\d 発/,
  );
});

test("共有リンクのプレビューに最寄駅を出さない", async ({ request }) => {
  const html = await (await request.get(RESULTS_PATH)).text();
  const head = html.slice(0, html.indexOf("</head>"));
  expect(head).toMatch(/<meta property="og:title" content="集合駅の候補: [^"]+"/);
  expect(head).toContain("（推定）");
  expect(head).not.toContain("横浜");
});

test("オフラインで開くと案内を出し、つながると元のページを開く", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);

  await context.setOffline(true);
  await page.goto(RESULTS_PATH);
  await expect(page.getByRole("heading", { name: "オフラインです" })).toBeVisible();

  // 「つながった」と通知された直後は、まだ通信できないことがある
  let checks = 0;
  await page.route("**/api/health", (route) =>
    checks++ === 0 ? route.abort() : route.fallback(),
  );
  await context.setOffline(false);
  // 案内ページは3秒ごとに確かめ直すので、その分だけ長く待つ
  await expect(stationName(page)).toBeVisible({ timeout: 15_000 });
  expect(checks).toBeGreaterThan(1);

  // 端末に残すのは案内ページだけで、検索結果などは残さない
  const saved = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys();
      urls.push(...requests.map((request) => new URL(request.url).pathname));
    }
    return urls;
  });
  expect(saved).toEqual(["/offline.html"]);
});

test("ホーム画面に追加するための情報がそろっている", async ({ page, request }) => {
  await page.goto("/");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({ start_url: "/", display: "standalone" });
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.headers()["content-type"]).toBe("image/png");
  }
});

for (const locale of ["ja", "en", "zh", "ko"]) {
  test(`幅320pxで横にはみ出さない（${locale}）`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addInitScript(
      (value) => localStorage.setItem("ekihub-locale", value),
      locale,
    );
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expectNoOverflow(page);
    await page.goto(RESULTS_PATH);
    await expect(stationName(page)).toBeVisible();
    await expectNoOverflow(page);
  });
}

for (const [name, path] of [
  ["入力", "/"],
  ["結果", RESULTS_PATH],
] as const) {
  test(`${name}画面にアクセシビリティの問題がない`, async ({ page }) => {
    // 動きの途中の薄い文字を、色の差が足りないと判定しないようにする
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    if (path !== "/") await expect(stationName(page)).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      // 地図の中身は Leaflet が作るため対象外
      .exclude(".leaflet-container")
      .analyze();
    expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.target}`)).toEqual([]);
  });
}
