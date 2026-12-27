#!/usr/bin/env node
/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

// Ad-hoc CLI to test any PlasmaLLM provider preset or custom endpoint directly
// against the real adapter modules (package/contents/ui/adapters/*.js) using
// Node.js — no KDE Plasma, Qt, or full plasmoid install required.
//
// Examples:
//   node scripts/test-provider.mjs --list
//   node scripts/test-provider.mjs --provider "OpenRouter" --dry-run
//   PLASMALLM_API_KEY=... node scripts/test-provider.mjs --provider "OpenRouter" --model openai/gpt-4o-mini --show-headers
//   node scripts/test-provider.mjs --provider "RouterPlus" --adapter anthropic --api-key-env TM_API_KEY --model claude-haiku-4-5 --show-headers
//   node scripts/test-provider.mjs --provider "RouterPlus (decisions)" --api-key-env TM_API_KEY --model typesafe/jev-1.13

import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const ADAPTERS_INDEX = path.join(REPO_ROOT, "package/contents/ui/adapters/index.js");
const TOOL_MANAGER_PATH = path.resolve(REPO_ROOT, "package/contents/ui/toolManager.js");

const ECHO_TOOL_METADATA = {
    name: "plm_echo",
    description: "Echo a short string back to verify tool calling.",
    parameters: {
        type: "object",
        properties: {
            text: { type: "string", description: "The string to echo." }
        },
        required: ["text"]
    }
};

function formatI18n(str) {
    let out = String(str);
    for (let i = 1; i < arguments.length; i++) {
        out = out.split("%" + i).join(String(arguments[i]));
    }
    return out;
}

const SENSITIVE_HEADER_RE = /^(authorization|proxy-authorization|x-api-key|x-goog-api-key|api-key)$/i;

export function redactHeaders(headers, apiKey = "") {
    const out = {};
    const secret = String(apiKey || "").trim();
    for (const [k, rawVal] of Object.entries(headers || {})) {
        let v = String(rawVal);
        if (SENSITIVE_HEADER_RE.test(k)) {
            if (/^bearer\s+/i.test(v)) {
                v = "Bearer <redacted>";
            } else {
                v = "<redacted>";
            }
        } else if (secret.length >= 4 && v.includes(secret)) {
            v = v.split(secret).join("<redacted>");
        }
        out[k] = v;
    }
    return out;
}

function summarizeDryRunResponse(method, url, headers) {
    if (method === "GET") {
        if (url.includes("api.typesafe.ai")) {
            return JSON.stringify({ models: [{ name: "jev-latest" }] });
        }
        return JSON.stringify({ data: [{ id: "dry-run-model" }] });
    }
    if (url.includes("/decisions") || url.includes("/systemone")) {
        return JSON.stringify({
            model: "dry-run-model",
            answers: {
                answer: {
                    type: "choice",
                    choice: "yes",
                    confidence: 1.0,
                    probabilities: { yes: 1.0, no: 0.0, uncertain: 0.0 }
                }
            }
        });
    }
    if (url.includes("/messages") || "anthropic-version" in headers) {
        return [
            "event: content_block_delta",
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}',
            "",
            "event: message_stop",
            'data: {"type":"message_stop"}',
            ""
        ].join("\n");
    }
    if (url.includes("/responses")) {
        return [
            'data: {"type":"response.output_text.delta","delta":"OK"}',
            "",
            'data: {"type":"response.completed"}',
            ""
        ].join("\n");
    }
    if (url.includes(":streamGenerateContent")) {
        return 'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]}}]}\n\n';
    }
    if (url.includes("/interactions")) {
        return 'data: {"event_type":"content.delta","delta":{"type":"text","text":"OK"}}\n\n';
    }
    return [
        'data: {"choices":[{"delta":{"content":"OK"}}]}',
        "",
        "data: [DONE]",
        ""
    ].join("\n");
}

