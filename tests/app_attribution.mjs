#!/usr/bin/env node
/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/
// Unit tests for app-attribution headers across all registered providers
// (OpenRouter, TrustedRouter, RouterPlus, Poe, AITunnel, Cerebras, Cohere, Exa)
// and transports (openai_chat.js, openai_responses.js, anthropic.js, exa.js,
// search_adapters/exa.js, tools/WebSearch.js, commandValidator.js,
// sttAdapters/openai_transcriptions.js) plus per-profile storage in profiles.js
// (TTS attribution is covered in tests/tts.mjs).
// Strips `.import` lines and injects a stubbed XMLHttpRequest so request headers
// can be inspected.
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
function i18n() {
    let s = String(arguments[0]);
    for (let i = 1; i < arguments.length; i++) {
        s = s.split("%" + i).join(String(arguments[i]));
    }
    return s;
}

const REFERRER = "https://github.com/joshuaeroman/plasmallm";
const APP_TITLE = "PlasmaLLM";
const APP_SLUG = "plasmallm";
const ALL_ATTR_HEADERS = [
    "HTTP-Referer",
    "X-OpenRouter-Title",
    "X-Title",
    "X-Cerebras-3rd-Party-Integration",
    "X-Client-Name",
    "x-exa-integration"
];

function loadUtils() {
    const sandbox = { console: { log() {}, warn() {}, error() {} } };
    vm.createContext(sandbox);
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, "../package/contents/ui/utils.js"), "utf8"),
        sandbox
    );
    return sandbox;
}

function loadStrategy(file) {
    const raw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/adapters/", file),
        "utf8"
    );
    const src = raw.replace(/^\.import .*$/gm, "");
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        i18n,
        XMLHttpRequest: null,
        Utils: loadUtils()
    };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return sandbox;
}

function assertNoAttributionHeaders(headers, label) {
    for (const h of ALL_ATTR_HEADERS) {
        ok(!(h in headers), `${label}: no ${h}`);
    }
}

const Chat = loadStrategy("openai_chat.js");
const Responses = loadStrategy("openai_responses.js");

// --- utils.js matcher semantics ------------------------------------------------
{
    const U = Chat.Utils;
    eq(U.hostOf("https://OpenRouter.AI/api/v1"), "openrouter.ai", "hostOf lowercases");
    eq(U.hostOf("https://api.poe.com:443/v1"), "api.poe.com", "hostOf strips explicit port");
    eq(U.hostOf("http://[::1]:8080/v1"), "[::1]", "hostOf preserves IPv6 literal");
    eq(U.hostOf("not a url"), "", "hostOf empty on garbage");
    eq(U.hostOf("https://evil.com@.exa.ai/v1"), "", "hostOf rejects @ userinfo (.exa.ai spoof)");
    eq(U.hostOf("https://evil.com@.openrouter.ai/v1"), "", "hostOf rejects @ userinfo (.openrouter.ai spoof)");
    eq(U.hostOf("https://openrouter.ai@evil.com/v1"), "", "hostOf rejects @ userinfo (prefix spoof)");
    eq(U.attributionHeadersFor({ attribution: true }, "https://evil.com@.exa.ai/v1"), null, "userinfo spoof gets no exa attribution");
    eq(U.attributionHeadersFor({ attribution: true }, "https://evil.com@.openrouter.ai/v1"), null, "userinfo spoof gets no openrouter attribution");
    eq(U.attributionHeadersFor({ attribution: true }, "https://openrouter.ai@evil.com/v1"), null, "userinfo prefix spoof gets no openrouter attribution");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://evil.com@.openrouter.ai/v1"), null, "userinfo spoof + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://user:pass@internal.local/v1"), null, "userinfo URL + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "not a url"), null, "malformed URL + providerName OpenRouter stays off");
    eq(U.hostOf("https://evil.com\\.openrouter.ai/v1"), "", "hostOf rejects backslash in authority (.openrouter.ai spoof)");
    eq(U.hostOf("https://evil.com\\.exa.ai/v1"), "", "hostOf rejects backslash in authority (.exa.ai spoof)");
    eq(U.attributionHeadersFor({ attribution: true }, "https://evil.com\\.openrouter.ai/v1"), null, "backslash spoof gets no openrouter attribution");
    eq(U.attributionHeadersFor({ attribution: true }, "https://evil.com\\.exa.ai/v1"), null, "backslash spoof gets no exa attribution");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://evil.com\\.openrouter.ai/v1"), null, "backslash spoof + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "  https://openrouter.ai/api/v1"), null, "leading-whitespace URL + providerName OpenRouter stays off");
    eq(U.hostOf("https://openrouter.ai:foo/api/v1"), "", "hostOf rejects non-numeric port");
    eq(U.hostOf("https://[2001:db8::1]extra:8080/v1"), "", "hostOf rejects malformed IPv6 authority");
    eq(U.hostOf("https://openrouter.ai\t/api/v1"), "", "hostOf rejects tab in authority");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://openrouter.ai:foo/api/v1"), null, "non-numeric port + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://[2001:db8::1]extra:8080/v1"), null, "malformed IPv6 + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://openrouter.ai\t/api/v1"), null, "tab in authority + providerName OpenRouter stays off");
    eq(U.hostOf("https://openrouter.ai\x7f/v1"), "", "hostOf rejects ASCII DEL in authority");
    eq(U.hostOf("https://evil.com%2f.openrouter.ai/v1"), "", "hostOf rejects percent-escape in authority (.openrouter.ai)");
    eq(U.hostOf("https://evil.com%2f.exa.ai/v1"), "", "hostOf rejects percent-escape in authority (.exa.ai)");
    eq(U.hostOf("https://openrouter.ai:/v1"), "", "hostOf rejects empty port");
    eq(U.hostOf("https://openrouter.ai:70000/v1"), "", "hostOf rejects out-of-range port (>65535)");
    eq(U.hostOf("https://openrouter.ai:999999/v1"), "", "hostOf rejects 6-digit port");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://evil.com%2f.openrouter.ai/v1"), null, "percent-escape spoof + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "https://openrouter.ai:70000/v1"), null, "out-of-range port + providerName OpenRouter stays off");
    eq(U.attributionHeadersFor({ attribution: true, providerName: "OpenRouter" }, "   ")["X-OpenRouter-Title"], APP_TITLE, "whitespace-only endpoint treated as empty for providerName fallback");
    eq(U.isOpenRouterHost("openrouter.ai"), true, "host: bare domain");
    eq(U.isOpenRouterHost("www.openrouter.ai"), true, "host: www subdomain");
    eq(U.isOpenRouterHost("api.openrouter.ai"), true, "host: api subdomain");
    eq(U.isOpenRouterHost("notopenrouter.ai"), false, "host: suffix must be a dot");
    eq(U.isOpenRouterHost("openrouter.ai.evil.com"), false, "host: no trailing match");
    eq(U.isOpenRouterHost(""), false, "host: empty");
    eq(U.isOpenRouterEndpoint("https://www.openrouter.ai/api/v1"), true, "endpoint: subdomain");
    eq(U.isOpenRouterEndpoint("http://openrouter.ai/api/v1"), true, "endpoint: bare");
    eq(U.isOpenRouterEndpoint("https://api.openai.com/v1"), false, "endpoint: openai");
    eq(U.isOpenRouterProvider("OpenRouter", "https://gw.example/v1"), true, "provider: name match");
    eq(U.isOpenRouterProvider("openrouter", ""), true, "provider: case-insensitive name");
    eq(U.isOpenRouterProvider("Groq", "https://api.groq.com/v1"), false, "provider: no match");
    eq(U.isOpenRouterProvider("", "https://openrouter.ai/api/v1"), true, "provider: endpoint fallback");
}

