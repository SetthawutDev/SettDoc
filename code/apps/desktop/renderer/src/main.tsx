import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DocNestApp } from "./app/DocNestApp";
import "./styles/theme.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Renderer root element is missing");
}

createRoot(rootElement).render(
  <StrictMode>
    <DocNestApp />
  </StrictMode>,
);
