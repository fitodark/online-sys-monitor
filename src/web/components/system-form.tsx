import { zodResolver } from "@hookform/resolvers/zod";
import { useId } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import type { SystemInput, SystemPatch, SystemSummary } from "../lib/types.ts";
import { Alert, Button, Input, Label, Select, Switch } from "./ui.tsx";

const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};
const URL_ERROR = "Usa una URL completa que empiece con http:// o https://";

// The limits of the API (src/server/systems/routes.ts): the server validates them again.
function makeSchema(storedHeader: boolean) {
  return z
    .object({
      name: z.string().trim().min(1, "Escribe un nombre").max(100, "Máximo 100 caracteres"),
      environment: z.enum(["PROD", "QA", "DEV"]),
      healthUrl: z.string().trim().refine(isHttpUrl, URL_ERROR),
      readyUrl: z
        .string()
        .trim()
        .refine((v) => v === "" || isHttpUrl(v), URL_ERROR),
      intervalSeconds: z
        .number({ error: "Escribe un número" })
        .int("Usa un número entero")
        .min(10, "Entre 10 y 3600 segundos")
        .max(3600, "Entre 10 y 3600 segundos"),
      timeoutMs: z
        .number({ error: "Escribe un número" })
        .int("Usa un número entero")
        .min(500, "Entre 500 y 30000 ms")
        .max(30_000, "Entre 500 y 30000 ms"),
      allowSelfSigned: z.boolean(),
      authHeaderName: z
        .string()
        .trim()
        .max(100, "Máximo 100 caracteres")
        .regex(/^[A-Za-z0-9-]*$/, "Solo letras, números y guiones"),
      authHeaderValue: z
        .string()
        .max(4096, "Máximo 4096 caracteres")
        .regex(/^[^\r\n]*$/, "Sin saltos de línea"),
      removeAuthHeader: z.boolean(),
    })
    .superRefine((values, ctx) => {
      const wantsHeader = values.authHeaderName !== "" && !values.removeAuthHeader;
      if (wantsHeader && values.authHeaderValue === "" && !storedHeader) {
        ctx.addIssue({
          code: "custom",
          path: ["authHeaderValue"],
          message: "Escribe el valor del encabezado",
        });
      }
    });
}
export type SystemFormValues = z.infer<ReturnType<typeof makeSchema>>;

/** The body to send. The header value is write-only: empty means "keep" when editing. */
export function toPayload(values: SystemFormValues, editing: boolean): SystemInput | SystemPatch {
  const base = {
    name: values.name,
    environment: values.environment,
    healthUrl: values.healthUrl,
    intervalSeconds: values.intervalSeconds,
    timeoutMs: values.timeoutMs,
    allowSelfSigned: values.allowSelfSigned,
  };
  const readyUrl = values.readyUrl === "" ? (editing ? null : undefined) : values.readyUrl;
  if (editing && values.removeAuthHeader) return { ...base, readyUrl, authHeaderValue: null };
  const header =
    values.authHeaderValue === ""
      ? values.authHeaderName === "" || !editing
        ? {}
        : { authHeaderName: values.authHeaderName }
      : {
          ...(values.authHeaderName === "" ? {} : { authHeaderName: values.authHeaderName }),
          authHeaderValue: values.authHeaderValue,
        };
  return { ...base, ...(readyUrl === undefined ? {} : { readyUrl }), ...header };
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message === undefined ? null : (
    <p id={id} className="text-xs text-status-down">
      {message}
    </p>
  );
}

export type SystemFormProps = {
  system?: SystemSummary;
  submitLabel: string;
  apiError: string | null;
  onSubmit: (payload: SystemInput | SystemPatch) => Promise<unknown>;
  onCancel: () => void;
};

