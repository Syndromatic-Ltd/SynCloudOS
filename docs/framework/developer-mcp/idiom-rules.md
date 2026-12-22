# Idiom rules

The Developer MCP's `validate` tool checks application source for places where it bypasses the public authoring APIs. This page lists every rule it reports, what triggers it and what to use instead. A valid structure, idiomatic source, a successful launch and an application that looks right are four separate results: a finding is something to act on, but having no findings doesn't mean the application looks or behaves correctly.

The rules read the installed SDK. NSE controls take their look from the active theme. Atmo is the default, and you can use your own. There's no `NSEColor` class: interface colours come from the `--nse-colour-*` semantic tokens (see [Appearance](../appearance.md)) and a `.scostheme` theme can redefine them, so no rule ever suggests an `NSEColor` import.

## Errors

| Rule | Static evidence | Public direction and limits |
| --- | --- | --- |
| `idiom.nse-controls` | Raw button/input/select/textarea, or a table with interactive descendants, selection semantics or click handlers | Use the corresponding NSE control; interactive lists use `NSETableView`. Static content tables and hidden/file inputs are legitimate. |
| `idiom.system-image` | An image identifiable as a back/forward/arrow/chevron system icon | `NSEImage.named` and `NSEImageView`; an ordinary photograph is not inferred to be system artwork. |
| `idiom.ui-colour` | UI colour literals in supported CSS/JSX/NSE attributes | Use neutral semantic appearance values; renderer-owned artwork is a separate domain. |
| `idiom.preferences` | Application `localStorage` access | Use application preferences for settings and document APIs for user work. |
| `idiom.device-fx` | Direct device API use with an existing FX counterpart | Use the named installed FX API and its owned lifetime/capability contract. |
| `idiom.button-glyph` | Button titles using arrows or other artwork glyphs, excluding numeric comparison/negative-value labels | Supply `NSEButton.image` with a bundled image; use named `NSEImage` templates for the available back/forward system images. A gear/checkmark is not assumed to have a named system image. |
| `idiom.system-artwork` | Inline SVG path explicitly identified as back/forward artwork | Use named system images. Arbitrary authored SVG content is not classified by its path geometry. |
| `idiom.eyebrow` | All-capital overline text preceding a heading | Put the title in the title position. Source-list group headers and table headers are not forbidden eyebrows. |
| `idiom.appearance` | Literal forced `light`/`dark` or a corresponding constructed appearance in UI | Inherit the window appearance; a deliberate exception needs an explicit reason. |
| `idiom.control-internals` | Application or host selectors that draw a control: private `.nse-*` classes, or contract hooks such as `[data-nse-control]` and `[data-nse-part]` | Only a `.scostheme` theme draws controls. Apps supply semantic appearance values; they may still read the theme root and the resolved scheme, contrast and transparency. This is not proof of global framework CSS ownership. |
| `idiom.theme-private-class` | A stylesheet inside a `.scostheme` bundle selecting a private `.nse-*` class | Draw through the public contract hooks: `[data-nse-control]`, `[data-nse-part]` and the state attributes in `tooling/nse-theme-contract.json`. Colour literals are a theme's job and are allowed there. |
| `idiom.theme-limit` | A theme rule that breaks a hard limit: a focused control losing its indicator with no replacement, a semantic part given `display`, `visibility` or `content`, or a regular or large hit target under 24 points | Themes change appearance, never what a control presents or whether it can be used. The bundle validator enforces the same limits. |
| `idiom.application-menu` | An application (other than `backgroundService`) with neither `mainMenu` nor an application-menu trigger (`NSEToolbarItem.applicationMenu` or `useApplicationMenuTrigger`) | Expose `NSEApplication.mainMenu`, `NSEToolbarItem.applicationMenu("gear")`, or `useApplicationMenuTrigger`, or declare a reasoned `// syncloudos-allow idiom.application-menu: <reason>` exception. |
| `idiom.duplicate-chrome` | A titled window that draws its own title bar or toolbar alongside the system bar, or renders more than one visible title bar or toolbar in a window | Drop `"titled"` from `styleMask` when drawing custom window chrome, or use `NSEWindowController`'s system title bar and a single `NSEToolbar`. Checked both statically and in the rendered launch DOM. |
| `idiom.duplicate-quickswitch` | More than one visible QuickSwitch toggle title in a window | Render at most one visible `useQuickSwitchTrigger` title toggle per window. Checked both statically and in the rendered launch DOM. |
| `idiom.hand-drawn-control` | A non-NSE element hand-drawing a control NSE already provides (such as a decorative angle/rotation dial or knob, raw `<progress>`/`<meter>`, interactive colour swatch, or ARIA `role="slider"`/`switch`/`checkbox`/`radiogroup`/`tablist`/`progressbar`/`meter`/`spinbutton`/`combobox`/`listbox`/`menu`) | Use the named existing NSE control and API (for example `NSESlider` with `sliderType="circular"` for an angle dial or knob). |

## Warnings

Warnings point to possible misuse, or a higher-level API you may have missed. They never make a structurally valid application fail validation.