function makeXhr() {
    return {
        requestHeaders: {},
        setRequestHeader(k, v) { this.requestHeaders[k] = String(v); }
    };
}

// --- utils.js attributionHeadersFor / applyAppAttribution ----------------------
{
    const U = Chat.Utils;
    const xhr = makeXhr();
    U.applyAppAttribution(xhr, { attribution: true, providerName: "OpenRouter" }, "https://gw.example/v1");
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "helper: name-based apply");
    eq(xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "helper: title apply");

    const xhr2 = makeXhr();
    U.applyAppAttribution(xhr2, { attribution: true }, "https://openrouter.ai/api/v1");
    eq(xhr2.requestHeaders["HTTP-Referer"], REFERRER, "helper: endpoint-based apply");

    const xhr3 = makeXhr();
    U.applyAppAttribution(xhr3, null, "https://openrouter.ai/api/v1");
    assertNoAttributionHeaders(xhr3.requestHeaders, "helper: null opts stays off");

    const xhr4 = makeXhr();
    U.applyAppAttribution(xhr4, { attribution: true }, "https://api.openai.com/v1");
    assertNoAttributionHeaders(xhr4.requestHeaders, "helper: non-attributed provider stays off");

    // Host match takes precedence over stale/conflicting providerName.
    const xhr5 = makeXhr();
    U.applyAppAttribution(xhr5, { attribution: true, providerName: "OpenRouter" }, "https://api.trustedrouter.com/v1");
    eq(xhr5.requestHeaders["HTTP-Referer"], REFERRER, "helper: host wins over stale providerName (referer)");
    eq(xhr5.requestHeaders["X-Title"], APP_TITLE, "helper: host wins over stale providerName (X-Title)");
    ok(!("X-OpenRouter-Title" in xhr5.requestHeaders), "helper: stale OpenRouter name does not emit X-OpenRouter-Title");

    // Non-boolean truthy attribution values must NOT enable headers (strict === true).
    eq(U.attributionHeadersFor({ attribution: "true" }, "https://openrouter.ai/api/v1"), null, "strict boolean: string 'true' rejected");
    eq(U.attributionHeadersFor({ attribution: "false" }, "https://openrouter.ai/api/v1"), null, "strict boolean: string 'false' rejected");
    eq(U.attributionHeadersFor({ attribution: 1 }, "https://api.poe.com/v1"), null, "strict boolean: number 1 rejected");
    eq(U.attributionHeadersFor({ attribution: {} }, "https://api.exa.ai"), null, "strict boolean: object rejected");

    // Intentional OpenRouter custom-proxy fallback: providerName "OpenRouter"
    // attributes unattributed hosts (e.g. a custom proxy), while known
    // attributed hosts (e.g. TrustedRouter above) win in the host pass.
    const xhrProxy = makeXhr();
    U.applyAppAttribution(xhrProxy, { attribution: true, providerName: "OpenRouter" }, "https://api.openai.com/v1");
    eq(xhrProxy.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "helper: providerName fallback applies on unattributed host");
}

