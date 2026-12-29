#!/usr/bin/env node
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const requests = [];
class FakeXHR {
    static DONE = 4;
    constructor() { this.headers = {}; this.readyState = 0; this.aborted = false; }
    open(method, url) {
        this.method = method; this.url = url; this.readyState = 1;
        if (this.onreadystatechange) this.onreadystatechange();
    }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.body = body; requests.push(this); }
    abort() { this.aborted = true; this.respond(0, ""); }
    respond(status, body) {
        this.status = status;
        this.responseText = body;
        this.readyState = 4;
        if (this.onreadystatechange) this.onreadystatechange();
    }
}

function loadModule(relPath, extraScope = {}) {
    let code = fs.readFileSync(path.join(__dirname, relPath), "utf8");
    code = code.replace(/^\s*\.(import|pragma)\s+.*$/gm, "");
    const sandbox = { console, XMLHttpRequest: FakeXHR, ...extraScope };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return sandbox;
}

const Utils = loadModule("../package/contents/ui/utils.js");
const Anthropic = loadModule("../package/contents/ui/adapters/anthropic.js", {
    ToolManager: { getEnabledToolsMetadata: () => [] },
    Utils,
    i18n: (s) => s
});

let failed = 0;
function eq(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
        failed++;
        console.error("FAIL", msg, "\n  expected:", e, "\n  actual:  ", a);
    }
}
function ok(cond, msg) {
    if (!cond) {
        failed++;
        console.error("FAIL", msg);
    }
}

function send(extra = {}) {
    Anthropic.sendStreaming({
        endpoint: "https://api.anthropic.com",
        apiKey: "test-key",
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: "hi" }],
        temperature: 70,
        maxTokens: 1024,
        tools: [],
        onChunk: () => {},
        onComplete: () => {},
        ...extra
    });
    return requests.shift();
}

// Native Anthropic: x-api-key only, no Bearer, no CommandCode-Session-Id.
let req = send({ sessionId: "sess-1" });
eq(req.url, "https://api.anthropic.com/v1/messages", "native anthropic url");
eq(req.headers["x-api-key"], "test-key", "native anthropic x-api-key");
ok(!("Authorization" in req.headers), "native anthropic omits Bearer");
ok(!("CommandCode-Session-Id" in req.headers), "native anthropic omits CommandCode-Session-Id");
ok(!("temperature" in JSON.parse(req.body)), "anthropic omits temperature even when numeric value passed");

// Anthropic omits temperature when undefined and when extended thinking is enabled.
req = send({ temperature: undefined });
ok(!("temperature" in JSON.parse(req.body)), "anthropic omits temperature when undefined");

req = send({ temperature: 0, model: "claude-sonnet-5-6", reasoningEffort: "high" });
let thinkBody = JSON.parse(req.body);
ok(!("temperature" in thinkBody), "anthropic omits temperature with adaptive thinking");
eq(thinkBody.thinking, { type: "adaptive" }, "anthropic current Claude uses adaptive thinking");
eq(thinkBody.output_config, { effort: "high" }, "anthropic current Claude sends output_config.effort");
eq(thinkBody.max_tokens, 1024, "anthropic adaptive thinking keeps max_tokens unchanged");
ok(Anthropic.capabilities.reasoningHelp.indexOf("Temperature") === -1,
    "anthropic reasoningHelp no longer mentions forcing temperature");

// Legacy budget-only Claude model (e.g. Haiku 4.5) uses enabled + budget_tokens,
// even when fallback modelCapabilities (isFallback: true) are passed from main.qml.
req = send({
    model: "claude-haiku-4-5",
    reasoningEffort: "high",
    thinkingBudget: 2048,
    modelCapabilities: { isFallback: true, reasoning: { supported: true, efforts: ["none", "low", "medium", "high"], usesBudget: null } }
});
let legacyBody = JSON.parse(req.body);
eq(legacyBody.thinking, { type: "enabled", budget_tokens: 2048 }, "anthropic legacy budget model uses enabled+budget_tokens with fallback caps");
eq(legacyBody.max_tokens, 3072, "anthropic legacy budget adds thinking budget on top of max_tokens");
ok(!("output_config" in legacyBody), "anthropic legacy budget omits output_config");

// Default omits thinking; explicit "none" sends disabled; OpenCode non-Claude disables on default.
req = send({ model: "claude-sonnet-5-6", reasoningEffort: "default" });
let defBody = JSON.parse(req.body);
ok(!("thinking" in defBody) && !("output_config" in defBody), "anthropic default omits thinking and output_config");

