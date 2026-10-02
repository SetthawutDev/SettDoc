import { render, type RenderOptions } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

function FoundationTestRoot({ children }: { children: ReactNode }) {
  return <div data-theme="dark">{children}</div>;
}

export function renderWithFoundation(ui: ReactElement, options?: RenderOptions) {
  return render(ui, { wrapper: FoundationTestRoot, ...options });
}
