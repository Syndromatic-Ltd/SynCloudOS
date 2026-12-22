#!/usr/bin/env node
/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { inspectProject, lookupSdk, validateProject, scaffold, explainError, scaffoldTheme, validateTheme } from "./tools.mjs";
import { closeAllSessions, closeSession, getSession, listDevices, openSession } from "./sessions.mjs";
import { inspectTree, look } from "./observe.mjs";
import { act, STEP_KINDS } from "./act.mjs";
import { check, RULES } from "./rules.mjs";
import { trace } from "./trace.mjs";
import { listScenarios, runScenario } from "./scenarios.mjs";
const manifest=JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8"));
const args=process.argv.slice(2);
if (args.length && (args.length!==2 || args[0]!=="--project")) {
  process.stderr.write("Usage: syncloudos-mcp [--project <consumer-project>]\n");
  process.exitCode=1;
} else {
  const projectRoot=resolve(args[1] ?? process.cwd());
  const server=new McpServer({name:"syncloudos-developer-mcp",version:manifest.version});
  const common={projectRoot:z.string().optional().describe("Consumer project path; defaults to the server's --project or working directory.")};
  const discovery={...common,appsDirectory:z.string().optional().describe("Override static Vite appsDirectory; default src/SynWare."),preferencesDirectory:z.string().optional(),widgetsDirectory:z.string().optional(),integrationsDirectory:z.string().optional(),webspringEntry:z.union([z.string(),z.literal(false)]).optional().describe("Override shell entry; false disables the shell.")};
  const result=value=>({content:[{type:"text",text:JSON.stringify(value,null,2)}],structuredContent:value});
  // A result carrying an image returns it as image content; the JSON keeps the saved path instead of the bytes.
  const imageResult=value=>{
    const {image,...rest}=value;
    return {content:[{type:"image",data:image.data,mimeType:image.mimeType},{type:"text",text:JSON.stringify(rest,null,2)}],structuredContent:rest};
  };
  function register(name,description,inputSchema,handler,readOnlyHint,openWorldHint=false) {
    // Strict: a misspelt argument is an error, not a silent default (such as open_device's Android phone).
    server.registerTool(name,{description,inputSchema:z.object(inputSchema).strict(),annotations:{readOnlyHint,destructiveHint:false,openWorldHint}},async input=>{
      try {
        const value=await handler({projectRoot,...input});
        if (value?.inlineImages) {
          const {inlineImages,...rest}=value;
          return {content:[...inlineImages.map(image=>({type:"image",data:image.data,mimeType:image.mimeType})),{type:"text",text:JSON.stringify(rest,null,2)}],structuredContent:rest};
        }
        return value?.image ? imageResult(value) : result(value);
      }
      catch (error) {return {isError:true,content:[{type:"text",text:error instanceof Error?error.message:String(error)}]};}
    });
  }
  register("inspect_project","Inspect the installed SDK, build receipt, static Vite configuration, application bundles, shell and dependencies. Does not execute Vite configuration.",discovery,inspectProject,true);
  register("lookup_sdk","List package entries or find exported symbols, declarations, JSDoc and offline framework documentation from the installed SDK. Accepts NSE names, AppKit/Foundation names (such as NSSlider.SliderType.circular or NSPopUpButton), and plain-English control descriptions (such as 'circular slider', 'angle dial', 'knob', or 'status bar'), returning usage hints and Control Gallery examples when applicable. Ask it before you lay out a screen: a question about layout, spacing, menus, buttons, wording or phone behaviour (such as 'phone layout', 'button order' or 'delete confirmation') also returns guidelines, the matching sections of the human interface guidelines. They leave the application's look to its developer. Each symbol appears once with every entry that exports it; long classes and interfaces come back as an outline (outlined: true) unless full is true. Doc excerpts are capped; read the named file for the rest.",{...common,entry:z.string().optional(),query:z.string().optional(),limit:z.number().int().min(1).max(100).default(8),full:z.boolean().default(false).describe("Return complete declarations instead of outlines for long classes and interfaces.")},lookupSdk,true);
  register("validate","Validate bundles, host declarations, TypeScript and launch; audit application, host and Webspring code for NSE authoring errors (including missing application menu, duplicate window chrome or QuickSwitch titles, and hand-drawn controls NSE already provides) and heuristic warnings (including duplicate Return to Webspring or application-menu buttons). Pass application to check one application. summary counts every finding by rule; findings lists up to limit of them, errors first. Error findings make ok false. idiomatic is false for any idiom finding; idiomAudit lists errors, warnings, reasoned opt-outs and renderer exemptions. Custom themes are supported; no theme is mandatory. Launch executes the project Vite configuration when enabled.",{...discovery,application:z.string().min(1).optional().describe("Check only this application, by bundle identifier, display name or folder; summary.elsewhere counts the rest of the project."),limit:z.number().int().min(1).max(1000).default(50).describe("The most findings to list."),typescript:z.boolean().default(true),idioms:z.boolean().default(true),launch:z.boolean().default(true).describe("Launch the host entry in jsdom through the project Vite config. Needs vite and jsdom; reports launch.ran false otherwise."),browserLaunch:z.boolean().default(false).describe("Launch the host entry in headless Chromium via Playwright at desktop (1280x800) and mobile (390x844) viewports, verifying zero console/page errors, non-zero primary content bounds, and stage layout styles.")},validateProject,false);
  register("scaffold_theme","Create a complete .scostheme bundle: Info.ts, Theme.json with Atmo's colours in light and dark marked for replacement, Atmo's navigation and presentation, and an empty commented rule for every control part in the installed theme contract. Refuses existing targets; never overwrites files.",{...common,bundleIdentifier:z.string().min(1).describe("Lower-case reverse-DNS identifier, such as com.example.dusk."),displayName:z.string().min(1).describe("Theme name; the bundle is <displayName>.scostheme."),directory:z.string().optional().describe("Project-relative directory for the bundle; defaults to src/Themes.")},scaffoldTheme,false);
  register("validate_theme","Validate a .scostheme bundle against the installed theme contract without executing code. Returns errors (rule violations and hard limits), warnings (contract parts the theme does not draw, as control.part) and coverage (drawn and total parts).",{...common,path:z.string().min(1).describe("Project-relative path of the .scostheme bundle.")},validateTheme,true);
  const policy=z.object({public:z.boolean().optional(),requiresLogin:z.boolean().optional(),requiredCapabilities:z.array(z.string().min(1)).optional(),requiredAccessClasses:z.array(z.enum(["team","external"])).optional()}).strict().optional().describe("Explicit runtime.policy access declaration. Omitted policy does not make an app public; disabled/optional-auth primaries must explicitly declare public: true.");
  register("scaffold","Create a folder-discovered application with explicit identity, preference pane, widget, integration, or the site's Webspring (Info.ts and a WSApplication subclass). Refuses existing targets; never overwrites files.",{...discovery,kind:z.enum(["application","preferencePane","widget","integration","webspring"]).default("application"),id:z.string().optional().describe("Contribution ID for non-application entries only."),bundleIdentifier:z.string().optional().describe("For applications and the Webspring."),organisation:z.string().default("com.example"),name:z.string(),route:z.string().optional(),owners:z.array(z.string()).optional(),policy,presentation:z.enum(["stage","window","systemSheet","backgroundService"]).optional(),applicationMenuToolbar:z.boolean().optional().describe("The main window's toolbar shows the application menu as a button (the default for class authoring). false gives the application a menu bar instead, which only desktop widths draw."),authoring:z.enum(["separate","inline","function"]).optional().describe("Defaults to separate: an NSEApplication subclass, an NSEViewController with @observable state, bindings and @action, and a view file using NSE controls. function is an explicit opt-in.")},scaffold,false);
  register("explain_error","Identify exact runtime catalogue codes or exported SDK error classes from installed declarations. Classify TypeScript diagnostics and npm warnings outside that catalogue. Fuzzy related suggestions (score >= 0.3) are not diagnoses and never appear in matches.",{...common,query:z.string().min(1),limit:z.number().int().min(1).max(20).default(5)},explainError,true);
  const target=z.object({app:z.string().optional(),control:z.string().optional(),part:z.string().optional(),label:z.string().optional(),text:z.string().optional(),selector:z.string().optional(),x:z.number().optional(),y:z.number().optional()}).strict()
    .describe("What to act on or look at: NSE hooks ({control, part?, label?}), {text}, {selector}, {app} or {x, y} in CSS px.");
  const session={sessionId:z.string().min(1).describe("From open_device.")};
  register("list_devices","List device profiles to emulate (Android in Chromium, iPhone in WebKit, desktop) and real phones connected now (Android over USB debugging; iPhone from a Mac). Each profile can add the in-app browser mode.",common,listDevices,true);
  register("open_device","Open a live session on a device: starts the project's own Vite dev server on a free 127.0.0.1 port (or opens url) and loads it in an emulated phone or a connected one. Returns sessionId and environment, which says where it runs and what it cannot emulate; timings from emulation are relative only. Sessions close after 10 idle minutes; at most 4 at once.",{...common,
    profile:z.string().default("android").describe("A list_devices profile such as android, iphone, desktop, android:inApp, or a connected phone such as android:<serial> or iphone:<udid>."),
    inApp:z.boolean().optional().describe("Emulate an Instagram, X or Facebook in-app browser: an 8px minimum font size."),
    colourScheme:z.enum(["light","dark"]).optional(),reducedMotion:z.boolean().optional(),
    mode:z.string().optional().describe("Vite mode for the dev server, such as pages."),env:z.record(z.string(),z.string()).optional().describe("Environment variables for the dev server, such as VITE_ flags."),
    url:z.string().optional().describe("Open this http(s) address instead of starting a dev server."),
    exposure:z.enum(["local","lan"]).optional().describe("lan serves the dev server on this computer's local network address, which a real iPhone needs; only for iphone:<udid>."),
    signIn:z.enum(["local"]).optional().describe("Use the project's local sign-in (\"Sign in locally as …\") if it appears."),
    cpuThrottle:z.number().min(1).max(20).optional().describe("Chromium only: slow the CPU to approximate a phone. Labelled approximate.")},openSession,false,true);
  register("close_device","Close a device session; its dev server stops when no session uses it.",{...common,...session},input=>closeSession(input.sessionId),false);
  register("look","Screenshot the session's screen or one element and return it as an image, also saved under .syncloudos/runs. outline draws every NSE control (blue) and part (orange) with its name.",{...common,...session,target:target.optional(),
    outline:z.boolean().optional(),scale:z.enum(["css","device"]).optional().describe("css (default) is one pixel per CSS px; device is full resolution."),name:z.string().optional()},
    input=>look(getSession(input.sessionId),input),true);
  register("inspect","The NSE control and part tree of the screen or a subtree: role, accessible name, states, rectangle, visibility, and for text its font, size, line height and each line's baseline.",{...common,...session,target:target.optional(),depth:z.number().int().min(1).max(20).optional()},
    input=>inspectTree(getSession(input.sessionId),input),true);
  const step=z.object({act:z.enum(STEP_KINDS)}).passthrough().describe("One step: {act, ...fields}.");
  register("act","Do what a user does, in order: launch {app, via: icon|route}, navigate {path}, tap/longPress {target}, type {text, target?}, key {name}, scroll {target, by:{x,y}}, overscroll {target, edge: top|bottom, distance, hold}, swipe {target?, direction, distance}, drag {from, to: target|{dx,dy}}, wait {for: settled|time|<target>, ms, timeoutMs}, setColourScheme {scheme}, rotate {orientation}, release. Apps are named by display name or bundle identifier. A held pull lasts until the next step, so look can capture it. Stops at the first failure and reports what the page was still doing.",
    {...common,...session,steps:z.array(step).min(1).max(50)},input=>act(getSession(input.sessionId),input.steps),false);
  register("check","Run theme-neutral breakage rules on the session's current screen. They compare geometry with geometry in the page, never with a look, so any theme passes when nothing is broken: text.overflow, text.clipped, text.oversized (text too big for its bar), text.min-font (under 8px, which in-app browsers enlarge), layer.misaligned (a bar's blur, shadow or backdrop layer shifted off it), part.escapes-owner (a fill or knob past its track), control.collapsed (and touch targets under the contract minimum), content.occluded (under a fixed bar while at rest), grid.baseline (lines off a ruling; params {selector, pitch, origin|originProperty, tolerance}), page.errors. An element may opt out with data-syncloudos-allow=\"rule: reason\"; those come back under allowed.",
    {...common,...session,rules:z.array(z.enum(RULES)).optional(),params:z.record(z.string(),z.record(z.string(),z.unknown())).optional()},input=>check(getSession(input.sessionId),input),true);
  register("trace","Start or stop a named recording around what you do with act. Stopping returns frames, dropped frames, the longest frame, long tasks with the scripts behind them (Chromium), which animations and SynCloudOS phases (launch staging and opening, page drawing) each long task landed in, marks, layout shift and resources, led by a one-line headline. timing is real only on a connected phone; emulated timings are relative.",
    {...common,...session,action:z.enum(["start","stop"]),name:z.string().min(1).default("trace")},input=>trace(getSession(input.sessionId),input),true);
  register("list_scenarios","List the project's saved scenarios (scenarios/*.scenario.json): name, description, devices and any schema errors.",common,async input=>({scenarios:await listScenarios(input)}),true);
  register("run_scenario","Replay saved scenarios on each of their devices (default android, iphone and Android in-app) plus any connected phone, opening and closing a session per device. Returns per-device steps, findings, traces and expectations; timing budgets from emulation come back as not-measured-on-phone. The last look of up to four failing runs is returned as images.",
    {...common,names:z.array(z.string()).optional(),devices:z.array(z.string()).optional().describe("Override the scenarios' devices.")},runScenario,true,true);
  let closing=false;
  const shutdown=(code)=>{
    if (closing) return;
    closing=true;
    const timer=setTimeout(()=>process.exit(code ?? 0),3000);
    timer.unref?.();
    closeAllSessions().catch(()=>{}).finally(()=>{clearTimeout(timer);if (code!==undefined) process.exit(code);});
  };
  process.stdin.on("end",()=>shutdown(0));
  process.stdin.on("close",()=>shutdown(0));
  process.stdout.on("error",()=>shutdown(0));
  process.on("SIGINT",()=>shutdown(130));
  process.on("SIGTERM",()=>shutdown(143));
  await server.connect(new StdioServerTransport());
}
