/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

.import "../toolManager.js" as ToolManager
.import "../utils.js" as Utils
.import "../modelCapabilities.js" as ModelCapabilities

// Native Anthropic Messages API adapter (POST /v1/messages, GET /v1/models).
// Translates the host's OpenAI-shaped neutral form to/from Anthropic wire
// format:
//   - Lifts the first {role:"system"} message into the top-level `system` field.
//   - Translates assistant tool_calls -> content array with {type:"tool_use"}.
//   - Translates {role:"tool", tool_call_id, content} -> {role:"user",
//     content:[{type:"tool_result", tool_use_id, content}]}.
//   - Streaming SSE: parses event/data line pairs; text_delta -> content chunk;
//     input_json_delta -> accumulated tool-call arguments. On message_stop,
//     reports an OpenAI-shaped tool_calls array so main.qml's existing handler
//     keeps working unchanged.

var id = "anthropic";
var displayName = "Anthropic";
var ANTHROPIC_VERSION = "2026-10-21";

var presets = [
    { name: "Anthropic",    url: "https://api.anthropic.com" },
    { name: "Command Code", url: "https://api.commandcode.ai/provider/v1" },
    { name: "RouterPlus",   url: "https://api.routerplus.com" }
];

// Anthropic has a single endpoint, so the provider preset dropdown is hidden;
// the endpoint field stays visible for proxies. Both reasoning effort and
// thinking budget are meaningful: the effort gates whether thinking is on,
// the budget controls the token allowance.
var capabilities = {
    providerPresets: true,
    customEndpoint: true,
    reasoningEffort: true,
    thinkingBudget: true,
    fetchModels: true,
    reasoningHelp: "Anthropic uses adaptive thinking with effort levels on current Claude models, and a token budget on legacy models."
};

function setHeaders(xhr, apiKey, endpoint, opts) {
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("anthropic-version", ANTHROPIC_VERSION);
    // Required when the API is called from a browser-like UA. QML XHR uses
    // Qt's network stack, but Anthropic's edge inspects the header server-side.
    xhr.setRequestHeader("anthropic-dangerous-direct-browser-access", "true");
    var isCommandCode = Utils.isCommandCodeProvider(opts && opts.providerName, endpoint);
    if (apiKey && apiKey.length > 0) {
        xhr.setRequestHeader("x-api-key", apiKey);
        // OpenCode Zen/Go and Command Code document Bearer auth on every
        // endpoint; native Anthropic only wants x-api-key.
        if ((opts && opts.opencodeAuth) || isCommandCode)
            xhr.setRequestHeader("Authorization", "Bearer " + apiKey);
    }
    if (opts && opts.sessionId) {
        if (isCommandCode)
            xhr.setRequestHeader("CommandCode-Session-Id", opts.sessionId);
        else if (Utils.isRouterPlusProvider(opts.providerName, endpoint))
            xhr.setRequestHeader("x-session-id", opts.sessionId);
    }
    // App attribution (single helper in utils.js; see there for the
    // explicit-true opt-out rule).
    Utils.applyAppAttribution(xhr, opts, endpoint);
    // Generic extra-headers path: callers (e.g. the OpenCode gateway) add
    // request headers via opts.extraHeaders = { "Name": value }.
    if (opts && opts.extraHeaders) {
        for (var h in opts.extraHeaders) {
            if (opts.extraHeaders.hasOwnProperty(h))
                xhr.setRequestHeader(h, opts.extraHeaders[h]);
        }
    }
}

function fetchModels(endpoint, apiKey, opts, callback) {
    if (typeof opts === "function") {
        callback = opts;
        opts = null;
    }
    var xhr = new XMLHttpRequest();
    var base = endpoint.replace(/\/+$/, "");
    var url = /\/v1$/.test(base) ? (base + "/models") : (base + "/v1/models");

    xhr.open("GET", url);
    xhr.timeout = 30000;
    setHeaders(xhr, apiKey, endpoint, opts);

    xhr.ontimeout = function() {
        callback(i18n("Request timed out after 30 seconds"), null);
    };

    xhr.onreadystatechange = function() {
        if (xhr.readyState === XMLHttpRequest.DONE) {
            if (xhr.status === 200) {
                try {
                    var response = JSON.parse(xhr.responseText);
                    var models = [];
                    var metaMap = {};
                    var hasMeta = false;
                    if (response.data) {
                        for (var i = 0; i < response.data.length; i++) {
                            var item = response.data[i];
                            models.push(item.id);
                            if (typeof ModelCapabilities !== "undefined") {
                                var parsedMeta = ModelCapabilities.parseAnthropicModelMeta(item);
                                if (parsedMeta) {
                                    metaMap[item.id] = parsedMeta;
                                    hasMeta = true;
                                }
                            }
                        }
                    }
                    callback(null, models, xhr.status, hasMeta ? metaMap : null);
                } catch (e) {
                    callback(i18n("Failed to parse models: %1", e.message), null, xhr.status);
                }
            } else {
                callback(i18n("Failed to fetch models: HTTP %1", xhr.status), null, xhr.status);
            }
        }
    };

    xhr.send();
}

