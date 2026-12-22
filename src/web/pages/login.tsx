import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { meQuery } from "../components/app-shell.tsx";
import { Alert, Button, Card, Input, Label } from "../components/ui.tsx";
import { ApiError, api } from "../lib/api.ts";

const loginSchema = z.object({
  username: z.string().trim().min(1, "Escribe tu usuario"),
  password: z.string().min(1, "Escribe tu contraseña"),
});
type LoginForm = z.infer<typeof loginSchema>;

function loginErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Usuario o contraseña incorrectos";
    if (error.status === 429) return "Demasiados intentos, espera un minuto";
  }
  return "No se pudo iniciar sesión, intenta de nuevo";
}

export function LoginPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [apiError, setApiError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({ resolver: zodResolver(loginSchema) });

  const onSubmit = handleSubmit(async ({ username, password }) => {
    setApiError(null);
    try {
      const user = await api.login(username, password);
      queryClient.setQueryData(meQuery.queryKey, user);
      await navigate({ to: "/" });
    } catch (error) {
      setApiError(loginErrorText(error));
    }
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-xl font-semibold">MSL</h1>
        <p className="mt-1 text-sm text-muted-foreground">Monitor de Sistemas en Línea</p>
        <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
          {apiError === null ? null : <Alert>{apiError}</Alert>}
          <div className="space-y-1.5">
            <Label htmlFor="username">Usuario</Label>
            <Input
              id="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={errors.username ? true : undefined}
              aria-describedby={errors.username ? "username-error" : undefined}
              {...register("username")}
            />
            {errors.username ? (
              <p id="username-error" className="text-xs text-status-down">
                {errors.username.message}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Contraseña</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={errors.password ? "password-error" : undefined}
              {...register("password")}
            />
            {errors.password ? (
              <p id="password-error" className="text-xs text-status-down">
                {errors.password.message}
              </p>
            ) : null}
          </div>
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? "Entrando…" : "Entrar"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
