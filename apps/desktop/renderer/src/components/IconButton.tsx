/*
 * Purpose: Presents Icon Button behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { forwardRef, type ReactNode } from "react";
import { Button, type ButtonProps } from "./Button";

export interface IconButtonProps extends Omit<ButtonProps, "aria-label" | "children"> {
  label: string;
  children: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton({ className, label, variant = "utility", ...props }, ref) {
    const classes = ["dn-icon-button", className].filter(Boolean).join(" ");

    return (
      <Button
        {...props}
        ref={ref}
        aria-label={label}
        className={classes}
        size="compact"
        variant={variant}
      />
    );
  },
);
