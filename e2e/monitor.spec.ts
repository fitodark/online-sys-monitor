import { expect, test } from "@playwright/test";

// The monitoring cycle end to end: the fake target (e2e/fake-target.ts, port 3201) switches mode
// and the dashboard card follows through the server's probes and SSE, without reloading.
const TARGET = "http://127.0.0.1:3201";
const NAME = "Objetivo E2E";
const STATUS_WAIT = { timeout: 60_000 };

test("the dashboard card follows the target through UP, DEGRADED, DOWN and back to UP", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.request.post(`${TARGET}/__control/up`);

  await page.goto("/login");
  await page.getByLabel("Usuario").fill("e2e-admin");
  await page.getByLabel("Contraseña").fill("E2e-Admin-Passw0rd!");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Panel" })).toBeVisible({ timeout: 15_000 });

  const created = await page.request.post("/api/systems", {
    data: {
      name: NAME,
      environment: "PROD",
      healthUrl: `${TARGET}/health`,
      readyUrl: `${TARGET}/ready`,
      intervalSeconds: 10,
    },
  });
  expect(created.status()).toBe(201);

  // From here on the page is never reloaded: every change arrives through SSE.
  const card = page.getByRole("article", { name: NAME });
  await expect(card).toHaveAttribute("data-status", "UP", STATUS_WAIT);
  await expect(card.getByText("En línea")).toBeVisible();
  await expect(card.getByText("9.9.9")).toBeVisible();
  await expect(card.getByText("e2e0001")).toBeVisible();

  await page.request.post(`${TARGET}/__control/ready-down`);
  await expect(card).toHaveAttribute("data-status", "DEGRADED", STATUS_WAIT);
  await expect(card.getByText("Degradado")).toBeVisible();

  await page.request.post(`${TARGET}/__control/down`);
  await expect(card).toHaveAttribute("data-status", "DOWN", STATUS_WAIT);
  await expect(card.getByText("Caído")).toBeVisible();

  await page.request.post(`${TARGET}/__control/up`);
  await expect(card).toHaveAttribute("data-status", "UP", STATUS_WAIT);
  await expect(card.getByText("En línea")).toBeVisible();
});
