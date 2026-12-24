# Dusk: design

A small, dependency-free Chrome (MV3) extension that gives light pages a graceful dark theme.
Plain JavaScript, no build step, no network services, no analytics, no remote code. `extension/` is
loadable as is. Dev-only dependency: `puppeteer-core`, driving the installed Chrome.

## Requirements

1. Follows the system dark setting automatically, live, without reload.
2. No white flash and no perceptible lag on new pages.
3. Override globally (Auto / On / Off) and per site (On / Off), applied live.
4. Detects pages that are already dark and leaves them alone.
5. Great on Google Docs / Sheets, Gmail / Workspace, airline sites, Substack's editor.
6. Photos and images are never inverted. Unreadable dark logos and icons may be lifted, and the flat white
   matte of a logo removed or dimmed.
7. Shadows never become light.
8. The page's own hues survive: brand colours stay recognisable, neutrals take a subtle theme tint.
9. PDFs opened in the browser are dark.
10. Backgrounds are soft dark greys, never pure black.

## Activation: settings live in the registrations

Settings live in `chrome.storage.sync`: `mode` (`auto`, `on`, `off`) and one `site:<host>` item per site, since a single
item holds only 8 KB. They are synced to the user's account, so nothing is written from a private window. The service
worker compiles them into
`chrome.scripting.registerContentScripts` entries that persist across sessions: one for the global mode (excluding every
site with its own entry) and one per site entry. Consequences:
- On an "off" site nothing is injected into the page itself.
- No asynchronous settings read at page start in the top frame. The registration itself says "auto" or "on"
  (a one-line flag file and an un-gated veil stylesheet in its file list).
- "Auto" veil CSS is wrapped in `@media (prefers-color-scheme: dark)`; JS checks and watches matchMedia.

Effective mode = the most specific site entry, else the global mode. An entry is `on`, `off` or `auto`. Only the global
mode follows the system: `auto` on a site means "Everywhere decides here", as when no entry covers the site, and is
written only where a parent's entry would decide otherwise. (It used to mean "follow the system here", which looked like
no setting at all and silently beat Everywhere: On. Old entries need no migration, whichever machine they come from.)
What is given up is "off everywhere, but follow the system on this site". A site's own `on` also themes pages that
already look dark (`siteOn`); Everywhere: On does not. The popup's switch and the shortcut write the entry of the host
in the address bar and no other; only the popup's Reset can remove a parent's. The shortcut remembers the entry it replaced
until the browser closes. A site setting covers the host the user sees in the address bar and its subdomains (not for IP
addresses or `localhost`, which have none). Registrations match by frame URL, so a child frame does not decide for
itself: it asks the top frame (through the worker) for its state and follows it. Limits: a third-party frame on an "off"
site may still get the script (it stays inert); a frame whose own host is "off" is not themed inside an "on" page.
Changing a setting updates the registrations and messages open tabs, injecting into any frame that has no script yet.
Only the registrations are updated one change at a time. A change never waits for the tabs to follow the one before:
tabs that Chrome has put to sleep, that show a dialog or that hang do not answer, and one of them would make every
further switch seconds late. Tabs on screen are told first, the others a few at a time, and a newer change takes over from
one still going round. A tab that wakes later gets its messages then, and reads the settings as they are by that time.
Registrations are rebuilt on install, on startup and on settings change. A page restored from the back/forward cache
re-reads settings. A frame of a prerendered page asks the top frame again when the page is shown, having been answered by
the page then on screen. `document.open()` keeps the document and its observers but drops every listener and starts a new
`<html>`; the controller sees the new root and starts over. After the extension is reloaded or updated, the freshly
injected controller makes the orphaned one restore the page and go quiet.
Permissions: `scripting`, `storage`, host `<all_urls>`. Nothing else without a strong reason.

### Registrations (`DuskSettings.registrations`)

All run at `document_start`, in all frames, with `matchOriginAsFallback`.

| id | world | scope |
|---|---|---|
| `dusk:iso:default`, `dusk:main:default` | isolated, main | global mode not off: `<all_urls>`, excluding the patterns of every site entry |
| `dusk:iso:site:<host>`, `dusk:main:site:<host>` | isolated, main | site entry not off: its patterns, excluding entries that are its subdomains |
| `dusk:canvas` | main | unless Dusk is off for docs.google.com: `https://docs.google.com/*`, without `matchOriginAsFallback` (Chrome rejects a path other than `/*` with it) |

An IP literal or `localhost` gives `*://host/*`, any other host `*://*.host/*`; match patterns take no port.
`DuskSettings.files` lists the isolated world's style sheets and scripts in load order.

## Code, marks and messages

No modules and no build: every content script is an IIFE that returns early when its global already exists, since the
worker may inject the list again. The globals are `DuskColor`, `DuskSettings`, `DuskEngine`, `DuskImages`, `DuskMedia`,
`DuskBackdrop`, `DuskSprites`, `DuskDetect`, `DuskController` and the flags set by `content/flag-*.js`. `shared/color.js` and `engine/` tolerate a missing
`chrome.*`, so tests can load them as plain scripts.

The only mark on a page is `<html data-dusk="…">`, a list of tokens. All of Dusk's CSS outside the veil is scoped to
`:root[data-dusk~="on"]:not([data-dusk~="raw"])`.

| token | meaning |
|---|---|
| (no attribute) | undecided: the veil shows |
| `wait` | still undecided, held longer |
| `on`, `off`, `dark` | applying, not applying, page already dark (exactly one once decided) |
| `bare` | top frame: neither `html` nor `body` paints a background |
| `pdf` | the document is a PDF |
| `hold` | transitions off |
| `raw` | originals restored (copy, drag, print, edits, sampling): Dusk's styling must be inert |

| message | from, to | reply |
|---|---|---|
| `dusk:fetch {url, kind: 'css'\|'image'}` | content script to worker | `{ok, text, url}`, `{ok, dataUrl}` or `{ok: false, error}` |
| `dusk:refresh` | worker to every frame of a tab | reload settings and decide again |
| `dusk:get-state` | popup or worker to the top frame | State |
| `dusk:top-query` | child frame to worker | the top frame's State |
| `dusk:state` | top frame to worker, on each change | none; the worker passes it on as `dusk:top-state` |

State is `{state: 'on'|'off'|'dark', reason, host}`, with reason `ok`, `system-light`, `settings`, `already-dark` or
`unreadable`. `engine/hook-main.js`, in the page's world, tells the engine what leaves no mutation record through DOM
events: `dusk:cssom`, `dusk:shadow`, `dusk:adopted` (on the shadow root concerned), `dusk:edit-begin` and `dusk:edit-end`.

