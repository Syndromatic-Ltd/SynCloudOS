/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const GUIDE = "docs/framework/human-interface-guidelines.md";

/** The words that lead to each section of the guide, in the guide's own order. A section's heading counts too. */
export const guidelineTopics = Object.freeze({
  "# Human interface guidelines": "hig ux ui design guidance principle",
  "## Your look is yours": "style appearance identity personality custom own font skeuomorphic flat atmo theme material texture artwork",
  "## How firm each guideline is": "rule always usually must",
  "## Design the phone and the desktop": "responsive adaptive tablet compact regular breakpoint resize",
  "## Phone screen layout": "mobile lay thumb iphone android",
  "## Desktop window layout": "lay size width inspector pane column",
  "## Navigation": "sidebar tab bar back section hierarchy drill",
  "## Title bars and toolbars": "titlebar toolbar header icon trailing leading",
  "## Menu bars and application menus": "menubar mobile iphone android command shortcut setting preference gear about",
  "## Spacing and alignment": "space margin padding gap grid align",
  "## Text and reading": "typography type font size contrast legibility readable line truncate",
  "## Touch and pointer targets": "tap hit size big height row press gesture swipe hover finger",
  "## Choosing a control": "choose pick which form setting option",
  "## Buttons": "order default primary main cancel ok disabled",
  "## Deleting and losing work": "delete destructive confirm confirmation undo remove save",
  "## Sheets, popovers and alerts": "sheet popover alert dialog modal popup",
  "## Words": "wording copy label writing capitalisation capitalization ellipsis title error message",
  "## Empty, loading and failed": "state placeholder progress error failure retry search result",
  "## Your brand colour": "tint accent recolour recolor palette dark light",
  "## Motion and feedback": "animation transition haptic sound reduced",
  "## Checking your application": "check review test checklist audit",
});

const FILLER = new Set("a add an and app application are at be can do does each for go goes how i in into is it like make my of on or our out put should the to we what when where with you your".split(" "));

function words(text) {
  return (text.toLowerCase().match(/[a-z]+/gu) ?? [])
    .filter(word => !FILLER.has(word))
    .map(word => (word.length > 3 ? word.replace(/s$/u, "") : word).replace(/^color/u, "colour"));
}

/** An API name, such as NSEButton, NSSlider.SliderType.circular or createSynWare, rather than a question. */
function namesSymbol(query) {
  return !/\s/u.test(query) && /[a-z][A-Z]|[A-Z]{2}[a-z]/u.test(query);
}

/** The sections of the installed interface guidelines that answer a question about layout, wording or behaviour. */
export function guidelineSections(sdkRoot, query, limit = 2) {
  const path = resolve(sdkRoot, GUIDE), text = query?.trim() ?? "";
  if (!text || namesSymbol(text) || !existsSync(path)) return [];
  const asked = [...new Set(words(text))];
  const results = [];
  for (const section of readFileSync(path, "utf8").split(/(?=^#{1,6} )/mu)) {
    const heading = section.split("\n")[0].trim();
    if (!Object.hasOwn(guidelineTopics, heading)) continue;
    const title = words(heading), topic = words(guidelineTopics[heading]);
    const found = asked.filter(word => title.includes(word) || topic.includes(word));
    // At least half the question has to be about the section. Between two that match, the closer heading wins.
    if (!found.length || found.length * 2 < asked.length) continue;
    const closeness = found.filter(word => title.includes(word)).length / title.length;
    results.push({ file: GUIDE, heading, text: section.trim(), truncated: false, score: found.length + closeness / 2 });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}
