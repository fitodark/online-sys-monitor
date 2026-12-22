import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { type AuditAction, type DbOrTx, writeAudit } from "../audit.ts";
import {
  type AuthEnv,
  clientIp,
  errorBody,
  requireAction,
  requireSession,
} from "../auth/middleware.ts";
import type { Db } from "../db/client.ts";
import type { AppConfig } from "../env.ts";
import {
  createSystem,
  getSystem,
  isNameConflict,
  listSystems,
  type MslEvent,
  pauseSystem,
  resumeSystem,
  type SystemChange,
  softDeleteSystem,
  toSystemSummary,
  updateSystem,
} from "./repo.ts";

export type SystemsRouteDeps = {
  config: AppConfig;
  db: Db;
  now?: () => Date;
  publish?: (event: MslEvent) => void;
  scheduler?: { checkNow(id: string): Promise<unknown> };
};

const httpUrl = z.url({ protocol: /^https?$/ });
// CR/LF would allow header injection in the probe request.
const headerValue = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\r\n]+$/);

// No zod defaults here: PATCH reuses this shape, and a default would overwrite the stored value.
// On create, the column defaults of db/schema.ts apply.
const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  environment: z.enum(["PROD", "QA", "DEV"]),
  healthUrl: httpUrl,
  readyUrl: httpUrl.nullable().optional(),
  intervalSeconds: z.number().int().min(10).max(3600).optional(),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
  allowSelfSigned: z.boolean().optional(),
  authHeaderName: z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9-]+$/)
    .optional(),
  authHeaderValue: headerValue.optional(),
});

const patchSchema = createSchema
  .partial()
  .extend({ authHeaderValue: headerValue.nullable().optional() });

const invalid = (issues: readonly z.core.$ZodIssue[]) => {
  // Field names only: an issue could otherwise echo the submitted header value.
  const fields = [...new Set(issues.map((issue) => issue.path.join(".") || "body"))];
  return errorBody("VALIDATION_FAILED", `Invalid fields: ${fields.join(", ")}`);
};

const notFound = (c: Context) => c.json(errorBody("NOT_FOUND", "System not found"), 404);

// A malformed id cannot belong to any system, so it answers 404 like an unknown one.
const idParam = zValidator("param", z.object({ id: z.uuid() }), (result, c) => {
  if (!result.success) return notFound(c);
});

export function createSystemsRoutes(deps: SystemsRouteDeps) {
  const { config, db, publish, scheduler } = deps;
  const now = deps.now ?? (() => new Date());
  const key = config.MSL_ENCRYPTION_KEY;

  const audit = (
    tx: DbOrTx,
    c: Context<AuthEnv>,
    action: AuditAction,
    targetId: string,
    metadata: Record<string, unknown>,
  ) =>
    writeAudit(tx, {
      actorId: c.get("user").id,
      actorIp: clientIp(c, config),
      action,
      targetType: "system",
      targetId,
      metadata,
    });

  /** Runs the change and its audit row in one transaction. */
  const mutate = (
    c: Context<AuthEnv>,
    action: AuditAction,
    id: string,
    change: (tx: DbOrTx) => Promise<SystemChange | undefined>,
  ) =>
    db.transaction(async (tx) => {
      const result = await change(tx);
      if (result === undefined) return undefined;
      await audit(tx, c, action, id, {
        before: toSystemSummary(result.before),
        after: toSystemSummary(result.after),
      });
      return toSystemSummary(result.after);
    });

  const routes = new Hono<AuthEnv>();
  routes.use("*", requireSession({ config, db, now }));

  routes.onError((error, c) => {
    if (!isNameConflict(error)) throw error;
    return c.json(errorBody("CONFLICT", "A system with this name already exists"), 409);
  });

  routes.get("/", requireAction("system.read"), async (c) =>
    c.json({ items: (await listSystems(db)).map(toSystemSummary) }),
  );

  routes.post(
    "/",
    requireAction("system.create"),
    zValidator("json", createSchema, (result, c) => {
      if (!result.success) return c.json(invalid(result.error.issues), 400);
    }),
    async (c) => {
      const input = c.req.valid("json");
      const system = await db.transaction(async (tx) => {
        const after = toSystemSummary(await createSystem(tx, input, key));
        await audit(tx, c, "system.create", after.id, { after });
        return after;
      });
      publish?.({ type: "system.updated", system });
      return c.json(system, 201);
    },
  );

  routes.get("/:id", requireAction("system.read"), idParam, async (c) => {
    const row = await getSystem(db, c.req.valid("param").id);
    return row === undefined ? notFound(c) : c.json(toSystemSummary(row));
  });

  routes.patch(
    "/:id",
    requireAction("system.update"),
    idParam,
    zValidator("json", patchSchema, (result, c) => {
      if (!result.success) return c.json(invalid(result.error.issues), 400);
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const patch = c.req.valid("json");
      const system = await mutate(c, "system.update", id, (tx) =>
        updateSystem(tx, id, patch, key, now()),
      );
      if (system === undefined) return notFound(c);
      publish?.({ type: "system.updated", system });
      return c.json(system);
    },
  );

  routes.delete("/:id", requireAction("system.delete"), idParam, async (c) => {
    const { id } = c.req.valid("param");
    const system = await mutate(c, "system.delete", id, (tx) => softDeleteSystem(tx, id, now()));
    if (system === undefined) return notFound(c);
    publish?.({ type: "system.deleted", id });
    return c.body(null, 204);
  });

  routes.post("/:id/pause", requireAction("system.pause"), idParam, async (c) => {
    const { id } = c.req.valid("param");
    const system = await mutate(c, "system.pause", id, (tx) => pauseSystem(tx, id, now()));
    if (system === undefined) return notFound(c);
    publish?.({ type: "system.updated", system });
    return c.json(system);
  });

  routes.post("/:id/resume", requireAction("system.pause"), idParam, async (c) => {
    const { id } = c.req.valid("param");
    const system = await mutate(c, "system.resume", id, (tx) => resumeSystem(tx, id, now()));
    if (system === undefined) return notFound(c);
    publish?.({ type: "system.updated", system });
    return c.json(system);
  });

  routes.post("/:id/check-now", requireAction("system.check"), idParam, async (c) => {
    const { id } = c.req.valid("param");
    const row = await getSystem(db, id);
    if (row === undefined) return notFound(c);
    if (row.isPaused) {
      return c.json(errorBody("CONFLICT", "A paused system cannot be checked"), 409);
    }
    if (scheduler === undefined) {
      return c.json(errorBody("INTERNAL", "The scheduler is not running"), 500);
    }
    await audit(db, c, "system.check_now", id, {});
    // Fire and forget: the result arrives through recordCheck and the live events.
    void scheduler.checkNow(id);
    return c.json({ queued: true }, 202);
  });

  return routes;
}
