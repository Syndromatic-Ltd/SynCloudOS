# SynCloudOS Developer MCP

`@syndromatic/syncloudos-developer-mcp` is an offline Model Context Protocol server for AI coding agents. It reads the `@syndromatic/syncloudos` SDK installed in your project and offers project inspection, SDK lookup, validation, SynWare and theme scaffolding, error explanations and live device sessions over stdio. It uses no online service.

## Install

Install the SDK and the matching companion from npm:

```bash
npm install @syndromatic/syncloudos@beta
npm install --save-dev @syndromatic/syncloudos-developer-mcp@beta
```

To test an unreleased framework checkout instead, install both `.tgz` archives from the same `.artifacts/synapp-sdk/archives/` build.

The companion's version **must match** the installed SDK exactly. It declares an exact-version peer dependency on `@syndromatic/syncloudos`, and the server refuses to start against a different version. Update both together.

## Run

The package installs one bin, `syncloudos-mcp`:

```bash
npx --no-install syncloudos-mcp --project /absolute/project
```

`--project` is the consumer project root. Without it, the server starts from the process working directory. Protocol messages go to stdout; diagnostics go to stderr.

## Configure a client

Point your coding agent's MCP configuration at the installed entrypoint, replacing both paths with your absolute project path. Using `node` with the entrypoint avoids shell-specific `.cmd` wrappers and accidental `npx` downloads.

A client that reads MCP servers from a TOML file:

```toml
[mcp_servers.syncloudos]
command = "node"
args = ["/absolute/project/node_modules/@syndromatic/syncloudos-developer-mcp/scripts/developer-mcp/server.mjs", "--project", "/absolute/project"]
```

A client that reads a project-scoped `.mcp.json`:

```json
{
  "mcpServers": {
    "syncloudos": {
      "command": "node",
      "args": [
        "/absolute/project/node_modules/@syndromatic/syncloudos-developer-mcp/scripts/developer-mcp/server.mjs",
        "--project",
        "/absolute/project"
      ]
    }
  }
}
```

On Windows, forward slashes work in these paths (`C:/Projects/my-site/...`).

## Authoring the SynCloudOS way

Start from `scaffold`: it generates an `NSEApplication` subclass with an `NSEViewController` and NSE controls, the same template as the framework's `create-synware`. Read `node_modules/@syndromatic/syncloudos/AGENTS.md`, the authoring contract, before writing application code:

- Use NSE appearance values in light and dark. Atmo is the default, and custom themes are legitimate: a theme is a `.scostheme` bundle. `scaffold_theme` creates a complete bundle that draws through the public theme contract; `validate_theme` checks it and lists the parts it does not yet draw.
- Use NSE controls rather than raw `<button>`, `<input>`, `<select>` and `<textarea>` controls or interactive lists built from `<table>`; static content tables are legitimate. Use documents rather than preferences for primary state, `managedTask` for asynchronous work, `this.fx.animation.manageDisplayLink` for Three.js, WebGL2 or WebGPU, and `NSEView.draw` for plots.

Before laying out a screen, ask `lookup_sdk` about it in plain English, such as "phone layout", "button order" or "delete confirmation". It returns the matching sections of the human interface guidelines, which cover structure and behaviour and leave your application's look to you.

`validate` reports definite misuse as `idiom.*` errors and heuristics as warnings. Errors make `ok` false; either severity makes `idiomatic` false. Findings name public replacements and exact imports. Reasoned `// syncloudos-allow <rule-id>: <reason>` comments apply to their own or the next line and are all listed in `idiomAudit.optOuts`. `summary` counts every finding and `findings` lists the first 50, errors first; pass `limit` for more, or `application` to check one application. Renderer-owned subtrees/calls and ordinary APIs without equivalents are exempt; neighbouring HUD controls in the same file are still checked. Explicit overflow is a warning, so code samples and scroll-view document content do not fail validation. Read the installed `docs/framework/developer-mcp/idiom-rules.md` for every rule and the limits of static analysis.

## Seeing it on a phone

`open_device` opens a live session on an emulated phone (Android in Chromium, iPhone in WebKit, with an in-app browser mode) or on one plugged in: an Android phone over USB debugging, or an iPhone through Safari's remote automation from a Mac. `look`, `inspect`, `act`, `check` and `trace` then work on that session, and `run_scenario` replays saved `scenarios/*.scenario.json` on each device. Install Playwright and its browsers (`npx playwright install chromium webkit`) for emulated sessions; the tools never install anything themselves.

Real-phone sessions are built against adb and Safari's WebDriver and tested against stand-ins for both, but are **not yet verified on hardware**. An iPhone needs Remote Automation on (Settings › Apps › Safari › Advanced), `safaridriver --enable` on the Mac, and `exposure: "lan"` so the phone can reach the dev server.

## Tools and full guide

The tool reference, input schemas and troubleshooting are in the installed SDK's documentation: `node_modules/@syndromatic/syncloudos/docs/framework/developer-mcp.md`.
