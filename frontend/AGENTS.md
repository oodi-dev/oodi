# oodi frontend

Read the [frontend guide](../docs/engineering/frontend.md) for UI conventions,
mobile input, routing, and component lifetimes. Preserve terminal instances
and socket connections when changing navigation.

## Components and copy

- oodi's own [design system](../docs/engineering/design-system.md) in `src/ui/`
  is replacing Astryx, area by area. In an area that has moved (`MIGRATED` in
  `scripts/lint-ui.ts`), use only `src/ui/`. Add a component it lacks there,
  not in the screen. Elsewhere, keep using Astryx, so no screen mixes both,
  until its migration moves all of it. Nothing in `src/ui/` uses Astryx, and
  only `src/ui/` imports Base UI.
- Astryx still has navigation, forms, dialogs, tabs, and notifications. From
  `frontend/`, run `bunx astryx component <Name>` to check props and examples.
  Astryx is already configured. Skip the CLI's `init` prompt because it
  reinstalls generic instructions in this file.
- Keep essential text visible, including confirmations and empty states.
  Put detailed explanations in a field's `labelTooltip` (`tip` in `src/ui/`) or
  an `InfoTip` beside other labels.
- Use the shared sizes in `src/lib/dialogSize.ts` for dialogs,
  `LoadingText` for loading and connection states in a line of text, and
  Astryx's `Spinner` with an accessible name for other loading indicators.

## Styling and rendering

- Prefer component props and theme tokens for layout, spacing, and colors.
  `src/components/OodiTheme.tsx` derives them from the terminal palette and
  font, for both libraries. Keep colors, contrast, and scales in
  `src/ui/tokens.ts`, and only Astryx's overrides in `src/lib/astryx-theme.ts`.
- Tailwind's own colors, text sizes, radii, and shadows don't exist here. Use
  the names in `src/ui/theme.css`. `just lint-frontend` reports others, and in
  `src/ui/` and migrated areas also arbitrary values.
- Use `.btm-mono` for identifiers and code. Keep prose and labels sans serif.
- Use plain DOM elements, inline styles, and pixel measurements where terminal
  rendering, pane geometry, or custom surfaces need precise positioning.
