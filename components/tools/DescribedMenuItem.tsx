import React from "react";
import { MenuItem, Tooltip, type MenuItemProps } from "@mui/material";

/**
 * A select menu's option with a tooltip that says what the option does. The
 * tooltip wraps the whole MenuItem, so it shows when the pointer rests on the
 * option and when the arrow keys move focus to it. Select hands its options
 * `value`, `selected`, `onClick` and the rest, so every prop goes on to the
 * MenuItem. describeChild keeps the option's accessible name its label, with
 * the tooltip as its description.
 */
export const DescribedMenuItem = React.forwardRef<
  HTMLLIElement,
  MenuItemProps & { description: string }
>(({ description, ...menuItemProps }, ref) => (
  <Tooltip title={description} placement="right" enterDelay={400} describeChild>
    <MenuItem ref={ref} {...menuItemProps} />
  </Tooltip>
));
DescribedMenuItem.displayName = "DescribedMenuItem";