// --- All 8 registered providers across chat & responses strategies -------------
const PROVIDER_CASES = [
    {
        id: "openrouter",
        endpoint: "https://openrouter.ai/api/v1",
        expected: { "HTTP-Referer": REFERRER, "X-OpenRouter-Title": APP_TITLE }
    },
    {
        id: "trustedrouter",
        endpoint: "https://api.trustedrouter.com/v1",
        expected: { "HTTP-Referer": REFERRER, "X-Title": APP_TITLE }
    },
    {
        id: "routerplus",
        endpoint: "https://api.routerplus.com/v1",
        expected: { "HTTP-Referer": REFERRER, "X-Title": APP_TITLE }
    },
    {
        id: "poe",
        endpoint: "https://api.poe.com/v1",
        expected: { "HTTP-Referer": REFERRER, "X-Title": APP_TITLE }
    },
    {
        id: "aitunnel",
        endpoint: "https://api.aitunnel.ru/v1",
        expected: { "HTTP-Referer": REFERRER, "X-Title": APP_TITLE }
    },
    {
        id: "cerebras",
        endpoint: "https://api.cerebras.ai/v1",
        expected: { "X-Cerebras-3rd-Party-Integration": APP_SLUG }
    },
    {
        id: "cohere-ai",
        endpoint: "https://api.cohere.ai/compatibility/v1",
        expected: { "X-Client-Name": APP_TITLE }
    },
    {
        id: "cohere-com",
        endpoint: "https://api.cohere.com/compatibility/v1",
        expected: { "X-Client-Name": APP_TITLE }
    },
    {
        id: "exa",
        endpoint: "https://api.exa.ai",
        expected: { "x-exa-integration": APP_SLUG }
    }
];

for (const [stratName, S] of [["chat", Chat], ["responses", Responses]]) {
    for (const tc of PROVIDER_CASES) {
        const on = makeXhr();
        S.setHeaders(on, "k", tc.endpoint, { attribution: true });
        for (const h of ALL_ATTR_HEADERS) {
            if (h in tc.expected) {
                eq(on.requestHeaders[h], tc.expected[h], `${stratName}/${tc.id}: ${h}`);
            } else {
                ok(!(h in on.requestHeaders), `${stratName}/${tc.id}: no unexpected ${h}`);
            }
        }

        const off = makeXhr();
        S.setHeaders(off, "k", tc.endpoint, { attribution: false });
        assertNoAttributionHeaders(off.requestHeaders, `${stratName}/${tc.id}: opt-out`);

        const missing = makeXhr();
        S.setHeaders(missing, "k", tc.endpoint, {});
        assertNoAttributionHeaders(missing.requestHeaders, `${stratName}/${tc.id}: missing key`);

        const none = makeXhr();
        S.setHeaders(none, "k", tc.endpoint, null);
        assertNoAttributionHeaders(none.requestHeaders, `${stratName}/${tc.id}: null opts`);
    }
}

// --- chat strategy: setHeaders ------------------------------------------------
{
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://openrouter.ai/api/v1",
        { sessionId: "s1", attribution: true });
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "chat: referer on openrouter endpoint");
    eq(xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "chat: title on openrouter endpoint");
    eq(xhr.requestHeaders["x-session-id"], "s1", "chat: session affinity kept");
}

{
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://openrouter.ai/api/v1",
        { sessionId: "s1", attribution: false });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "chat: opt-out skips referer");
    ok(!("X-OpenRouter-Title" in xhr.requestHeaders), "chat: opt-out skips title");
}

{
    // A missing attribution key must not enable headers: a call site that
    // forgets to wire the setting stays header-free (opt-out safety).
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://openrouter.ai/api/v1", { sessionId: "s1" });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "chat: missing attribution key stays off");
    eq(xhr.requestHeaders["x-session-id"], "s1", "chat: session affinity unaffected");
}

{
    // Legacy callers with no opts object cannot carry the preference —
    // headers stay off.
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://openrouter.ai/api/v1", null);
    ok(!("HTTP-Referer" in xhr.requestHeaders), "chat: null opts (legacy) sends nothing");
}

{
    // Provider name detection even when endpoint is a gateway URL.
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://gw.example/v1",
        { providerName: "OpenRouter", attribution: true });
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "chat: provider-based detection");
}

{
    // Case-insensitive provider match.
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://gw.example/v1",
        { providerName: "openrouter", attribution: true });
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "chat: case-insensitive provider");
}

{
    // Subdomain endpoints attributed when opted in.
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://www.openrouter.ai/api/v1", { attribution: true });
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "chat: subdomain attributed");
}

{
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "https://api.openai.com/v1",
        { sessionId: "s1", attribution: true });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "chat: no attribution on OpenAI");
    ok(!("X-OpenRouter-Title" in xhr.requestHeaders), "chat: no title on OpenAI");
}

{
    const xhr = makeXhr();
    Chat.setHeaders(xhr, "k", "http://localhost:11434/v1", { attribution: true });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "chat: no attribution on Ollama");
}

// --- responses strategy: setHeaders -------------------------------------------
{
    const xhr = makeXhr();
    Responses.setHeaders(xhr, "k", "https://openrouter.ai/api/v1",
        { sessionId: "s2", attribution: true });
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "responses: referer on openrouter");
    eq(xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "responses: title on openrouter");
    eq(xhr.requestHeaders["x-session-id"], "s2", "responses: session affinity kept");
}