function buildTools(options) {
    var tools = [];

    if (options && options.toolsConfig) {
        var metadata = ToolManager.getEnabledToolsMetadata(options.toolsConfig);
        for (var i = 0; i < metadata.length; i++) {
            tools.push({
                name: metadata[i].name,
                description: metadata[i].description,
                input_schema: metadata[i].parameters
            });
        }
    }

    return tools;
}

function isImageMime(mime) {
    return mime && mime.indexOf("image/") === 0;
}

// Builds Anthropic-shaped content array from neutral (text + attachments).
// Returns string when no attachments, otherwise array of content blocks.
function buildContentArray(text, attachments) {
    if (!attachments || attachments.length === 0) return text;
    var parts = [];
    if (text && text.length > 0) {
        parts.push({ type: "text", text: text });
    }
    for (var i = 0; i < attachments.length; i++) {
        var att = attachments[i];
        if (att.dataUrl) {
            // dataUrl shape: "data:image/png;base64,XXXX"
            var m = /^data:([^;]+);base64,(.*)$/.exec(att.dataUrl);
            if (m && isImageMime(m[1])) {
                parts.push({
                    type: "image",
                    source: { type: "base64", media_type: m[1], data: m[2] }
                });
            }
        } else if (att.textContent) {
            var label = att.fileName || "file";
            parts.push({ type: "text", text: "--- " + label + " ---\n" + att.textContent });
        }
    }
    return parts;
}

// Translate the host's OpenAI-shaped messages array into Anthropic's
// {system, messages} form.
function translateMessages(neutralMessages) {
    var systemText = "";
    var out = [];

    // Map of OpenAI assistant tool_calls indexes to assistant message position
    // so we can pair tool messages back into user content.
    for (var i = 0; i < neutralMessages.length; i++) {
        var m = neutralMessages[i];

        if (m.role === "system") {
            // Concatenate all system messages (rare but possible)
            if (typeof m.content === "string") {
                systemText += (systemText.length > 0 ? "\n\n" : "") + m.content;
            }
            continue;
        }

        if (m.role === "tool") {
            // Convert into a user message with a tool_result content block.
            // Coalesce with the previous user message if it already exists with
            // content blocks (Anthropic merges consecutive same-role turns).
            var resultBlock = {
                type: "tool_result",
                tool_use_id: m.tool_call_id || "",
                content: typeof m.content === "string" ? m.content : (m.content || "")
            };
            var prev = out.length > 0 ? out[out.length - 1] : null;
            if (prev && prev.role === "user" && Array.isArray(prev.content)) {
                prev.content.push(resultBlock);
            } else {
                out.push({ role: "user", content: [resultBlock] });
            }
            continue;
        }

        if (m.role === "assistant") {
            var hasThinking = m.thinkingBlocks && m.thinkingBlocks.length > 0;
            var hasToolCalls = m.tool_calls && m.tool_calls.length > 0;
            // Extended-thinking-with-tool-use requires re-sending the original
            // signed thinking blocks before the tool_use block in the same turn.
            // Switch to the array-content shape whenever thinking blocks exist.
            if (hasToolCalls || hasThinking) {
                var blocks = [];
                if (hasThinking) {
                    for (var th = 0; th < m.thinkingBlocks.length; th++) {
                        var tb = m.thinkingBlocks[th];
                        if (tb && typeof tb.thinking === "string") {
                            blocks.push({
                                type: "thinking",
                                thinking: tb.thinking,
                                signature: tb.signature || ""
                            });
                        }
                    }
                }
                if (m.content && typeof m.content === "string" && m.content.length > 0) {
                    blocks.push({ type: "text", text: m.content });
                }
                if (hasToolCalls) {
                    for (var t = 0; t < m.tool_calls.length; t++) {
                        var tc = m.tool_calls[t];
                        var rawArgs = tc["function"] && tc["function"]["arguments"];
                        var input = {};
                        if (typeof rawArgs === "string" && rawArgs.length > 0) {
                            try { input = JSON.parse(rawArgs); } catch (e) { input = {}; }
                        } else if (rawArgs && typeof rawArgs === "object") {
                            input = rawArgs;
                        }
                        blocks.push({
                            type: "tool_use",
                            id: tc.id || "",
                            name: (tc["function"] && tc["function"].name) || "",
                            input: input
                        });
                    }
                }
                out.push({ role: "assistant", content: blocks });
            } else {
                out.push({ role: "assistant", content: m.content });
            }
            continue;
        }

        if (m.role === "user") {
            out.push({ role: "user", content: m.content });
            continue;
        }
    }

    return { system: systemText, messages: out };
}

