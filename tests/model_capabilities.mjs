#!/usr/bin/env node
/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const requests = [];
class FakeXHR {
    static DONE = 4;
    constructor() { this.headers = {}; this.readyState = 0; }
    open(method, url) { this.method = method; this.url = url; this.readyState = 1; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.body = body; requests.push(this); }
    respond(status, body) {
        this.status = status;
        this.responseText = typeof body === "string" ? body : JSON.stringify(body);
        this.readyState = 4;
        if (this.onreadystatechange) this.onreadystatechange();
    }
}

function loadModule(relPath, extraScope = {}, exportBindings = "") {
    let code = fs.readFileSync(path.join(__dirname, relPath), "utf8");
    code = code.replace(/^\s*\.(import|pragma)\s+.*$/gm, "") + exportBindings;
    const sandbox = { console, XMLHttpRequest: FakeXHR, ...extraScope };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return sandbox;
}

const MC = loadModule("../package/contents/ui/modelCapabilities.js");
const Profiles = loadModule(
    "../package/contents/ui/profiles.js",
    {},
    "\n;this.PROFILE_FIELDS = PROFILE_FIELDS; this.PROFILE_DEFAULTS = PROFILE_DEFAULTS;"
);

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

// --- Effort helpers ---
eq(MC.normalizeEffortValue("off"), "default", "legacy off normalizes to default");
eq(MC.normalizeEffortValue(""), "default", "empty normalizes to default");
eq(MC.normalizeEffortValue("NONE"), "none", "NONE normalizes to none");
eq(MC.isActiveEffort("default"), false, "default is not active");
eq(MC.isActiveEffort("off"), false, "off is not active");
eq(MC.isActiveEffort("none"), false, "none is not active");
eq(MC.isActiveEffort("minimal"), true, "minimal is active");
eq(MC.isActiveEffort("xhigh"), true, "xhigh is active");
eq(MC.normalizeEffortsList(["max", "xhigh", "high", "medium", "low", "none", "minimal"]),
    ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    "normalizeEffortsList sorts canonically ascending");

// --- models.dev parsing ---
{
    // Mandatory adaptive Claude 5.6 (effort only, no toggle)
    const c56 = MC.parseModelsDevEntry({
        reasoning: true,
        temperature: false,
        limit: { context: 1000000, output: 128000 },
        reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }]
    });
    eq(c56.reasoning.supported, true, "claude 5.6 reasoning supported");
    eq(c56.reasoning.mandatory, true, "claude 5.6 reasoning mandatory");
    eq(c56.reasoning.supportsDisable, false, "claude 5.6 does not support disable");
    eq(c56.reasoning.usesBudget, false, "claude 5.6 does not use budget");
    eq(c56.supportsTemperature, false, "claude 5.6 temperature false");
    eq(c56.maxOutputTokens, 128000, "claude 5.6 maxOutputTokens");
    eq(MC.availableEffortsFor(c56), ["default", "low", "medium", "high", "xhigh", "max"],
        "claude 5.6 hides none and keeps default first");

    // Disableable adaptive Claude Opus 4.7 (toggle + effort, no budget)
    const c47 = MC.parseModelsDevEntry({
        reasoning: true,
        temperature: false,
        reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }]
    });
    eq(c47.reasoning.mandatory, false, "claude 4.7 not mandatory");
    eq(c47.reasoning.supportsDisable, true, "claude 4.7 supports disable");
    eq(MC.availableEffortsFor(c47), ["default", "none", "low", "medium", "high", "xhigh", "max"],
        "claude 4.7 includes none");

    // Budget-only Gemini 2.5 Pro
    const g25 = MC.parseModelsDevEntry({
        reasoning: true,
        temperature: true,
        reasoning_options: [{ type: "budget_tokens", min: 128, max: 32768 }]
    });
    eq(g25.reasoning.usesBudget, true, "gemini 2.5 usesBudget true");
    eq(g25.reasoning.efforts, null, "gemini 2.5 has no effort levels");

    // Non-reasoning model
    const nonR = MC.parseModelsDevEntry({ reasoning: false, temperature: true });
    eq(nonR.reasoning.supported, false, "non-reasoning model supported=false");
    eq(MC.availableEffortsFor(nonR), [], "non-reasoning model returns empty efforts");
}