## Veil: no white flash

A registered `document_start` stylesheet covers the viewport with a fixed, click-through `html::after` in the canvas grey,
gives `<html>` a dark `color-scheme` (so the canvas is dark even while the page hides its root, which hides the cover
with it) and turns page transitions off. It applies while the `<html>` attribute `data-dusk` is absent or says `wait`.
The first pass runs in the first `requestAnimationFrame` after `body` exists, which Chrome delivers once render-blocking
sheets are processed and before the first paint, so the veil normally costs no visible time. A hidden document gets no
frames and is not held back by its sheets, so there the controller waits for them itself. Release sets the attribute
with transitions still held, flushes style, then lifts the hold, so no page transition fires.

The controller holds the veil (`wait`) in two cases:
- a render-blocking style sheet of the page is still on its way (Chrome paints nothing then, so there is nothing to
  release to), for up to 10 s. Where the page's sheets were that slow, fetching the cross-origin ones again for their
  mirrors will be too: it waits 2.5 times the time already spent (8 s at most) instead of the usual 1.2 s.
- a page still streaming in looks like a dark canvas. Its light content may not have arrived, so it is judged again at
  `DOMContentLoaded`, or after 5 s.

Fail open: any exception releases, and a CSS animation moves the cover off screen after 3 s (15 s while held) even if no
script runs. The cover leaves every page element's own style untouched. Detection behind it turns the veil's rules off
for the length of the look, with transitions held, since `light-dark()` and system colours follow the veil's
`color-scheme`. Both the way there and the way back are flushed: without the second flush Chrome restyles the page
several times slower from then on.

## Colour engine: rewrite the CSSOM in place

Not a filter, and not a parallel generated theme. For every accessible stylesheet, walk the rules and
rewrite only colour-bearing longhands in place (keeping `!important`), remembering the originals so
everything can be restored exactly. The cascade, media queries and layers keep working for free.

Values that contain `var()` are wrapped in native relative colour syntax, not resolved (this works for every form,
including channel triplets inside `hsl()`/`rgb()`, and leaves invalid values invalid):
    background-color: oklab(from <original> <L curve> <a curve> <b curve> / alpha)
so page variables are never modified, and variables changed by page scripts keep working. The space is `oklab`, not
`oklch`: Chrome loses the hue of pale colours in relative `oklch`. `background: var(--x)` shorthands are wrapped only
when the variable is known to be a colour (a `none` it is given elsewhere does not count against that, nor does a value
no background could use); a shorthand that is one variable with a fallback gets its fallback mapped, and in a `border`
that writes out width and style the only variable left is taken for the colour. A gradient whose stop is a variable nobody has declared yet is
planned again when one turns up, from a later sheet or a style attribute. Chrome cannot serialize a `var()` shorthand
that a later longhand of the same block partly overrides (`border: 1px solid var(--c); border-bottom: 0`): its `cssText`
has empty declarations, and writing it back would destroy them. There the sheet's source text is parsed with those
shorthands renamed to custom properties, which keep their text, and the colours go in a rule of Dusk's inserted right
after the page's, which stays as written. Without source text (constructed sheets, rules inserted by script) the
shorthands Chrome still gives back whole, such as a `background` beside a broken `border`, are rewritten in the page's own
rule: scripts find such rules by index, which an added one would move. They are restored by setting the shorthand back,
never through `cssText`, which would destroy the broken one.
JS and CSS use the same maths, except out of gamut, where JS reduces chroma and CSS clips. The expressions are kept
short, because Chrome parses them again for every element that uses a variable.

Curves, in OKLab (L = lightness, C = chroma; `shared/color.js` is the source):
- background: L' = max(.18, min(L, .835 - .6 L + min(1.2 C, .2), max(.58, 1.396 - 1.2 L))): white = .235 (#1e1e1e),
  dark stays dark, vivid colours are capped rather than inverted. Translucent dark layers are left as they are.
- text: L' = max(L, .94 - .35 L); chroma is reduced for very dark colours, so navy greys stay grey, and very saturated
  reds and magentas (icons drawn with `currentColor`) are lifted up to .08 less, or they turn pink.
- paint (SVG fill and stroke, masked icons): as text, but saturated mid-light colours are lifted up to .2 less, since a
  graphic needs less contrast and a brand red should stay red. SVG `text` selectors use the text curve.
- border: between .65 - .35 L and that plus up to .3 for vivid colours. Pure white borders, gutters on a white page, go
  to the canvas.
- a divider drawn as a filled box (an `hr`, or at most 2 px one way) takes the border curve, and says nothing about the
  surface it is on. Translucent black takes the paint curve there, which gives it the contrast it has on white. A cell,
  or a box with a minimum size, padding or scrolling, has such a size only to start from and is a surface.
- a bar up to 4 px thick, such as the one under an active tab, counts as such a line. Where its size and its colour are
  declared apart, the rule with the size carries `--dusk-h` and the fill reads it.
- a faint black (alpha up to .16) sets its box apart on white; on the dark canvas it does so as white of the same alpha.
- a triangle drawn with borders takes the background curve, to match the box it points from. So does a near-white border
  of 3 px or more around a box that stays: it is a gap in the page's colour.
- shadows: only light neutral ones are darkened. Same for text-shadow. A dark ring of up to 3 px without blur or offset
  is the outline of a field or a button and takes the border curve, also when it is held in a
  variable or built from channels. A hard shadow in the colour of a box that stays is part of that box.
- neutral tint: a small (a, b) offset from the page's `theme-color`, on neutral backgrounds and borders.
- a translucent colour declared with a composing `mix-blend-mode` (`hard-light`, `screen`, `color` and the like) is a
  tint of what lies under it and stays as written: the result depends on its own channels, so lifting it changes the hue
  (blue multiplying green reads blue-grey; a light blue screens it and the green comes through).
- icons drawn as SVG `data:` backgrounds (up to 64 x 64, roughly square, every paint dark and neutral, no gradient, mask,
  image or style) are redrawn with the paint curve, as `if(style(--dusk-l: 0): <original>; else: <redrawn>)`, so a
  surface that stays keeps the original. Where Chrome has no `if()` they are left as drawn.
- gradients: each stop is mapped as a background; other `url()` layers are touched only for icons (see "Icons drawn as backgrounds"). Beside a fill that may stay (a white
  control from a variable, a `::before` layer) each stop follows the same flag as the fill.
