# oodi frontend

Read [Design system](../docs/engineering/design-system.md) for the component
catalog and [Frontend](../docs/engineering/frontend.md) for the app frame,
input, routing, and lifetimes. Keep terminals and sockets alive when changing
navigation.

## Build a screen

- Compose components from `src/ui/`. Only that directory imports Base UI.
  Add a missing variant or component there with its states in the
  [gallery](../docs/engineering/design-system.md#component-gallery).
- Use Tailwind for layout. Keep appearance in components and use the tokens
  mapped in `src/ui/theme.css`. A caller's `className` controls layout and
  position. Use inline styles for measured values such as pane geometry.
- Keep prose and labels sans serif. Use `mono` or `.btm-mono` for identifiers.
  Show essential text, including confirmations and empty states. Put optional
  explanations in a field's `tip` or an `InfoTip`.
- Use `Dialog` and the sizes in `src/lib/dialogSize.ts`. Use `LoadingText` for
  loading and connection messages and a labeled `Spinner` elsewhere.
- Derive colors, contrast, and scales in `src/ui/tokens.ts`. `OodiTheme` applies
  them to the document, including during Settings previews.

## Check the result

- `just lint-frontend` checks all screens. Explain any required exception for
  a measured surface in `scripts/lint-ui.ts`.
- Check light and dark schemes with mouse and touch. A narrow mouse window
  keeps the computer UI. [Phones](../docs/engineering/frontend.md#phones)
  show one place at a time with Back and at most one action. Preserve safe
  areas, keyboard clearance, touch targets and scroll position.
- Test by accessible role and name. Run the affected browser files and
  `gallery-browser-test.ts` for shared components, alongside repository checks.