// --- OpenRouter /api/v1/models parsing ---
{
    const orMandatory = MC.parseOpenRouterModelMeta({
        id: "anthropic/claude-sonnet-5.6",
        supported_parameters: ["max_tokens", "reasoning", "reasoning_effort"],
        reasoning: {
            mandatory: true,
            supported_efforts: ["max", "xhigh", "high", "medium", "low"],
            default_effort: "medium"
        }
    });
    eq(orMandatory.reasoning.supported, true, "openrouter mandatory supported");
    eq(orMandatory.reasoning.mandatory, true, "openrouter mandatory flag");
    eq(orMandatory.reasoning.defaultEffort, "medium", "openrouter defaultEffort");
    eq(orMandatory.supportsTemperature, false, "openrouter infers supportsTemperature=false when absent from supported_parameters");
    eq(MC.availableEffortsFor(orMandatory), ["default", "low", "medium", "high", "xhigh", "max"],
        "openrouter descending efforts sorted ascending and none hidden");

    const orHybrid = MC.parseOpenRouterModelMeta({
        id: "openai/gpt-5.4",
        supported_parameters: ["temperature", "reasoning", "reasoning_effort"],
        reasoning: {
            mandatory: false,
            default_enabled: false,
            supported_efforts: ["xhigh", "high", "medium", "low", "none"],
            default_effort: "medium"
        }
    });
    eq(orHybrid.supportsTemperature, true, "openrouter temperature supported");
    eq(MC.availableEffortsFor(orHybrid), ["default", "none", "low", "medium", "high", "xhigh"],
        "openrouter hybrid includes none");

    const orPlain = MC.parseOpenRouterModelMeta({
        id: "meta-llama/llama-3-8b",
        supported_parameters: ["temperature", "max_tokens"]
    });
    eq(orPlain.reasoning.supported, false, "openrouter non-reasoning model marked unsupported");
    eq(MC.availableEffortsFor(orPlain), [], "openrouter non-reasoning hides efforts");
}

// --- Anthropic /v1/models parsing ---
{
    const anth = MC.parseAnthropicModelMeta({
        id: "claude-sonnet-5-6",
        max_tokens: 128000,
        capabilities: {
            thinking: {
                supported: true,
                types: {
                    adaptive: { supported: true },
                    enabled: { supported: false },
                    disabled: { supported: false }
                }
            },
            effort: {
                low: { supported: true },
                medium: { supported: true },
                high: { supported: true },
                xhigh: { supported: true },
                max: { supported: true }
            }
        }
    });
    eq(anth.reasoning.supported, true, "anthropic native supported");
    eq(anth.reasoning.mandatory, true, "anthropic native mandatory when disabled=false");
    eq(anth.reasoning.usesBudget, false, "anthropic native usesBudget=false when enabled=false");
    eq(MC.availableEffortsFor(anth), ["default", "low", "medium", "high", "xhigh", "max"],
        "anthropic native effort list");
}

// --- Ollama /api/show parsing + probe caching ---
{
    const olThink = MC.parseOllamaShowMeta({ capabilities: ["completion", "tools", "thinking"] });
    eq(olThink.reasoning.supported, true, "ollama capabilities thinking -> supported");
    eq(olThink.reasoning.supportsDisable, true, "ollama thinking supportsDisable");

    const olPlain = MC.parseOllamaShowMeta({ capabilities: ["completion", "tools"] });
    eq(olPlain.reasoning.supported, false, "ollama without thinking cap -> unsupported");

    const olLevels = MC.parseOllamaShowMeta({ thinking: ["low", "medium", "high"] });
    eq(olLevels.reasoning.efforts, ["low", "medium", "high"], "ollama thinking levels parsed");

    let probed = null;
    MC.probeOllamaModel("http://localhost:11434/v1", "qwen3:8b", function(err, rec) { probed = rec; });
    eq(requests.length, 1, "ollama /api/show issued");
    eq(requests[0].url, "http://localhost:11434/api/show", "ollama /api/show URL uses origin");
    eq(JSON.parse(requests[0].body), { model: "qwen3:8b" }, "ollama /api/show body");
    requests.shift().respond(200, { capabilities: ["completion", "thinking"] });
    eq(probed.reasoning.supported, true, "ollama probe resolved");

    let cached = null;
    MC.probeOllamaModel("http://localhost:11434/v1", "qwen3:8b", function(err, rec) { cached = rec; });
    eq(requests.length, 0, "ollama probe served from cache");
    eq(cached.reasoning.supported, true, "ollama cached result matches");
}