| Rule | Evidence needed | Direction and deliberate limits |
| --- | --- | --- |
| `idiom.cocoa-class-authoring` | The application default-exports a function component, or has no `NSEApplication` subclass | Prefer an `NSEApplication` subclass from `@syndromatic/syncloudos` with `NSEViewController`s holding the state. Function components remain supported; the message counts their `useState`/`useReducer` hooks. |
| `idiom.managed-lifecycle` | `requestAnimationFrame`, `new ResizeObserver`, `new Worker` or similar inside a React effect | Bind the resource to the view's lifetime: `NSEViewController.fx.animation.manageDisplayLink` (or `manageRenderer`), `drawableSizeDidChange`, `managedTask` or view controller outlets. |
| `idiom.document-state` | A preference write that stores a structured list or record | Keep the user's work in documents through `SCOS.documents.workspaceDocuments`, and use `NSEUserDefaults` from `@syndromatic/syncloudos/foundation` only for small settings. |
| `idiom.nse-token` | A `var(--nse-...)` name the installed SDK doesn't define | Use the `--nse-colour-*` semantic tokens, or define the value in your own theme. An undefined name never follows the theme. |
| `idiom.duplicate-window-action` | More than one visible Return to Webspring button, or more than one application-menu button (`NSEToolbarItem.applicationMenu` + `useApplicationMenuTrigger`), in a window | Keep one Return to Webspring button and one application-menu button per window. Checked both statically and in the rendered launch DOM. |
| `idiom.scroll-view` | Explicit auto/scroll overflow in CSS or inline styles | Review whether `NSEScrollView` should own the region. Code samples and content inside a scroll view's document view can legitimately scroll; these warnings never make validation fail. |
| `idiom.resampled-animation` | Generated `AFXKeyframeAnimation.values` that call a recognisable timing/curve sampler | Prefer `AFXBasicAnimation`/`AFXSpringAnimation`, or authored keyframes with `keyTimes` and `timingFunctions`, from `@syndromatic/syncloudos/fx/animation`. Ordinary data maps are accepted. This does not establish compositor eligibility or detect every helper that generates values. |
| `idiom.reduced-motion` | Literal `reducedMotion: "never"` in known AFX animation constructor options | Use `"system"`, or document an essential-motion exception. Unrelated objects with a similarly named property are accepted. |
| `idiom.backed-view-animation` | Raw animation of the exact `.element` target declared as an `NSEViewOutlet` | Animate `outlet.layer` with AFX. An arbitrary DOM element is not assumed to have a backing layer. |
| `idiom.animation-visibility` | A `visibilitychange` listener whose visible callback controls an animation/layer/display link/renderer | Use managed animation ownership and the host's visibility handling. Save-on-hidden listeners are accepted; opaque callbacks are unresolved. |
| `idiom.pixel-sprite` | A loop filling a `Uint8Array` in a scope that constructs an image | Review whether `GFXBitmapContext`/`GFXGradient`, from `@syndromatic/syncloudos/fx/graphics`, or a resource should draw it. Scientific buffers and decoding can be legitimate; the warning does not diagnose their intent. |
| `idiom.full-circle` | A declared GraphicsFX path arc whose statically calculable sweep is within 0.01 radians of a full circle | Use `GFXPath.ellipse({ x, y, width, height })` for a circle. Genuine open arcs remain valid. No arbitrary expression is evaluated. |
| `idiom.unused-resource` | A supported image/font/media/PDF asset with no static reference in scanned source, manifest or reachable artwork | Review before removing. Comments do not retain assets. Extensionless names and recognisable dynamic resource families do. This is not a whole-program resource reachability proof; localisations are managed by the framework. |
| `idiom.foundation-import` | Known Foundation symbols imported through obsolete root/NSE entries | `import { NSEUserDefaults, NSENumberFormatter, NSEData } from "@syndromatic/syncloudos/foundation"`; `NSEDataConvertible` is a type import. Old `NumberFormatter` becomes `NSENumberFormatter`. Namespace access and arbitrary wrappers remain for TypeScript/manual migration review. |
| `idiom.layout-guide` | In app or host CSS (never a theme): a raw `env(safe-area-inset-*)`, or a `position: fixed`/`sticky` element offset by a known system bar height | Use `--nse-safe-area-inset-*`, `useNSESafeArea` or `NSEScrollView`'s automatic content insets, so content follows the bars the framework actually shows. A coincidental offset of the same size can be suppressed with a reason. |
| `idiom.video` | Raw JSX `<video>` | `VFXVideoClient`, `VFXVideoPresentationClient` and `VFXRouteDetector` in `@syndromatic/syncloudos/fx/video` are lower-level types; there's no complete player view with standard controls, and the rule never recommends one that doesn't exist. |

`NSEData` has `count` and `bytes`; it isn't a `Blob` with `.size` and `.text()`. File-panel export payloads carry `data: NSEDataConvertible`, not `blob`. The import warning tells you what changed, and TypeScript tells you whether code that uses the bytes was updated correctly.

## Explicit exceptions

To keep a deliberate exception, explain it in a source comment on the finding's line or the line before:

```ts
// syncloudos-allow idiom.reduced-motion: this essential instrument indication has an independently reviewed static mode
new AFXAnimation({ duration: 1, reducedMotion: "never" });
```

In CSS, write `/* // syncloudos-allow idiom.rule-id: reason */` just before the finding. The reason can't be blank. A directive covers one place, not the whole file, and a string that happens to contain a directive isn't a comment. `idiomAudit.optOuts` records valid, invalid and unused directives with `file`, `line`, `rule`, `reason`, `valid` and `suppressed`, and a malformed directive is an `idiom.opt-out` error. An exception records a decision; it doesn't show that anyone checked the result visually.

Only canvas, `Canvas` and `Stage` subtrees owned by a renderer, and renderer calls, are exempt. `idiomAudit.rendererExemptions` lists them as `{ file, start, end, line, endLine, kind }`, with zero-based UTF-16 offsets, one-based lines and `kind` set to `surface` or `call`. A raw HUD button or other ordinary interface in the same file is still checked, and imports, comments or a renderer-like filename don't exempt a file.

## What the rules don't check

The rules read your source. They don't check how the application looks or responds, whether an animation runs on the compositor, how it behaves on a physical device or through portalled events, or which package version a running preview has installed. Check those in the running application.
