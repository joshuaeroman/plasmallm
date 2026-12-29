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

const Utils = loadModule("../package/contents/ui/utils.js");
const Responses = loadModule("../package/contents/ui/adapters/openai_responses.js", {
    ToolManager: { getEnabledToolsMetadata: function() { return []; } },
    Utils,
    i18n: function(s) { return s; }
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
    name: "plm_read_file",
    description: "read a file",
    parameters: { type: "object", properties: {} }
}];

function sse(events) {
    return events.map(function(e) { return "data: " + JSON.stringify(e) + "\n"; }).join("\n");
}

function send(extra) {
    const result = {};
    const handle = Responses.sendStreaming(Object.assign({
        endpoint: "https://gateway.example/v1",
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
    return { handle, result };
}

// Temperature omission and numeric scaling (including 0).
send();
let tbody = JSON.parse(requests.shift().body);
ok(!("temperature" in tbody), "openai_responses omits temperature when undefined");

send({ temperature: 70 });
tbody = JSON.parse(requests.shift().body);
eq(tbody.temperature, 0.7, "openai_responses sends temperature / 100.0 when numeric");

send({ temperature: 0 });
tbody = JSON.parse(requests.shift().body);
eq(tbody.temperature, 0, "openai_responses sends 0 when temperature is 0");

send({ temperature: 30, reasoningEffort: "high" });
tbody = JSON.parse(requests.shift().body);
eq(tbody.temperature, 1, "openai_responses forces temperature 1 when explicit temperature + reasoning on");

send({ reasoningEffort: "high" });
tbody = JSON.parse(requests.shift().body);
ok(!("temperature" in tbody), "openai_responses omits temperature when reasoning on and temperature undefined");
eq(tbody.reasoning, { effort: "high", summary: "auto" }, "openai_responses active reasoning sends effort+summary");

send({ reasoningEffort: "default", temperature: 30 });
tbody = JSON.parse(requests.shift().body);
ok(!("reasoning" in tbody), "openai_responses omits reasoning on default");
eq(tbody.temperature, 0.3, "openai_responses keeps temperature on default");

send({ reasoningEffort: "none", temperature: 30 });
tbody = JSON.parse(requests.shift().body);
eq(tbody.reasoning, { effort: "none" }, "openai_responses sends reasoning.effort=none without summary");
eq(tbody.temperature, 0.3, "openai_responses preserves temperature when reasoning is explicitly none");

send({ reasoningEffort: "xhigh" });
tbody = JSON.parse(requests.shift().body);
eq(tbody.reasoning, { effort: "xhigh", summary: "auto" }, "openai_responses forwards expanded xhigh effort");

// The system prompt belongs in `instructions`; an input system item is
// history to Responses gateways and shadows their own prompt on Anthropic.
let { result } = send({
    messages: [
        { role: "system", content: "You are a careful assistant." },
        { role: "user", content: "hi" }
    ]
});
let body = JSON.parse(requests.shift().body);
eq(body.instructions, "You are a careful assistant.", "system prompt sent as instructions");
eq(body.input.filter(function(item) { return item.role === "system"; }).length, 0,
    "no system item in input");
eq(body.input.length, 1, "only the user turn is input");
eq(body.input[0].role, "user", "user turn preserved");

// Prompt-less requests omit instructions entirely.
({ result } = send());
body = JSON.parse(requests.shift().body);
ok(!("instructions" in body), "no instructions without a system message");

// Several system messages concatenate in order.
({ result } = send({
    messages: [
        { role: "system", content: "First." },
        { role: "system", content: "" },
        { role: "system", content: "Second." },
        { role: "user", content: "hi" }
    ]
}));
body = JSON.parse(requests.shift().body);
eq(body.instructions, "First.\n\nSecond.", "system messages joined with a blank line");

// Gateway executes its own tool server-side and streams both the call and its
// output. The call must not be reported to the host, otherwise the follow-up
// request ends in a tool item and strict gateways reject it.
({ result } = send());
requests.shift().respond(200, sse([
    { type: "response.output_item.added", item: {
        type: "function_call", id: "fc_1", call_id: "call_srv", name: "browser_exec", arguments: "{}" } },
    { type: "response.output_item.added", item: {
        type: "function_call_output", id: "fco_1", call_id: "call_srv",
        output: [{ type: "input_text", text: "page text" }] } },
    { type: "response.output_text.delta", delta: "Here is the answer." },
    { type: "response.completed" }
]));
eq(result.err, null, "server-executed turn: no error");
eq(result.text, "Here is the answer.", "server-executed turn: text kept");
eq(result.toolCalls, null, "server-executed turn: no tool calls reported");
ok(result.assistantMsg && result.assistantMsg.content === "Here is the answer.",
    "server-executed turn: assistant message kept");

// Same stream, but the output arrives as output_item.done instead of added.
({ result } = send());
requests.shift().respond(200, sse([
    { type: "response.output_item.added", item: {
        type: "function_call", id: "fc_2", call_id: "call_srv2", name: "browser_exec", arguments: "{}" } },
    { type: "response.output_item.done", item: {
        type: "function_call_output", id: "fco_2", call_id: "call_srv2",
        output: [{ type: "input_text", text: "page text" }] } },
    { type: "response.output_text.delta", delta: "Done." },
    { type: "response.completed" }
]));
eq(result.toolCalls, null, "answered via item_done: no tool calls reported");

// Standard Responses provider: a call with no output is the model asking the
// client to run one of the tools we advertised.
({ result } = send());
requests.shift().respond(200, sse([
    { type: "response.output_item.added", item: {
        type: "function_call", id: "fc_3", call_id: "call_client", name: "plm_read_file",
        arguments: "{\"path\":\"/tmp/x\"}" } },
    { type: "response.completed" }
]));
eq(result.toolCalls && result.toolCalls.length, 1, "client call: one tool call reported");
eq(result.toolCalls && result.toolCalls[0].id, "call_client", "client call: call id kept");
eq(result.toolCalls && result.toolCalls[0]["function"].name, "plm_read_file",
    "client call: name kept");

// Server aborted before emitting the output: the name was never advertised, so
// the call cannot be ours and must not be re-posted.
({ result } = send());
requests.shift().respond(200, sse([
    { type: "response.output_item.added", item: {
        type: "function_call", id: "fc_4", call_id: "call_abandoned", name: "read_file",
        arguments: "{}" } },
    { type: "response.output_text.delta", delta: "Partial answer." },
    { type: "response.completed" }
]));
eq(result.toolCalls, null, "abandoned server call: dropped");
eq(result.text, "Partial answer.", "abandoned server call: text kept");

// Reasoning items still round-trip when every call is dropped.
({ result } = send());
requests.shift().respond(200, sse([
    { type: "response.reasoning_summary_text.delta", delta: "thinking..." },
    { type: "response.output_item.done", item: {
        type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: "thinking..." }] } },
    { type: "response.output_item.added", item: {
        type: "function_call", id: "fc_5", call_id: "call_srv3", name: "browser_exec", arguments: "{}" } },
    { type: "response.output_item.added", item: {
        type: "function_call_output", id: "fco_3", call_id: "call_srv3",
        output: [{ type: "input_text", text: "ok" }] } },
    { type: "response.output_text.delta", delta: "Answer." },
    { type: "response.completed" }
]));
eq(result.toolCalls, null, "thinking turn: no tool calls reported");
ok(result.assistantMsg && result.assistantMsg.thinkingBlocks
    && result.assistantMsg.thinkingBlocks.length === 1,
    "thinking turn: reasoning block kept");
eq(result.assistantMsg && result.assistantMsg.thinkingBlocks[0].id, "rs_1",
    "thinking turn: reasoning id kept");

// Non-streaming fallback: a completed Response object whose output mixes an
// answered server-side call with a client call.
({ result } = send());
requests.shift().respond(200, JSON.stringify({
    output: [
        { type: "function_call", id: "fc_6", call_id: "call_a", name: "browser_exec", arguments: "{}" },
        { type: "function_call_output", id: "fco_4", call_id: "call_a", output: "ok" },
        { type: "message", content: [{ type: "output_text", text: "Fallback answer." }] }
    ]
}));
eq(result.text, "Fallback answer.", "fallback: text parsed");
eq(result.toolCalls, null, "fallback: answered server call dropped");

({ result } = send());
requests.shift().respond(200, JSON.stringify({
    output: [
        { type: "function_call", id: "fc_7", call_id: "call_b", name: "plm_read_file", arguments: "{}" },
        { type: "message", content: [{ type: "output_text", text: "Calling a tool." }] }
    ]
}));
eq(result.toolCalls && result.toolCalls.length, 1, "fallback: client call reported");

// Command Code Provider API requires CommandCode-Session-Id per conversation.
send({ endpoint: "https://api.commandcode.ai/provider/v1", sessionId: "sess-resp-1" });
let req = requests.shift();
eq(req.headers["CommandCode-Session-Id"], "sess-resp-1", "responses: commandcode endpoint sends CommandCode-Session-Id");

send({ endpoint: "https://proxy.example/v1", providerName: "Command Code", sessionId: "sess-resp-2" });
req = requests.shift();
eq(req.headers["CommandCode-Session-Id"], "sess-resp-2", "responses: commandcode provider name sends CommandCode-Session-Id");

send({ endpoint: "https://api.openai.com/v1", sessionId: "sess-other" });
req = requests.shift();
ok(!("CommandCode-Session-Id" in req.headers), "responses: non-commandcode omits CommandCode-Session-Id");
ok(!("x-session-id" in req.headers), "responses: non-routerplus omits x-session-id");

// RouterPlus uses x-session-id for prompt-cache routing.
send({ endpoint: "https://api.routerplus.com/v1", sessionId: "sess-rp-resp-1" });
req = requests.shift();
eq(req.headers["x-session-id"], "sess-rp-resp-1", "responses: routerplus endpoint sends x-session-id");

send({ endpoint: "https://proxy.example/v1", providerName: "RouterPlus", sessionId: "sess-rp-resp-2" });
req = requests.shift();
eq(req.headers["x-session-id"], "sess-rp-resp-2", "responses: routerplus provider name sends x-session-id");

send({ endpoint: "https://api.routerplus.com/v1" });
req = requests.shift();
ok(!("x-session-id" in req.headers), "responses: routerplus without sessionId omits x-session-id");

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("openai_responses_adapter: ok");