// --- Resolution priority: native > models.dev > adapter fallback ---
{
    const native = MC.parseOpenRouterModelMeta({
        supported_parameters: ["reasoning"],
        reasoning: { mandatory: true, supported_efforts: ["high", "medium"] }
    });
    const dev = MC.parseModelsDevEntry({
        reasoning: true,
        temperature: true,
        limit: { output: 65536 },
        reasoning_options: [{ type: "effort", values: ["none", "low", "medium", "high"] }]
    });
    const resolved = MC.resolveCapabilities(native, dev, "openai");
    eq(resolved.reasoning.efforts, ["medium", "high"], "native efforts win over models.dev");
    eq(resolved.reasoning.mandatory, true, "native mandatory wins over models.dev");
    eq(resolved.maxOutputTokens, 65536, "models.dev fills missing maxOutputTokens");

    const fallbackOnly = MC.resolveCapabilities(null, null, "openai");
    eq(fallbackOnly.isFallback, true, "fallback record tagged isFallback=true");
    eq(MC.availableEffortsFor(fallbackOnly), ["default", "none", "low", "medium", "high"],
        "unknown model falls back to adapter defaults with default first");

    const exaFallback = MC.resolveCapabilities(null, null, "exa");
    eq(MC.availableEffortsFor(exaFallback), [], "exa fallback reports no reasoning");

    // Gemini fallback is model-aware (3+ -> effort levels, 2.5 -> budget only).
    const g3FlashFallback = MC.resolveCapabilities(null, null, "gemini", "gemini-3.6-flash");
    eq(g3FlashFallback.isFallback, true, "gemini 3.6 flash fallback tagged");
    eq(g3FlashFallback.reasoning.usesBudget, false, "gemini 3.6 flash fallback usesBudget=false");
    eq(MC.availableEffortsFor(g3FlashFallback), ["default", "minimal", "low", "medium", "high"],
        "gemini 3.6 flash fallback exposes minimal..high");

    const g3ProFallback = MC.resolveCapabilities(null, null, "gemini", "gemini-3.1-pro-preview");
    eq(MC.availableEffortsFor(g3ProFallback), ["default", "low", "medium", "high"],
        "gemini 3.1 pro fallback excludes minimal");

    const g25Fallback = MC.resolveCapabilities(null, null, "gemini", "gemini-2.5-flash");
    eq(g25Fallback.reasoning.usesBudget, true, "gemini 2.5 fallback usesBudget=true");
    eq(MC.availableEffortsFor(g25Fallback), [], "gemini 2.5 fallback hides effort dropdown");

    // Native usesBudget:false overrides models.dev usesBudget:true.
    const nativeNoBudget = MC.parseAnthropicModelMeta({
        capabilities: { thinking: { supported: true, types: { adaptive: { supported: true }, enabled: { supported: false } } } }
    });
    const devWithBudget = MC.parseModelsDevEntry({
        reasoning: true,
        reasoning_options: [{ type: "budget_tokens", min: 1024 }, { type: "effort", values: ["low", "high"] }]
    });
    const mergedBudget = MC.resolveCapabilities(nativeNoBudget, devWithBudget, "anthropic", "claude-sonnet-5-6");
    eq(mergedBudget.isFallback, false, "merged native+dev is not fallback");
    eq(mergedBudget.reasoning.usesBudget, false, "native usesBudget:false overrides models.dev usesBudget:true");
}

// --- models.dev request coalescing & caching ---
{
    MC.clearModelsDevCache();
    let r1 = null, r2 = null;
    MC.fetchModelsDevCatalog(function(err, c) { r1 = c; });
    MC.fetchModelsDevCatalog(function(err, c) { r2 = c; });
    eq(requests.length, 1, "concurrent models.dev fetches coalesced into one XHR");
    requests.shift().respond(200, { openai: { models: { "gpt-5.4": { reasoning: true } } } });
    ok(r1 && r2 && r1.openai && r2.openai, "both waiters received catalog");

    let r3 = null;
    MC.fetchModelsDevCatalog(function(err, c) { r3 = c; });
    eq(requests.length, 0, "subsequent fetch served from in-memory cache");
    ok(r3 && r3.openai, "cached catalog returned");
}

// --- profiles.js v8 -> v9 migration ---
{
    eq(Profiles.PROFILE_DEFAULTS.reasoningEffort, "default", "profiles default reasoningEffort is default");
    const ps = [
        { id: "p1", reasoningEffort: "off" },
        { id: "p2", reasoningEffort: "" },
        { id: "p3", reasoningEffort: "high" },
        { id: "p4", reasoningEffort: "none" }
    ];
    Profiles.migrateReasoningEffort(ps);
    eq(ps[0].reasoningEffort, "default", "off migrated to default");
    eq(ps[1].reasoningEffort, "default", "empty migrated to default");
    eq(ps[2].reasoningEffort, "high", "high preserved");
    eq(ps[3].reasoningEffort, "none", "none preserved");
}

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("model_capabilities: ok");
