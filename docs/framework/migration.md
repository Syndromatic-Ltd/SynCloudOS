# Beta migration

Breaking changes from `1.0.0-beta.2` to `1.0.0-beta.3`. Update `@syndromatic/syncloudos` and, if you use it, `@syndromatic/syncloudos-developer-mcp` together, because their versions must match.

## Build and dependencies

| What breaks | What to do |
| --- | --- |
| The SDK needs Vite 8, now declared as an optional peer (`vite@^8.0.0`), so npm reports a conflict in a Vite 7 project. | Upgrade to Vite 8 and `@vitejs/plugin-react` 6, and check your own Vite configuration against their upgrade guides. |
| `framer-motion` is no longer a dependency of the SDK. | If your code imports it, add it to your own `package.json`. |
| Under `Resources/`, `.md`, `.txt`, `.mts` and `.cts` files, `.DS_Store` and `.gitattributes` are no longer published as resources. | Give a file your application loads by resource path another extension, such as `.json`, or import it from your source. |

## Behaviour and types

| What breaks | What to do |
| --- | --- |
| On windows narrower than 600 px, `presentAsSheet` now raises a full-width [stack sheet](windows.md#sheets) from the bottom. | To keep the drop-down sheet, set `sheetPresentationStyle = "attached"` on the view controller before presenting it. |
| A Chronosphere capture is a `ChronosphereShot`: an image URL or an `NSEViewCopy`. A custom view that treats `presentImage` or `foregroundImage` as a string no longer type-checks. | Use a string as the URL. Draw a copy with `mountNSEViewCopy` from `@syndromatic/syncloudos/nse`. |
| `AFXLayer.contents` and `AFXLayerContent` can also hold a `VFXSampleBufferVideoRenderer`. | Handle the new case where you narrow these types. |

## Code that implements or subclasses SDK types

| What breaks | What to do |
| --- | --- |
| `AppVideoClient` and `VFXVideoClient` require `decodeCapacity` and `subscribeDecodeCapacity`. | Add both to your own implementations and test doubles. |
| `NSECollectionViewCoverFlowLayout` requires `itemWidthFraction`. | Build layouts with `createCoverFlowCollectionLayout`, or add the field. |
| `NSEViewController` gains `sheetPresentationStyle`, `NSETabViewController` gains `tabTransition`, and `NSEPageController` gains `curlStyle` and `setSelectedIndex`. A subclass member with one of these names and a different type clashes. | Rename your member. |

## Themes

A `.scostheme` bundle that validated on `1.0.0-beta.2` still validates. One thing draws differently: the Chronosphere version details are now a sheet, and the `chronosphere` control no longer has the `details` role. Rules that select that role for the details backdrop, panel or close button match nothing, so draw those through the `sheet` and `button` controls. See the [theme contract](theme-contract.md).