{
    const xhr = makeXhr();
    Responses.setHeaders(xhr, "k", "https://openrouter.ai/api/v1", { attribution: false });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "responses: opt-out skips referer");
    ok(!("X-OpenRouter-Title" in xhr.requestHeaders), "responses: opt-out skips title");
}

{
    // Missing key stays off, matching the chat strategy.
    const xhr = makeXhr();
    Responses.setHeaders(xhr, "k", "https://openrouter.ai/api/v1", { providerName: "OpenRouter" });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "responses: missing attribution key stays off");
}

{
    const xhr = makeXhr();
    Responses.setHeaders(xhr, "k", "https://api.groq.com/openai/v1",
        { providerName: "Groq", attribution: true });
    ok(!("HTTP-Referer" in xhr.requestHeaders), "responses: no attribution on Groq");
}

// --- chat strategy: fetchModels (GET /models) ----------------------------------
// The adapter constructs its own XMLHttpRequest inside the vm, so use a
// module-level responder shared by every instance (decisions_adapter pattern)
// and track the most recent instance.
let responder = null;
function HarnessXHR() {
    const self = this;
    HarnessXHR.lastInstance = this;
    this.readyState = 0;
    this.status = 0;
    this.responseText = "";
    this.timeout = 0;
    this.requestHeaders = {};
    this.url = "";
    this.method = "";
    this.open = function (method, url) { self.method = method; self.url = url; };
    this.setRequestHeader = function (k, v) { self.requestHeaders[k] = String(v); };
    this.abort = function () {};
    this.send = function () { if (responder) responder(self); };
}
HarnessXHR.DONE = 4;
Chat.XMLHttpRequest = HarnessXHR;

function chatFetchOnce(endpoint, opts) {
    let out = null;
    responder = function (xhr) {
        xhr.status = 200;
        xhr.responseText = JSON.stringify({ data: [{ id: "m1" }] });
        xhr.readyState = 4;
        if (xhr.onreadystatechange) xhr.onreadystatechange();
    };
    Chat.fetchModels(endpoint, "k", opts, function (err, models) {
        out = { err: err, models: models };
    });
    return { out: out, xhr: HarnessXHR.lastInstance };
}

{
    const r = chatFetchOnce("https://openrouter.ai/api/v1",
        { providerName: "OpenRouter", attribution: true });
    eq(r.out.models, ["m1"], "chat fetchModels parses list");
    eq(r.xhr.url, "https://openrouter.ai/api/v1/models", "chat fetchModels url");
    eq(r.xhr.requestHeaders["HTTP-Referer"], REFERRER, "chat fetchModels: referer sent");
    eq(r.xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "chat fetchModels: title sent");
}

{
    // Missing attribution key stays off, even on OpenRouter.
    const r = chatFetchOnce("https://openrouter.ai/api/v1", { providerName: "OpenRouter" });
    ok(!("HTTP-Referer" in r.xhr.requestHeaders), "chat fetchModels: missing key stays off");
}

{
    const r = chatFetchOnce("https://openrouter.ai/api/v1", { attribution: false });
    ok(!("HTTP-Referer" in r.xhr.requestHeaders), "chat fetchModels: opt-out respected");
}

{
    const r = chatFetchOnce("https://api.openai.com/v1", { providerName: "OpenAI" });
    ok(!("HTTP-Referer" in r.xhr.requestHeaders), "chat fetchModels: no attribution on OpenAI");
}

// --- responses strategy: fetchModels (GET /models) ------------------------------
let responsesResponder = null;
function ResponsesXML() {
    const self = this;
    ResponsesXML.lastInstance = this;
    this.readyState = 0;
    this.status = 0;
    this.responseText = "";
    this.timeout = 0;
    this.requestHeaders = {};
    this.url = "";
    this.method = "";
    this.open = function (method, url) { self.method = method; self.url = url; };
    this.setRequestHeader = function (k, v) { self.requestHeaders[k] = String(v); };
    this.abort = function () {};
    this.send = function () { if (responsesResponder) responsesResponder(self); };
}
ResponsesXML.DONE = 4;
Responses.XMLHttpRequest = ResponsesXML;

function responsesFetchOnce(endpoint, opts) {
    let out = null;
    responsesResponder = function (xhr) {
        xhr.status = 200;
        xhr.responseText = JSON.stringify({ data: [{ id: "r1" }] });
        xhr.readyState = 4;
        if (xhr.onreadystatechange) xhr.onreadystatechange();
    };
    Responses.fetchModels(endpoint, "k", opts, function (err, models) {
        out = { err: err, models: models };
    });
    return { out: out, xhr: ResponsesXML.lastInstance };
}
ResponsesXML.lastInstance = null;

{
    const r = responsesFetchOnce("https://openrouter.ai/api/v1",
        { providerName: "OpenRouter", attribution: true });
    eq(r.out.models, ["r1"], "responses fetchModels parses list");
    eq(r.xhr.requestHeaders["HTTP-Referer"], REFERRER, "responses fetchModels: referer sent");
    eq(r.xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "responses fetchModels: title sent");
}

