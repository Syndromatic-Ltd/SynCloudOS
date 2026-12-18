/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// The Developer MCP's in-page agent. It only reads the page, apart from the outline overlay it adds and removes.
(function installAgent() {
  if (window.__SCOS_MCP__) return;
  const agent = { version: 1 };
  const collected = [];
  const longTasks = [];

  window.addEventListener("error", event => collected.push(`pageerror: ${event.message}`));
  window.addEventListener("unhandledrejection", event => collected.push(`unhandledrejection: ${event.reason?.message ?? String(event.reason)}`));
  const consoleError = console.error;
  console.error = function (...args) {
    collected.push(`console.error: ${args.map(value => value instanceof Error ? value.message : typeof value === "string" ? value : safeJSON(value)).join(" ")}`.slice(0, 500));
    return consoleError.apply(this, args);
  };
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
      if (longTasks.length > 200) longTasks.splice(0, longTasks.length - 200);
    }).observe({ type: "longtask", buffered: true });
  } catch { /* WebKit has no long-task timing. */ }

  function safeJSON(value) { try { return JSON.stringify(value); } catch { return String(value); } }
  const round = value => Math.round(value * 2) / 2;
  const rectOf = element => {
    const box = element.getBoundingClientRect();
    return { x: round(box.left), y: round(box.top), width: round(box.width), height: round(box.height) };
  };
  function isVisible(element) {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    }
    return true;
  }
  function accessibleName(element) {
    const label = element.getAttribute("aria-label");
    if (label) return label.trim();
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy.split(/\s+/u).map(id => document.getElementById(id)?.textContent ?? "").join(" ").trim();
      if (text) return text;
    }
    const title = element.getAttribute("title") ?? element.getAttribute("alt");
    if (title) return title.trim();
    const text = (element.textContent ?? "").replace(/\s+/gu, " ").trim();
    return text.length && text.length <= 80 ? text : null;
  }
  const IMPLICIT_ROLES = { BUTTON: "button", A: "link", INPUT: "textbox", SELECT: "combobox", TEXTAREA: "textbox", METER: "meter", PROGRESS: "progressbar", NAV: "navigation", H1: "heading", H2: "heading", H3: "heading", IMG: "img", DIALOG: "dialog", UL: "list", OL: "list", LI: "listitem" };
  const roleOf = element => element.getAttribute("role") ?? IMPLICIT_ROLES[element.tagName] ?? null;
  function statesOf(element) {
    const states = {};
    for (const attribute of element.attributes) {
      const name = attribute.name;
      if (name === "data-nse-control" || name === "data-nse-part") continue;
      if (name.startsWith("data-nse-") || name === "data-state" || /^aria-(selected|checked|disabled|expanded|pressed|current|hidden)$/u.test(name)) states[name] = attribute.value;
    }
    if (element.disabled) states.disabled = "true";
    return states;
  }

  const metricsCache = new Map();
  const canvas = document.createElement("canvas").getContext("2d");
  // Canvas reports the same ascent the platform uses for layout, which differs by OS for fonts with mismatched metrics.
  function fontMetrics(style) {
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    if (!metricsCache.has(font)) {
      canvas.font = font;
      const measured = canvas.measureText("Hg");
      metricsCache.set(font, { ascent: measured.fontBoundingBoxAscent, descent: measured.fontBoundingBoxDescent });
    }
    return metricsCache.get(font);
  }
  const ownText = element => [...element.childNodes].filter(node => node.nodeType === 3 && node.data.trim());
  /** Each line's baseline: the top of its inline box plus the font's ascent. Reads layout only. */
  function lineBaselines(element) {
    const style = getComputedStyle(element);
    const { ascent } = fontMetrics(style);
    const tops = [];
    const range = document.createRange();
    for (const node of ownText(element)) {
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) {
        if (box.width <= 0) continue;
        if (!tops.some(top => Math.abs(top - box.top) < 1)) tops.push(box.top);
      }
    }
    return tops.sort((a, b) => a - b).map(top => round(top + ascent));
  }
  function textInfo(element) {
    const nodes = ownText(element);
    if (!nodes.length) return null;
    const style = getComputedStyle(element);
    const family = style.fontFamily;
    const first = family.split(",")[0].trim().replace(/^["']|["']$/gu, "");
    let loaded = null;
    try { loaded = document.fonts.check(`${style.fontSize} "${first}"`); } catch { /* Generic families have no face to check. */ }
    return {
      content: nodes.map(node => node.data).join("").replace(/\s+/gu, " ").trim().slice(0, 80),
      font: family, firstFamilyLoaded: loaded, size: parseFloat(style.fontSize), lineHeight: style.lineHeight, baselines: lineBaselines(element),
    };
  }

  const isHooked = element => element.hasAttribute("data-nse-control") || element.hasAttribute("data-nse-part");
  function describe(element) {
    const node = {
      control: element.getAttribute("data-nse-control") ?? undefined,
      part: element.getAttribute("data-nse-part") ?? undefined,
      tag: element.tagName.toLowerCase(),
      role: roleOf(element) ?? undefined,
      name: accessibleName(element) ?? undefined,
      states: statesOf(element),
      rect: rectOf(element),
      visible: isVisible(element),
    };
    const text = textInfo(element);
    if (text) node.text = text;
    return node;
  }
  function collect(element, depth, maxDepth) {
    const out = [];
    for (const child of element.children) {
      if (isHooked(child) || (roleOf(child) && child.getAttribute("role"))) {
        const node = describe(child);
        if (depth < maxDepth) node.children = collect(child, depth + 1, maxDepth);
        out.push(node);
      } else {
        out.push(...collect(child, depth, maxDepth));
      }
    }
    return out;
  }

  /** Finds elements by NSE hooks, accessible name, text or selector; visible matches come first. */
  function findAll(target = {}) {
    let candidates;
    if (target.selector) candidates = [...document.querySelectorAll(target.selector)];
    else {
      const selector = target.control && target.part ? `[data-nse-control="${target.control}"] [data-nse-part="${target.part}"], [data-nse-control="${target.control}"][data-nse-part="${target.part}"]`
        : target.control ? `[data-nse-control="${target.control}"]` : target.part ? `[data-nse-part="${target.part}"]` : "*";
      candidates = [...document.querySelectorAll(selector)];
    }
    const label = target.label ?? target.text;
    if (label !== undefined) {
      const wanted = String(label).trim().toLowerCase();
      const matches = element => (accessibleName(element) ?? "").toLowerCase() === wanted;
      candidates = candidates.filter(matches);
      // For a bare text target, keep the innermost element carrying that text.
      if (!target.control && !target.part && !target.selector) candidates = candidates.filter(element => ![...element.children].some(matches));
    }
    const visible = candidates.filter(isVisible);
    return visible.length ? visible : candidates;
  }
  agent.locate = target => {
    const found = findAll(target);
    if (!found.length) return null;
    return { count: found.length, rect: rectOf(found[0]), visible: isVisible(found[0]), element: describe(found[0]) };
  };
  const scrolls = element => /(auto|scroll)/u.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight;
  agent.scrollToEdge = ({ target, edge }) => {
    let element = findAll(target)[0];
    while (element && element !== document.body && !scrolls(element)) element = element.parentElement;
    const scroller = element && element !== document.body ? element : document.scrollingElement;
    scroller.scrollTop = edge === "bottom" ? scroller.scrollHeight : 0;
    return scroller.scrollTop;
  };
  agent.inspect = ({ target, depth = 6 } = {}) => {
    const root = target ? findAll(target)[0] : document.body;
    if (!root) return { nodes: [], missing: true };
    const nodes = target && isHooked(root) ? [Object.assign(describe(root), { children: collect(root, 1, depth) })] : collect(root, 0, depth);
    return { nodes, viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY } };
  };

  let overlay = null;
  agent.outline = on => {
    overlay?.remove();
    overlay = null;
    if (!on) return 0;
    overlay = document.createElement("div");
    overlay.setAttribute("data-scos-mcp-overlay", "");
    overlay.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    let count = 0;
    for (const element of document.querySelectorAll("[data-nse-control],[data-nse-part]")) {
      if (!isVisible(element)) continue;
      const box = element.getBoundingClientRect();
      const control = element.hasAttribute("data-nse-control");
      const frame = document.createElement("div");
      frame.style.cssText = `position:fixed;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;box-sizing:border-box;border:1px solid ${control ? "rgba(0,122,255,.9)" : "rgba(255,149,0,.9)"};`;
      const tag = document.createElement("span");
      tag.textContent = element.getAttribute(control ? "data-nse-control" : "data-nse-part");
      tag.style.cssText = `position:absolute;left:0;top:0;font:9px/11px monospace;padding:0 2px;color:#fff;background:${control ? "rgba(0,122,255,.9)" : "rgba(255,149,0,.9)"};`;
      frame.append(tag);
      overlay.append(frame);
      count += 1;
    }
    document.documentElement.append(overlay);
    return count;
  };

  function describeAnimation(animation) {
    const target = animation.effect?.target;
    const hooks = target ? [target.getAttribute?.("data-nse-control"), target.getAttribute?.("data-nse-part")].filter(Boolean).join(".") : "";
    const name = animation.animationName ?? animation.transitionProperty ?? animation.id ?? "";
    const where = hooks || (target ? target.tagName.toLowerCase() + (typeof target.className === "string" && target.className ? "." + target.className.trim().split(/\s+/u)[0] : "") : "document");
    return `${where}${name ? " " + name : ""}`;
  }
  agent.describeAnimation = describeAnimation;
  agent.runningAnimations = ({ finiteOnly = true } = {}) => (document.getAnimations?.() ?? [])
    .filter(animation => animation.playState === "running" && (!finiteOnly || Number.isFinite(Number(animation.effect?.getComputedTiming().endTime))))
    .map(describeAnimation);
  agent.pending = () => {
    const probe = window.__SYNCLOUDOS_PROBE__;
    const now = performance.now();
    return {
      animations: agent.runningAnimations(),
      fonts: document.fonts?.status ?? "loaded",
      launch: typeof probe?.launchState === "function" ? probe.launchState() : null,
      recentLongTasks: longTasks.filter(task => now - task.start < 5000).map(task => ({ startedMsAgo: Math.round(now - task.start), duration: Math.round(task.duration) })),
    };
  };
  agent.settled = () => {
    const probe = window.__SYNCLOUDOS_PROBE__;
    if (typeof probe?.settled === "function") return probe.settled();
    const animations = agent.runningAnimations();
    const fonts = document.fonts?.status ?? "loaded";
    return { settled: animations.length === 0 && fonts === "loaded", pending: { animations, fonts, launches: 0 } };
  };
  agent.errors = () => {
    const found = [...collected];
    const overlayElement = document.querySelector("vite-error-overlay");
    if (overlayElement) found.push(`vite-error-overlay: ${(overlayElement.shadowRoot?.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 800)}`);
    const alert = document.querySelector(".syncloudos-system-alert");
    if (alert) found.push(`system-alert: ${(alert.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 500)}`);
    return found;
  };
  agent.clearErrors = () => { collected.length = 0; };
  agent.internal = { isVisible, accessibleName, rectOf, findAll, describe, textInfo, fontMetrics, lineBaselines, ownText, longTasks };

  window.__SCOS_MCP__ = agent;
})();
