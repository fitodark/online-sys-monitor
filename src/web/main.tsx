import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/globals.css";

const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error('Missing <div id="root"> in index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <main>
      <h1 className="text-xl font-semibold text-foreground">MSL — Monitor de Sistemas en Línea</h1>
    </main>
  </StrictMode>,
);
