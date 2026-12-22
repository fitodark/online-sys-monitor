import { expect, type Page, test } from "@playwright/test";

// The admin cycle on the built server (see playwright.config.ts). The health URL points at a
// closed port, so the new system stays "Verificando" until its second failed probe, 30 s later.
const ADMIN = { username: "e2e-admin", password: "E2e-Admin-Passw0rd!" };
const NAME = "Sistema E2E Admin";
const RENAMED = "Sistema E2E Editado";
const HEALTH_URL = "http://127.0.0.1:9/health";
const UI = { timeout: 15_000 };

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Usuario").fill(ADMIN.username);
  await page.getByLabel("Contraseña").fill(ADMIN.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Panel" })).toBeVisible(UI);
}

const card = (page: Page, name: string) =>
  page.getByTestId("system-card").and(page.getByRole("article", { name, exact: true }));

async function openAdmin(page: Page) {
  await page.goto("/admin/systems");
  await expect(page.getByRole("heading", { name: "Sistemas", level: 1 })).toBeVisible(UI);
}

test("an admin creates, edits, pauses, resumes, inspects and deletes a system", async ({
  page,
}) => {
  await login(page);

  // Create.
  await openAdmin(page);
  await page.getByRole("button", { name: "Nuevo sistema" }).first().click();
  const createDialog = page.getByRole("dialog", { name: "Nuevo sistema" });
  await expect(createDialog).toBeVisible(UI);
  await createDialog.getByLabel("Nombre", { exact: true }).fill(NAME);
  await createDialog.getByLabel("Entorno").selectOption("QA");
  await createDialog.getByLabel("URL de health").fill(HEALTH_URL);
  await createDialog.getByRole("button", { name: "Crear sistema" }).click();
  await expect(createDialog).toBeHidden(UI);
  await expect(page.getByRole("row", { name: new RegExp(NAME) })).toBeVisible(UI);

  await page.goto("/");
  await expect(card(page, NAME)).toBeVisible(UI);
  await expect(card(page, NAME)).toHaveAttribute("data-status", "UNKNOWN", UI);
  await expect(card(page, NAME).getByText("Verificando")).toBeVisible(UI);

  // Edit the name.
  await openAdmin(page);
  await page.getByRole("button", { name: `Editar ${NAME}` }).click();
  const editDialog = page.getByRole("dialog", { name: `Editar ${NAME}` });
  await expect(editDialog).toBeVisible(UI);
  await expect(editDialog.getByLabel("URL de health")).toHaveValue(HEALTH_URL);
  await editDialog.getByLabel("Nombre", { exact: true }).fill(RENAMED);
  await editDialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(editDialog).toBeHidden(UI);
  await expect(page.getByRole("link", { name: RENAMED, exact: true })).toBeVisible(UI);
  await expect(page.getByRole("link", { name: NAME, exact: true })).toHaveCount(0);

  await page.goto("/");
  await expect(card(page, RENAMED)).toBeVisible(UI);
  await expect(card(page, NAME)).toHaveCount(0);

  // Pause and resume.
  await openAdmin(page);
  await page.getByRole("button", { name: `Pausar ${RENAMED}` }).click();
  await expect(page.getByRole("button", { name: `Reanudar ${RENAMED}` })).toBeVisible(UI);
  await page.goto("/");
  await expect(card(page, RENAMED)).toHaveAttribute("data-status", "PAUSED", UI);
  await expect(card(page, RENAMED).getByText("En pausa")).toBeVisible(UI);

  await openAdmin(page);
  await page.getByRole("button", { name: `Reanudar ${RENAMED}` }).click();
  await expect(page.getByRole("button", { name: `Pausar ${RENAMED}` })).toBeVisible(UI);
  await page.goto("/");
  await expect(card(page, RENAMED)).not.toHaveAttribute("data-status", "PAUSED", UI);
  await expect(card(page, RENAMED).getByText("En pausa")).toHaveCount(0);

  // Detail page.
  await card(page, RENAMED).getByRole("link", { name: RENAMED }).click();
  await expect(page.getByRole("heading", { name: RENAMED, level: 1 })).toBeVisible(UI);
  await expect(page.getByText(HEALTH_URL, { exact: true })).toBeVisible(UI);
  await expect(page.getByRole("heading", { name: "Incidentes" })).toBeVisible(UI);

  // Delete.
  await openAdmin(page);
  await page.getByRole("button", { name: `Eliminar ${RENAMED}` }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Eliminar sistema" });
  await expect(deleteDialog).toBeVisible(UI);
  await deleteDialog.getByRole("button", { name: "Eliminar", exact: true }).click();
  await expect(deleteDialog).toBeHidden(UI);
  await expect(page.getByRole("link", { name: RENAMED, exact: true })).toHaveCount(0, UI);
  await expect(page.getByText("No hay sistemas")).toBeVisible(UI);

  await page.goto("/");
  await expect(card(page, RENAMED)).toHaveCount(0, UI);
  await expect(page.getByText("Aún no hay sistemas registrados")).toBeVisible(UI);
});
