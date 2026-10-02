import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderWithFoundation } from "../test/render";
import { FrontendReviewApp } from "./FrontendReviewApp";

describe("development frontend review harness", () => {
  it("exposes UI-05 through UI-11 and their mock states without duplicating surfaces", async () => {
    const user = userEvent.setup();
    renderWithFoundation(<FrontendReviewApp initialSurface="UI-05" />);

    const surfaceSelect = screen.getByRole("combobox", { name: "Surface" });
    expect(
      await screen.findByRole("heading", { name: "Core Engineering Handbook" }),
    ).toBeVisible();
    expect(Array.from((surfaceSelect as HTMLSelectElement).options, (option) => option.value)).toEqual([
      "UI-05", "UI-06", "UI-07", "UI-08", "UI-09", "UI-10", "UI-11",
    ]);

    await user.selectOptions(surfaceSelect, "UI-06");
    expect(await screen.findByRole("dialog", { name: "Resolve Local Edit" })).toBeVisible();
    await user.selectOptions(surfaceSelect, "UI-11");
    expect(await screen.findByRole("menu", { name: "DocNest menu" })).toBeVisible();
  });

  it("uses real mock behavior and reports frontend-owned actions", async () => {
    const user = userEvent.setup();
    renderWithFoundation(<FrontendReviewApp initialSurface="UI-05" />);

    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Last action: {\"type\":\"cancelRun\"}")).toBeVisible();
    expect(screen.getAllByText("Canceling…").length).toBeGreaterThan(0);
  });
});
