/*
 * Purpose: Selects the desktop or review application and mounts the React renderer in the HTML document.
 * Used by:
 *   - apps/desktop/renderer/index.html
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DocNestApp } from "./app/DocNestApp";
import "./styles/theme.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Renderer root element is missing");
}

const root = createRoot(rootElement);

async function renderApp() {
  const reviewSurface = new URLSearchParams(window.location.search).get("review");

  if (import.meta.env.DEV && reviewSurface) {
    const { FrontendReviewApp } = await import("./review/FrontendReviewApp");
    root.render(
      <StrictMode>
        <FrontendReviewApp initialSurface={reviewSurface} />
      </StrictMode>,
    );
    return;
  }

  root.render(
    <StrictMode>
      <DocNestApp />
    </StrictMode>,
  );
}

void renderApp();