- SVG fill/stroke attributes: icons are lifted; two-tone icons stay legible; illustrations are left alone.
- a gradient from a vivid colour to a light one under white text stays whole: darkening only its light end breaks it.
- a vivid background declared together with its own text colour (a brand button or badge) keeps both as designed when
  they already read well.
- yellow and amber surfaces (OKLab L > .74, C > .12, hue from 50 to 118 degrees; also gradients of them, whose
  transparent stops only cut small notches and whose corners may be a shade darker) turn brown when darkened, so they
  keep their colour. So do limes, greens and mints brighter than L .78 (hue to 170), on which only dark ink reads. Deeper
  greens and cyan darken into themselves.
- a coloured mid-tone (C > .07) that the background curve would darken by less than .1 stays too, with its text: darkening
  it hardly helps, and lifting the text on it costs the contrast. So does any colour the curve barely changes.
- `html` and `body` (the subject of a selector, not an ancestor in it) are darkened regardless. Class names play no part
  in any of this.
- text that had 4.5:1 against the background declared in the same rule is adjusted until it has it again.

### Colours that come in pairs

`light-dark(<light>, <dark>)` computes its dark half under Dusk's `color-scheme`, so the page has already said what the
colour is in the dark. It stays as written: mapped again as if it were meant for a light page, a white outline would sink
into the canvas and the dark text of a pale button would turn light. A pair of two near-whites is no choice for dark and
is mapped. A surface made of a pair counts as one that went dark, so plain colours on it are mapped.

A variable can hold a pair in one block and a plain colour in another, and only the cascade knows which applies. Each
block then says so beside its declaration, in `--dusk-n-<name>` (1: keep), and the using rule mixes the two results by it.
When `light-dark()` first turns up, or what is known of a variable changes, the rules that use it are planned again; a
copy of a sheet reads the flag wherever the variable is not known yet.

Build tools (Lightning CSS) turn `light-dark()` into two variables side by side, `var(--light, #fff)var(--dark, #000)`,
of which one is always empty and the other `initial`. That is one colour (`choices`): each half is judged on its own, and
whatever Dusk says about the value (its flags, its picture) goes through the same two switches.

### Variables behind variables

A shorthand such as `background: var(--x)` is rewritten only when `--x` is known to be a colour, wherever it is declared.
Design systems name variables by variables a dozen deep, and often in circles, so there is no small limit on how far that
is followed: a variable already being looked at says nothing, and what was concluded inside a circle is not kept, since it
was seen from one side only. Giving up must never count as "not a colour": the surface would stay light under light text.

Sheets arrive in any order and scripts add more. Rules rewritten in place are planned again when a variable they wait for
turns up. A copy of a sheet keeps its source and the values it could not judge, and is written again once one of them is
known and nothing else is on its way (`revise`).

Rules written for a dark scheme come out nearly unchanged, so a late or wrong detection is harmless.

### Colours follow the surface behind them

Text, borders and icons are mapped for a surface that goes dark. On a surface that stays as designed (a yellow header, a
brand button, a dark footer) they stay as designed too, in every descendant, with no per-element script. Each background
declaration is accompanied, in its own block, by inherited custom properties that the cascade resolves exactly like the
background:

- `--dusk-l`: 1 when colours on this surface are mapped, 0 when they stay as written. Mapped colours are written as
  `color-mix(in oklab, <mapped> calc(var(--dusk-l, 1) * 100%), <original>)`.
- `--dusk-d`: 1 on a surface that stays. A surface that goes dark resets both; a transparent one inherits.
- A background that is a variable cannot be judged where it is used (a button takes its colours from its variant), so
  each block declaring such a variable says what kind of surface it makes, in `--dusk-l-<name>`, `--dusk-d-<name>`,
  `--dusk-i-<name>` (needs ink), `--dusk-w-<name>` (white) and `--dusk-b-<name>` (near black, which a control raises).
  A variable that holds a gradient carries it mapped in `--dusk-g-<name>`. The using rule reads those, and its own fallback where the
  variable is not set. Whether a white variable stays is decided where it is used: a control on a surface that stays
  stays white, anything else goes dark. Style attributes and mirrored sheets declare them too.
- What a variable may be (ink, white, a tint, a picture) is collected from every block that declares it, since a theme or a
  component can give it another meaning than the root does. A value found later has the rules that use it planned again.
- `all: unset` clears the background, and with it the flags.
- Inherited text brings the colour settled for the surface of the element that declares it. A box that goes dark inside
  one that stays (a white button in a coloured card, under a link that gives the text colour) would get dark text. So
  beside the rules that give a background goes one under a style query (`@container style(--dusk-l: 0)`: the box is on a
  surface that stays) that maps `--dusk-o` anew, as `--dusk-t`, if the box did go dark, and otherwise steps back
  (`revert-layer`). Where the page gives a colour too, that comes to the same, which is why one class can stand for all
  rules about it. Before Chrome 137, which has no `if()`, such text stays dark. These rules are few and in a sheet of their own without
  layers: asked of every element (`*`) the query cost 15% of the style time of a large page, and a rule added to a sheet
  that has layers makes Chrome restyle the whole page.
- `color: inherit` or `currentcolor` on a surface that goes dark is mapped from the colour the page gave (`--dusk-o`).
- A literal background Dusk cannot read (`color-mix()`, relative colour) follows the inherited flag, as the text on it
  does: it stays light in a section that stays as designed.
- A yellow surface that names no text colour gets dark ink from a rule of Dusk's, weaker than any page rule, which also
  gives its links the light scheme's blue. A descendant with a colour rule of its own shows that colour as written; one
  that says `color: inherit` on a surface left light (`--dusk-k`) gets the ink too.
- Controls (`button`, button inputs, links not wrapping blocks) carry `--dusk-c`, from `base.css`. A white control on a
  surface that stays is left white; a near-black control anywhere is raised to a grey that stands out from the canvas.
- A `::before` or `::after` layer goes with what it decorates: on a surface that stays (a light card drawn that way in a
  dark section, a white dot on a red badge) it stays too, like the text beside it. A layer that fills its box and stays
  sets the flags of the box, whose text lies on it.
- An icon mask (`mask-image`, as opposed to a fading edge) or a box of at most 12 px a side without a border (a dot, a
  stroke of a drawn icon) makes the box's background ink: it takes the paint curve, and white stays white. Where the
  colour is declared apart from the mask or the size, that rule carries `--dusk-m` and the fill reads it. A white fill is
  matched to such rules by the subject of their selectors (`.icon`), so that not every white card pays for the mix.
  A dark fill declared apart from its mask would mark its box as a surface that goes dark; its flags are written as
  `var(--dusk-mx, ...)`, and the rule with the mask sets `--dusk-mx`, so the box inherits them from the surface behind.