export function SystemForm({ system, submitLabel, apiError, onSubmit, onCancel }: SystemFormProps) {
  const editing = system !== undefined;
  const storedHeader = system?.hasAuthHeader ?? false;
  const prefix = useId();
  const id = (name: string) => `${prefix}-${name}`;
  const {
    register,
    control,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SystemFormValues>({
    resolver: zodResolver(makeSchema(storedHeader)),
    defaultValues: {
      name: system?.name ?? "",
      environment: system?.environment ?? "PROD",
      healthUrl: system?.healthUrl ?? "",
      readyUrl: system?.readyUrl ?? "",
      intervalSeconds: system?.intervalSeconds ?? 30,
      timeoutMs: system?.timeoutMs ?? 5000,
      allowSelfSigned: system?.allowSelfSigned ?? false,
      authHeaderName: system?.authHeaderName ?? "",
      // Never filled from the server: the stored value does not leave it.
      authHeaderValue: "",
      removeAuthHeader: false,
    },
  });
  const removing = watch("removeAuthHeader");
  const a11y = (name: keyof SystemFormValues) => ({
    id: id(name),
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? id(`${name}-error`) : undefined,
  });

  const submit = handleSubmit((values) => onSubmit(toPayload(values, editing)));

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {apiError === null ? null : <Alert>{apiError}</Alert>}
      <div className="space-y-1.5">
        <Label htmlFor={id("name")}>Nombre</Label>
        <Input {...a11y("name")} autoComplete="off" {...register("name")} />
        <FieldError id={id("name-error")} message={errors.name?.message} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={id("environment")}>Entorno</Label>
          <Select {...a11y("environment")} {...register("environment")}>
            <option value="PROD">PROD</option>
            <option value="QA">QA</option>
            <option value="DEV">DEV</option>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("intervalSeconds")}>Intervalo (s)</Label>
          <Input
            type="number"
            min={10}
            max={3600}
            {...a11y("intervalSeconds")}
            {...register("intervalSeconds", { valueAsNumber: true })}
          />
          <FieldError id={id("intervalSeconds-error")} message={errors.intervalSeconds?.message} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("timeoutMs")}>Tiempo límite (ms)</Label>
          <Input
            type="number"
            min={500}
            max={30000}
            {...a11y("timeoutMs")}
            {...register("timeoutMs", { valueAsNumber: true })}
          />
          <FieldError id={id("timeoutMs-error")} message={errors.timeoutMs?.message} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("healthUrl")}>URL de health</Label>
        <Input
          type="url"
          placeholder="https://servicio.interno/health"
          {...a11y("healthUrl")}
          {...register("healthUrl")}
        />
        <FieldError id={id("healthUrl-error")} message={errors.healthUrl?.message} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("readyUrl")}>URL de ready (opcional)</Label>
        <Input
          type="url"
          placeholder="https://servicio.interno/ready"
          {...a11y("readyUrl")}
          {...register("readyUrl")}
        />
        <FieldError id={id("readyUrl-error")} message={errors.readyUrl?.message} />
      </div>
      <div className="flex items-center gap-3">
        <Controller
          control={control}
          name="allowSelfSigned"
          render={({ field }) => (
            <Switch
              id={id("allowSelfSigned")}
              checked={field.value}
              onChange={(event) => field.onChange(event.target.checked)}
              onBlur={field.onBlur}
              ref={field.ref}
            />
          )}
        />
        <Label htmlFor={id("allowSelfSigned")}>Aceptar certificados autofirmados</Label>
      </div>
      <fieldset className="space-y-3 rounded-lg border border-border p-3">
        <legend className="px-1 text-sm font-medium">Encabezado de autorización (opcional)</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={id("authHeaderName")}>Nombre del encabezado</Label>
            <Input
              placeholder="Authorization"
              autoComplete="off"
              disabled={removing}
              {...a11y("authHeaderName")}
              {...register("authHeaderName")}
            />
            <FieldError id={id("authHeaderName-error")} message={errors.authHeaderName?.message} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("authHeaderValue")}>Valor del encabezado</Label>
            <Input
              type="password"
              autoComplete="new-password"
              disabled={removing}
              {...a11y("authHeaderValue")}
              aria-describedby={
                [
                  errors.authHeaderValue ? id("authHeaderValue-error") : "",
                  storedHeader ? id("stored") : "",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              {...register("authHeaderValue")}
            />
            {storedHeader ? (
              <p id={id("stored")} className="text-xs text-muted-foreground">
                Configurado — déjalo vacío para conservarlo
              </p>
            ) : null}
            <FieldError
              id={id("authHeaderValue-error")}
              message={errors.authHeaderValue?.message}
            />
          </div>
        </div>
        {editing && storedHeader ? (
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id={id("removeAuthHeader")}
              className="size-4 accent-primary"
              {...register("removeAuthHeader")}
            />
            <Label htmlFor={id("removeAuthHeader")}>Eliminar encabezado</Label>
          </div>
        ) : null}
      </fieldset>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "Guardando…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
