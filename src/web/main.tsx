import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error('Missing <div id="root"> in index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <main>
      <h1>MSL — Monitor de Sistemas en Línea</h1>
    </main>
  </StrictMode>,
);