{
    const r = responsesFetchOnce("https://openrouter.ai/api/v1", { attribution: false });
    ok(!("HTTP-Referer" in r.xhr.requestHeaders), "responses fetchModels: opt-out respected");
}

// --- openai.js dispatcher: opts forwarded to strategies -------------------------
{
    const raw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/adapters/openai.js"),
        "utf8"
    );
    const sandbox = { console: { log() {}, warn() {}, error() {} } };
    vm.createContext(sandbox);
    const calls = { chat: [], responses: [] };
    sandbox.Chat = {
        fetchModels: function (endpoint, apiKey, opts, cb) {
            calls.chat.push({ endpoint: endpoint, opts: opts });
            cb(null, ["chat-model"], 200);
        }
    };
    sandbox.Responses = {
        fetchModels: function (endpoint, apiKey, opts, cb) {
            calls.responses.push({ endpoint: endpoint, opts: opts });
            cb(null, ["responses-model"], 200);
        }
    };
    vm.runInContext(raw.replace(/^\.import .*$/gm, ""), sandbox);
    const AD = sandbox;

    let out = null;
    AD.fetchModels("https://openrouter.ai/api/v1", "k", true, { attribution: true }, function (e, m) { out = m; });
    eq(out, ["responses-model"], "dispatcher: responses path");
    eq(calls.responses[0].opts.attribution, true, "dispatcher: opts forwarded to Responses");

    out = null;
    AD.fetchModels("https://openrouter.ai/api/v1", "k", false, { attribution: true }, function (e, m) { out = m; });
    eq(out, ["chat-model"], "dispatcher: chat path");
    eq(calls.chat[0].opts.attribution, true, "dispatcher: opts forwarded to Chat");

    // Legacy 4-arg form (opts era callers): no opts, callback as 4th arg.
    out = null;
    AD.fetchModels("https://api.openai.com/v1", "k", false, function (e, m) { out = m; });
    eq(out, ["chat-model"], "dispatcher: legacy form");
    eq(calls.chat[1].opts, null, "dispatcher: legacy form has null opts");
}

// --- decisions transport: commandValidator.js postJson -------------------------
// commandValidator.js imports utils.js; strip `.import` lines and wire the
// real utils.js helpers in.
const validatorSandbox = {
    console: { log() {}, warn() {}, error() {} },
    i18n,
    XMLHttpRequest: null,
    Utils: loadUtils()
};
vm.createContext(validatorSandbox);
vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../package/contents/ui/commandValidator.js"), "utf8")
        .replace(/^\.import .*$/gm, ""),
    validatorSandbox
);
const CV = validatorSandbox;
let validatorResponder = null;
function ValidatorXHR() {
    const self = this;
    ValidatorXHR.lastInstance = this;
    this.readyState = 0;
    this.status = 0;
    this.responseText = "";
    this.timeout = 0;
    this.requestHeaders = {};
    this.url = "";
    this.method = "";
    this.open = function (method, url) { self.method = method; self.url = url; };
    this.setRequestHeader = function (k, v) { self.requestHeaders[k] = String(v); };
    this.abort = function () {};
    this.send = function (body) {
        self.sentBody = body;
        if (validatorResponder) validatorResponder(self);
    };
}
ValidatorXHR.DONE = 4;
validatorSandbox.XMLHttpRequest = ValidatorXHR;

function postJsonOnce(url, opts) {
    let out = null;
    validatorResponder = function (xhr) {
        xhr.status = 200;
        xhr.responseText = JSON.stringify({});
        xhr.readyState = 4;
        if (xhr.onreadystatechange) xhr.onreadystatechange();
    };
    if (opts === undefined) {
        // Legacy 4-arg form: postJson(url, key, payload, callback).
        CV.postJson(url, "k", {}, function (err) { out = err; });
    } else {
        CV.postJson(url, "k", {}, opts, function (err) { out = err; });
    }
    return { out: out, xhr: ValidatorXHR.lastInstance };
}

{
    // Unified story: a caller without an opts object cannot carry the
    // preference, so headers stay off (same as the chat/responses setHeaders).
    const r = postJsonOnce("https://openrouter.ai/api/alpha/decisions");
    eq(r.out, null, "postJson legacy form succeeds");
    ok(!("HTTP-Referer" in r.xhr.requestHeaders), "postJson: legacy form sends no referer");
    ok(!("X-OpenRouter-Title" in r.xhr.requestHeaders), "postJson: legacy form sends no title");
}

{
    // Strict rule: attribution requires an explicit true.
    const r = postJsonOnce("https://openrouter.ai/api/alpha/decisions", { attribution: undefined });
    ok(!("HTTP-Referer" in r.xhr.requestHeaders), "postJson: missing key stays off");
}

{
    const r = postJsonOnce("https://openrouter.ai/api/alpha/decisions", { attribution: true });
    eq(r.xhr.requestHeaders["HTTP-Referer"], REFERRER, "postJson: attribution on when true");
    eq(r.xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "postJson: title when true");
}

{
    const r = postJsonOnce("https://api.routerplus.com/v1/decisions", { attribution: true });
    eq(r.xhr.requestHeaders["HTTP-Referer"], REFERRER, "postJson: routerplus referer when true");
    eq(r.xhr.requestHeaders["X-Title"], APP_TITLE, "postJson: routerplus X-Title when true");
    ok(!("X-OpenRouter-Title" in r.xhr.requestHeaders), "postJson: routerplus omits X-OpenRouter-Title");

    const rOff = postJsonOnce("https://api.routerplus.com/v1/decisions", { attribution: false });
    assertNoAttributionHeaders(rOff.xhr.requestHeaders, "postJson: routerplus opt-out");
}

