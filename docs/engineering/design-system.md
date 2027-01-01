# Design system

Use `frontend/src/ui/` for every screen. It owns the tokens, components,
and interaction patterns. Some components use [Base UI](https://base-ui.com)
for behavior. [Frontend](frontend.md) covers the frame, navigation and how to
apply the system on each device.

| File | Holds |
| --- | --- |
| `src/ui/tokens.ts` | The tokens: colors from the terminal palette, and the type, spacing, density, radius, elevation, focus, and motion scales |
| `src/ui/color.ts` | Color math: blending, contrast, and chart colors |
| `src/ui/theme.css` | The tokens as Tailwind utilities, text roles, and `on-selected` |
| `src/ui/focus.css` | Focus across page sections, their selections and native controls |
| `src/ui/cn.ts` | `cn`, which joins class names |
| `src/ui/keys.ts` | Reads key names such as `ctrl+p` and `C-p`, for key caps and tooltips |
| `src/ui/time.ts` | Relative times and dates, for `Timestamp` |
| `src/ui/layers.ts`, `src/ui/popup.tsx` | What dialogs and popups [share](#popups-and-layers) |
| `src/ui/*.tsx` | The [components](#components) |
| `src/components/OodiTheme.tsx` | Applies the active palette and Settings preview to the page |
| `scripts/lint-ui.ts` | The check of the rules below |

## Rules

1. Appearance (color, border, type, radius) lives in `src/ui/`. Screens use
   utilities for layout only. A different look is a new variant.
2. A component's `className` is for layout and position, not for its look.
3. Only tokens: no arbitrary colors or sizes (`bg-[#222]`, `text-[13px]`), no
   opacity on a color (`bg-accent-bg/20`), as its contrast is untested, and no
   literals in `style`, which is for measured values.
4. Only `src/ui/` imports Base UI.
5. Each component has all its states in the gallery, and accessible roles and
   names. Tests find elements by role, not by class.

`just lint-frontend` checks 1, 3, and 4 with `scripts/lint-ui.ts`. It asks
Tailwind which CSS a class generates, so it knows new utilities by itself, also
in `@apply`. In a `style` or `CSSProperties`, it reports a literal that is the value or a branch of
it, not one in a calculation. It checks every new screen automatically.
For measured surfaces, terminal effects and brand colors, list the exact
exception and reason in `EXCEPTIONS`. A color expression includes the entire
string and its interpolations. Keep one-off values beside the component that
uses them. An unused exception fails the check.

The gallery also loads `ui/theme.css`. Keep app-specific selectors in checked
stylesheets, such as `components/panes.css`, which `index.css` imports into
the `components` layer. This scopes each exception to the file that needs it.

`DEFINITIONS` lists the sources of tokens, fonts, color parsing and artwork.

## Component gallery

Run `just dev-frontend` after `just setup` and open
[localhost:5173/gallery.html](http://localhost:5173/gallery.html). Vite serves
this page separately from the app. It needs no backend, sign-in or session.
The production build starts at `index.html` and its Tailwind scan excludes
`src/ui/gallery/`. Keep examples there.

The whole catalog lives in one scrolling preview. Use browser Find across
examples, or Tab to a section link above the preview and press Enter. The
first scale, Colors, shows the lowest contrast for each sample. Expand a
sample for ratios on every fill.

**Scheme** switches between the bundled palettes and two muted test ones
from `frontend/test-fixtures/colors`, whose colors need adjusting to read.
**Phone width** limits the iframe to 24rem (384px by default) and applies the touch type scale.
Media queries, dialogs and portals see that viewport. The pointer still
belongs to the actual device. Both controls keep the examples mounted and
preserve the position within the entry at the top of the preview.

Copy an entry heading's link to share it with the current scheme and width.
For example, [States on a phone](http://localhost:5173/gallery.html?entry=States&scheme=oodi-default-light&phone=1)
opens at the native field in the light scheme. Jump links support Back and
Forward. Scrolling alone leaves history alone.

To add a component, default-export its examples from
`src/ui/gallery/Name.gallery.tsx`. The filename supplies its heading and
`entry` parameter. New files appear under Other until you add the name to
a group in `src/ui/gallery/main.tsx`. Keep shortcuts local to the example.
Open popups, move focus and start timed announcements only on interaction.
Use local data, give controls accessible names and show all variants and
applicable states. For example, for a button that supports a disabled prop,

```tsx
import { Button } from '../Button';
import { States } from './States';

export default function Buttons() {
  return (
    <States states={['rest', 'hover', 'focus', 'pressed', 'disabled']}>
      {(state) => <Button disabled={state === 'disabled'}>Save</Button>}
    </States>
  );
}
```

`States` defaults to those five plus `loading` and `invalid`. Repeat it for
each variant. Use React's `useId` for each field and its descriptions.
The gallery pins Tailwind's `hover:`, `focus:`, `focus-visible:`, `focus-within:`
and `active:` utilities, including `focus-ring`. Supply disabled, loading,
invalid and component-specific states through the component's own props.
See `States.gallery.tsx` for a native field. Exercise behavior such as opening
a menu in the live example.

`just test-browser-files gallery-browser-test.ts` visits each entry in dark
and light. It checks names and measures text and placeholder contrast
throughout the preview, including popups portaled to the body.
Add assertions for the component's specific roles and names as needed.

## Tokens

`createTokens` computes every token from the palette, the terminal font, and
`animations`. `OodiTheme.tsx` sets them as CSS variables on `:root`, from the
settings preview while Settings is open. `safePalette` replaces malformed
colors with defaults before writing CSS. `settings-browser-test.ts` checks
the computed tokens, including the preview and touch sizes.

The app uses Tailwind Preflight with a few browser defaults in `index.css`.
The cascade order is `theme`, `base`, `components`, `utilities`. Before the app
starts, `html:not([data-theme])` in `base` follows the system color scheme.
Once the palette is ready, `theme` sets `color-scheme`. The matching `data-theme` on
`html` selects `dark:` utilities, including in portals. Keep the app's inherited
body role on `#root`. Portals outside it take their typography from components.
Language server popups render bare Markdown elements. Keep the paragraph
type, heading font and line heights, and secondary color of small print in
`base` so they work inside the monospace editor too.

`ui/textScale.ts` scales the root font-size tokens in the app and gallery.
On iOS it observes the system body font and measures each Dynamic Type
style against its default size. Other browsers can expose Android's scale
through `env(preferred-text-scale, 1)`. Keep the root element's own font
size unchanged so rem spacing stays put. The terminal grid and local
`terminalTypeScale` sizes follow the configured terminal font.

Scroll bars are native. `base` in `theme.css` makes them all thin, with the
strong border color, 3:1 on every surface, on a clear track. Don't style them
per component. Set `[scrollbar-width:none]` only where something else shows
that there is more, as in tab strips and breadcrumbs. Forced colors keep the
system's. Playwright hides or overlays them: to see them take up width, launch
Chromium with `ignoreDefaultArgs: ['--hide-scrollbars']`.

Use `ui/useMediaQuery` for a live media query, `Link` for navigation and
`CopyButton` for clipboard feedback. Give announcements to a mounted
status region near the action so updates are heard inside modal dialogs.

Components read tokens through the utilities of `theme.css`:

| For | Utilities |
| --- | --- |
| Text | `text-primary`, `text-secondary`, `text-disabled`, `text-accent`, `text-error` |
| Surfaces | `bg-body`, `bg-surface`, `bg-popover`, `bg-muted` |
| Fills | `bg-accent-bg` with `text-on-accent`, `bg-neutral`, `bg-error-muted` with `text-on-error-muted` |
| Hover, press | `hover:veil-hover active:veil-pressed`, drawn over the fill; `veil-error-hover` and `-pressed` on `bg-error-muted` |
| Selected row | `bg-accent-muted` with `on-selected`, which replaces the text colors inside |
| Tinted message | `bg-warning-muted text-on-warning-muted` with `on-tint`, which gives all text inside that color |
| Borders | `border-border`, `border-border-strong` for a control's edge |
| Categories | `bg-blue-subtle` with `text-blue-vivid`, `border-blue-ring` |
| Type | `type-body`, `type-label`, `type-supporting`, `type-large`, `type-code`, `type-heading-1` to `-6` |
| Density | `h-control-sm`, `h-control-md`, `h-control-lg` (28, 32, 36px) |
| Radius | `rounded-sm` inside a control (2px), `rounded-md` for controls (4px), `rounded-lg` for panels (6px) |
| Elevation | `shadow-sm`, `shadow-md`, `shadow-lg` |
| Focus | `focus-ring`; `focus-ring-inset` where the container clips it, as in rows; `focus-ring-field` on the box around an input |
| Touch | `touch-target` on a `relative` control: 44px of height for a finger, without taking the space. `touch-target-wide` adds 44px of width on phones |
| Motion | `duration-fast`, `duration-medium`, `duration-layout`; `ease-standard`, `ease-exit`; `animate-dots` for Spinner, `animate-caret` for the text caret. State marks stay still |

`text-accent` is a readable text color and `bg-accent-bg` the fill. Don't use
`bg-accent`: a Tailwind color applies to every property, so it is the text color
as a fill. shadcn's names clash too: its `primary` is our accent fill, and its
`accent` our hover tint. Translate them when adapting its source.

Tailwind's own colors, font sizes and weights, radii, and shadows don't exist
here, so `text-red-500` or `rounded-2xl` generates nothing. The check reports
them in the whole app. Its spacing multiples, breakpoints, container sizes, and
line heights are still there. `bg-white` is paper for QR codes and documents.

To add a token, compute it in `tokens.ts` and map it in `theme.css`. Any
new name but a color's also goes in `cn.ts`, or `cn` may keep both of two
conflicting classes. Text and essential icons need contrast on every fill
they are drawn on. Add the pair to `checks` in `src/ui/gallery/contrast.ts`,
shared by the gallery and `frontend/tokens.test.ts`. The tests check all
bundled and muted schemes and random palettes.

Pass fixed fills to `readableColor` as a color or array so it can reuse their
luminances throughout the contrast search. Use a callback only when a fill
depends on the candidate color, as in a diff row.

Touch devices narrower than 1024px have a larger type scale (`TOUCH_TOKENS`):
body text and inputs are 16px, as iOS zooms into a focused field with less. Use
the text roles, whose line heights change with it. With `animations = false`,
durations are 5 ms, not 0, so `transitionend` still fires. They don't follow the
system's reduced motion setting: put movement behind `motion-safe:`. The two
`animate-*` utilities handle both themselves, so screens don't check the config.

## Components

| Component | For |
| --- | --- |
| `Text`, `Heading` | Text in a role. `supporting` is secondary by default. `mono` is for identifiers, `lines` cuts text off, `color="inherit"` takes the ink of an accent fill |
| `Button`, `IconButton`, `ButtonLink` | Actions, and a link that looks like one: `to` is a page of oodi, `href` another site |
| `Spinner` | Loading, fetching, and submitting |
| `Badge`, `BadgeLink` | What the user should notice or act on, category tags, and counts. `BadgeLink` opens what it names, such as a row's epic |
| `AlertSign`, `CornerSign` | A triangle for a warning and an octagon for an error, beside the text that says it or on the corner of an icon whose control says it |
| `CornerCount` | What needs the user, as a count on the corner of an icon without room for a `Badge` beside it |
| `KeyCap`, `Cap` | A key or chord, such as `esc` or `C-p`, and a cap with any text, large in the key overlay |
| `KeyHint` | Plain monospace chords with a sans serif label. Each alternative takes taps through `onPress` without moving focus. Use `disabled` to dim the whole hint and `expanded` and `controls` for one that shows more |
| `ArmedKey` | The configured prefix or next key, in semibold accent text. Keep `KeyCap` for key help, the overlay, settings, tooltips and running text |
| `PlainKey` | The number key of a row or card in a list, in plain monospace secondary text, as in the Live agents sidebar and Recent windows. Show it in one place. Menus keep `KeyCap` |
| `ViewerHints` | A single row ending in close. Pass `hints` as expandable groups with shortcuts in priority order, or as a flat list for a short mode like filtering |
| `ViewerPanel`, `ViewerRow` | A terminal-sized viewer and rows with a keyboard cursor |
| `FoldButton` | Folds a row of a tree |
| `GraphSurface`, `ResizeHandle` | A graph over rows and a draggable divider between panels |
| `List`, `ListRow` | Rows that open, have controls, or only show something |
| `StateDot` | The state of a task, epic, or agent, or a notification's level |
| `HueIcon` | An icon in a category color, as of a role or a form's section |
| `StatusIcon` | How one step goes, such as a tool call: pending, running, done, or failed |
| `Dialog`, `ConfirmDialog` | A modal, and the question before an action |
| `Menu`, `ContextMenu` | Actions, with `MenuItem`, `MenuCheckboxItem`, `MenuRadioGroup`, `MenuGroup`, and `MenuSeparator` |
| `Popover` | Details or a small form at a button |
| `Selector` | One choice of several, with `search` for long lists |
| `Palette` | A search over the page with its results, as the command palette and Go to |
| `Tooltip`, `InfoTip` | A few words on hover and focus, and a longer explanation behind a button |
| `TextInput`, `TextArea`, `Field` | Text, and the label and messages around any control |
| `RequestCard` | A permission or one or more questions from an agent |
| `ProblemCard` | What went wrong on a phone's page, with what to do about it |
| `Composer`, `ComposerStatus` | A chat's message box, with suggestions for words such as `/re` or `@src` |
| `Caret`, `CompositionInput` | The cursor in a line that isn't a field, and the unseen input of a canvas |
| `Checkbox` | A choice that a button applies later, with its label beside it |
| `Switch` | A setting that takes effect immediately |
| `ColorSwatch` | Native RGB picker that preserves a CSS color's alpha |
| `Slider` | One value in a bounded range, with its value shown beside the track |
| `NumberInput` | A number you can type or step through |
| `Collapsible` | A button that shows or hides a section |
| `Stepper`, `Step` | The steps in a process, with details, times, and actions |
| `DotPlot` | A plot of any dots. Put the accessible name and value on the enclosing meter, image or link |
| `ProgressBar` | A percentage of work completed or capacity used |
| `EpicProgress` | An epic's finished, running, undecided and remaining tasks as shares of its total |
| `TaskProgress` | One equal segment per workflow step, in order |
| `SegmentedControl` | One of two to four options with short labels, all in view |
| `SectionNav` | Vertical navigation beside a section, or on its own |
| `Tabs`, `TabList`, `Tab`, `TabPanel` | Views in one place |
| `AppShell` | The app's window: the navigation beside the page |
| `Screen`, `Place`, `ScreenBar`, `BackButton`, `GoToButton` | A phone place with its state, content, Back, Go to and at most one main action |
| `AgentRow` | A phone agent with a three-line output preview or a short request with choices |
| `ScreenTabs` | Root pages on a phone, with the current page and the count of things that need you |
| `PaneMap`, `PaneLayout`, `PaneItems` | A split window button, its drawing, and the list for small panes |
| `KeyRow` | The keys a phone's keyboard lacks, above it |
| `SideNav`, `NavSection`, `NavItem` | The app's navigation, as a list, a rail of icons, or a drawer |
| `Bar`, `TitleBar` | A bar over or under the page, and one over a pane |
| `TabStrip`, `StripTab` | Places to go to in one row of a bar, such as a session's windows |
| `DotDisplay` and `DotTitle`, `DotText`, `DotKey`, `DotButton`, `DotLink`, `DotChoice`, `DotWindows` | A dot-matrix display across the top of the page, with its text, controls and a circular list of windows |
| `Toast` | A notification's card, which a finger or pen can swipe down. `NotificationToasts` places and queues them |
| `Banner` | A message in the page about what is around it |
| `Divider` | A line between the parts of a page. Rows have `List divided` |
| `Card` | A box around things that belong together. With `onClick`, one of several to open or select |
| `Cover` | Over a pane that starts, failed, or needs an answer first |
| `CenteredPage` | A page of its own with one thing in its middle, such as signing in |
| `Link`, `ActionLink` | A link in or beside text, or a button on a name that opens in place |
| `UsageBar` | What there is of something, split into the selected part, the rest of its kind, everything else and what is free, with a legend |
| `StatPlot` | One reading of a machine as a small dot plot below its title and value, dimmer once stale |
| `HistoryPlot` | The last readings of one value, as a line of dots over a dimmer area |
| `RunningTotalChart`, `LineKey` | Cumulative values over time and the matching line sample in a table |
| `Token` | A short fact in a toolbar or beside a name: a mode, a scope, a branch, a state with its dot |
| `Table` and its parts | Rows with the same columns |
| `MetadataList`, `MetadataItem` | Facts about one thing, as names and values |
| `EmptyState` | What a list or page shows without content |
| `Breadcrumbs`, `Breadcrumb` | Where the user is, with links, buttons, or menus to the steps above |
| `Timestamp` | A relative time that keeps up with the clock, or a date |
| `QrCode` | A scannable code, always black on white |
| `Avatar` | A person's photo or initials |
| `Code`, `CodeBlock` | A command or value in a sentence, and code, output, or a diff of its own |
| `NumberedCode`, `Prose`, `DocumentFrame` | File previews with line numbers, rendered Markdown, or an embedded document |
| `DiffHeader`, `DiffLine`, `DiffStat` | A hunk, its lines, and a summary of additions and deletions |
| `CopyButton` | Copies text, and shows how that went |
| `ScrollArea` | Content that scrolls, also by keyboard |
| `MessageList` | The messages of a chat, as a `log` for screen readers |
| `Message`, `MessageNotice` | A named sender article, or a centered notice with optional dividers |
| `ToolCalls` | Calls with status, line counts, file links and collapsible details |
| `MarkdownBody` | Compact typography around rendered chat messages and task reports |
| `JumpToLatest` | The button above a chat's composer that goes back to the newest message |
| `LoadingText` | A loading or connection state in words |
| `Thumbnail` | A small preview of an image, with a button that removes it |
| `FormSection` | A titled part of a long form, with an icon and a rail in a category color |

**Identifiers.** `mono` text takes the terminal's font and weight in the regular
roles. `label`, `large`, headings, and `weight` keep their own weight.
`.btm-mono` is in the `components` layer, so utilities on the same element win.

**Screens.** `Screen` and its parts are only for phones; see
[Phones](frontend.md#phones) for how the app uses them. `useKeyboardOpen` says
whether the on-screen keyboard is there. The `sideways` variant is a phone on its
side, and `phone` a phone either way up, for what differs from a tablet. A `MenuItem` with `wraps` shows a long name in full, for a sheet that lists
places.

On a root, pass header controls in `Place.actions` and `ScreenTabs` in the
screen's bar. Keep the tabs in the place column on its side. Each button is
at least 44px in both directions. Mark the current page with `aria-current`
and include the meaning of Now's amber count in its accessible name.
Put `PaneMap` in a split window's `ListRow.actions` or in `Place.actions`
with `header` to include its position. Its sheet uses the same geometry as
`PaneLayout`. If any target measures under 44px on either axis, the entire
sheet uses `PaneItems` in layout order. The compact Tools menu uses the same list.

Use `Dialog` with `sheet` for Go to. Put the rows in a `DialogBody` and
`ScreenTabs` after it with no current page. Use `GoToButton` with `quiet`
beside a main action. Its icon hides in a narrow `ScreenBar`.

**Buttons.** `secondary` is the default for `Button`, `ghost` for `IconButton`.
A toggle is a `ghost` with `aria-pressed`, which fills it, and `floating` is for
buttons over content such as a terminal.

- `loading` is for a button whose own request runs. It keeps its width, focus,
  and name, and ignores presses. `disabled` is for other reasons, including a
  request another button sent.
- `size="xs"` is only for a button on something small, such as a thumbnail.
- Neither sets the native `disabled` attribute, only `aria-disabled`. So a button
  that becomes disabled doesn't drop the focus, and its `tooltip` can say why.
  Playwright's `isDisabled` knows both.
- An `IconButton`'s tooltip is its `label`. Pass a shorter `tooltip` when the
  label names its row (`Remove MacBook`), `false` for none (the key bar),
  and the key that does the same as `shortcut`. On a `Button`, `shortcut` alone
  shows just the key.
- `iconOnly` hides a `Button`'s label while there is no room for it, and keeps the
  focus when that changes. Don't swap it for an `IconButton`.
- On touchscreens a button takes presses in 44px of height. Where that isn't
  enough, or a scroll area ends at the button, give it `pointer-coarse:min-h-11`.
  Stacked small buttons need 16px between them there, which `ListRow` sees to.
  The same goes for anything with `touch-target` above or below another control,
  such as a small `Selector` under a link: give its line `pointer-coarse:min-h-11`.
- Buttons and badges keep their width beside text, which needs `lines` or a wrap.
  A long one beside other content takes `className="shrink"`.

**Key symbols.** `KeyHint`, `PlainKey`, `ArmedKey` and `KeyCap` share
`KeyGlyph` for line-centered Lucide symbols at 1em. Keep letters and words
as text, including `^` for Control in hints. Use `keyText` for accessible names.
The location bar reads `chord()` as text and draws its own dots.

On fine pointers, a clickable hint extends 4px past its content on either
side, or 2px per alternative when keys share a label. Negative margins
preserve the spacing. Give clipping containers matching padding and negative
margins, and measure available space inside the padding as in `ViewerHints`.
Touch targets keep their own spacing.

**Keyboard focus.** Use the shared 2px accent `focus-ring` for controls.
Keep its 3px offset clear on all sides or use `focus-ring-inset` inside a
clipping edge. A field's box shows `focus-ring-field` for its input. A
separate control inside it, such as a color swatch, gets its own ring.
Mark keyboard scrolling with the leading edge from `keyboard-cursor`.

Page sections take focus without a ring. In a list beside a detail, use
`bg-selection-focus` while the list or the page view takes row keys and
`bg-accent-muted` otherwise. Pair both with `on-selected`. The selected
epic tab follows its panel the same way. Use real outlines in forced colors,
including on focused sections and selected rows. In lists beside a detail,
use a solid outline for the active selection and a dashed one while reading
the detail. A folded group header follows the same rule.

Menus, selectors and the command palette use the strong tint for the
highlighted option, including when the highlight follows the pointer.
Disabled options stay dim and get an inset ring when highlighted.
In search strips, the caret and highlighted option show the keyboard's
place. Reserve the strip's outline for forced colors.

**Rows.** With `onClick` everything in a `ListRow` but `actions` is one button.
The row's own controls go in `actions`, beside that button, so the row isn't
clickable as a whole and no control is inside another. `meta` is for what isn't
a control: an age, a badge, a key. `end` is a column at the row's end, for an age
above a link of the row's: its text opens the row too, its controls don't. The
row's own text still shows in full on hover. It
stays beside the text when `wrap` gives `actions` a line of their own, which it
does in a row narrower than 42rem or a window narrower than 768px. Content that
adapts to that takes the `narrow-row:` variant. `selected` sets `aria-current`,
the fill, and `on-selected`. Focus strengthens the selection. An unselected
row keeps its inset ring. With `end`, the ring, hover and press fill cover
the whole row. The row's links and actions keep their own rings.
`actionLabel` names the button when its contents would give it a longer name.
Other props, such as `data-*`, go to the `li`.
In a `divided` list, rows without an opening action are flush with the edges.
Where the list has room on both sides, use `-mx-2 px-2` on such rows to extend
the selection fill past the content without narrowing the controls.
Use `dense` for a single-line summary such as a changed file. The row uses
supporting type with tight leading. A clickable row still has 44px of height
on touchscreens.
`cursor` adds an edge that marks the keyboard's place while the focus stays in a
text field, as in `oodi pick`. With `role="option"` the row itself takes the press,
without a button, for a list that a field controls. Its strings wrap instead of
showing a tooltip, and `meta` goes below them where there is no room beside.

**Dialogs.** Sizes are those of `lib/dialogSize.ts`. L and XL fill the screen
below 768px, and `fullscreen` changes that. `closedBy` says how the user can ask
to close it, as in HTML: `any`, `closerequest` for forms (not by a press
outside), or `none`. `onClose` only asks, and the parent sets `open`, so a dialog
may stay while its request runs. Focus starts on `initialFocus`, a field with
`autoFocus`, or the title, and returns to what opened it, also through the menu
that did. Keys pressed inside don't reach React's parents. `flush` is for
children that scroll themselves, `keepMounted` for a form that outlives closing.
Use `fullscreen="always"` for a compact layout that includes short landscape
windows. `clearBackdrop` leaves the page visible for live previews. Use
`onCloseButton` when Close exits directly while Escape and Back go up a level.
`ConfirmDialog` focuses Cancel, again if its `title` changes while it is open.
Pass `confirmKeys` (`lib/confirmKeys.ts`) as `onKeyDown` for `y` and `n`, and
`hints` to show such keys where there is room. `dismissible` adds a Close button
and lets a press outside refuse, as on the pages.

In a dialog that answers Enter or Space, leave them to a focused button such as
Close, unless the event isn't trusted: then it is a tap on a hint. Ignore Enter
while `isComposing` (`ui/keys.ts`), as Safari marks the one that ends a conversion
only by its key code.

`DialogBody` and `DialogFooter` are the scrolling part and the buttons, which
`Dialog` uses itself. With `flush`, a form that has its own buttons renders both,
as each form of the New dialog does. Keep at least `pt-2.5` inside the
scroller when the first field has a tip. Its button and focus ring extend
above the label. Keep `DialogBody` positioned so absolute screen-reader labels
scroll with its contents and cannot push the footer off screen.

**Forms that can close while saving.** Use `useLateAnswer(opening)` from
`src/hooks/`. Pass the item's ID while open and `undefined` when closed.
Call the returned function when sending a request, with words that complete
“Couldn't …”. It returns a callback for that request. Pass the callback the
failure or `null` for success. If it returns true, the opening has ended.
It already showed any failure in a toast. Leave the current form alone, even
on success. See `AddReviewDialog` for tracking a request per task.

For a form using `useActions(shown)`, `run(name, what, action)` handles late
failures. Use `null` for `what` on loads. When the form shows a control
request's error inline, pass `{ inlineError: true }` to the request to avoid a
duplicate toast. Clear the error on submit and give the error banner
`ref={revealError}` from `tasks/newForm.tsx` so it scrolls into view.

**Palettes.** Mount a `Palette` to open it. The parent filters: `items` are what
`query` finds, best first, and `row` draws each. One result is always
highlighted: the first, or `start`, for each new `list` (the query, unless the
same query can have other results), and the same one by ID while they change.
The pointer takes the highlight only by moving. Keys act on the results of what
was typed before them, also when they come faster than React renders. Close
the palette in `onPick`, before anything else opens. Keep `row` the same between
renders, and its texts without a tooltip (`className="truncate"`, not `lines`),
which would take the first Escape. Tab stays in the field. A result always has
room, so in a short window the `footer` scrolls. Base UI's `Autocomplete` supplies the roles,
but its highlight can't be set, so `Palette` keeps that and handles the keys.

**Menus and popovers** take their button as `trigger`. Pass it `disabled` or
`loading` and they don't open. A context menu's actions need another way in.

**Fields.** `label` is required; `hideLabel` keeps it for screen readers. `tip`
puts an `InfoTip` named `About <label>` beside it. `error` replaces
`description`, and `warning` goes with a valid value. `onChange` gets the value.
Native attributes such as `autoComplete` go to the input. `Selector` calls
`onChange` for the current value too, which can turn a shown default into a
choice. Its search uses Base UI's `Select.FilterProvider`, marked as a preview
in 1.10.0. Check it when updating. Typing on the closed field opens it and
filters. If `search` changes with the number of options, the field switches once
it is closed and the focus has left it.

`TextInput` with `success` shows that the value passed validation. For a CSS
color put a separately named `ColorSwatch` in `icon`. A pick keeps a translucent
value's alpha and makes a fully transparent one opaque. `TextArea` with `fill`
takes the remaining height. Its `action` can be a `CopyButton` inside a read-only
field. In a toolbar whose height must stay, `errorInside` puts a `TextInput`'s error
behind an icon in the field.

Fields fill their container, so give them a width: `w-80 max-w-full`, and
`max-md:w-full` where a phone has a line for each. `Field` with `group` is for
several controls that name themselves. On touchscreens, fields are 44px high.

`Checkbox`, `SegmentedControl`, and `Selector` take the same props around the
control: `label`, `tip`, `description`, `error`, `disabledReason`. A
`SegmentedControl`'s options can't have descriptions, so explain them in its
`tip`, and take a `Selector` for longer labels. Disabled ones keep the focus.

On phones a filled `SegmentedControl` with labels uses less horizontal padding
when narrower than 16rem so its choices fit beside the place column on a small phone.

For a compact toolbar, use `SegmentedControl` with `iconOnly` and give every
option an `icon`. Its `label` names the radio and appears in a tooltip on hover
and keyboard focus. A disabled reason follows the label in the tooltip.
Without `iconOnly`, labels stay visible alongside any icons.

A `Checkbox` with `end`, such as an agent's state, is a row that is pressed
anywhere. A long `end` goes below the label.

A `Switch` takes `checked`, `onChange`, and `tip` like a `Checkbox`. Use it for an
immediate change such as including a document. While `loading` or `disabled` it
keeps focus and ignores presses. Use a checkbox when a button applies the
change, including **Planner may start tasks** in both forms.
Keep the recess solid. In forced colors, both thumb positions use
`ButtonText`. While loading, the spinner uses `ButtonText` on `ButtonFace`, and
the thumb is 1px wider on each side to go around its corner dots.

For search, give `TextInput` a `type="search"`, an `icon`, and `clearable`.
For typeahead on a list of choices use `Selector` with `search`, and to search
for something to open or run, `Palette`. A text input's `icon` can also
hold a separately named control such as a color picker, sharing one border
and label with the text. The **TextInput** gallery entry shows both uses.

`Slider` takes `min`, `max`, and `step`. Arrows move by one step, Page Up and
Page Down by ten, and Home and End go to the bounds. `formatValue` supplies
the visible and spoken value. Keep `bg-thumb` against `bg-track` on both sides.
The tokens check 3:1 contrast on every bundled scheme and the gallery test
checks the rendered colors, also in `muted-light`, whose accent is too faint.
Keep the track continuous. In forced colors, fill only the enabled thumb's
interior with `CanvasText`. The disabled thumb stays hollow and the browser controls the focus outline on both components.
With touch and pen, a tap on the track applies
on release and a horizontal drag updates live. Leave vertical swipes and
pinch zoom to the browser. Keep Base UI on pointer events here, as its native touch listener
keeps changing the value after the browser cancels a pointer to scroll.

`NumberInput` takes optional bounds and step, and `integer` for whole numbers.
By default it reports values as you type. With `deferTyping`, Enter or blur
commits the text, including a cleared value (`null`). Use it for expensive
previews. Changing **Scrollback lines** rebuilds every terminal. Settings
ignores `null` so the old value returns. The Base UI number field is a textbox.
Up and Down step, Shift steps by ten, and Home and End go to the bounds when set.
The minus and plus buttons work by touch and pointer without extra Tab stops.

**Disclosures and progress.** Give `Collapsible` a `label` without interactive
children. Put controls that stay visible when collapsed in `actions`, beside
the trigger. Space or Enter toggles the trigger. Use `defaultOpen` for the initial state,
or `open` and `onOpenChange` when the page also controls it. If focus is
inside a panel when it closes, it returns to the trigger.

`StateDot` keeps seven silhouettes at 8px, including on selected rows and in
forced colors. Use a dashed ring for waiting, a half-filled disc for ready
and a ring for done or idle. Information and work in progress share a filled
disc, so name the state in text. A check means success.
An amber exclamation mark signals a request for input. A red cross
signals a failure. Keep the shape and label still.

On phones, show a check for completed actions such as accepting a report.
Use the information disc when work has only started, such as a requested merge.
Once the forge confirms the merge, remove “Asked to merge.” and its disc.
The task already shows the result. Avoid a second announcement.

Use `StateDot size="md"` for the 14px mark beside a title. It shares the check
and cross with `StatusIcon`. Keep the exclamation mark's stem continuous
so it doesn't look like a menu. On a tint, inherit the label's ink.
Keep the button's solid X for dismissal.

`Stepper` is an ordered list with a label. Each `Step` takes a `status`
(`pending`, `working`, `ready`, `done`, `attention`, or `error`) and shows
a named `StateDot`. Set `current` for the active step if its status differs
from `working`. Put a time or action in `end` and details in the children.

`ProgressBar` takes a percentage and fills two rows of dots in half-column
steps. A partial reading always leaves at least one lit and one unlit column.
Pass the unrounded value. The bar clamps it to 0–100 before drawing it or
calling `formatValue`. The numeric `aria-valuenow` stays exact. The default
text uses up to two decimal places and keeps partial readings distinct from
0% and 100%. A custom formatter supplies both visible and spoken text.
Use `aria-valuetext` for a more detailed spoken reading, as in Usage.
`hideLabel` keeps the accessible name and value. Use a named `Spinner` for
an unknown percentage.

`EpicProgress` takes disjoint counts (`finished`, `running`, `needs`) and
`total`. Every state fills all three rows. Color tells finished, running and
undecided tasks apart, and the remaining ones are dim.
A gap separates tasks while each fits in at least two columns. At smaller
widths only groups have gaps, and each nonempty group keeps at least one
column. Zero tasks draw nothing. Pass `legend` on desktop for exact counts
with a still sample of each color. On [phones](frontend.md#phones) the
surrounding summary supplies the counts. The SVG is decorative.

`TaskProgress` uses the same dots in workflow order. Give it the steps
used for `stepCount` beside the status. Each label is centered under its
segment when it has at least 4rem. The accessible name lists all steps and
their states at any width.

`UsageBar` splits capacity instead of work. Its segments are still: only the
dots that change turn over, with new readings or another selection. Anything
in use gets a column. If the parts add up to more than `total`, the bar fills
and shows their proportions. `aside` goes at the end of the title's line, and
`note` after the legend, where it can come and go without moving the bar.
`ui/usageDots.ts` places its dots and those of
`HistoryPlot`.

Only running segments in `EpicProgress` and `TaskProgress` move. Chevrons fill each
segment, one every eight columns at any width, and move right one column
every 92 ms without a pause. The dots stay in place and change opacity in
steps. Set `live` on `ProgressSegments` for the motion and leave it off for
legends. `ui/chevrons.ts` moves all plots with one timer. Plots out of view
don't use it. Reduced motion and `animations = false` stop the timer and show
solid dots, so keep states clear from labels or counts.

`ui/ProgressPlot.tsx` measures the width with a ResizeObserver,
caps it at 512 columns and rounds to equal segments when given a step count.
Use `dotPath` and `dotStroke` from `ui/dots.ts` for the same round caps as other plots.
`dotPaths` groups dots by brightness for plots, progress and spinners.

Progress plots show their state from the first paint, also when their page shows
again. Later changes turn only the
dots that differ. `ui/plotTurns.ts` reads the dots from the SVG and draws them on a
canvas while they turn. Turning motion off on the way shows the SVG at once.

**Timeline.** Use `useTimelineWidth` on one `TimelineAxis` and pass its width
to every `TimelineTrack`. Positions and break widths are fractions of that
axis. Give each item a button label, a short description and optional tooltip
content. Task data, clocks, and navigation stay in the screen.

`TimelineLegend` and the buttons use three rows of dots. Solid columns
mark changes, hollow columns mark reading or checks, and a center line
marks waits. Only waits for the user use warning yellow. Unlit dots use
the neutral text color. Center the rows in a 24px button.

After scaling, cut setup, steps, checks and the merge queue around waits.
Keep the original tooltip and action on every part, and continuation arrows
only at day boundaries. Split waits around one-dot buttons for fully covered
work. A gap separates neighbors. Steps too close to fit near their ticks
stack. Use `TimelineHeader` for a sticky axis.

**Tabs.** `TabList` needs a `label`. Arrows, Home, and End move the focus, and
Enter or Space opens the tab, as opening one can load or move things. Tab leaves
the row from the focused tab. With `keepMounted`, a `TabPanel` keeps its content
while another shows. For a few filters of one list, use a `SegmentedControl`.
With `onClose`, a tab gets a ×, and the middle button and Delete do the same. Return
false if it stays, such as to ask first. `unsaved` shows a dot in the place of the ×.
A `disabled` tab has neither.

**Section navigation.** Give `SectionNav` a label. Up, Down, Home and End
open the focused section. With `standalone` (a phone list) or `searching`
(results across sections), these keys move focus and Enter or Space opens
the section. Search clears the current marker and can show counts in `meta`.

**Banners.** `error` and `warning` are for what the user should act on or know.
Pass `role="alert"` for one that appears after an action. `actions` go below the
text where there is no room. A warning gets the attention mark. A failure
gets the cross. Keep the mark decorative so the alert reads the text once.

**Links.** `to` is a page of oodi and `href` another site, which opens in a new
tab and says so. Links are underlined on hover, and always in a `Banner`.
Use `ActionLink` for a button on a name that opens in place, such as an epic's
document. It wraps long names and takes `mono` for paths.

**Running totals.** Give `RunningTotalChart` two or more equally spaced Unix
timestamps in seconds and a cumulative value per timestamp for each line.
Use a different `stroke` for each line. Labels may repeat across agents.
`format` prints values in the key. Use `formatAxis` when labels need to be
shorter, as with costs. The pointer and Left and Right move through time.
`LineKey` draws the same color and dash pattern beside a name in a table.

**Tokens and badges.** A `Badge` is a pill for what the user should notice, and
for counts. A `Token` is a square label for a fact. Its colors are categories, as
in a forge's states, and amber (`yellow`) is still only for what needs the user.
It can be a link (`to`, `href`) or have `onRemove`, not both.
Pass `shape` when the token names a state. Warning and error badges include
their mark by default. On `Badge` and `BadgeLink`, pass `icon={null}` for
a count or when the same mark already appears on that row. Leave categories
and action icons alone. In a column with plain text, `hanging` extends the
pill into the space around it so the text stays aligned. Leave 8px on both
sides.

**Cards** over a terminal take an `elevation`, and `glass` follows `popup-opacity`
and `popup-blur`. A `CopyButton`'s `text` can be a function for a value made on each
press, such as a one-time link.

Cards with `onClick` take a `label`, and `selected` sets `aria-current`.
Their button lies over the content, and `lift-controls` puts the controls inside
above it, so a press on one is only that control's. Three things follow:

- Don't put controls in something with a stacking context of its own (`z-*`,
  `opacity-*`, a transform). They would stay below the button.
- Text that is cut off shows no tooltip, and areas inside don't scroll. Say what
  matters in the card's `label`.
- The focus ring is outside, so don't clip the card, only what is in it.

A selected card has an accent border, as in Recent windows, which is a picker. For
live content, as on Live agents, pass `dimmed` to every card instead: `true` for the
others while the selected one shows, else `false`. It fades them as inactive panes
(`[data-pane-tinted]`) and leaves out the border, except in forced colors. The fade is a veil that lets
presses through, not `opacity`, so the controls stay above the card's button.

**Tables** never scroll by themselves. Put one in a `ScrollArea`, with
`axis="x"` in a page and `both` in a panel, where `TableHeader` can be `sticky`.
Each column says how it gets its width, in its `TableHead` and its cells:

- `wrap`, the default, shares the width and wraps.
- `fit` is as wide as its content, for numbers and states.
- `truncate` shares the width and cuts text off, down to 6rem. Then the table
  stops shrinking, and the area scrolls. Text shows in full on hover; other
  content needs `Text` with `lines`.

`align="end"` is for numbers. For live values, give both the heading and the
cells `digits` to reserve that many digit widths before padding. Longer values
still fit. `onSort` makes a column's name a button.
Give it a `sortLabel` when the heading is abbreviated.
`sorted` sets `aria-sort` on the one column that the table is sorted by. A row
takes `selected`, or `selected="inactive"` while the keyboard is in another
part of the screen. The cell that names its row is a `header`. On touchscreens,
rows that open or hold controls are 44px high, and so is a header that sorts.

**Hidden text** (`sr-only`, a field's `hideLabel`) is positioned. An element that
scrolls without a `ScrollArea` is `relative`, or that text makes the page scroll too.

**Scroll areas** need a `label`. They are a tab stop only while there is
something to scroll to. Their `ref` is the element that scrolls. Give them a box
with `className`, and the content its padding. The content is a flex column at
least as tall as the viewport. Use `flex-1` on a list that should fill it to
center an empty state. The chat has a [scroller of its own](chat.md#following-live-replies).

**Chats.** Each message in a `MessageList` is an `article` with a name. Set `busy`
while one is written, so that screen readers read it once it is complete. Keep
`JumpToLatest` mounted and give it `visible`, as it reserves its place.

`Composer` grows with its text up to ten lines. Each of its `suggestions` has
a character and either `find`, for what is known, or `search`, for what is
asked once the typing pauses. Keep the array the same between renders.
`onKeyDown` gets the keys that an open list leaves. Change the text with
`insertText` or `insertDictated`, so that undo works. `disabled` keeps the
focus. Pass `actions={null}` for a standalone field with controls beside
it. See [The message box](chat.md#the-message-box).

Keep `ComposerStatus` mounted below the box to announce hints and errors.
Set `shown` to false before clearing its message to let it fade.
A `Thumbnail` in the attachments slot takes the image's `name`, `src`,
`selected` and `onRemove`. Give it at least 44px on touchscreens.

`RequestCard` takes a `request` with `kind` set to `permission` or `question`,
`onAnswer`, and optionally `disabled` and `canExplainDenial`. Permissions use
the muted warning color and questions use the muted accent. Only text and
buttons use the matching text colors. Inputs keep their own surface and
text colors. The card keeps the choices and write-ins. Put one attention
mark on the permission title, both inline and on the phone page. Leave
the command, choices and ordinary questions unmarked.

Keep keyboard focus inside inline choices so scrolling won't clip it.
On the primary permission choice and selected answers, use the label color
for the 2px outline. A −3px offset leaves 1px of fill outside the ring and
keeps it clear of the label even with 4px compact padding. Secondary choices
and forced colors keep the standard inset ring. In the gallery, Tab from
the denial reason through the choices and Shift+Tab back. Select a check
with Space and tab back to it to see focus alongside selection.

For a separate answer box, pass `writeIn={{ text, read }}` to the active
card. This hides the card's own write-in for a single question. Both
the card's Answer button and `read.current()` use that text with the
checked options. The function returns `null` for an incomplete or
ambiguous answer or a disabled card.
For a group with text in the box, `writeIn.onInvalid` can show a hint
when the card has no blank left or needs more answers first.
Key it by the occurrence of the request and keep it
mounted until resolved. Use `requestDetails(request)` for the full text,
including option descriptions, in a `Dialog`. The parent supplies navigation,
the region name and focus. See [Questions during a turn](chat.md#questions-during-a-turn).

`RequestCard page` is for a phone's page, which scrolls as a whole, with `from` for who
asks. A command wraps instead of scrolling in a box, choices are full-width buttons, and
**Answer in words** opens a field below them. Both forms answer through `requestAnswers.ts`.
`ProblemCard` has the same shape for a failure: a title, the error, `choices` with at most
one `primary`, and optionally `onWords`, whose text stays until the card goes. Say in
`wordsNote` if it didn't arrive. Set `failed` to show a cross. Otherwise the
card asks for action and shows the attention mark.

Use `Message` inside the list and `MessageNotice` for an entry without a sender.
Pass `shape` for a failed turn or an informational usage limit notice. The log
announces it. Keep the current pause or request in the chat header.
`ToolCalls` takes a stable key per call and `openPath` for its file links. A
pending call waits with a still clock. A check means complete and a cross
means failed. These marks use fixed paths on a five-column grid via
`dotPaths`. Keep the clock hands solid. Only a running call uses a `Spinner`.
Keep every `StatusIcon` in the same 14px square and name the state once
in the summary, including when folded. See [Chat](chat.md#transcript-rows).
Use `MarkdownBody` in `AgentMarkdown` for chat and task reports. Its compact
spacing leaves code controls and KaTeX to their own renderers. Use `Prose`
for a Markdown file preview and `Prose dense` for documentation in an editor
popup. `Link bare` keeps the source
label as the entire accessible name. `CodeBlock collapsible` lets readers fold
titled blocks of ten or more lines. Set `copyLabel` when the button needs a
fixed name across languages and file names.

**Metadata lists** put the values below their labels where the list, not the
window, is narrower than 28rem. So their container needs a width of its own.
`dense` is for a panel's facts, with smaller labels that stay beside the values.
An item with a small selector or info tip takes `controls`, which makes its row 44px
high on touchscreens. The heading goes before the list, as for `List`.

**Times** are in seconds, as the server sends them. `auto` is for the past: it is
relative for a week, then the date and time. `relative` is for what is still to
come, such as an expiry. Hovering shows the time in full.

**Viewers.** Pass the terminal's `fontSize` to the outer `ViewerPanel`. Use
`plain` inside it for controls at the regular UI scale. A `ViewerRow` with
`selection="current"` sets `aria-current` and the solid accent fill. Its text
and icons must inherit the foreground. In forced colors, only the current row
gets a 2px inset `CanvasText` outline. Keep it inside the scroll edges and
leave focus rings on the controls. Use `Canvas` and `CanvasText` on the
history graph too, since oodi's theme can differ from the system palette.
Use `inactive` when another panel has
the keyboard. The viewer handles row navigation and provides keyboard
shortcuts for its hints. Give a `ResizeHandle` a label and the pointer handler
from `useSidebarResize`.

**Over a pane.** `Card` takes `elevation`, `focused` for the one of several with the
keyboard, and `glass`: true for the editor's popups, or a percentage as in Neovim's
'winblend'. A `CodeBlock` with `glass` in it blends as much. `Prose` with `dense` is
for documentation in a popup. `surfaceStyle` (`state/layout.ts`) is the box of what
covers a pane.

**Code.** `NumberedCode` and `CodeBlock` use the syntax roles in
`lib/syntax.ts` with readable palette tokens. In a file preview, pass
`targetLine` to mark a search match. For `CodeBlock`, limit its height
with `max-h-*`. `title` is its file or language; without one, pass a `label` such
as `Output`. With `diff`, lines that start with `+` and `-` are tinted, without
syntax colors. An identifier in text is `Text` with `mono`, not `Code`.

**Git diffs.** Pass the sign and text separately to `DiffLine`. Both inherit
the line color and only the text is selectable. The fill uses the same color
at the opacity checked in `tokens.ts`. Pass `selected` to `DiffStat` on a
solid accent row so the counts and grid inherit its ink. Additions fill
three rows and deletions the outer two, also in forced colors. A mixed
change leaves one of nine columns blank between the groups and reserves at
least one for each. The signed counts and accessible name give exact totals.
Use `showZeroes` for section totals. Two zeroes have no grid.

**Loading.** Use `LoadingText` with `sm` (14px) in toolbars, `md` (20px)
beside a page message and `lg` (36px) above the text on a pane or dialog
cover. `compact` always uses 14px and keeps the full text for screen readers.
Use `truncate` to shorten only the visible label. `loading={false}` shows
text alone. Add `reserveSpinner` when the same inline label stays in place
while another control shows the spinner, as in Health and the connection
dialog. Leave it off for errors and retries that start with plain text.

Use `announce={false}` inside an existing status or log. Give a standalone
`Spinner` a `label`. A submitting `Button` keeps its content in the layout
and centers a decorative spinner in the button’s ink over it. Use
`color="inherit"` for a spinner on a fill.

The spinner is a full square of dots. Light spreads from its center to its
edges, and a 4 × 4 Bayer matrix decides which dots are lit, so it thins out in
an even dither. Its dots match the plots' at every size, so a larger one has
more of them: 4 × 4 (12px) in the 14px box, 6 × 6 (18px) in 20px and 12 × 12 in
36px. Never scale the grid. Each of the 16 frames lasts 92ms, like the
chevrons. Use it for a short wait and a still `StateDot` for ongoing work.
Reduced motion and `animations = false` show the strip's first frame, which has
about half its dots lit. Keep the label meaningful without movement.

**Tooltips** don't show on touchscreens, except with `onPress`, for an element that
does nothing else when pressed. A click, tap, Enter or Space toggles that tooltip.
After a press, hover can only open it again once the pointer leaves and returns.
Another press or returning keyboard focus can still open it.
One stays while its element has the focus from the keyboard, also when the mouse
leaves or another key is pressed. Escape and a press still close it.
Use an `InfoTip`, or text in the page, for what users need on touchscreens.
`Text` with `lines`, button labels, and a `ListRow`'s
strings show in full on hover when they are cut off (`CutOff.tsx`). Among small
targets that wrap, `passThrough` lets the pointer go through
a tooltip to the target it covers (`tooltipProps` on a button).

**Navigation.** In a `SideNav`, `useRail` says whether items show only their
icons, as for a count that then needs a `CornerCount`. `NavItem`'s `details` are part of its
name and of the rail's tooltip, so `meta` doesn't need a label. `Tabs` switch
panels in one place. A `TabStrip` goes to other places and marks where the user is with
`aria-current`: arrows move the focus and only Enter or Space opens.
An underline marks the current one.

**A dot-matrix display.** `DotDisplay` is 13 rows of dots high at the pitch of the
progress plots, 39px, or 44px on touch screens with the dots centered. A canvas,
hidden from assistive technology, draws what its `Dot*` components show. These
are real text, links and buttons over it, each as wide as its dots. Put parts
in a `DotRow` at either end, or give a `DotKey` its column. It shows `[prefix]`, or
the key as its `text` where there is less room. `useDotDisplay` has the
width in dots, and `labelWidth` in `ui/dotText.ts` that of a label. `DotSlot` and
`DotPortal` let another part of the app add controls.

Text has 5 × 7 dots (`ui/dotFont.ts`, all of ASCII) and icons 9 × 9. A label with other
characters is drawn in the regular font. The selected part is a block of the text
color with its dots in the background's. Hover only turns the dots from
`text-primary` to `text-accent`.

`DotDisplayController` compares each new picture with the last and turns only the
dots that differ (`ui/dotBoard.ts`), 170ms each in a wave. Hover changes the
controller, not React state. `DotWindows` rolls through a circular list with a
critically damped spring, so a new selection continues from the current position
and speed. Names in the regular font are clipped to the room of the windows, as
dots are. Arrow keys move only the focus: the selected window stays in the middle, and
one out of view takes the last place on its side, or shows beside it if there are no
neighbors. A roll starts from that layout. No frame runs once the dots rest. With reduced motion or
`animations = false` everything changes at once (`ui/motion.ts`).
Add a glyph or icon as rows of a string in `dotFont.ts`.

**A menu that filters** its items takes `filter`. Its field has the focus from the
start, Down goes to its `target` and Enter picks that, and Tab moves between both.
Without a match, Down and Tab go to the first item. A
`MenuItem` with `to` is a link. A long `MenuRadioGroup` with `scrolls` leaves the
other items in view.

**Empty states** announce their title and description, politely, when they
appear or change. One in a hidden page stays silent. `flex-1` centers one in a column.
Keep the caller's `icon` when it identifies the page. Without an icon, a
full empty state shows decorative terminal eyes in the spare space above
the title when that space is at least 15rem wide and 4rem tall. The mark
never moves the text or actions. Compact states skip it.
Don't add `min-h-0` or a fixed height: in a short window it would cover what is
above it instead of scrolling.

**Without a `label`**, `Spinner`, `StateDot`, and `StatusIcon` are hidden from
screen readers, as the text beside them says it. Alone, they need one.

### Dialogs on phones

A `Dialog` that fills a phone's screen and has a `title` is a place there: its title at
the top, and a bar with **Back** and one action (`useFramed`). Back names the place under
it (`DialogOver`), or `backTo` for a level inside the dialog. It has no Close button, and a
question (`role="alertdialog"`) has none either, only its Cancel or Back.

- Put only the primary action in `DialogFooter`. The others, such as **Discard**, go to the
  end of the form, and only when they apply.
- `CenteredPage` with `place` does the same for a page without the app around it, such as
  sign-in.
- A label's tip takes presses 44px high there. The area reaches up from the label, not into
  its field, so leave `gap-6` between the fields of a form, as a `FormSection` does.

### Popups and layers

Build popups on `usePopup` in `popup.tsx`. It registers them with
`layers.ts`, which also tracks native dialogs.

- **Place.** A popup is portaled into the `<dialog>` around its trigger, or the
  body, as the rest of the page is inert. It is a manual popover, so no overflow
  or transform clips it.
- **Sheets.** On phones (`PHONE_QUERY`) menus and selectors are modal dialogs at
  the bottom, above the on-screen keyboard and safe area. Popovers and tips stay
  at their trigger. There is no swipe to dismiss. A sheet stops being modal as
  soon as it closes and only then slides out, so a quick second Back goes to the
  dialog below.
- **Safe area.** Dialogs, sheets, and popups stay clear of a phone's notch and home
  indicator, by the `--safe-*` variables of `theme.css`. `--safe-bottom` is 0 while
  the on-screen keyboard is open.
- **Escape, Back, and presses outside** go to the top layer only. `layers.ts`
  records the top layer when the key is pressed.
  So a tooltip closes before the menu under it that has the focus, and a
  `Dialog`'s `onKeyDown` gets Escape only with no popup over the dialog.
  `modalGuard` still keeps a dialog open that refuses. On a page without a
  dialog, only Chromium reports a Back to a popup (`CloseWatcher`).
- **Focus** goes back to the trigger, or for a context menu to the control that
  was pressed or had it. If several dialogs close at once, it goes to what opened
  the first.
- **A popup closes** with the dialog around it, also one with `keepMounted`, and
  when its trigger becomes disabled, hidden or inert. `usePopup` watches
  the trigger's size for container queries and its ancestors for changes
  such as a pane switch. Portals otherwise remain interactive.
- **Key bindings** are off while the focus is in a popup or a sheet is open
  (`popupHasFocus` in `useKeybindings.ts`), also over a window.
- **Never pass Base UI's `disabled` to a trigger.** It cancels keys, so Escape
  wouldn't close the dialog around it. `usePopup({ inactive })` ignores opening.
- A popup outside the subtree it belongs to doesn't get its CSS overrides, such
  as `.btm-mono` or `on-selected`.

`ui-popups-browser-test.ts` and `ui-popups-webkit-browser-test.ts` check all of
this in both engines, with popups inside nested dialogs
(`test-fixtures/ui-popups.tsx`).

### Layout

Choose a semantic element and lay it out with flex or grid. Use
`flex items-center gap-2` for a row and `flex flex-col gap-3` for a column.
Give shrinking text `min-w-0` and a scrolling child `min-h-0`. Use
`items-*` across the main axis and `justify-*` along it.

A focus change during a press can resize a bar and move the intended target
out from under the pointer before the click. Use `useHeldInPress` from
`src/hooks/` to hold the content that determines the height until the click,
as `FooterHints` in `PagesView` does with the keyboard hints.

### Adding one

Declare a component's variants with `cva` (`class-variance-authority`), once,
beside the component, and derive the props' types from them. Join them with the
caller's classes with `cn`, whose last class wins:

```tsx
const button = cva('focus-ring inline-flex items-center rounded-md type-label hover:veil-hover active:veil-pressed', {
  variants: {
    variant: { primary: 'bg-accent-bg text-on-accent', ghost: 'text-primary' },
    size: { sm: 'h-control-sm px-2', md: 'h-control-md px-3' },
  },
  defaultVariants: { variant: 'ghost', size: 'md' },
});

<BaseButton className={cn(button({ variant, size }), className)} />;
```

Design the props from how oodi uses the component. shadcn/ui is source to adapt, from its
Base UI variants, one component at a time; don't run `shadcn init`, which sets
up its own theme. Add the component to `third-party/shadcn-ui/NOTICE`.

Base UI's own `Button` isn't used. When it is disabled but focusable, it cancels
every key but Tab, so Escape doesn't close the native dialog around it. Its
triggers take ours through `render`.
