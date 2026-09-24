import userEvent from "@testing-library/user-event";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  Button,
  Callout,
  DialogShell,
  IconButton,
  Panel,
  PathRow,
  ProgressBlock,
  StatusBadge,
  SyncAction,
} from "../components";
import { renderWithFoundation } from "./render";

describe("renderer foundation components", () => {
  it("keeps button hierarchy and icon buttons accessible", () => {
    renderWithFoundation(
      <>
        <Button variant="primary">Sync</Button>
        <Button variant="destructive">Remove</Button>
        <IconButton label="Settings">⚙</IconButton>
      </>,
    );

    expect(screen.getByRole("button", { name: "Sync" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    expect(screen.getByRole("button", { name: "Settings" })).toBeVisible();
  });

  it("renders readable status text and structured content", () => {
    renderWithFoundation(
      <Panel title="Project">
        <StatusBadge tone="success">Success</StatusBadge>
        <Callout title="Storage unavailable">Reconnect the configured volume.</Callout>
      </Panel>,
    );

    expect(screen.getByRole("heading", { name: "Project" })).toBeVisible();
    expect(screen.getByText("Success")).toHaveAttribute("data-tone", "success");
    expect(screen.getByText("Reconnect the configured volume.")).toBeVisible();
  });

  it("delegates path actions without accessing the filesystem", async () => {
    const user = userEvent.setup();
    const onCopy = vi.fn();
    const onOpen = vi.fn();

    renderWithFoundation(
      <PathRow path="/Users/example/Docs" onCopy={onCopy} onOpen={onOpen} />,
    );

    await user.click(screen.getByRole("button", { name: "Copy Path" }));
    await user.click(screen.getByRole("button", { name: "Open Folder" }));

    expect(onCopy).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.getByText("/Users/example/Docs")).toHaveAttribute(
      "title",
      "/Users/example/Docs",
    );
  });

  it("distinguishes determinate and discovery progress", () => {
    const { rerender } = renderWithFoundation(
      <ProgressBlock
        label="Synchronizing"
        progress={{ kind: "determinate", completed: 3, total: 8 }}
      />,
    );

    expect(screen.getByText("3 / 8")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Synchronizing" })).toHaveAttribute(
      "value",
      "3",
    );

    rerender(
      <div data-theme="dark">
        <ProgressBlock label="Synchronizing" progress={{ kind: "indeterminate" }} />
      </div>,
    );

    expect(screen.getByText("Discovering pages…")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Synchronizing" })).not.toHaveAttribute(
      "value",
    );
  });

  it("provides dialog semantics and an Escape dismissal hook", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();

    renderWithFoundation(
      <DialogShell
        open
        title="Confirm action"
        description="Review this choice."
        onDismiss={onDismiss}
      >
        Safe contextual content
      </DialogShell>,
    );

    const dialog = screen.getByRole("dialog", { name: "Confirm action" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    dialog.focus();
    await user.keyboard("{Escape}");
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("closes an open sync menu when the action becomes disabled", async () => {
    const user = userEvent.setup();
    const onSync = vi.fn();
    const { rerender } = renderWithFoundation(
      <SyncAction label="Sync" onSync={onSync} />,
    );

    const modeButton = screen.getByRole("button", { name: "Choose sync mode" });
    await user.click(modeButton);
    expect(screen.getByRole("menu")).toBeVisible();
    expect(modeButton).toHaveAttribute("aria-expanded", "true");

    rerender(
      <div data-theme="dark">
        <SyncAction disabled label="Sync" onSync={onSync} />
      </div>,
    );

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose sync mode" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("button", { name: "Sync" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Choose sync mode" })).toBeDisabled();
    expect(onSync).not.toHaveBeenCalled();
  });

  it("keeps primary and alternate sync modes explicit", async () => {
    const user = userEvent.setup();
    const onSync = vi.fn();
    renderWithFoundation(<SyncAction label="Sync" onSync={onSync} />);

    await user.click(screen.getByRole("button", { name: "Sync" }));
    await user.click(screen.getByRole("button", { name: "Choose sync mode" }));
    await user.click(screen.getByRole("menuitem", { name: "Refresh Hierarchy" }));

    expect(onSync).toHaveBeenNthCalledWith(1, "incremental");
    expect(onSync).toHaveBeenNthCalledWith(2, "refreshHierarchy");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