// --- Anthropic adapter: setHeaders attribution ---------------------------------
{
    const Anthropic = loadStrategy("anthropic.js");

    const on = makeXhr();
    Anthropic.setHeaders(on, "k", "https://api.routerplus.com", { attribution: true });
    eq(on.requestHeaders["HTTP-Referer"], REFERRER, "anthropic: routerplus referer");
    eq(on.requestHeaders["X-Title"], APP_TITLE, "anthropic: routerplus X-Title");
    ok(!("X-OpenRouter-Title" in on.requestHeaders), "anthropic: routerplus omits X-OpenRouter-Title");

    const off = makeXhr();
    Anthropic.setHeaders(off, "k", "https://api.routerplus.com", { attribution: false });
    assertNoAttributionHeaders(off.requestHeaders, "anthropic: routerplus opt-out");

    const missing = makeXhr();
    Anthropic.setHeaders(missing, "k", "https://api.routerplus.com", {});
    assertNoAttributionHeaders(missing.requestHeaders, "anthropic: routerplus missing key stays off");

    const nativeAnthropic = makeXhr();
    Anthropic.setHeaders(nativeAnthropic, "k", "https://api.anthropic.com", { attribution: true });
    assertNoAttributionHeaders(nativeAnthropic.requestHeaders, "anthropic: native api.anthropic.com stays unattributed");

    const commandCode = makeXhr();
    Anthropic.setHeaders(commandCode, "k", "https://api.commandcode.ai/provider/v1", { attribution: true });
    assertNoAttributionHeaders(commandCode.requestHeaders, "anthropic: commandcode stays unattributed");
}

// --- STT: sttAdapters/openai_transcriptions.js setHeaders ----------------------
{
    const raw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/sttAdapters/openai_transcriptions.js"),
        "utf8"
    );
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        i18n,
        XMLHttpRequest: null,
        Utils: loadUtils()
    };
    vm.createContext(sandbox);
    vm.runInContext(raw.replace(/^\.import .*$/gm, ""), sandbox);
    const STT = sandbox;

    const xhr = makeXhr();
    STT.setHeaders(xhr, "k", "https://openrouter.ai/api/v1", { attribution: true });
    eq(xhr.requestHeaders["HTTP-Referer"], REFERRER, "stt: referer on openrouter");
    eq(xhr.requestHeaders["X-OpenRouter-Title"], APP_TITLE, "stt: title on openrouter");

    const xhr2 = makeXhr();
    STT.setHeaders(xhr2, "k", "https://openrouter.ai/api/v1", { attribution: false });
    assertNoAttributionHeaders(xhr2.requestHeaders, "stt: openrouter opt-out");

    const xhr3 = makeXhr();
    STT.setHeaders(xhr3, "k", "https://openrouter.ai/api/v1");
    assertNoAttributionHeaders(xhr3.requestHeaders, "stt: null opts sends nothing (model listing)");

    const xhr4 = makeXhr();
    STT.setHeaders(xhr4, "k", "https://api.openai.com/v1", { attribution: true });
    assertNoAttributionHeaders(xhr4.requestHeaders, "stt: no attribution on OpenAI");

    // Provider name detection: custom gateway + sttProviderName "OpenRouter".
    const xhr5 = makeXhr();
    STT.setHeaders(xhr5, "k", "https://gw.example/v1",
        { providerName: "OpenRouter", attribution: true });
    eq(xhr5.requestHeaders["HTTP-Referer"], REFERRER, "stt: provider-name detection");

    const xhr6 = makeXhr();
    STT.setHeaders(xhr6, "k", "https://gw.example/v1", { attribution: true });
    assertNoAttributionHeaders(xhr6.requestHeaders, "stt: custom gateway without name stays off");

    const xhrTr = makeXhr();
    STT.setHeaders(xhrTr, "k", "https://api.trustedrouter.com/v1", { attribution: true });
    eq(xhrTr.requestHeaders["HTTP-Referer"], REFERRER, "stt: referer on trustedrouter");
    eq(xhrTr.requestHeaders["X-Title"], APP_TITLE, "stt: title on trustedrouter");
    ok(!("X-OpenRouter-Title" in xhrTr.requestHeaders), "stt: no OpenRouter title on trustedrouter");

    const xhrTrOff = makeXhr();
    STT.setHeaders(xhrTrOff, "k", "https://api.trustedrouter.com/v1", { attribution: false });
    assertNoAttributionHeaders(xhrTrOff.requestHeaders, "stt: trustedrouter opt-out");

    // STT fetchModels calls setHeaders without opts and stays unattributed.
    const sttFetchRequests = [];
    function SttFetchXHR() {
        this.requestHeaders = {};
        this.open = function (m, u) { this.method = m; this.url = u; };
        this.setRequestHeader = function (k, v) { this.requestHeaders[k] = String(v); };
        this.send = function () {
            sttFetchRequests.push({ url: this.url, headers: this.requestHeaders });
            this.readyState = 4;
            this.status = 200;
            this.responseText = JSON.stringify({ data: [{ id: "whisper-1" }] });
            if (this.onreadystatechange) this.onreadystatechange();
        };
    }
    SttFetchXHR.DONE = 4;
    sandbox.XMLHttpRequest = SttFetchXHR;
    let sttFetched = null;
    STT.fetchModels("https://openrouter.ai/api/v1", "k", (err, models) => {
        sttFetched = { err, models };
    });
    eq(sttFetched.err, null, "stt fetchModels: succeeds");
    ok(sttFetchRequests.length >= 1, "stt fetchModels: issued request");
    for (const req of sttFetchRequests) {
        assertNoAttributionHeaders(req.headers, "stt fetchModels unattributed: " + req.url);
    }
}