- `--dusk-o` records, beside each mapped `color`, the colour the page gave, inherited like it (text over pictures).
- SVG without a `fill` of its own takes the fill a page rule declares on an ancestor (`--dusk-f`), and otherwise a light
  neutral in place of the default black (black on a surface that stays), never the link colour.
- An SVG stretched to any shape (`preserveAspectRatio="none"`) is a surface, not an icon: its fills take the background
  curve. A wide dark pill or plate under white marks (a store badge) is left as drawn.

Gradients sized to part of a box, or transparent over part of it (underlines, highlighter stripes), are not surfaces.

Sources of colour:
- `<style>`, `<link>`, `@import`, `adoptedStyleSheets`, shadow roots (`chrome.dom.openOrClosedShadowRoot`).
- CSSOM calls (`insertRule`, `replaceSync`, reassigned `adoptedStyleSheets`) and `attachShadow` leave no mutation record.
  A tiny MAIN-world script wraps them (and reads of `adoptedStyleSheets`, for in-place `push`, and the `disabled` setter, which
  mirrors follow) and fires a coalesced DOM event; the engine handles it before paint, not in an animation frame, since a
  rule inserted in one would show a light frame. For a shadow root the event is on that root, and only that root is
  looked at: a page of components would otherwise pay for all of them each time one appears.
  Constructed sheets are shared between worlds: the page sees ours and can drop them, so they are re-appended.
- Cross-origin sheets without CORS: try an anonymous CORS fetch first; otherwise the worker fetches it
  (GET, no credentials, nothing cached, `text/css` only, size cap; see "The worker's fetch"). Insert a `<style>`
  holding all of the sheet's colour declarations, rewritten, immediately after the original so cascade order is unchanged.
  Only colour declarations: repeating anything else would let an earlier rule of the copy beat a later rule of the sheet.
  A `var()` shorthand is repeated only when it holds nothing but colour (`border-color`, or a `background` of variables
  whose meaning is unknown), since any other would reset what later rules of the sheet set.
- UA defaults (canvas, text, form controls, links, SVG fill): a registered base sheet with `color-scheme: dark` inside a cascade
  layer. Registered CSS precedes all page CSS, so every page rule beats it (but in a shadow root, see the known limits). The canvas is painted soft grey only when the
  page itself paints no root background, and never in frames. Text areas get the canvas grey, since Chrome's own dark one
  shows as a band where the page draws a borderless field.

**Inline styles and attributes are never modified.** Editors (Gmail compose, Substack, any contenteditable)
would save or send our colours. Instead, generate a stylesheet keyed on the author's text, such as
`[style="..."]` (exact whole value, by far the cheapest), delimited substring matches only where values vary too much, or
`[bgcolor="#ffffff"]`, `[fill=...]`. Capped and deduplicated. A block in which one declaration depends on another
(clipped text, tiny or masked boxes, blending) is matched whole until 300 rules have piled up, as under an animation. Inline `!important` colours cannot be overridden: dark
text declared that way is lifted through `-webkit-text-fill-color`, and a light background declared that way is treated
as a surface that stays, with flags in a layer so that a page rule's own `!important` cannot say otherwise. A `bgcolor`
the curve would barely change stays too.
Colours inside SVG masks and clip paths mean "keep" or "cut out" and are never mapped. A `background="..."` texture is
multiplied with the dark canvas. Small empty boxes in a row, each with an inline colour of its own, are swatches and keep
it: the colour is what they are there to show.
Nothing is ever added inside page content: only one attribute on `<html>` and `<style>` mirrors beside cross-origin
stylesheet links.

Text the page controls (attribute values, custom property names) reaches Dusk's sheets only as text: declarations are set
one at a time through the CSSOM, selectors quote their strings, and names in mirrored sheets are escaped. Expanding
`var()` to judge a value stops at a few KB. Rules for style values no element carries any more are dropped past 1500; the
limit moves up where they are all in use. Shadow roots and rules of elements that left the page are let go within a
second or so, and found again like new ones if they return.

### Originals for a moment

On `copy`/`cut`/drag and on print, originals are restored synchronously and re-applied after, so dark colours never leak
into clipboard or paper. Coming back, the dark scheme is computed while transitions are still held, so the page's own
transitions do not run. Chrome serialises a dragged selection before it dispatches `dragstart`, so the mouse move that
starts a drag over a selection restores too. What is copied from an `input` or a `textarea` is plain text, so nothing is
restored for it ("Copy link" buttons often go through a hidden field).

Rich-text editing needs the same, because Chrome writes computed colours into markup on some edits, around
`execCommand` and `beforeinput`. Restoring costs a full rewrite of the CSSOM and back (about 200 ms on a very large
page), so it is done only for the edits seen to write styles: joining blocks, replacing or deleting across runs of text,
emptying a run, taking content out of a list or a quote, block and colour commands, and pasting. Chrome then keeps a
typing style from a deletion and compares it with what it finds, so the next insertion at that caret restores as well.
Typing, Enter within text, bold, italic, indent, alignment, undo and redo write nothing. `test/editing.test.mjs` compares
the markup with Dusk on and off.

`queryCommandValue` for text and background colour answers with the page's own colour (from `--dusk-o` and `--dusk-bg`).

### Sheets that cannot be read

A cross-origin sheet that neither an anonymous fetch nor the worker gets, and any external sheet of a `file:` page, stays
as written, under text Dusk has recoloured. When one fails, the controller looks at the visible text; if a tenth or more
of it has a contrast below 2 against what is behind it, the page is left as drawn (reason `unreadable`). Site mode "On"
keeps it themed.

Performance: batch reads and writes, no per-element getComputedStyle sweeps, no layout thrash, no polling. (The pass over
pictures, see "Text over pictures", reads geometry and some computed styles near the viewport, within its own bounds.)
Budget: ≤ 50 ms total scripting on a typical page, near zero when idle, and no long task of Dusk's own after first paint
while a large page keeps changing. What that takes:
- Looking at a themed page again never puts its colours back (see "Already-dark detection"): rewriting tens of thousands
  of rules twice, with a style recalculation after each, costs hundreds of milliseconds.
- A forced style recalculation or layout is avoided wherever declarations or attributes can answer. Computed values of
  variables are read once and kept until the variable is declared anew; an SVG is measured only when its size decides
  what it is. What the first pass has to measure (swatches, SVGs) it measures before Dusk writes a rule, while the
  layout is still clean (`inline.measure`).
