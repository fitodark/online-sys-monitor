import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Contrast and accessible names on the dashboard and a detail page, in both themes. A contrast
// failure is fixed in the component (use the right token), never by changing the token values.
const RULES = ["color-contrast", "button-name", "label", "link-name"];
const NAME = "Sistema A11y";
const UI = { timeout: 15_000 };

async function expectNoViolations(page: Page, where: string) {
  const { violations, passes, inapplicable } = await new AxeBuilder({ page })
    .withRules(RULES)
    .analyze();
  // Not a vacuous pass: every rule ran, and the ones that matter on these pages found elements.
  // "label" covers text inputs only, and these pages have none (their selects are named).
  const ran = [...passes, ...inapplicable, ...violations].map((r) => r.id);
  expect([...new Set(ran)].sort(), `rules run on ${where}`).toEqual([...RULES].sort());
  const passed = passes.map((r) => r.id);
  for (const rule of ["color-contrast", "button-name", "link-name"]) {
    if (!violations.some((v) => v.id === rule))
      expect(passed, `${rule} on ${where}`).toContain(rule);
  }
  const summary = violations.map((v) => ({
    rule: v.id,
    nodes: v.nodes.map((n) => `${n.target.join(" ")} — ${n.failureSummary ?? ""}`),
  }));
  expect(summary, `axe violations on ${where}`).toEqual([]);
}

let systemId = "";

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await page.goto("/login");
  await page.getByLabel("Usuario").fill("e2e-admin");
  await page.getByLabel("Contraseña").fill("E2e-Admin-Passw0rd!");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Panel" })).toBeVisible(UI);
  // beforeAll runs again in a new worker after a failure: reuse the system if it exists.
  const list = (await (await page.request.get("/api/systems")).json()) as {
    items: { id: string; name: string }[];
  };
  const existing = list.items.find((item) => item.name === NAME);
  if (existing !== undefined) {
    systemId = existing.id;
  } else {
    const created = await page.request.post("/api/systems", {
      data: {
        name: NAME,
        environment: "QA",
        healthUrl: "http://127.0.0.1:3201/health",
        readyUrl: "http://127.0.0.1:3201/ready",
        intervalSeconds: 10,
      },
    });
    expect(created.status()).toBe(201);
    systemId = ((await created.json()) as { id: string }).id;
  }
  await page.close();
});

// Leave the database as found: later specs (admin.spec.ts) expect no leftover systems.
test.afterAll(async ({ browser }) => {
  if (systemId === "") return;
  const page = await browser.newPage();
  await page.goto("/login");
  await page.getByLabel("Usuario").fill("e2e-admin");
  await page.getByLabel("Contraseña").fill("E2e-Admin-Passw0rd!");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Panel" })).toBeVisible(UI);
  const deleted = await page.request.delete(`/api/systems/${systemId}`, { data: {} });
  expect(deleted.status()).toBe(204);
  await page.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`no axe violations on the dashboard and the detail page in the ${theme} theme`, async ({
    page,
  }) => {
    await page.addInitScript((value) => localStorage.setItem("msl-theme", value), theme);
    await page.goto("/login");
    await page.getByLabel("Usuario").fill("e2e-admin");
    await page.getByLabel("Contraseña").fill("E2e-Admin-Passw0rd!");
    await page.getByRole("button", { name: "Entrar" }).click();

    const html = page.locator("html");
    if (theme === "dark") await expect(html).toHaveClass(/(^|\s)dark(\s|$)/);
    else await expect(html).not.toHaveClass(/(^|\s)dark(\s|$)/);

    await expect(page.getByRole("heading", { name: "Panel" })).toBeVisible(UI);
    await expect(page.getByRole("article", { name: NAME })).toBeVisible(UI);
    await expect(
      page.locator("dt", { hasText: "Total" }).locator("xpath=following-sibling::dd"),
    ).not.toHaveText("—", UI);
    await expectNoViolations(page, `/ (${theme})`);

    await page.goto(`/systems/${systemId}`);
    await expect(page.getByRole("heading", { name: NAME, level: 1 })).toBeVisible(UI);
    await expect(page.getByRole("heading", { name: "Incidentes" })).toBeVisible(UI);
    const chart = page.getByRole("img", { name: /Latencia de health/ });
    await expect(chart.or(page.getByText("Sin chequeos en el periodo"))).toBeVisible(UI);
    if (theme === "dark") await expect(html).toHaveClass(/(^|\s)dark(\s|$)/);
    await expectNoViolations(page, `/systems/<id> (${theme})`);
  });
}
