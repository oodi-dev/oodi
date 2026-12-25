# oodi frontend

Read the [frontend guide](../docs/engineering/frontend.md) for UI conventions,
mobile input, routing, and component lifetimes. Preserve terminal instances
and socket connections when changing navigation.

## Components and copy

- oodi's own [design system](../docs/engineering/design-system.md) in `src/ui/`
  has replaced Astryx in every screen. Use only `src/ui/`, and add a component
  it lacks there, not in the screen. List a new component file in `MIGRATED` in
  `scripts/lint-ui.ts`. Only `src/ui/` imports Base UI. Astryx's theme and
  reset are still there until their removal.
- Phones have [their own frame](../docs/engineering/frontend.md#phones): one
  place at a time, Back and at most one action. Check a change to a page or a
  window there too.
- Keep essential text visible, including confirmations and empty states.
  Put detailed explanations in a field's `labelTooltip` (`tip` in `src/ui/`) or
  an `InfoTip` beside other labels.
- Use the shared sizes in `src/lib/dialogSize.ts` for dialogs,
  `LoadingText` for loading and connection states in a line of text, and
  `Spinner` with a `label` for other loading indicators.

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