// --- Exa chat adapter (adapters/exa.js -> Chat.sendStreaming) ------------------
{
    const exaRaw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/adapters/exa.js"),
        "utf8"
    );
    const captured = [];
    const exaSandbox = {
        console: { log() {}, warn() {}, error() {} },
        Chat: {
            buildContentArray: Chat.buildContentArray,
            sendStreaming: function (opts) {
                captured.push(opts);
                const xhr = makeXhr();
                Chat.setHeaders(xhr, opts.apiKey, opts.endpoint, opts);
                return xhr;
            }
        }
    };
    vm.createContext(exaSandbox);
    vm.runInContext(exaRaw.replace(/^\.import .*$/gm, ""), exaSandbox);

    const onXhr = exaSandbox.sendStreaming({ apiKey: "k", attribution: true, messages: [] });
    eq(onXhr.requestHeaders["x-exa-integration"], APP_SLUG, "exa adapter: sends x-exa-integration");
    const offXhr = exaSandbox.sendStreaming({ apiKey: "k", attribution: false, messages: [] });
    assertNoAttributionHeaders(offXhr.requestHeaders, "exa adapter: opt-out");
}

// --- Exa Web Search adapter (search_adapters/exa.js) ---------------------------
{
    const raw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/search_adapters/exa.js"),
        "utf8"
    );
    let lastXhr = null;
    function SearchXHR() {
        lastXhr = this;
        this.requestHeaders = {};
        this.open = function (m, u) { this.method = m; this.url = u; };
        this.setRequestHeader = function (k, v) { this.requestHeaders[k] = String(v); };
        this.send = function () {
            this.status = 200;
            this.responseText = JSON.stringify({ results: [] });
            this.readyState = 4;
            if (this.onreadystatechange) this.onreadystatechange();
        };
    }
    SearchXHR.DONE = 4;
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        XMLHttpRequest: SearchXHR,
        Utils: loadUtils()
    };
    vm.createContext(sandbox);
    vm.runInContext(raw.replace(/^\.import .*$/gm, ""), sandbox);

    sandbox.performWebSearch({ exaApiKey: "k", attribution: true }, "kde", 3, () => {});
    eq(lastXhr.requestHeaders["x-exa-integration"], APP_SLUG, "exa search: sends x-exa-integration");

    sandbox.performWebSearch({ exaApiKey: "k", attribution: false }, "kde", 3, () => {});
    assertNoAttributionHeaders(lastXhr.requestHeaders, "exa search: opt-out");

    sandbox.performWebSearch({ exaApiKey: "k" }, "kde", 3, () => {});
    assertNoAttributionHeaders(lastXhr.requestHeaders, "exa search: missing key stays off");
}

// --- WebSearch tool forwards context.config.appAttribution ---------------------
{
    const raw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/tools/WebSearch.js"),
        "utf8"
    );
    const seenOpts = [];
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        SearchAdapters: {
            getSearchAdapter: () => ({
                performWebSearch: (opts, q, n, cb) => {
                    seenOpts.push(opts);
                    cb(null, []);
                }
            })
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(raw.replace(/^\s*\.(import|pragma)\s+.*$/gm, ""), sandbox);

    for (const attrVal of [true, false]) {
        sandbox.execute({ query: "kde", max_results: 2 }, {
            config: { webSearchProvider: "exa", exaSearchType: "auto", appAttribution: attrVal },
            i18n,
            getSecret: () => "exa-key",
            onDone: () => {}
        });
    }
    eq(seenOpts[0].attribution, true, "WebSearch.execute forwards appAttribution=true");
    eq(seenOpts[1].attribution, false, "WebSearch.execute forwards appAttribution=false");
}

