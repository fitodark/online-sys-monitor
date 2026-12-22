import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isThemePref, resolveTheme, THEME_STORAGE_KEY } from "../../src/web/lib/theme.ts";

const html = readFileSync("src/web/index.html", "utf8");
const css = readFileSync("src/web/styles/globals.css", "utf8");

// The design-token table of the blueprint: token → [light, dark].
const TOKENS: Record<string, [string, string]> = {
  "--background": ["#f8fafc", "#0b1120"],
  "--surface": ["#ffffff", "#111827"],
  "--surface-2": ["#f1f5f9", "#1e293b"],
  "--border": ["#e2e8f0", "#334155"],
  "--foreground": ["#0f172a", "#e2e8f0"],
  "--muted-foreground": ["#475569", "#94a3b8"],
  "--primary": ["#4f46e5", "#818cf8"],
  "--primary-foreground": ["#ffffff", "#0b1120"],
  "--status-up": ["#15803d", "#4ade80"],
  "--status-up-bg": ["#dcfce7", "#0f2a1c"],
  "--status-degraded": ["#b45309", "#fbbf24"],
  "--status-degraded-bg": ["#fef3c7", "#2a1f0a"],
  "--status-down": ["#b91c1c", "#f87171"],
  "--status-down-bg": ["#fee2e2", "#2d1214"],
  "--status-paused": ["#475569", "#94a3b8"],
  "--status-paused-bg": ["#f1f5f9", "#1e293b"],
};

/** The declarations of the first top-level block whose selector is exactly `selector`. */
function block(selector: string): Map<string, string> {
  const start = css.search(new RegExp(`^${selector.replace(".", "\\.")} \\{`, "m"));
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const declarations = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) declarations.set(name, value.trim());
  }
  return declarations;
}

describe("index.html", () => {
  const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
  const inline = /<script data-msl-theme>([\s\S]*?)<\/script>/.exec(head)?.[1] ?? "";

  it("has the inline theme script inside <head>, after <title> and before the entry module", () => {
    expect(inline).not.toBe("");
    const themeAt = html.indexOf("<script data-msl-theme>");
    expect(themeAt).toBeGreaterThan(html.indexOf("</title>"));
    expect(themeAt).toBeLessThan(html.indexOf("</head>"));
    expect(themeAt).toBeLessThan(html.indexOf('<script type="module"'));
    // It is the first script of the page: nothing runs before the class is set.
    expect(html.indexOf("<script")).toBe(themeAt);
  });

  it("reads the same storage key and applies the same rule as resolveTheme", () => {
    expect(inline).toContain(`localStorage.getItem("${THEME_STORAGE_KEY}")`);
    expect(inline).toContain('pref === "dark"');
    expect(inline).toContain('(pref === null || pref === "system")');
    expect(inline).toContain('matchMedia("(prefers-color-scheme: dark)")');
    expect(inline).toContain('classList.toggle("dark", dark)');
    expect(inline).toMatch(/try \{[\s\S]*\} catch \(e\) \{\}/);
  });
});

describe("globals.css", () => {
  const root = block(":root");
  const dark = block(".dark");

  it.each(Object.entries(TOKENS))("defines %s in :root and .dark", (token, [light, darkValue]) => {
    expect(root.get(token)).toBe(light);
    expect(dark.get(token)).toBe(darkValue);
  });

  it("changes only the same set of tokens between the themes", () => {
    const names = Object.keys(TOKENS).sort();
    expect([...root.keys()].sort()).toEqual(names);
    expect([...dark.keys()].sort()).toEqual(names);
  });

  it("maps every token to a Tailwind color and loads the self-hosted fonts' families", () => {
    for (const token of Object.keys(TOKENS)) {
      expect(css).toContain(`--color-${token.slice(2)}: var(${token});`);
    }
    expect(css).toContain('--font-sans: "Inter Variable"');
    expect(css).toContain('--font-mono: "JetBrains Mono Variable"');
    expect(css).toContain("@custom-variant dark (&:where(.dark, .dark *));");
  });
});

describe("resolveTheme", () => {
  it.each([
    ["light", false, "light"],
    ["light", true, "light"],
    ["dark", false, "dark"],
    ["dark", true, "dark"],
    ["system", false, "light"],
    ["system", true, "dark"],
  ] as const)("resolveTheme(%s, prefersDark=%s) is %s", (pref, prefersDark, expected) => {
    expect(resolveTheme(pref, prefersDark)).toBe(expected);
  });

  it("accepts only the three stored preferences", () => {
    expect(["light", "dark", "system"].every(isThemePref)).toBe(true);
    expect([null, "", "Dark", "auto", 1].some(isThemePref)).toBe(false);
  });
});