// Parse Anthropic SSE buffer. Anthropic frames each event as:
//   event: <name>\n
//   data: <json>\n
//   \n
// We only care about content_block_start / content_block_delta /
// content_block_stop / message_stop / error. Returns neutral tokens consumed
// by sendStreaming below.
function parseSSEChunks(buffer, lastIndex) {
    var tokens = [];
    var searchFrom = lastIndex;
    while (true) {
        var nlPos = buffer.indexOf("\n", searchFrom);
        if (nlPos === -1) break;
        var line = buffer.substring(searchFrom, nlPos).replace(/\r$/, "");
        searchFrom = nlPos + 1;
        if (line === "") continue;
        if (line.substring(0, 6) !== "data: ") continue; // ignore "event:" preface lines
        var payload = line.substring(6);
        try {
            var obj = JSON.parse(payload);
            switch (obj.type) {
            case "content_block_start":
                if (obj.content_block && obj.content_block.type === "tool_use") {
                    tokens.push({
                        tool_use_start: {
                            index: obj.index,
                            id: obj.content_block.id || "",
                            name: obj.content_block.name || ""
                        }
                    });
                } else if (obj.content_block && obj.content_block.type === "thinking") {
                    tokens.push({ thinking_start: { index: obj.index } });
                }
                break;
            case "content_block_delta":
                if (obj.delta) {
                    if (obj.delta.type === "text_delta" && typeof obj.delta.text === "string") {
                        tokens.push({ content: obj.delta.text });
                    } else if (obj.delta.type === "input_json_delta" && typeof obj.delta.partial_json === "string") {
                        tokens.push({
                            tool_input_delta: { index: obj.index, partial_json: obj.delta.partial_json }
                        });
                    } else if (obj.delta.type === "thinking_delta" && typeof obj.delta.thinking === "string") {
                        tokens.push({
                            thinking_delta: { index: obj.index, text: obj.delta.thinking }
                        });
                    } else if (obj.delta.type === "signature_delta" && typeof obj.delta.signature === "string") {
                        tokens.push({
                            thinking_signature: { index: obj.index, signature: obj.delta.signature }
                        });
                    }
                }
                break;
            case "message_stop":
                tokens.push({ done: true });
                break;
            case "error":
                tokens.push({ error: obj.error && obj.error.message ? obj.error.message : "stream error" });
                break;
            default:
                break;
            }
        } catch (e) {
            // skip unparseable chunks
        }
    }
    return { tokens: tokens, newIndex: searchFrom };
}