req = send({ model: "claude-haiku-5-5", reasoningEffort: "none" });
eq(JSON.parse(req.body).thinking, { type: "disabled" }, "anthropic explicit none sends thinking.disabled");

req = send({ model: "qwen3-max", reasoningEffort: "default", opencodeAuth: true });
eq(JSON.parse(req.body).thinking, { type: "disabled" }, "opencode non-Claude sends thinking.disabled on default");

req = send({ model: "claude-sonnet-5-6", reasoningEffort: "default", opencodeAuth: true });
ok(!("thinking" in JSON.parse(req.body)), "opencode Claude omits thinking on default");

// Command Code Provider API: /v1 not doubled, Bearer + CommandCode-Session-Id sent.
req = send({ endpoint: "https://api.commandcode.ai/provider/v1", sessionId: "sess-cc-1" });
eq(req.url, "https://api.commandcode.ai/provider/v1/messages", "commandcode messages url");
eq(req.headers["Authorization"], "Bearer test-key", "commandcode sends Bearer auth");
eq(req.headers["CommandCode-Session-Id"], "sess-cc-1", "commandcode sends CommandCode-Session-Id");

// Command Code by provider name on custom proxy.
req = send({ endpoint: "https://proxy.example/v1", providerName: "Command Code", sessionId: "sess-cc-2" });
eq(req.headers["Authorization"], "Bearer test-key", "commandcode provider name sends Bearer auth");
eq(req.headers["CommandCode-Session-Id"], "sess-cc-2", "commandcode provider name sends CommandCode-Session-Id");

// Command Code fetchModels does not double /v1 and sends Bearer auth.
Anthropic.fetchModels("https://api.commandcode.ai/provider/v1", "test-key", {}, () => {});
req = requests.shift();
eq(req.url, "https://api.commandcode.ai/provider/v1/models", "commandcode models url does not double /v1");
eq(req.headers["Authorization"], "Bearer test-key", "commandcode models sends Bearer auth");

// Native Anthropic fetchModels appends /v1/models.
Anthropic.fetchModels("https://api.anthropic.com", "test-key", {}, () => {});
req = requests.shift();
eq(req.url, "https://api.anthropic.com/v1/models", "native anthropic models url");

// RouterPlus preset, /v1/messages + /v1/models URLs, x-session-id, and attribution.
ok(Anthropic.presets.some(p => p.name === "RouterPlus" && p.url === "https://api.routerplus.com"),
    "routerplus preset registered on anthropic adapter");

req = send({ endpoint: "https://api.routerplus.com", sessionId: "sess-rp-1", attribution: true });
eq(req.url, "https://api.routerplus.com/v1/messages", "routerplus anthropic messages url");
eq(req.headers["x-api-key"], "test-key", "routerplus anthropic sends x-api-key");
eq(req.headers["anthropic-version"], "2026-10-21", "routerplus anthropic sends anthropic-version");
eq(req.headers["x-session-id"], "sess-rp-1", "routerplus anthropic sends x-session-id");
eq(req.headers["HTTP-Referer"], "https://github.com/joshuaeroman/plasmallm", "routerplus anthropic sends HTTP-Referer");
eq(req.headers["X-Title"], "PlasmaLLM", "routerplus anthropic sends X-Title");

req = send({ endpoint: "https://api.routerplus.com", sessionId: "sess-rp-2", attribution: false });
ok(!("HTTP-Referer" in req.headers), "routerplus anthropic opt-out omits HTTP-Referer");
ok(!("X-Title" in req.headers), "routerplus anthropic opt-out omits X-Title");

req = send({ endpoint: "https://proxy.example", providerName: "RouterPlus", sessionId: "sess-rp-3" });
eq(req.headers["x-session-id"], "sess-rp-3", "routerplus provider name sends x-session-id");

Anthropic.fetchModels("https://api.routerplus.com", "test-key", { attribution: true }, () => {});
req = requests.shift();
eq(req.url, "https://api.routerplus.com/v1/models", "routerplus anthropic models url");
eq(req.headers["anthropic-version"], "2026-10-21", "routerplus anthropic models sends anthropic-version");
eq(req.headers["HTTP-Referer"], "https://github.com/joshuaeroman/plasmallm", "routerplus anthropic models sends HTTP-Referer");
eq(req.headers["X-Title"], "PlasmaLLM", "routerplus anthropic models sends X-Title");

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("anthropic_adapter: ok");