- A block of declarations that has been used and is then written to is slow from then on: Chrome no longer shares what
  it comes to between elements, and every later restyling of the page takes several times longer. So whenever blocks are
  written a second time (switching, `copy`, print), each rule is given its own selector again, which makes Chrome start a
  new block for it (`renew`).
- Rules without anything Dusk looks at are passed over before they are serialized (`speaks`, which has to name whatever
  `analyse` looks at).
- Selectors are split only when they can matter (they name the root, or a pseudo-element), and written declarations are
  indexed: a `:root` can hold hundreds of variables.
- Mirrored cross-origin sheets are parsed and rewritten a slice at a time, a task each. While the veil is up these tasks
  go ahead of the page's own, and the finished copies go in together: one by one, each would restyle the page for the
  questions of the next. Lifting the veil puts in what is ready (`deliver`).
- Fetching a sheet again with CORS can replace the page's own answer in the HTTP cache (`Vary: Origin`), so that the page
  would load it over the network on every visit. It is asked for once more as the page does, which puts it back.

The first pass over a large page is well over 50 ms. It runs behind the veil, where splitting it would only delay the
first paint; sheets parsed after that paint are themed in one go, before they are shown. `copy`, drag, print and the
rich-text edits above cost a full restore and reapply.

Switching off and on in an open page has no veil to hide behind, so the first pass is not repeated there. Switched off,
the engine puts the originals back but keeps what it found out for five minutes (`park`); switched on again, it compares
every rule with the text it had, writes the colours back (`resume`), and reads only what is new. If any rule differs,
everything is read again, since a variable changed in one rule can matter to any other. Rules of sheets the page has
replaced or taken out since are forgotten at that point; kept, they would be written again at every switch, more each
time. A constructed sheet that is taken into use again is read like a new one. Opening the popup on a page that
is off does the reading ahead of time, in slices and without changing or fetching anything (`prepare`), so that the first
switch is quick too. The rule that holds transitions is in `base.css`, not with the veil: pages opened while Dusk was off
get no veil.

Known limits:
- Surfaces are read from declarations, not geometry: content positioned outside a surface that stays still keeps the
  colours of that surface. What lies under text by position is looked at only for pictures (see "Text over pictures").
- A blending tint kept as written has the light scheme's colour on a darker ground, and so less contrast.
- Large yellow panels stay bright. A white control over a photo goes dark. A link styled as a card, without block
  children, counts as a control.
- A white icon whose colour and mask (or tiny size) are declared apart goes dark when the two selectors name nothing in
  common, and tiny dots on a light picture are lifted like any ink.
- Text the page hides by writing it in the colour of its background can become visible, except in a field under a label
  with the same words (see "Text over pictures").
- A transparent third-party frame cannot know what it lies on: over a surface that stays, its text is lightened anyway.
- Text and marks drawn on a transparent canvas stay dark.
- Shorthands Chrome cannot serialize, and does not give back whole, stay as written where the source text is out of
  reach: constructed sheets, rules inserted by script, mirrored cross-origin sheets.
- Where the source text is at hand, and for an `@import` the page cannot read, rules of Dusk's are inserted into the
  page's sheet. A script that deletes or inserts rules there by an index it stored can hit the wrong one.
- A declaration that a page script removed from a rule Dusk rewrote comes back if it is one Dusk had overridden.
- In a shadow root the base layer is declared after the component's own cascade layers and beats them, so an SVG `fill` or
  other colour attribute that such a layer overrides can show through.
- Colours from `if()`, typed `attr()` and custom CSS functions stay as written.
- A picture set on `:scope` inside `@scope` is not found by the pass over pictures.
- A sheet that cannot be read (see above) stays as written: a cross-origin one without CORS that takes the worker more
  than 5 s or is over 4 MB, or one linked from a `file:` page. Where the page stays themed, such a page can look mostly as
  drawn while the popup says it is dark.
- A standalone SVG document stays as drawn, usually bright: the controller acts only on HTML roots.
- Scripts that read computed styles or `style.cssText` see Dusk's colours, so an editor that reads them that way can store
  them. An editor that saves the whole document may save the `data-dusk` attribute.
- Rules of a constructed style sheet that nothing adopts any more are remembered until Dusk stops, so a page that makes
  one per component and drops it grows.
- A page can tell Dusk is there (the attribute, the sheets, the animations, the wrapped methods).
- Mirrors and picture rules let a page's scripts learn things about cross-origin style sheets and images that CORS would
  keep from it: the colour rules are copied into the page, and what a picture looks like shows in the styling. Inherent in
  theming them; no cookies are sent and the worker's limits apply.
- The first pass over a large page takes several times the 50 ms budget.
- An `!important` light background in a style attribute stays light, and `!important` borders there stay as written.

## Text over pictures

Declarations cannot say what is painted under text by position: a heading over a light photo, video or canvas is a
sibling of it, not a child. `surfaces/media.js` looks. A pass takes the pictures near the viewport (`img`, `video`,
`canvas` and `url()` backgrounds, at least 120 x 60 and 30000 px^2), then the elements with text of their own (and SVG
icons and lifted images) that overlap one, and reads the pictures, shrunk to 96 px, under points along each line of
text. The pictures are not touched here (wallpapers are, see below), and the DOM never is.

- A text mostly (80%) over light pixels (luminance above .2, where its own dark ink reads better than lifted ink), with no
  background of its own between it and the picture, keeps the page's colours. It gets the flags of a surface that stays,
  and, where it only inherits its colour, `--dusk-o` as its colour. It is let go when less than 60% is over light.
- Flags are Web Animations that fill forwards: they override the style sheets without changing any, and cancelling them
  restores exactly. Copy and print cancel and replay them with the rest. They are visible to `document.getAnimations()`.
- A lifted image over a light picture gets `filter: none`.
- A picture that cannot be read counts as light: the page's own colours are the safe fallback. Cross-origin images are
  read from the worker's copy; a cross-origin video falls back to its poster. A WebGL canvas reads as empty once its
  buffer has been shown, so the last frame seen stands.
- Where the picture paints nothing, the dark page shows through and the text stays lifted.

The same pass hides the text of a field (`input`, `textarea`) that lies under a visible element with the same words, where
the page wrote the field's text nearly white: a label drawn over a field that shows only while it is edited. On the dark
page both would be seen, a little apart. The field shows its text again the moment it is focused.