export function createXHRClass({
    dryRun = false,
    timeoutMs = 45000,
    apiKey = "",
    onRequest = null
} = {}) {
    class NodeFetchXHR {
        static UNSENT = 0;
        static OPENED = 1;
        static HEADERS_RECEIVED = 2;
        static LOADING = 3;
        static DONE = 4;

        constructor() {
            this.readyState = NodeFetchXHR.UNSENT;
            this.status = 0;
            this.responseText = "";
            this.timeout = timeoutMs;
            this.onreadystatechange = null;
            this.ontimeout = null;
            this.onerror = null;
            this._method = "GET";
            this._url = "";
            this._headers = {};
            this._controller = null;
            this._aborted = false;
            this._timedOut = false;
        }

        open(method, url) {
            this._method = String(method || "GET").toUpperCase();
            this._url = String(url || "");
            this.readyState = NodeFetchXHR.OPENED;
            if (typeof this.onreadystatechange === "function") {
                this.onreadystatechange();
            }
        }

        setRequestHeader(name, value) {
            this._headers[String(name)] = String(value);
        }

        abort() {
            this._aborted = true;
            if (this._controller) {
                try { this._controller.abort(); } catch (_) {}
            }
        }

        send(body) {
            const reqRecord = {
                method: this._method,
                url: this._url,
                headers: redactHeaders(this._headers, apiKey),
                body: body === undefined || body === null ? null : String(body)
            };
            if (typeof onRequest === "function") {
                onRequest(reqRecord);
            }

            if (dryRun) {
                queueMicrotask(() => {
                    if (this._aborted) return;
                    this.status = 200;
                    this.responseText = summarizeDryRunResponse(this._method, this._url, this._headers);
                    this.readyState = NodeFetchXHR.DONE;
                    if (typeof this.onreadystatechange === "function") {
                        this.onreadystatechange();
                    }
                });
                return;
            }

            const effectiveTimeout = Math.max(1000, timeoutMs || this.timeout || 45000);
            this._controller = new AbortController();
            const timer = setTimeout(() => {
                this._timedOut = true;
                try { this._controller.abort(); } catch (_) {}
            }, effectiveTimeout);

            const fetchOpts = {
                method: this._method,
                headers: { ...this._headers },
                signal: this._controller.signal
            };
            if (body !== undefined && body !== null && this._method !== "GET" && this._method !== "HEAD") {
                fetchOpts.body = body;
            }

            (async () => {
                try {
                    const res = await fetch(this._url, fetchOpts);
                    this.status = res.status;
                    this.readyState = NodeFetchXHR.HEADERS_RECEIVED;
                    if (typeof this.onreadystatechange === "function") {
                        this.onreadystatechange();
                    }

                    if (res.body && typeof res.body.getReader === "function") {
                        const reader = res.body.getReader();
                        const decoder = new TextDecoder("utf-8");
                        while (true) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            if (this._aborted) return;
                            const chunk = decoder.decode(value, { stream: true });
                            if (chunk.length > 0) {
                                this.responseText += chunk;
                                if (this.status >= 200 && this.status < 300) {
                                    this.readyState = NodeFetchXHR.LOADING;
                                    if (typeof this.onreadystatechange === "function") {
                                        this.onreadystatechange();
                                    }
                                }
                            }
                        }
                        const tail = decoder.decode();
                        if (tail.length > 0) {
                            this.responseText += tail;
                        }
                    } else {
                        this.responseText = await res.text();
                    }

                    if (!this._aborted) {
                        this.readyState = NodeFetchXHR.DONE;
                        if (typeof this.onreadystatechange === "function") {
                            this.onreadystatechange();
                        }
                    }
                } catch (err) {
                    if (this._aborted) return;
                    if (this._timedOut) {
                        this.status = 0;
                        if (typeof this.ontimeout === "function") {
                            this.ontimeout();
                        } else {
                            this.readyState = NodeFetchXHR.DONE;
                            if (typeof this.onreadystatechange === "function") {
                                this.onreadystatechange();
                            }
                        }
                    } else {
                        this.status = 0;
                        this.responseText = String(err && err.message ? err.message : err);
                        if (typeof this.onerror === "function") {
                            this.onerror(err);
                        }
                        this.readyState = NodeFetchXHR.DONE;
                        if (typeof this.onreadystatechange === "function") {
                            this.onreadystatechange();
                        }
                    }
                } finally {
                    clearTimeout(timer);
                }
            })();
        }
    }

    return NodeFetchXHR;
}

