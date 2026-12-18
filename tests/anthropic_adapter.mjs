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

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("anthropic_adapter: ok");
