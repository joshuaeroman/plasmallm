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
const Chat = loadModule("../package/contents/ui/adapters/openai_chat.js", {
    ToolManager: {},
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

const CLIENT_TOOLS = [{
    type: "function",
    "function": { name: "plm_read_file", description: "read a file", parameters: { type: "object", properties: {} } }
}];

function send(extra) {
    const result = {};
    Chat.sendStreaming(Object.assign({
        endpoint: "https://api.example.com/v1",
        apiKey: "test-key",
        model: "test-model",
        messages: [{ role: "user", content: "hi" }],
        tools: CLIENT_TOOLS,
        onChunk: function() {},
        onComplete: function(text, err, toolCalls, assistantMsg) {
            result.text = text;
            result.err = err;
            result.toolCalls = toolCalls;
            result.assistantMsg = assistantMsg;
        }
    }, extra || {}));
    return result;
}

function sse(delta) {
    return "data: " + JSON.stringify({ choices: [{ delta: delta }] }) + "\n\n" +
        "data: [DONE]\n\n";
}

// Temperature omission and numeric scaling (including 0).
send();
let tbody = JSON.parse(requests.shift().body);
ok(!("temperature" in tbody), "openai_chat omits temperature when undefined");

send({ temperature: 70 });
tbody = JSON.parse(requests.shift().body);
eq(tbody.temperature, 0.7, "openai_chat sends temperature / 100.0 when numeric");

send({ temperature: 0 });
tbody = JSON.parse(requests.shift().body);
eq(tbody.temperature, 0, "openai_chat sends 0 when temperature is 0");

// Reasoning placement. Gateways that decode per-request options read
// model_options; everything else keeps the top-level field.
let result = send({ reasoningEffort: "high" });
let rbody = JSON.parse(requests.shift().body);
eq(rbody.reasoning_effort, "high", "default: top-level reasoning_effort");
ok(!("model_options" in rbody), "default: no model_options");

result = send({ reasoningEffort: "high", reasoningModelOptions: true });
rbody = JSON.parse(requests.shift().body);
eq(rbody.model_options, { reasoning_effort: "high" }, "model_options carries the effort");
ok(!("reasoning_effort" in rbody), "no top-level reasoning_effort with model_options on");

result = send({ reasoningEffort: "off", reasoningModelOptions: true });
rbody = JSON.parse(requests.shift().body);
ok(!("reasoning_effort" in rbody) && !("model_options" in rbody) && !("reasoning" in rbody),
    "off sends no reasoning fields");

result = send({ reasoningEffort: "default", reasoningModelOptions: true });
rbody = JSON.parse(requests.shift().body);
ok(!("reasoning_effort" in rbody) && !("model_options" in rbody) && !("reasoning" in rbody),
    "default sends no reasoning fields");

result = send({ reasoningEffort: "none" });
rbody = JSON.parse(requests.shift().body);
eq(rbody.reasoning_effort, "none", "explicit none forwards reasoning_effort=none");

result = send({ reasoningEffort: "xhigh" });
rbody = JSON.parse(requests.shift().body);
eq(rbody.reasoning_effort, "xhigh", "expanded xhigh forwards reasoning_effort=xhigh");

// OpenRouter uses unified reasoning: { effort } object (never both effort and max_tokens).
result = send({ endpoint: "https://openrouter.ai/api/v1", reasoningEffort: "none" });
rbody = JSON.parse(requests.shift().body);
eq(rbody.reasoning, { effort: "none" }, "openrouter chat sends reasoning.effort=none");
ok(!("reasoning_effort" in rbody), "openrouter chat omits top-level reasoning_effort");

result = send({ endpoint: "https://openrouter.ai/api/v1", reasoningEffort: "max" });
rbody = JSON.parse(requests.shift().body);
eq(rbody.reasoning, { effort: "max" }, "openrouter chat sends reasoning.effort=max");
ok(!("max_tokens" in rbody.reasoning), "openrouter reasoning object never sends both effort and max_tokens");

// A call the model addressed to an advertised tool is reported to the host.
result = send();
requests.shift().respond(200, sse({
    tool_calls: [{ index: 0, id: "call_client", type: "function",
        "function": { name: "plm_read_file", arguments: "{}" } }]
}));
eq(result.toolCalls && result.toolCalls.length, 1, "client tool call reported");
eq(result.toolCalls && result.toolCalls[0]["function"].name, "plm_read_file", "client name kept");

// A call to a name the host never advertised came from the server side of the
// gateway (or is a hallucination); running it locally would be wrong.
result = send();
requests.shift().respond(200, sse({
    tool_calls: [{ index: 0, id: "call_srv", type: "function",
        "function": { name: "browser_exec", arguments: "{}" } }]
}));
eq(result.toolCalls, null, "unadvertised streamed call dropped");

// Non-streaming fallback: same rule applies to message.tool_calls.
result = send();
requests.shift().respond(200, JSON.stringify({
    choices: [{ message: {
        role: "assistant",
        content: "Gateway says hi",
        tool_calls: [{ id: "call_srv2", type: "function", "function": { name: "browser_exec", arguments: "{}" } }]
    } }]
}));
eq(result.toolCalls, null, "unadvertised fallback call dropped");
eq(result.text, "Gateway says hi", "fallback text kept");

result = send();
requests.shift().respond(200, JSON.stringify({
    choices: [{ message: {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call_client2", type: "function", "function": { name: "plm_read_file", arguments: "{}" } }]
    } }]
}));
eq(result.toolCalls && result.toolCalls.length, 1, "advertised fallback call reported");
eq(result.assistantMsg && result.assistantMsg.tool_calls.length, 1, "assistant message carries the call");

// Command Code Provider API requires CommandCode-Session-Id per conversation.
send({ endpoint: "https://api.commandcode.ai/provider/v1", sessionId: "sess-cc-1" });
let req = requests.shift();
eq(req.headers["CommandCode-Session-Id"], "sess-cc-1", "commandcode endpoint sends CommandCode-Session-Id");

send({ endpoint: "https://proxy.example/v1", providerName: "Command Code", sessionId: "sess-cc-2" });
req = requests.shift();
eq(req.headers["CommandCode-Session-Id"], "sess-cc-2", "commandcode provider name sends CommandCode-Session-Id");

send({ endpoint: "https://api.commandcode.ai/provider/v1" });
req = requests.shift();
ok(!("CommandCode-Session-Id" in req.headers), "commandcode without sessionId omits header");

send({ endpoint: "https://api.openai.com/v1", sessionId: "sess-other" });
req = requests.shift();
ok(!("CommandCode-Session-Id" in req.headers), "non-commandcode endpoint omits CommandCode-Session-Id");
ok(!("x-session-id" in req.headers), "non-routerplus endpoint omits x-session-id");

// RouterPlus uses x-session-id for prompt-cache routing.
send({ endpoint: "https://api.routerplus.com/v1", sessionId: "sess-rp-1" });
req = requests.shift();
eq(req.headers["x-session-id"], "sess-rp-1", "routerplus endpoint sends x-session-id");

send({ endpoint: "https://proxy.example/v1", providerName: "RouterPlus", sessionId: "sess-rp-2" });
req = requests.shift();
eq(req.headers["x-session-id"], "sess-rp-2", "routerplus provider name sends x-session-id");

send({ endpoint: "https://api.routerplus.com/v1" });
req = requests.shift();
ok(!("x-session-id" in req.headers), "routerplus without sessionId omits x-session-id");

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("openai_chat_adapter: ok");