export function loadAdapters({ XMLHttpRequest, toolTest = false } = {}) {
    const cache = new Map();

    const toolManagerStub = {
        getEnabledToolsMetadata(cfg) {
            if (cfg && cfg.enableEchoTool) {
                return [ECHO_TOOL_METADATA];
            }
            return [];
        }
    };

    function loadModule(absPath) {
        const resolved = path.resolve(absPath);
        if (resolved === TOOL_MANAGER_PATH) {
            return toolManagerStub;
        }
        if (cache.has(resolved)) {
            return cache.get(resolved);
        }

        const raw = fs.readFileSync(resolved, "utf8");
        const dir = path.dirname(resolved);
        const imports = {};
        const cleaned = raw.replace(
            /^\s*\.import\s+"([^"]+)"\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*$/gm,
            (_, relPath, alias) => {
                imports[alias] = loadModule(path.resolve(dir, relPath));
                return "";
            }
        ).replace(/^\s*\.pragma\s+.*$/gm, "");

        const sandbox = {
            console,
            i18n: formatI18n,
            XMLHttpRequest,
            ...imports
        };
        vm.createContext(sandbox);
        cache.set(resolved, sandbox);
        vm.runInContext(cleaned, sandbox, { filename: resolved });
        return sandbox;
    }

    const index = loadModule(ADAPTERS_INDEX);
    const utils = loadModule(path.join(REPO_ROOT, "package/contents/ui/utils.js"));
    return {
        index,
        utils,
        toolTestEnabled: !!toolTest
    };
}

export function listPresets(adaptersIndex) {
    const all = adaptersIndex.getAllPresets() || [];
    const result = [];
    for (const entry of all) {
        if (!entry.url && entry.name === "Custom") continue;
        const ad = adaptersIndex.getAdapter(entry.apiType);
        const rawPreset = (ad && ad.presets || []).find(p => p.name === entry.name) || {};
        result.push({
            apiType: entry.apiType,
            name: entry.name,
            url: entry.url || "",
            usesResponsesAPI: !!rawPreset.usesResponsesAPI
        });
    }
    return result;
}

export function resolvePreset(adaptersIndex, { provider, adapter, endpoint } = {}) {
    const all = listPresets(adaptersIndex);

    if (endpoint) {
        const apiType = adapter || "openai";
        return {
            apiType,
            name: provider || "Custom",
            url: endpoint,
            usesResponsesAPI: false,
            otherMatches: []
        };
    }

    if (!provider) {
        throw new Error("Specify --provider <name> or --endpoint <url> (use --list to see presets).");
    }

    const needle = provider.trim().toLowerCase();
    const matches = all.filter(p => p.name.toLowerCase() === needle);

    if (matches.length === 0) {
        const partial = all.filter(p => p.name.toLowerCase().includes(needle));
        const hint = partial.length > 0
            ? ` Did you mean: ${partial.map(p => `"${p.name}" (${p.apiType})`).join(", ")}?`
            : " Run with --list to see all presets.";
        throw new Error(`Unknown provider preset "${provider}".${hint}`);
    }

    if (adapter) {
        const picked = matches.find(p => p.apiType === adapter);
        if (!picked) {
            throw new Error(
                `Preset "${provider}" is not registered under adapter "${adapter}". ` +
                `Available under: ${matches.map(m => m.apiType).join(", ")}.`
            );
        }
        return { ...picked, otherMatches: matches.filter(m => m.apiType !== adapter) };
    }

    const preferred = matches.find(m => m.apiType === "openai") || matches[0];
    return { ...preferred, otherMatches: matches.filter(m => m !== preferred) };
}