// --- Per-profile storage in profiles.js ----------------------------------------
{
    const raw = fs.readFileSync(
        path.join(__dirname, "../package/contents/ui/profiles.js"),
        "utf8"
    );
    const sandbox = { console: { log() {}, warn() {}, error() {} } };
    vm.createContext(sandbox);
    vm.runInContext(
        raw.replace(/^\s*\.pragma\s+.*$/gm, "") +
        "\n;this.PROFILE_FIELDS = PROFILE_FIELDS; this.PROFILE_DEFAULTS = PROFILE_DEFAULTS;",
        sandbox
    );
    const P = sandbox;

    ok(P.PROFILE_FIELDS.indexOf("appAttribution") !== -1, "profiles: appAttribution in PROFILE_FIELDS");
    eq(P.PROFILE_DEFAULTS.appAttribution, true, "profiles: defaults to true");

    const pOff = P.createProfile("Private", { appAttribution: false });
    eq(pOff.appAttribution, false, "profiles: createProfile preserves false");

    const page = { cfg_appAttribution: true };
    P.applyToKCM(pOff, page);
    eq(page.cfg_appAttribution, false, "profiles: applyToKCM writes profile toggle");

    page.cfg_appAttribution = true;
    const captured = P.captureFromKCM(pOff, page);
    eq(captured.appAttribution, true, "profiles: captureFromKCM reads updated toggle");

    const backfilled = P.backfillProfiles([{ id: "p1", name: "Old" }]);
    eq(backfilled[0].appAttribution, true, "profiles: backfill sets default");

    // Migration v3 -> v4 -> v7: seeding legacy global opt-out before backfill
    // must keep appAttribution === false across all existing profiles.
    const legacyProfiles = [{ id: "p1", name: "LegacyA" }, { id: "p2", name: "LegacyB", appAttribution: true }];
    P.seedMissingField(legacyProfiles, "appAttribution", false);
    P.backfillProfiles(legacyProfiles);
    eq(legacyProfiles[0].appAttribution, false, "migration v3->v4->v7: preserves legacy opt-out");
    eq(legacyProfiles[1].appAttribution, true, "migration v3->v4->v7: preserves explicit true");

    // Unmigrated profile switched in Settings before v6 -> v7 runs must not
    // overwrite an existing global opt-out (false) with default true, even if
    // the user first edited another profile A to true before switching to B.
    const unmigratedPage = { cfg_appAttribution: false, _preMigrationAttribution: false };
    P.applyToKCM({ id: "p_old", name: "Old" }, unmigratedPage);
    eq(unmigratedPage.cfg_appAttribution, false, "profiles: applyToKCM preserves pre-v7 opt-out");

    // Simulate editing profile A to true, then switching to unmigrated sibling B.
    unmigratedPage.cfg_appAttribution = true;
    P.applyToKCM({ id: "p_b", name: "SiblingB" }, unmigratedPage);
    eq(unmigratedPage.cfg_appAttribution, false, "profiles: applyToKCM restores _preMigrationAttribution on unmigrated sibling");

    const unmigratedCfg = { appAttribution: false };
    P.applyToConfig({ id: "p_old", name: "Old" }, unmigratedCfg);
    eq(unmigratedCfg.appAttribution, false, "profiles: applyToConfig preserves pre-v7 opt-out");

    // Strict boolean resolution: corrupt non-boolean values must fail closed even
    // when fallback is true (consistent with applyToKCM/applyToConfig).
    eq(P.resolveAttribution({ appAttribution: true }, false), true, "resolveAttribution: explicit true");
    eq(P.resolveAttribution({ appAttribution: false }, true), false, "resolveAttribution: explicit false");
    for (const corruptVal of ["false", "true", 1, {}, null]) {
        eq(P.resolveAttribution({ appAttribution: corruptVal }, false), false,
            "resolveAttribution (fallback=false) fails closed on " + JSON.stringify(corruptVal));
        eq(P.resolveAttribution({ appAttribution: corruptVal }, true), false,
            "resolveAttribution (fallback=true) fails closed on " + JSON.stringify(corruptVal));
    }
    eq(P.resolveAttribution({}, true), true, "resolveAttribution: missing falls back to explicit true");
    eq(P.resolveAttribution({}, undefined), false, "resolveAttribution: missing + undefined fallback stays false");

    // Pre-v7 duplicateActiveProfile flow: seedMissingField runs before duplicateProfile.
    const preV7List = [{ id: "p_old", name: "Old" }, { id: "p_on", name: "On", appAttribution: true }];
    P.seedMissingField(preV7List, "appAttribution", false);
    const dupOptOut = P.duplicateProfile(preV7List[0], "Old (Copy)");
    eq(dupOptOut.appAttribution, false, "profiles: seeded pre-v7 duplicateProfile preserves opt-out");
    const dupExplicit = P.duplicateProfile(preV7List[1], "On (Copy)");
    eq(dupExplicit.appAttribution, true, "profiles: duplicateProfile preserves explicit true");

    // Corrupt non-boolean appAttribution in profile JSON fails closed on apply.
    for (const corruptVal of ["false", "true", 1, {}, null]) {
        const kcmPage = { cfg_appAttribution: true, _preMigrationAttribution: true };
        P.applyToKCM({ id: "p_bad", name: "Bad", appAttribution: corruptVal }, kcmPage);
        eq(kcmPage.cfg_appAttribution, false, "profiles: applyToKCM fails closed on corrupt " + JSON.stringify(corruptVal));

        const runtimeCfg = { appAttribution: true };
        P.applyToConfig({ id: "p_bad", name: "Bad", appAttribution: corruptVal }, runtimeCfg);
        eq(runtimeCfg.appAttribution, false, "profiles: applyToConfig fails closed on corrupt " + JSON.stringify(corruptVal));
    }
}

{
    const r = postJsonOnce("https://openrouter.ai/api/alpha/decisions", { attribution: false });
    assertNoAttributionHeaders(r.xhr.requestHeaders, "postJson: opt-out");
}

{
    const r = postJsonOnce("https://api.typesafe.ai/v1/systemone");
    assertNoAttributionHeaders(r.xhr.requestHeaders, "postJson: no attribution on TypeSafe");
}

if (failed > 0) {
    console.error(`app_attribution: ${failed} failure(s)`);
    process.exit(1);
}
console.log("app_attribution: ok");
