/*
 * Purpose: Presents Button behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/ActionFeedback.tsx
 *   - apps/desktop/renderer/src/components/IconButton.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.tsx
 *   - apps/desktop/renderer/src/components/PathRow.tsx
 *   - apps/desktop/renderer/src/components/SyncAction.tsx
 *   - apps/desktop/renderer/src/components/SyncIssues.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { forwardRef, type ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "utility" | "destructive";
export type ButtonSize = "standard" | "compact";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    type = "button",
    variant = "secondary",
    size = "standard",
    ...props
  },
  ref,
) {
  const classes = ["dn-button", className].filter(Boolean).join(" ");

  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={classes}
      data-size={size}
      data-variant={variant}
    />
  );
});