export function parseArgs(argv) {
    const opts = {
        list: false,
        help: false,
        provider: "",
        adapter: "",
        endpoint: "",
        model: "",
        apiKey: "",
        apiKeyEnv: "",
        prompt: "",
        system: "",
        responses: null,
        thinking: "off",
        thinkingBudget: 1024,
        modelOptions: false,
        maxTokens: null,
        temperature: 0.7,
        attribution: true,
        sessionId: "",
        modelsOnly: false,
        skipModels: false,
        listModels: false,
        toolTest: false,
        showHeaders: false,
        dryRun: false,
        timeout: 45
    };

    function nextValue(i, flag) {
        if (i + 1 >= argv.length) {
            throw new Error(`Missing value for ${flag}`);
        }
        return argv[i + 1];
    }

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        switch (arg) {
        case "-h":
        case "--help":
            opts.help = true;
            break;
        case "--list":
            opts.list = true;
            break;
        case "-p":
        case "--provider":
            opts.provider = nextValue(i++, arg);
            break;
        case "-a":
        case "--adapter":
            opts.adapter = nextValue(i++, arg);
            break;
        case "-e":
        case "--endpoint":
            opts.endpoint = nextValue(i++, arg);
            break;
        case "-m":
        case "--model":
            opts.model = nextValue(i++, arg);
            break;
        case "--api-key":
            opts.apiKey = nextValue(i++, arg);
            break;
        case "--api-key-env":
            opts.apiKeyEnv = nextValue(i++, arg);
            break;
        case "--prompt":
            opts.prompt = nextValue(i++, arg);
            break;
        case "--system":
            opts.system = nextValue(i++, arg);
            break;
        case "--responses":
            opts.responses = true;
            break;
        case "--chat":
            opts.responses = false;
            break;
        case "--thinking":
            opts.thinking = nextValue(i++, arg).toLowerCase();
            if (!["off", "low", "medium", "high"].includes(opts.thinking)) {
                throw new Error(`Invalid --thinking level "${opts.thinking}" (use off|low|medium|high).`);
            }
            break;
        case "--thinking-budget": {
            const n = Number(nextValue(i++, arg));
            if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid --thinking-budget "${n}"`);
            opts.thinkingBudget = n;
            break;
        }
        case "--model-options":
            opts.modelOptions = true;
            break;
        case "--max-tokens": {
            const n = Number(nextValue(i++, arg));
            if (!Number.isFinite(n) || n < 1) throw new Error(`Invalid --max-tokens "${n}"`);
            opts.maxTokens = n;
            break;
        }
        case "--temperature": {
            const n = Number(nextValue(i++, arg));
            if (!Number.isFinite(n) || n < 0 || n > 2) throw new Error(`Invalid --temperature "${n}"`);
            opts.temperature = n;
            break;
        }
        case "--attribution":
            opts.attribution = true;
            break;
        case "--no-attribution":
            opts.attribution = false;
            break;
        case "--session-id":
            opts.sessionId = nextValue(i++, arg);
            break;
        case "--models-only":
            opts.modelsOnly = true;
            break;
        case "--skip-models":
            opts.skipModels = true;
            break;
        case "--list-models":
            opts.listModels = true;
            break;
        case "--tool-test":
            opts.toolTest = true;
            break;
        case "--show-headers":
            opts.showHeaders = true;
            break;
        case "--dry-run":
            opts.dryRun = true;
            opts.showHeaders = true;
            break;
        case "--timeout": {
            const n = Number(nextValue(i++, arg));
            if (!Number.isFinite(n) || n < 1) throw new Error(`Invalid --timeout "${n}"`);
            opts.timeout = n;
            break;
        }
        default:
            throw new Error(`Unknown option: ${arg} (use --help for usage)`);
        }
    }

    return opts;
}

function usageText() {
    return `Usage: node scripts/test-provider.mjs [options]

Test a PlasmaLLM provider preset or custom endpoint outside the plasmoid using
the real adapter modules in package/contents/ui/adapters/.

Selection:
  --list                     List all registered presets across all adapters
  -p, --provider <name>      Preset name (case-insensitive, e.g. "RouterPlus")
  -a, --adapter <id>         Adapter id (openai, anthropic, decisions, exa,
                             gemini, gemini_interactions, opencode)
  -e, --endpoint <url>       Custom endpoint URL (overrides preset URL)
  -m, --model <id>           Model id (auto-selects first model from fetchModels if omitted)

Authentication:
  --api-key <key>            API key (or set PLASMALLM_API_KEY)
  --api-key-env <VAR>        Read API key from the named environment variable

Request options:
  --prompt <text>            Prompt or Decisions state (default: short smoke prompt)
  --system <text>            Optional system prompt
  --responses                Force OpenAI Responses API (/v1/responses)
  --chat                     Force OpenAI Chat Completions (/v1/chat/completions)
  --thinking <level>         Reasoning effort: off | low | medium | high (default: off)
  --thinking-budget <n>      Thinking token budget for Anthropic/Gemini (default: 1024)
  --model-options            Send reasoning via model_options (OpenAI chat only)
  --max-tokens <n>           Max output tokens (default: 256, or 1024 with --thinking)
  --temperature <0..1>       Temperature (default: 0.7)
  --attribution              Send app-attribution headers for supported hosts (default)
  --no-attribution           Disable app-attribution headers
  --session-id <id>          Conversation session id (default: generated UUIDv4)
  --tool-test                Advertise a dummy plm_echo tool and verify tool-call parsing

Modes & diagnostics:
  --models-only              Only run fetchModels() and exit
  --skip-models              Skip fetchModels() and run completion directly
  --list-models              Print every returned model id instead of a sample
  --show-headers             Print outgoing method, URL, and redacted headers
  --dry-run                  Print requests without hitting the network (implies --show-headers)
  --timeout <sec>            Per-request timeout in seconds (default: 45)
  -h, --help                 Show this help

Examples:
  node scripts/test-provider.mjs --list
  node scripts/test-provider.mjs --provider "OpenRouter" --dry-run
  node scripts/test-provider.mjs --provider "OpenRouter" --api-key-env OPENROUTER_API_KEY --model openai/gpt-4o-mini --show-headers
`;
}

function resolveApiKey(opts) {
    if (opts.apiKey) return opts.apiKey;
    if (opts.apiKeyEnv) {
        const val = process.env[opts.apiKeyEnv];
        if (!val && !opts.dryRun) {
            throw new Error(`Environment variable ${opts.apiKeyEnv} is empty or unset.`);
        }
        return val || "";
    }
    return process.env.PLASMALLM_API_KEY || "";
}

function callFetchModels(adapter, apiType, endpoint, apiKey, usesResponsesAPI, reqOpts) {
    return new Promise((resolve) => {
        const cb = (err, models, status) => resolve({ err, models, status });
        if (apiType === "openai") {
            adapter.fetchModels(endpoint, apiKey, !!usesResponsesAPI, reqOpts, cb);
        } else {
            adapter.fetchModels(endpoint, apiKey, reqOpts, cb);
        }
    });
}

function callDecisionChat(adapter, opts) {
    return new Promise((resolve) => {
        adapter.sendDecisionChat(opts, (err, verdict) => resolve({ err, verdict }));
    });
}

function callStreaming(adapter, opts, { onChunk, onThinkingChunk } = {}) {
    return new Promise((resolve) => {
        adapter.sendStreaming({
            ...opts,
            onChunk: (delta, acc) => {
                if (onChunk) onChunk(delta, acc);
            },
            onThinkingChunk: (delta, acc) => {
                if (onThinkingChunk) onThinkingChunk(delta, acc);
            },
            onComplete: (text, err, toolCalls, assistantMsg) => {
                resolve({ text, err, toolCalls, assistantMsg });
            }
        });
    });
}

export async function runProbe(opts, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
    const log = (line = "") => io.out(line + "\n");
    const apiKey = resolveApiKey(opts);
    const recordedRequests = [];

    const XMLHttpRequest = createXHRClass({
        dryRun: opts.dryRun,
        timeoutMs: Math.round((opts.timeout || 45) * 1000),
        apiKey,
        onRequest: (rec) => {
            recordedRequests.push(rec);
            if (opts.showHeaders) {
                log(`[request] ${rec.method} ${rec.url}`);
                for (const [k, v] of Object.entries(rec.headers)) {
                    log(`  ${k}: ${v}`);
                }
            }
        }
    });

    const { index, utils } = loadAdapters({ XMLHttpRequest, toolTest: opts.toolTest });

    if (opts.list) {
        const presets = listPresets(index);
        const maxAdapter = Math.max(...presets.map(p => p.apiType.length), 7);
        const maxName = Math.max(...presets.map(p => p.name.length), 8);
        log(`${"ADAPTER".padEnd(maxAdapter)}  ${"PRESET".padEnd(maxName)}  URL`);
        log(`${"-".repeat(maxAdapter)}  ${"-".repeat(maxName)}  ---`);
        for (const p of presets) {
            const flag = p.usesResponsesAPI ? " [responses]" : "";
            log(`${p.apiType.padEnd(maxAdapter)}  ${p.name.padEnd(maxName)}  ${p.url || "(custom)"}${flag}`);
        }
        return { ok: true, requests: recordedRequests };
    }

    const target = resolvePreset(index, {
        provider: opts.provider,
        adapter: opts.adapter,
        endpoint: opts.endpoint
    });

    if (!target.url) {
        throw new Error(`Preset "${target.name}" has no default URL; pass --endpoint <url>.`);
    }

    const adapter = index.getAdapter(target.apiType);
    const usesResponsesAPI = target.apiType === "openai"
        ? (opts.responses !== null ? opts.responses : target.usesResponsesAPI)
        : false;
    const sessionId = opts.sessionId || utils.uuidv4();
    const isDecisions = !!(adapter.capabilities && adapter.capabilities.chatMode === "decisions");

    log(`Provider:    ${target.name}`);
    log(`Adapter:     ${target.apiType}${target.apiType === "openai" ? (usesResponsesAPI ? " (responses)" : " (chat)") : ""}`);
    log(`Endpoint:    ${target.url}`);
    log(`Attribution: ${opts.attribution ? "on" : "off"}`);
    if (opts.dryRun) {
        log(`Mode:        dry-run (no network requests sent)`);
    }
    if (target.otherMatches && target.otherMatches.length > 0) {
        log(`Note:        "${target.name}" also exists under: ${target.otherMatches.map(m => m.apiType).join(", ")} (select with --adapter)`);
    }
    log("");

    let fetchedModels = null;
    if (!opts.skipModels) {
        const t0 = Date.now();
        const res = await callFetchModels(adapter, target.apiType, target.url, apiKey, usesResponsesAPI, {
            providerName: target.name,
            attribution: opts.attribution,
            sessionId
        });
        const elapsed = Date.now() - t0;
        if (res.err) {
            log(`[FAIL] fetchModels (${elapsed} ms): ${res.err}`);
            return { ok: false, stage: "fetchModels", error: res.err, requests: recordedRequests };
        }
        fetchedModels = Array.isArray(res.models) ? res.models : [];
        if (fetchedModels.length === 0) {
            log(`[FAIL] fetchModels (${elapsed} ms): returned 0 models`);
            return { ok: false, stage: "fetchModels", error: "0 models returned", requests: recordedRequests };
        }
        log(`[PASS] fetchModels (${elapsed} ms): ${fetchedModels.length} model(s)`);
        const toShow = opts.listModels ? fetchedModels : fetchedModels.slice(0, 10);
        log(`  models: ${toShow.join(", ")}${!opts.listModels && fetchedModels.length > 10 ? `, ... (+${fetchedModels.length - 10} more)` : ""}`);
        if (opts.modelsOnly) {
            return { ok: true, models: fetchedModels, requests: recordedRequests };
        }
        log("");
    }

    let model = opts.model;
    let modelAutoSelected = false;
    if (!model) {
        if (fetchedModels && fetchedModels.length > 0) {
            model = fetchedModels[0];
            modelAutoSelected = true;
        } else if (opts.dryRun) {
            model = "dry-run-model";
            modelAutoSelected = true;
        } else {
            throw new Error("No --model specified and no models were fetched (pass --model <id>).");
        }
    }
    log(`Model:       ${model}${modelAutoSelected ? " (auto-selected)" : ""}`);

    if (isDecisions) {
        const state = opts.prompt || "Is the sky blue?";
        const t0 = Date.now();
        const res = await callDecisionChat(adapter, {
            endpoint: target.url,
            apiKey,
            model,
            state,
            attribution: opts.attribution
        });
        const elapsed = Date.now() - t0;
        if (res.err) {
            log(`[FAIL] sendDecisionChat (${elapsed} ms): ${res.err}`);
            return { ok: false, stage: "sendDecisionChat", error: res.err, requests: recordedRequests };
        }
        log(`[PASS] sendDecisionChat (${elapsed} ms): choice=${res.verdict.choice}, confidence=${res.verdict.confidence}, model=${res.verdict.model}`);
        return { ok: true, models: fetchedModels, verdict: res.verdict, requests: recordedRequests };
    }

    const defaultPrompt = opts.toolTest
        ? 'Call the plm_echo tool with text="ping".'
        : "Reply with the single word OK.";
    const prompt = opts.prompt || defaultPrompt;
    const messages = [];
    if (opts.system) {
        messages.push({ role: "system", content: opts.system });
    }
    messages.push({ role: "user", content: prompt });

    const tools = opts.toolTest
        ? adapter.buildTools({
            toolsConfig: { enableEchoTool: true },
            usesResponsesAPI,
            endpoint: target.url,
            providerName: target.name,
            model
        })
        : [];

    const maxTokens = opts.maxTokens !== null
        ? opts.maxTokens
        : (opts.thinking !== "off" ? 1024 : 256);

    const t0 = Date.now();
    let firstChunkMs = null;
    let textChunks = 0;
    let thinkingChunks = 0;
    let thinkingText = "";

    const streamRes = await callStreaming(adapter, {
        endpoint: target.url,
        apiKey,
        model,
        messages,
        temperature: Math.round((opts.temperature ?? 0.7) * 100),
        maxTokens,
        reasoningEffort: opts.thinking,
        reasoningModelOptions: opts.modelOptions,
        thinkingBudget: opts.thinking !== "off" ? opts.thinkingBudget : 0,
        usesResponsesAPI,
        providerName: target.name,
        sessionId,
        attribution: opts.attribution,
        tools
    }, {
        onChunk: () => {
            if (firstChunkMs === null) firstChunkMs = Date.now() - t0;
            textChunks++;
        },
        onThinkingChunk: (delta) => {
            if (firstChunkMs === null) firstChunkMs = Date.now() - t0;
            thinkingChunks++;
            thinkingText += delta;
        }
    });
    const elapsed = Date.now() - t0;

    if (streamRes.err) {
        log(`[FAIL] sendStreaming (${elapsed} ms): ${streamRes.err}`);
        return { ok: false, stage: "sendStreaming", error: streamRes.err, requests: recordedRequests };
    }

    const replyText = String(streamRes.text || "").trim();
    const toolCalls = Array.isArray(streamRes.toolCalls) ? streamRes.toolCalls : [];

    if (opts.toolTest && !opts.dryRun && toolCalls.length === 0) {
        log(`[FAIL] sendStreaming (${elapsed} ms): --tool-test expected a tool call, got text only: ${JSON.stringify(replyText.slice(0, 160))}`);
        return { ok: false, stage: "toolTest", error: "no tool call returned", requests: recordedRequests };
    }

    if (replyText.length === 0 && toolCalls.length === 0 && thinkingText.length === 0) {
        log(`[FAIL] sendStreaming (${elapsed} ms): empty response`);
        return { ok: false, stage: "sendStreaming", error: "empty response", requests: recordedRequests };
    }

    const timing = firstChunkMs !== null ? `first chunk ${firstChunkMs} ms, total ${elapsed} ms` : `${elapsed} ms`;
    log(`[PASS] sendStreaming (${timing}, ${textChunks} text chunk(s)${thinkingChunks ? `, ${thinkingChunks} thinking chunk(s)` : ""})`);
    if (thinkingText.length > 0) {
        const preview = thinkingText.trim().replace(/\s+/g, " ");
        log(`  thinking: ${preview.length > 160 ? preview.slice(0, 160) + "..." : preview}`);
    }
    if (replyText.length > 0) {
        const preview = replyText.replace(/\s+/g, " ");
        log(`  response: ${preview.length > 240 ? preview.slice(0, 240) + "..." : preview}`);
    }
    if (toolCalls.length > 0) {
        log(`  tool_calls: ${JSON.stringify(toolCalls.map(tc => ({
            name: tc["function"] && tc["function"].name,
            arguments: tc["function"] && tc["function"].arguments
        })))}`);
    }

    return {
        ok: true,
        models: fetchedModels,
        text: replyText,
        thinking: thinkingText,
        toolCalls,
        requests: recordedRequests
    };
}

async function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        process.exit(2);
    }

    if (opts.help) {
        process.stdout.write(usageText());
        process.exit(0);
    }

    try {
        const res = await runProbe(opts);
        process.exit(res.ok ? 0 : 1);
    } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        process.exit(1);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    main();
}