function sendStreaming(opts) {
    var endpoint = opts.endpoint;
    var apiKey = opts.apiKey;
    var model = opts.model;
    var maxTokens = opts.maxTokens;
    var tools = opts.tools;
    var onChunk = opts.onChunk;
    var onThinkingChunk = opts.onThinkingChunk;
    var onComplete = opts.onComplete;

    var translated = translateMessages(opts.messages);

    var xhr = new XMLHttpRequest();
    var base = endpoint.replace(/\/+$/, "");
    // Gateways whose base already ends in /v1 (OpenCode Zen/Go) would 404 on
    // /v1/v1/messages. Native Anthropic still uses {origin}/v1/messages.
    var url = /\/v1$/.test(base) ? (base + "/messages") : (base + "/v1/messages");

    xhr.open("POST", url);
    xhr.timeout = 120000;
    setHeaders(xhr, apiKey, endpoint, opts);

    var pollTimer = null;
    var lastParseIndex = 0;
    var accumulatedText = "";
    // Map of content-block index -> entry in accumulatedToolCalls (OpenAI shape)
    var toolCallsByIndex = {};
    var accumulatedToolCalls = [];
    // Per-index thinking blocks; ordered list preserves block order within turn.
    var thinkingBlocksByIndex = {};
    var thinkingBlockOrder = [];
    var accumulatedThinkingText = "";
    var streamDone = false;
    var completeCalled = false;
    var streamError = null;

    function processBuffer() {
        if (streamDone) return;
        var result = parseSSEChunks(xhr.responseText, lastParseIndex);
        lastParseIndex = result.newIndex;
        for (var i = 0; i < result.tokens.length; i++) {
            var tok = result.tokens[i];
            if (tok.done) { streamDone = true; return; }
            if (tok.error) { streamError = tok.error; streamDone = true; return; }
            if (tok.content) {
                accumulatedText += tok.content;
                onChunk(tok.content, accumulatedText);
            }
            if (tok.tool_use_start) {
                var s = tok.tool_use_start;
                var entry = {
                    id: s.id,
                    type: "function",
                    "function": { name: s.name, arguments: "" }
                };
                accumulatedToolCalls.push(entry);
                toolCallsByIndex[s.index] = entry;
            }
            if (tok.tool_input_delta) {
                var d = tok.tool_input_delta;
                var target = toolCallsByIndex[d.index];
                if (target) {
                    target["function"]["arguments"] += d.partial_json;
                }
            }
            if (tok.thinking_start) {
                var ts = tok.thinking_start;
                if (!thinkingBlocksByIndex[ts.index]) {
                    var block = { type: "thinking", thinking: "", signature: "" };
                    thinkingBlocksByIndex[ts.index] = block;
                    thinkingBlockOrder.push(ts.index);
                }
            }
            if (tok.thinking_delta) {
                var td = tok.thinking_delta;
                var tBlock = thinkingBlocksByIndex[td.index];
                if (!tBlock) {
                    tBlock = { type: "thinking", thinking: "", signature: "" };
                    thinkingBlocksByIndex[td.index] = tBlock;
                    thinkingBlockOrder.push(td.index);
                }
                tBlock.thinking += td.text;
                accumulatedThinkingText += td.text;
                if (onThinkingChunk) onThinkingChunk(td.text, accumulatedThinkingText);
            }
            if (tok.thinking_signature) {
                var tss = tok.thinking_signature;
                var sBlock = thinkingBlocksByIndex[tss.index];
                if (sBlock) sBlock.signature = tss.signature;
            }
        }
    }

    function collectThinkingBlocks() {
        var out = [];
        for (var i = 0; i < thinkingBlockOrder.length; i++) {
            var b = thinkingBlocksByIndex[thinkingBlockOrder[i]];
            if (b && b.thinking && b.thinking.length > 0) out.push(b);
        }
        return out;
    }

    function finish(error) {
        if (completeCalled) return;
        completeCalled = true;
        if (pollTimer && pollTimer.running) pollTimer.stop();

        var thinkingBlocks = collectThinkingBlocks();

        if (error) {
            onComplete(accumulatedText, error, null, null);
        } else if (accumulatedToolCalls.length > 0) {
            var assistantMsg = { role: "assistant", content: accumulatedText || null, tool_calls: accumulatedToolCalls, thinkingBlocks: thinkingBlocks };
            onComplete(accumulatedText, null, accumulatedToolCalls, assistantMsg);
        } else if (accumulatedText.length > 0 || thinkingBlocks.length > 0) {
            onComplete(accumulatedText, null, null, { role: "assistant", content: accumulatedText, thinkingBlocks: thinkingBlocks });
        } else {
            // Non-streaming fallback
            try {
                var response = JSON.parse(xhr.responseText);
                if (response.content && response.content.length) {
                    var text = "";
                    var calls = [];
                    var thinks = [];
                    for (var i = 0; i < response.content.length; i++) {
                        var b = response.content[i];
                        if (b.type === "text") text += b.text;
                        else if (b.type === "thinking") {
                            thinks.push({ type: "thinking", thinking: b.thinking || "", signature: b.signature || "" });
                        }
                        else if (b.type === "tool_use") {
                            calls.push({
                                id: b.id,
                                type: "function",
                                "function": { name: b.name, arguments: JSON.stringify(b.input || {}) }
                            });
                        }
                    }
                    if (calls.length > 0) {
                        onComplete(text, null, calls, { role: "assistant", content: text || null, tool_calls: calls, thinkingBlocks: thinks });
                    } else if (text.length > 0 || thinks.length > 0) {
                        onComplete(text, null, null, { role: "assistant", content: text, thinkingBlocks: thinks });
                    } else {
                        onComplete("", i18n("Invalid response format"));
                    }
                } else {
                    onComplete("", i18n("Invalid response format"));
                }
            } catch (e) {
                onComplete("", i18n("Failed to parse response: %1", e.message));
            }
        }
    }

    xhr.ontimeout = function() {
        finish(i18n("Request timed out"));
    };

    xhr.onreadystatechange = function() {
        if (xhr.readyState === 3) {
            if (pollTimer && !pollTimer.running) pollTimer.start();
            processBuffer();
        } else if (xhr.readyState === 4) {
            if (pollTimer && pollTimer.running) pollTimer.stop();
            if (xhr.status === 200) {
                processBuffer();
                finish(streamError);
            } else {
                var errMsg;
                if (xhr.status === 401 || xhr.status === 403) {
                    errMsg = i18n("Authentication failed (HTTP %1) — check your API key", xhr.status);
                } else if (xhr.status === 429) {
                    errMsg = i18n("Rate limited (HTTP 429) — too many requests, try again shortly");
                } else if (xhr.status === 404) {
                    errMsg = i18n("Not found (HTTP 404) — check your API endpoint and model name");
                } else if (xhr.status > 0) {
                    errMsg = i18n("API error %1", xhr.status);
                } else {
                    errMsg = i18n("Request failed (no response) — check your endpoint URL");
                }
                try {
                    var errBody = JSON.parse(xhr.responseText);
                    if (errBody.error && errBody.error.message) {
                        errMsg += ": " + errBody.error.message;
                    }
                } catch (e) {
                    if (xhr.responseText) {
                        errMsg += ": " + xhr.responseText.substring(0, 200);
                    }
                }
                finish(errMsg);
            }
        }
    };

    var body = {
        model: model,
        max_tokens: maxTokens,
        messages: translated.messages,
        stream: true
    };
    var effort = String(opts.reasoningEffort || "").trim().toLowerCase();
    if (!effort || effort === "off") effort = "default";

    var hasAuthoritativeCaps = !!(opts.modelCapabilities
        && !opts.modelCapabilities.isFallback
        && opts.modelCapabilities.reasoning);
    var modelCaps = hasAuthoritativeCaps ? opts.modelCapabilities.reasoning : null;
    var modelLower = String(model || "").toLowerCase();
    var isClaudeModel = modelLower.indexOf("claude") !== -1;
    // Legacy budget-only Claude models (e.g. Haiku 4.5, Sonnet 4.5, Claude 3.7)
    // do not accept adaptive thinking / output_config.effort and use budget_tokens.
    var usesLegacyBudgetOnly = false;
    if (modelCaps) {
        usesLegacyBudgetOnly = modelCaps.usesBudget === true
            && (!Array.isArray(modelCaps.efforts) || modelCaps.efforts.length === 0);
    } else if (/claude-(3-7|sonnet-4-0|opus-4-0|opus-4-1|sonnet-4-5|haiku-4-5)/.test(modelLower)) {
        usesLegacyBudgetOnly = true;
    }

    if (effort === "none") {
        body.thinking = { type: "disabled" };
    } else if (effort !== "default") {
        if (usesLegacyBudgetOnly) {
            var budget = (opts.thinkingBudget && opts.thinkingBudget > 0) ? opts.thinkingBudget : 4096;
            body.thinking = { type: "enabled", budget_tokens: budget };
            body.max_tokens = maxTokens + budget;
        } else {
            body.thinking = { type: "adaptive" };
            if (effort !== "adaptive" && effort !== "auto") {
                body.output_config = { effort: effort };
            }
        }
    } else if (opts.opencodeAuth && !isClaudeModel) {
        // Non-Claude models routed through Anthropic protocol on OpenCode
        // (e.g. Qwen, MiniMax) default to thinking-on; disable on default.
        body.thinking = { type: "disabled" };
    }
    if (translated.system && translated.system.length > 0) {
        body.system = translated.system;
    }
    if (tools && tools.length > 0) {
        body.tools = tools;
    }

    var payload = JSON.stringify(body, null, 2);
    xhr.send(payload);

    var handle = {
        xhr: xhr,
        pollTimer: null,
        processBuffer: processBuffer,
        setPollTimer: function(timer) {
            pollTimer = timer;
            handle.pollTimer = timer;
        }
    };
    return handle;
}