Passes run in a frame, at least 250 ms apart and at least 25 times as far apart as the last one took, after scrolling,
resizing, loading, transitions and DOM or class changes, and a set number of times more for what draws itself late. One
that changes nothing doubles the wait after mutations (to 2 s). Nothing runs on an idle page. A pass visits at most 6000
elements, 500 texts and 60 pictures, reads everything before it writes, and keeps the list of candidate pictures up to
date from mutations rather than asking the whole page again. It takes a few ms on a simple page and tens of ms on a busy
one with many large pictures.

Limits:
- A text is judged whole: one that runs from a dark part of a picture onto a light one stays lifted unless most of it is
  over light.
- Document order stands for paint order among pictures (`z-index` is not read). A background on an ancestor of the text, or
  on a layer beside it that lies between (a sticky header's ground), counts; one on a pseudo-element, or that lets clicks
  through, is not seen, and dark text on a light one that Dusk darkened can be lost.
- Pictures painted by pseudo-elements, inline SVG art and frames are not looked at.
- A text shows lifted until its picture has loaded and been read. A video or canvas that changes on an otherwise idle page
  is read again only at the next scroll or change.
- While a text is held, a colour it only inherits does not follow changes of the parent's (a hover, say).

### Wallpapers

A light picture behind a whole application (a mail client's theme, a tiled texture behind a chat) glares around everything
that went dark, and light text on it cannot be read. `surfaces/backdrop.js` gives its element a grey background colour and
`background-blend-mode: multiply`, so hues and shapes stay and nothing is inverted; the grey is chosen from the picture's
average and its lightest parts. Everything on it is then on a surface that went dark.

- Only the ground of the window counts: a `background-image` file that covers 90% of the window, does not scroll away, and
  has the page's content on top of it, at a third of the points looked at (a caption, a tint or a fade is not content). A
  hero, a photo, a lightbox and a slide are pictures to look at and stay. A page that grows keeps the ground it has.
- It is dimmed before it has been read, or it would flash; a dark one is let go once it has been.
- Written as filling animations, like the above. Detection asks `DuskBackdrop.greys()`, so as not to take the grey for a
  colour of the page's.
- An `!important` background of the page's beats the animations. That is checked after each, and such a picture is left.
- Wallpapers are looked for in the top frame only. Not dimmed: `<img>` and `<video>` wallpapers, those in shadow roots, those that let clicks through
  without a negative `z-index`, and changes made by keyframes.

The same file looks after **tiles**: a light, flat picture without ink in it, repeated over a box of any size (paper, grain,
a gradient strip, a dotted rule). That is the box's colour, not a picture, so it is multiplied down to the dark ground, on
any element, in shadow roots and frames too. It is dimmed when found and let go if its pixels say otherwise. Boxes on a
surface that stays and empty boxes up to 64 px (icons) are left out. Not handled: tiles on pseudo-elements, those whose
`url()` comes from a variable, and those that appear only under `:hover`.

## The worker's fetch

What the worker returns ends up in the page's DOM, so through it a page reaches no further into the user's network than it
is itself (public, private network, this machine). Only content scripts in tabs are served; documents without an origin
(sandboxed, `data:`, `file:`) count as public. http(s) only, no credentials, `text/css` or `image/*` up to 4 MB, 5 s.

Nothing is cached (`no-store`). The worker has one HTTP cache for all sites and for private windows, where Chrome keeps one
per site: a sheet that differs per response would give a tracker the same mark on every site, and addresses from private
windows would stay on disk. The price is one more round trip on each view for a sheet without CORS, under the veil and
within its cap.

- The host as written must not be further in than the page: names and every numeric form of IPv4 and IPv6.
- For a page that is not on this machine the address actually reached counts too. The fetch declares
  `targetAddressSpace` (`public`, and for a private-network page `local` before that; never `loopback`), and Chrome then
  sends nothing to an address elsewhere, on any redirect hop, however the name resolves.
- Chrome cannot tell the space of a proxied connection, where every declaration fails, and with Local Network Access
  checks switched off (flag or policy) it ignores the declaration. So the first request follows no redirect. When it
  fails, the worker asks with `HEAD` which spaces Chrome accepts for that URL: "public" alone proves that Chrome is
  checking, and only then is the redirect followed. A target demonstrably inside is refused, unless the page's own origin
  is inside too (an intranet under a public-looking name). That holds for https origins only, where the certificate ties the
  name to the server: an http page can come from outside and have its name point inside afterwards. Where no declared `HEAD` gets through, a request goes out
  undeclared only if an undeclared `HEAD` is answered, which is what a proxy looks like; a server that drops `HEAD` is
  refused.
- With the checks off, in older Chrome versions that lack them, or behind a proxy, a name that resolves inwards is not detected (with the checks off, Chrome lets
  the page load it itself).
- For a page on a private network redirects are not followed.

## Images

`surfaces/images.js` never touches an image. It classifies the pixels of logo-sized ones (rendered at most 480 x 128, or
200 x 200, or 560 x 160 for transparent wordmarks at least four times as wide as tall; a vector's natural size does not matter) and writes rules into a Dusk-owned sheet, keyed on the author's `src`
and `srcset` (and, in `<picture>`, the sources), so they disappear with the sheet for print, copy and "off". A rule serves
every copy of an image, so one copy on a surface that stayed light (mid-tones included), on one that was dark as designed (`--dusk-d`), or on a
picture, rules it out. A
copy so ruled out is looked at once more when the page and its sheets are in, since a sheet still being mirrored may yet
darken what it was on. A page's own `filter` on the image wins.

| Picture | Rule |
|---|---|
| transparent; all ink dark or mid grey; flat | lifted: `invert(.8) brightness(1.1) hue-rotate(180deg)` |
| transparent; flat dark ink beside brand colours or light ink | only the dark pixels are lifted, by an SVG filter |
| transparent; flat deep red lettering beside something light | the same filter, weighted so that the red is lifted too |
| transparent; dark wordmark standing clear of a coloured emblem | the same lift inside the wordmark's rectangle only |
| opaque; flat bold artwork on pure white, beyond doubt | an SVG filter makes the white transparent and lifts the ink; warm colours stay |
| the same, less certain (more shades, light cold colours), with a white border | dimmed: `brightness(.84)` |
| opaque vector on a white border, whatever its shading | dimmed: a vector is no photograph |
| large and transparent (sides of 100 px, 60000 px^2), with dark lines, labels or a dark subject that would be lost | a light plate (`#ddd`) |
| transparent QR code, square matrix code or barcode | white ground and margin; an inverted code does not scan |
| anything else, including opaque codes | left alone |

The guards prefer a miss to a false positive. "Flat" means a few colours whose neighbouring pixels are equal or clearly
different, which rejects photographs, shaded product shots and gradients in whatever would be changed; thin small
lettering, which is nearly all anti-aliased edge, is judged by the insides of its strokes. Mostly half-transparent
pictures (shadows, scrims) are not ink. Dark ink that frames or carries something else (knocked-out lettering, text on a
pill, outlines round coloured letters) is not lifted, because lifting it would erase that. A deep red beside dark
lettering counts as a brand colour. Matrix codes and barcodes are told from seals and wordmarks by their grid: most
positions never see an edge, and a barcode has at least forty changes a line. A logo on
white is told from a photograph by its edges: drawn artwork is solid colour with sharp edges, so pixels on a soft step
(12 to 48 levels) are fewer than those on a sharp one, and five colours (4 bits a channel) make up 90% of the solid
ones, even as JPEG. Its artwork may reach the edge. Between 80 and 90%, or with light cold colours (which would turn
dark), it is dimmed only, and only with a white border. White inside the artwork goes too, so white letters in a blue
box become dark letters in a light blue one. It needs at least 2000 px^2 on screen, unless
it is black on white from a file of at most 96 px: an icon. A squarish picture on white (sides of 48 px or more) whose
solid areas are not one exact colour may be a product photo and is left alone, so a grid of products stays even. A large
solid area of a saturated dark colour with other colours on it (a flag, an emblem) is a colour to keep. A filter repaints
the image's own background and border too, so those are made transparent with it. Long thin
straight lines (chart axes) rule out dimming and two-tone lifting. A rule that names a rectangle applies only where the
picture fills its box.

Sizes come from a `ResizeObserver`, so the scan reads no layout. Images are decoded off the main thread and analysed in
slices of about 8 ms. Cross-origin images are fetched by the worker, without decoding them in the page first where the
canvas is sure to refuse them (no `crossorigin`).

Known limits: under a page CSP whose `img-src` lacks `data:`, two-tone logos and logos on white stay as drawn (the filter cannot load).
Dark transparent signatures are lifted like any other ink. Left as drawn: logos on white with
only hairline strokes, soft shading or long rules (white plates stay white), dark logos with gradients or shading (some heavy mastheads), some very small
raster lettering, mid-tone or saturated blue marks, CSS background logos other than SVG `data:` icons, white areas enclosed by an outline (empty rating stars read as filled),
and square JPEG logos on white.

### Icons a style sheet inserts

`content: url(...)` puts a picture in place of a box or a `::before`/`::after` layer, often one long strip of icons
behind small clipped windows. No attribute names such a picture, so `surfaces/sprites.js` asks the engine for the rules
whose `content` can be an image (through variables too), looks at what they show on the page, and analyses the picture in
up to six pieces at its own size: shrunk whole, the icons of a strip would melt into each other. A flat, largely
transparent picture with dark or mid-grey ink gets an SVG filter that lifts only that ink, so that coloured icons in the
same strip stay as they are and boxes the rule also reaches are not harmed. The rule sits in Dusk's layer, below any
filter of the page's, and does nothing on a surface that stays (`--dusk-l: 0`). A rule that shows anything larger than an
icon, or a photo, is left alone for good. Browsers without `if()` in style values (before Chrome 137) leave these icons
as drawn.

### Icons drawn as backgrounds

Toolbars often draw icons as a `background-image` on an empty box. A filter there would change everything else in the box,
so the picture itself is redrawn with its dark neutral ink on the paint curve, and the rules that name it get
`if(style(--dusk-l: 0): <original>; else: <copy>)`, the copy being a `data:` URL.

- The engine indexes rules with a picture by the class, id or tag of their subjects. `sprites.js` asks for the computed
  background only of elements with such a name (and of `::before` and `::after` only where a rule draws on that layer),
  8 ms at a time, and only for boxes and pictures of an icon's size. The
  pictures the same names show under the pointer or when active are fetched along. New elements of a kind already
  seen (same names, in parents with the same classes), and what is inside a large element whose class changed, are asked
  again only in a slower round (about 1% of the time). A small element that changed was probably just shown: its insides
  are asked at once. Something new never waits for the slower round's timer.
- The file is read, not just the image: moving pictures (GIF, APNG, animated WebP and SVG) are left alone, and a vector
  copy keeps the size, or the lack of one, that the original has.
- A piece in which dark ink touches light or coloured parts (a disc with a white mark) keeps its colours. Each piece of a
  sheet is judged by itself.
- An icon over a photo keeps its colours: the box gets `--dusk-l: 0`.
- Before a rule is written again its picture is compared with what was read, as the page may have changed it since.
- Where the page's content security policy refuses `data:` pictures, the first violation puts all originals back.

Limits: a URL that comes out of a variable is not lifted. A script that reads `backgroundImage` back gets the copy, and
if it writes that into a style attribute, the copy stays there after Dusk is off.

## Already-dark detection

Only the top frame detects; child frames follow it. Before the first release and again after major changes (SPA shell
mount, theme class/attribute change on html/body): use page-owned signals, chiefly the effective background actually covering the viewport, sampled at a few
points, plus the used `color-scheme`. A dark hero on a light page is not a dark page: on a light canvas, a dark element
covering less than 60% of the document's height does not count. Nor are dark margins around a light column a dark page:
where most points down the middle lie on something light as tall as the window, the page is light. If dark: restore, remove everything, keep only a cheap watcher, which backs off while nothing changes. Site
mode "On" skips detection.

Translucent layers: a light one is laid over what is behind it, since light panels over a wallpaper with a dark fallback
colour make a light page. A dark one is looked through, as it is as likely to be the backdrop of a dialog, unless it lies
in the page's flow on such a panel. Blended and masked layers, and a light veil with next to no words over the whole
window, are ignored. Where the result is only a little light, light text says it is glass on a dark page. A light picture
itself is not consulted: a small light panel over one with a dark fallback colour is still taken for a dark page.

Going to another view of the same document (`navigation`'s `currententrychange`) resets the watcher and has it look at
100, 500, 1500 and 4000 ms, since what changes then is deep in the page and not observed. In between, a view may be empty
or half faded in, so nothing is judged during a view transition, and a verdict that rests on the bare canvas, not on
something solid, needs a second look to agree: after 450 ms to theme a page, 1.5 s to let one go. A change of theme class
or attribute is acted on at once.

A themed page is judged as it is. Beside every background it rewrites, Dusk notes what the page wrote, in
`--dusk-bg`, `--dusk-bi` (image) and `--dusk-cs` (color-scheme); the cascade resolves them like the background itself.
`base.css` registers the first two as not inherited, and detection reads them in place of the computed values. The look
runs just after a frame, when style and layout are clean. Behind the veil, where nothing is held yet, it looks with the
veil's rules off (see "Veil"). It can be wrong where a note cannot tell (a system colour or
`light-dark()` computes under Dusk's dark scheme, a shorthand Chrome cannot split), so it never releases a page on its
own: when it says dark, the originals are restored (transitions held until after `base.css` is back) and looked at, once
for each distinct look.

## Google Docs and Sheets

They paint on `<canvas>`. A `world: "MAIN"` script registered only for `docs.google.com` (and injected by the worker into
tabs already open when Dusk is switched on) wraps the 2D context
methods and maps the current fill/stroke colour by role at draw time (fillRect and fill = background, fillText = text,
stroke = border), memoised, restoring the original property after each call. Dark marks drawn as surfaces are ink, or they
would vanish: thin rects (underlines, gridlines) map as borders, tiny dark rects and near-black paths as text. Gradients,
patterns, blend modes other than `source-over` and `drawImage` are untouched, so photos are safe. DOM chrome is handled by
the normal engine.

Chrome injects a given path into only one world of a frame, even across registrations, so the MAIN-world canvas script
loads the colour maths as `surfaces/canvas-color.js`, a copy of `shared/color.js`, which the isolated-world
registration lists. With one shared path, nothing outside the canvas on Docs would be themed. It is a copy because a
symlink does not survive a Windows checkout or every way of zipping; a test fails when the two differ.

Painted pixels change only when the app paints again. On a live switch the script sends each canvas `contextrestored`, the
event by which a canvas asks to be repainted (view-only Docs answers nothing else), dispatches window `resize` and
`focus` (Sheets), and repeats all of it shortly after, for an app that was still starting. Originals restored for a moment
(a copy, an edit) ask for no repaint; print does.

## Canvases elsewhere are left as drawn

Remapping at draw time changes the pixels themselves, and nothing in the draw calls says what they are for. A rule such
as "a large near-white fill, then text" also matches charts and certificates that are later saved or uploaded (the file
comes out dark), barcodes and QR codes (bars vanish into the background or the code is inverted), board games (black and
white pieces swap), signature boxes and fingerprinting reads. A sudoku and a spreadsheet can issue identical calls. A
page reads or exports a canvas after it has been painted, so noticing that is too late to undo it. The rule would also
put a wrapper on every 2D call of every page: visible to scripts that check for patched natives, and, keeping state per
canvas, about twice the cost of a small `fillRect` even where nothing is themed. A CSS filter on the canvas element would
spare exports but not barcodes, games or photos drawn into the canvas. So canvas theming is registered for the one editor known to paint documents this way, and
is the only place a hostname appears in the extension.

## PDFs

Chrome's viewer is an embedded extension page: we can only style the outer document. A registered stylesheet lays a
`pointer-events: none` `html::after` over it with `backdrop-filter: url(data:...)`, an SVG filter. The filter builds a mask of
large bright areas (the paper, with its text filled in by morphology) and remaps only those: white to the soft dark grey,
black to light grey, hues kept. The gutter, thumbnail sidebar, toolbar and dark or saturated artwork are left as they are.
Limits: bright parts of photos are remapped like paper; large dark areas on a page stay as drawn; faint specks can appear
where text is cut by the top or bottom of the view and at small zoom levels; two-page view shows a thin light line between
pages. `file://` PDFs need the user's "Allow access to file URLs". A PDF inside `<embed>` in a page is not reached.

## Popup

Quiet, native-feeling, tiny: a segmented control for this site, one for everywhere, one line saying what is happening on
this page ("Already dark, left alone"). Light and dark. Keyboard accessible. A command toggles the site.
A site is Default, On or Off, and the note below says what Default comes to ("Follows Everywhere: On"). Under a parent
site's setting the control shows that value outlined rather than raised; choosing any segment gives the host an entry of its
own, and "Reset" goes back to the parent's or, when there is none, removes the parent's. After a click the status line
keeps what it said until the page has followed.

## Testing

`npm test` runs the test files side by side, each with its own browser and servers. It drives installed Chrome headless with a throwaway profile (puppeteer-core, `pipe: true`,
`enableExtensions`), emulating `prefers-color-scheme`. The Docs-like canvas fixtures are served under
`https://docs.google.com` by request interception, so the real registrations apply to it without reaching Google.
`duskWorker.apply` in the service worker writes settings and resolves when tabs have caught up. `DUSK_EXTENSION` points
the tests at another copy of the extension, to see that a test fails without its fix. `test/unit.test.mjs` needs no Chrome.
`test/fetch.test.mjs` makes a certificate with `openssl`.
Never touch the user's real Chrome profile. Local fixtures cover each requirement; `test/sites.mjs` screenshots live public
sites with the extension off and on into `test/output/`.

## Facts established in Chrome 159

- `oklab(from X …)` works for every `var()` form (channel triplets in `hsl()`/`rgb()`, nested fallbacks, `currentColor`,
  system colours, `light-dark`, `color-mix`); what was invalid stays invalid.
- A shorthand containing `var()` lists its longhands but they read `""`. Writing a colour longhand renders correctly, but
  `cssText` is then lossy: keep the original `cssText` from before the first write and restore by assigning it,
  unless something else has written to the block since: then only what is Dusk's is taken back.
- A `var()` in `border` or `background` may hold a non-colour or a whole shorthand, which wrapping would destroy.
- The isolated world shares `document.adoptedStyleSheets` with the page; adopted sheets come after all document sheets.
- MutationObserver and the MAIN-world hook both run before paint; `insertRule` is caught only by the hook.
- A cross-origin `<link>` without `crossorigin` throws on `cssRules` even if the server sends CORS. Content-script
  `<style>` elements and constructed sheets apply under a strict page CSP.
- A mirror must emit every colour declaration of the original, unchanged ones too, inside the same conditional and layer
  nesting and with absolute `url()`s, or the cascade order breaks.
- Inline `!important` cannot be beaten. CSSOM writes re-serialise `style`, so rules key on the current attribute text.
  Exact `[style="…"]` selectors cost about half as much as substring ones.
- Behind a proxy, `fetch` with any `targetAddressSpace` fails before anything is sent.
- `document.open()` removes event listeners from the window, the document and its nodes, not MutationObservers.
