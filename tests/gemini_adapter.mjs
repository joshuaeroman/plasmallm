#!/usr/bin/env node
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Minimal XMLHttpRequest stand-in: each request is queued and answered by
// the test with respond(status, body).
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

const AgentPlatform = loadModule("../package/contents/ui/adapters/agentPlatform.js");
const ModelCapabilities = loadModule("../package/contents/ui/modelCapabilities.js");
const Gemini = loadModule("../package/contents/ui/adapters/gemini.js", {
    AgentPlatform,
    ModelCapabilities,
    GeminiThinking: { buildThinkingConfig: function() { return {}; } },
    ToolManager: {},
    // The adapter logs failed completions; the failure cases below are expected.
    console: Object.assign({}, console, { error: function() {} }),
    i18n: function(s) {
        const args = Array.prototype.slice.call(arguments, 1);
        return s.replace(/%(\d)/g, function(m, n) { return String(args[n - 1]); });
    }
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

const AP = "https://aiplatform.googleapis.com";
const SSE = 'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"OK"}]}}]}\n\n';
const NOT_FOUND = JSON.stringify({ error: { code: 404, message:
    "Publisher model `projects/42/locations/us-east4/publishers/google/models/x` was not found" } });

function send(extra) {
    const result = {};
    const handle = Gemini.sendStreaming(Object.assign({
        endpoint: AP,
        apiKey: "AQ.key",
        model: "gemini-4-argon",
        temperature: 70,
        maxTokens: 100,
        messages: [{ role: "user", content: "hi" }],
        geminiAuthMethod: "agentplatform",
        geminiVertexAuthType: "apikey",
        onChunk: function() {},
        onComplete: function(text, err) { result.text = text; result.err = err; }
    }, extra || {}));
    return { handle, result };
}

// First express-key request: project lookup, then the chat request on the
// project URL.
let { handle, result } = send();
eq(requests.length, 1, "only the lookup is in flight");
let lookup = requests.shift();
ok(/\/v1\/publishers\/google\/models\/[^/]+:countTokens$/.test(lookup.url), "lookup uses express countTokens");
ok(handle.xhr !== null && typeof handle.xhr.abort === "function", "handle is abortable during lookup");
lookup.respond(404, NOT_FOUND);
eq(requests.length, 1, "chat request sent after lookup");
let chat = requests.shift();
eq(chat.url, AP + "/v1/projects/42/locations/global/publishers/google/models/gemini-4-argon:streamGenerateContent?alt=sse",
    "chat request uses discovered project");
eq(chat.headers["x-goog-api-key"], "AQ.key", "chat request keeps key header");
ok(handle.xhr === chat, "handle.xhr now points at the chat request");
chat.respond(200, SSE);
eq(result, { text: "OK", err: null }, "stream completes");

// Same key again: cached project, no lookup.
({ handle, result } = send());
eq(requests.length, 1, "cached project skips the lookup");
chat = requests.shift();
ok(chat.url.indexOf("/v1/projects/42/locations/global/") !== -1, "cached project used");
chat.respond(200, SSE);

// Cancel during lookup: chat request never starts.
({ handle, result } = send({ apiKey: "AQ.cancel" }));
lookup = requests.shift();
handle.xhr.abort();
eq(requests.length, 0, "cancelled lookup sends no chat request");
ok(lookup.aborted, "lookup request aborted");

// Lookup fails: fall back to the express URL.
({ handle, result } = send({ apiKey: "AQ.bad" }));
requests.shift().respond(400, '{"error":{"message":"API key not valid"}}');
chat = requests.shift();
eq(chat.url, AP + "/v1/publishers/google/models/gemini-4-argon:streamGenerateContent?alt=sse",
    "failed lookup falls back to express URL");
chat.respond(400, '{"error":{"message":"API key not valid"}}');
ok(result.err && result.err.indexOf("API key not valid") !== -1, "auth error still surfaces");

// Explicit project (gcloud): unchanged, no lookup.
({ handle, result } = send({ apiKey: "ya29.tok", geminiVertexAuthType: "gcloud", geminiProjectId: "my-proj", geminiLocation: "us-central1" }));
chat = requests.shift();
eq(chat.url, "https://us-central1-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1/publishers/google/models/gemini-4-argon:streamGenerateContent?alt=sse",
    "gcloud project URL unchanged");
eq(chat.headers["Authorization"], "Bearer ya29.tok", "gcloud bearer auth unchanged");

// AI Studio: unchanged.
({ handle, result } = send({ endpoint: "https://generativelanguage.googleapis.com", apiKey: "AIza", geminiAuthMethod: "aistudio" }));
chat = requests.shift();
eq(chat.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse",
    "AI Studio URL unchanged");
eq(JSON.parse(chat.body).generationConfig.temperature, 0.7, "gemini sends temperature / 100.0 when numeric");
eq(requests.length, 0, "no stray requests");

// Temperature omission and zero value on Gemini generateContent.
({ handle, result } = send({ endpoint: "https://generativelanguage.googleapis.com", apiKey: "AIza", geminiAuthMethod: "aistudio", temperature: undefined }));
chat = requests.shift();
ok(!("temperature" in JSON.parse(chat.body).generationConfig), "gemini omits temperature when undefined");

({ handle, result } = send({ endpoint: "https://generativelanguage.googleapis.com", apiKey: "AIza", geminiAuthMethod: "aistudio", temperature: 0 }));
chat = requests.shift();
eq(JSON.parse(chat.body).generationConfig.temperature, 0, "gemini sends 0 when temperature is 0");

// Temperature omission and numeric values on Gemini Interactions API.
const GeminiInteractions = loadModule("../package/contents/ui/adapters/gemini_interactions.js", {
    ModelCapabilities,
    ToolManager: {},
    console: Object.assign({}, console, { error: function() {} }),
    i18n: function(s) { return s; }
});
function sendInteractions(extra) {
    GeminiInteractions.sendStreaming(Object.assign({
        endpoint: "https://generativelanguage.googleapis.com",
        apiKey: "AIza",
        model: "gemini-4-argon",
        maxTokens: 100,
        messages: [{ role: "user", content: "hi" }],
        geminiAuthMethod: "aistudio",
        onChunk: function() {},
        onComplete: function() {}
    }, extra || {}));
    return JSON.parse(requests.shift().body);
}
ok(!("temperature" in sendInteractions().generation_config), "gemini_interactions omits temperature when omitted");
eq(sendInteractions({ temperature: 70 }).generation_config.temperature, 0.7, "gemini_interactions sends temperature / 100.0");
eq(sendInteractions({ temperature: 0 }).generation_config.temperature, 0, "gemini_interactions sends 0 when temperature is 0");
ok(!("thinking_level" in sendInteractions({ reasoningEffort: "default" }).generation_config),
    "gemini_interactions omits thinking_level on default");
ok(!("thinking_level" in sendInteractions({ reasoningEffort: "none" }).generation_config),
    "gemini_interactions omits thinking_level on none");
eq(sendInteractions({ reasoningEffort: "minimal" }).generation_config.thinking_level, "minimal",
    "gemini_interactions forwards lowercase minimal thinking_level");
eq(sendInteractions({ reasoningEffort: "xhigh" }).generation_config.thinking_level, "high",
    "gemini_interactions clamps xhigh to high");
ok(!("thinking_level" in sendInteractions({ reasoningEffort: "adaptive" }).generation_config),
    "gemini_interactions omits unsupported adaptive level");

// --- fetchModels (express key): models.dev candidates, verified ---
const MODELS_DEV = JSON.stringify({ "google-vertex": { models: {
    "gemini-3.8-flash": {}, "gemini-4-argon": {}, "gemini-retired-1": {},
    "gemini-3.1-flash-image": {}, "gemini-2.5-flash-tts": {}
} } });
function fetchModels(apiKey) {
    const out = {};
    Gemini.fetchModels(AP, apiKey, { geminiAuthMethod: "agentplatform", geminiVertexAuthType: "apikey" },
        function(err, models) { out.err = err; out.models = models; });
    return out;
}
let fm = fetchModels("AQ.key");
requests.shift().respond(200, MODELS_DEV);
eq(requests.map(function(r) { return r.url.split("/models/")[1]; }),
    ["gemini-3.8-flash:countTokens", "gemini-4-argon:countTokens", "gemini-retired-1:countTokens"],
    "probes only chat candidates (image/TTS filtered first)");
ok(requests.every(function(r) { return r.url.indexOf("/v1/projects/42/") !== -1; }), "probes use cached project");
requests[0].respond(200, "{}");
requests[1].respond(200, "{}");
requests[2].respond(404, NOT_FOUND);
requests.length = 0;
eq(fm, { err: null, models: ["gemini-3.8-flash", "gemini-4-argon"] }, "unreachable models dropped");

ModelCapabilities.clearModelsDevCache();
fm = fetchModels("AQ.key");
requests.shift().respond(200, MODELS_DEV);
while (requests.length) requests.shift().respond(0, "");
eq(fm.models, ["gemini-3.8-flash", "gemini-4-argon", "gemini-retired-1"], "all probes failing keeps the unverified list");

// --- fetchModels (AI Studio): listed chat models, verified ---
const STUDIO = "https://generativelanguage.googleapis.com";
const STUDIO_LIST = { models: [
    { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent", "countTokens"] },
    { name: "models/gemini-2.5-flash-lite", supportedGenerationMethods: ["generateContent", "countTokens"] },
    { name: "models/gemini-2.5-flash-image", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] }
] };
function fetchStudio(apiKey) {
    const out = {};
    Gemini.fetchModels(STUDIO, apiKey, { geminiAuthMethod: "aistudio" },
        function(err, models) { out.err = err; out.models = models; });
    return out;
}
fm = fetchStudio("AQ.studio");
requests.shift().respond(200, JSON.stringify(STUDIO_LIST));
eq(requests.map(function(r) { return r.url.split("/models/")[1]; }),
    ["gemini-3.5-flash-lite:countTokens", "gemini-2.5-flash-lite:countTokens"], "AI Studio probes listed chat models");
requests[0].respond(200, "{}");
requests[1].respond(404, '{"error":{"code":404,"message":"no longer available to new users"}}');
requests.length = 0;
eq(fm, { err: null, models: ["gemini-3.5-flash-lite"] }, "AI Studio drops models the key can't call");

fm = fetchStudio("AQ.studio");
requests.shift().respond(200, JSON.stringify(STUDIO_LIST));
while (requests.length) requests.shift().respond(404, "{}");
eq(fm.models, ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite"], "AI Studio: nothing checks out keeps the listed models");

fm = fetchStudio("ya29.tok");
requests.shift().respond(200, JSON.stringify(STUDIO_LIST));
eq(requests.length, 0, "OAuth token skips the check");
eq(fm.models, ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite"], "OAuth token: listed models as-is");

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("gemini_adapter: ok");
