/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */
// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
import { copyNSEView, isNSEViewCopy, mountNSEViewCopy } from "../../src/NSE/Graphics/copyNSEView";

afterEach(() => { document.body.replaceChildren(); });

it("copies a view inside bare copies of its ancestors, without ids, input or the excluded parts", () => {
  document.body.innerHTML = `<div class="host" id="host" style="--tint: red; transform: scale(2)" inert><section class="pane" id="pane"><p id="title">About</p><span class="busy">…</span></section><aside>left alone</aside></div>`;
  const pane = document.querySelector<HTMLElement>(".pane")!;
  const copy = copyNSEView(pane, { exclude: [".busy"] });
  expect(isNSEViewCopy(copy)).toBe(true);
  const shell = copy.element;
  expect(shell.className).toBe("host");
  expect(shell.style.getPropertyValue("--tint")).toBe("red");
  expect(shell.style.getPropertyValue("transform")).toBe("none");
  expect(shell.hasAttribute("inert")).toBe(true);
  expect(shell.getAttribute("aria-hidden")).toBe("true");
  expect(shell.querySelector("aside")).toBeNull();
  expect(shell.querySelector(".pane p")?.textContent).toBe("About");
  expect(shell.querySelector(".busy")).toBeNull();
  expect(shell.querySelector("[id]")).toBeNull();
  expect(shell.id).toBe("");
  // The live view is untouched.
  expect(pane.querySelector(".busy")).not.toBeNull();
  expect(document.getElementById("title")).not.toBeNull();
});

it("shows a fresh clone of one copy in several places and takes each away", () => {
  document.body.innerHTML = `<main class="view"><h1>Home</h1></main><div id="a"></div><div id="b"></div>`;
  const copy = copyNSEView(document.querySelector<HTMLElement>(".view")!);
  const a = document.getElementById("a")!, b = document.getElementById("b")!;
  const takeA = mountNSEViewCopy(a, copy);
  const takeB = mountNSEViewCopy(b, copy);
  expect(a.querySelector("h1")?.textContent).toBe("Home");
  expect(b.querySelector("h1")?.textContent).toBe("Home");
  expect(a.querySelector("h1")).not.toBe(b.querySelector("h1"));
  takeA(); takeB();
  expect(a.childElementCount).toBe(0);
  expect(b.childElementCount).toBe(0);
});
