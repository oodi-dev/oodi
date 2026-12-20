# oodi frontend

Read the [frontend guide](../docs/engineering/frontend.md) for UI conventions,
mobile input, routing, and component lifetimes. Preserve terminal instances
and socket connections when changing navigation.

## Components and copy

- Use Astryx for navigation, forms, dialogs, tabs, and notifications. From
  `frontend/`, run `bunx astryx component <Name>` to check props and examples.
  Astryx is already configured. Skip the CLI's `init` prompt because it
  reinstalls generic instructions in this file.
- Keep essential text visible, including confirmations and empty states.
  Put detailed explanations in a field's `labelTooltip` or an `InfoTip`
  beside other labels.
- Use the shared sizes in `src/lib/dialogSize.ts` for dialogs,
  `LoadingText` for loading and connection states in a line of text, and
  Astryx's `Spinner` with an accessible name for other loading indicators.

## Styling and rendering

- Prefer component props and theme tokens for layout, spacing, and colors.
  `src/components/OodiTheme.tsx` derives the theme from the terminal palette
  and font. Keep semantic colors and contrast in `src/lib/astryx-theme.ts`.
- Use `.btm-mono` for identifiers and code. Keep prose and labels sans serif.
- Use plain DOM elements, inline styles, and pixel measurements where terminal
  rendering, pane geometry, or custom surfaces need precise positioning.
