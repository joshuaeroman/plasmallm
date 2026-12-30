/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

.pragma library

// Pure model-capability & metadata discovery helpers (no QML imports).
// Node tests load this directly with vm.runInContext.
//
// Resolution priority (highest first):
//   1. Native provider metadata captured during fetchModels() / Ollama /api/show
//   2. models.dev/api.json overlay (cached in memory per session)
//   3. Static adapter fallback when neither source reports metadata

var CANONICAL_EFFORTS = [
    "default",
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "auto",
    "adaptive"
];

var EFFORT_ORDER = {};
(function() {
    for (var i = 0; i < CANONICAL_EFFORTS.length; i++)
        EFFORT_ORDER[CANONICAL_EFFORTS[i]] = i;
})();

var MODELS_DEV_URL = "https://models.dev/api.json";
var MODELS_DEV_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

var _modelsDevCatalog = null;
var _modelsDevFetchedAt = 0;
var _modelsDevInFlight = false;
var _modelsDevWaiters = [];

// In-memory cache of native metadata captured in this QML engine:
// { [slotKey]: { [modelId]: normalizedRecord } }
var _nativeCache = {};

// In-memory cache of Ollama /api/show probes:
// { [origin + "|" + modelId]: normalizedRecord }
var _ollamaShowCache = {};
var _ollamaShowInFlight = {};

function _tr(i18nFn, s) {
    if (typeof i18nFn === "function") return i18nFn(s);
    if (typeof i18n === "function") return i18n(s);
    return s;
}

/** Normalize a stored reasoningEffort value ("off" / empty -> "default"). */
function normalizeEffortValue(val) {
    var s = String(val || "").trim().toLowerCase();
    if (!s || s === "off")
        return "default";
    return s;
}

/** True when reasoningEffort represents an active thinking level (not default/none/off). */
function isActiveEffort(val) {
    var s = normalizeEffortValue(val);
    return s !== "default" && s !== "none";
}

/** Human-readable label for a canonical effort value. */
function effortLabel(effort, i18nFn) {
    switch (normalizeEffortValue(effort)) {
    case "default":  return _tr(i18nFn, "Default");
    case "none":     return _tr(i18nFn, "None");
    case "minimal":  return _tr(i18nFn, "Minimal");
    case "low":      return _tr(i18nFn, "Low");
    case "medium":   return _tr(i18nFn, "Medium");
    case "high":     return _tr(i18nFn, "High");
    case "xhigh":    return _tr(i18nFn, "Extra High");
    case "max":      return _tr(i18nFn, "Max");
    case "auto":     return _tr(i18nFn, "Auto");
    case "adaptive": return _tr(i18nFn, "Adaptive");
    default:         return String(effort || "");
    }
}

/** Compact label for the chat-window composer selector. */
function effortShortLabel(effort, i18nFn) {
    switch (normalizeEffortValue(effort)) {
    case "default":  return _tr(i18nFn, "Default");
    case "none":     return _tr(i18nFn, "None");
    case "minimal":  return _tr(i18nFn, "Min");
    case "low":      return _tr(i18nFn, "Low");
    case "medium":   return _tr(i18nFn, "Med");
    case "high":     return _tr(i18nFn, "High");
    case "xhigh":    return _tr(i18nFn, "XHigh");
    case "max":      return _tr(i18nFn, "Max");
    case "auto":     return _tr(i18nFn, "Auto");
    case "adaptive": return _tr(i18nFn, "Auto");
    default:         return String(effort || "");
    }
}

/** Sort and deduplicate an effort array (excluding "default") into canonical order. */
function normalizeEffortsList(list) {
    if (!Array.isArray(list)) return null;
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var v = String(list[i] || "").trim().toLowerCase();
        if (!v || v === "default") continue;
        if (v === "off") v = "none";
        if (!seen[v]) {
            seen[v] = true;
            out.push(v);
        }
    }
    out.sort(function(a, b) {
        var oa = EFFORT_ORDER.hasOwnProperty(a) ? EFFORT_ORDER[a] : 999;
        var ob = EFFORT_ORDER.hasOwnProperty(b) ? EFFORT_ORDER[b] : 999;
        if (oa !== ob) return oa - ob;
        return a < b ? -1 : (a > b ? 1 : 0);
    });
    return out;
}

function emptyRecord() {
    return {
        reasoning: {
            supported: null,
            mandatory: false,
            efforts: null,
            defaultEffort: null,
            usesBudget: null,
            supportsDisable: null
        },
        supportsTemperature: null,
        maxOutputTokens: null,
        isFallback: false
    };
}

function cloneRecord(rec) {
    var base = emptyRecord();
    if (!rec || typeof rec !== "object") return base;
    if (rec.reasoning && typeof rec.reasoning === "object") {
        var r = rec.reasoning;
        if (typeof r.supported === "boolean") base.reasoning.supported = r.supported;
        if (typeof r.mandatory === "boolean") base.reasoning.mandatory = r.mandatory;
        if (Array.isArray(r.efforts)) base.reasoning.efforts = normalizeEffortsList(r.efforts);
        if (typeof r.defaultEffort === "string" && r.defaultEffort.length > 0)
            base.reasoning.defaultEffort = normalizeEffortValue(r.defaultEffort);
        if (typeof r.usesBudget === "boolean") base.reasoning.usesBudget = r.usesBudget;
        if (typeof r.supportsDisable === "boolean") base.reasoning.supportsDisable = r.supportsDisable;
    }
    if (typeof rec.supportsTemperature === "boolean")
        base.supportsTemperature = rec.supportsTemperature;
    if (typeof rec.maxOutputTokens === "number" && rec.maxOutputTokens > 0)
        base.maxOutputTokens = rec.maxOutputTokens;
    if (rec.isFallback === true)
        base.isFallback = true;
    return base;
}

/**
 * Parse a single model object from models.dev/api.json.
 * Real live schema uses top-level: reasoning (bool), temperature (bool),
 * limit.output (int), and reasoning_options: [
 *   { type: "effort", values: [...] },
 *   { type: "toggle" },
 *   { type: "budget_tokens", min, max }
 * ].
 */
function parseModelsDevEntry(m) {
    if (!m || typeof m !== "object") return null;
    var rec = emptyRecord();
    var hasSignal = false;

    if (typeof m.reasoning === "boolean") {
        rec.reasoning.supported = m.reasoning;
        hasSignal = true;
    }
    if (typeof m.temperature === "boolean") {
        rec.supportsTemperature = m.temperature;
        hasSignal = true;
    }
    if (m.limit && typeof m.limit.output === "number" && m.limit.output > 0) {
        rec.maxOutputTokens = m.limit.output;
        hasSignal = true;
    }

    var opts = Array.isArray(m.reasoning_options) ? m.reasoning_options : [];
    var hasToggle = false;
    var hasBudget = false;
    var efforts = null;

    for (var i = 0; i < opts.length; i++) {
        var o = opts[i];
        if (!o || typeof o !== "object") continue;
        if (o.type === "effort" && Array.isArray(o.values) && o.values.length > 0) {
            efforts = normalizeEffortsList(o.values);
            hasSignal = true;
        } else if (o.type === "toggle") {
            hasToggle = true;
            hasSignal = true;
        } else if (o.type === "budget_tokens") {
            hasBudget = true;
            hasSignal = true;
        }
    }

    if (hasBudget)
        rec.reasoning.usesBudget = true;
    else if (efforts && efforts.length > 0)
        rec.reasoning.usesBudget = false;

    if (efforts && efforts.length > 0) {
        if (rec.reasoning.supported === null)
            rec.reasoning.supported = true;
        var hasNone = efforts.indexOf("none") !== -1;
        if (hasToggle && !hasNone) {
            efforts = normalizeEffortsList(["none"].concat(efforts));
            hasNone = true;
        }
        rec.reasoning.efforts = efforts;
        if (hasNone || hasToggle) {
            rec.reasoning.supportsDisable = true;
            rec.reasoning.mandatory = false;
        } else {
            // Effort-only model without toggle or "none" (e.g. Claude 5.6, GPT-5.4 Pro).
            rec.reasoning.supportsDisable = false;
            rec.reasoning.mandatory = true;
        }
    } else if (hasToggle || hasBudget) {
        if (rec.reasoning.supported === null)
            rec.reasoning.supported = true;
        if (hasToggle) {
            rec.reasoning.supportsDisable = true;
            rec.reasoning.mandatory = false;
        }
    }

    return hasSignal ? rec : null;
}

/**
 * Parse a single model item from Anthropic GET /v1/models.
 * Captures capabilities.thinking (supported, types), capabilities.effort
 * (supported, levels/values), and max_tokens.
 */
function parseAnthropicModelMeta(item) {
    if (!item || typeof item !== "object") return null;
    var rec = emptyRecord();
    var hasSignal = false;

    if (typeof item.max_tokens === "number" && item.max_tokens > 0) {
        rec.maxOutputTokens = item.max_tokens;
        hasSignal = true;
    }

    var caps = item.capabilities;
    if (caps && typeof caps === "object") {
        var thinking = caps.thinking;
        if (thinking && typeof thinking === "object") {
            if (typeof thinking.supported === "boolean") {
                rec.reasoning.supported = thinking.supported;
                hasSignal = true;
            }
            var types = thinking.types;
            if (types && typeof types === "object") {
                var adaptiveOn = !!(types.adaptive && types.adaptive.supported);
                var enabledOn = !!(types.enabled && types.enabled.supported);
                var disabledOn = !!(types.disabled && types.disabled.supported);
                if (types.enabled && typeof types.enabled.supported === "boolean") {
                    rec.reasoning.usesBudget = enabledOn;
                    hasSignal = true;
                }
                if (types.disabled && typeof types.disabled.supported === "boolean") {
                    rec.reasoning.supportsDisable = disabledOn;
                    rec.reasoning.mandatory = !disabledOn && (rec.reasoning.supported === true || adaptiveOn || enabledOn);
                    hasSignal = true;
                } else if (adaptiveOn && !enabledOn) {
                    // Adaptive-only model without explicit disabled support.
                    rec.reasoning.usesBudget = false;
                    hasSignal = true;
                }
            }
        }

        var effort = caps.effort;
        if (effort && typeof effort === "object") {
            var levels = [];
            if (Array.isArray(effort.values)) {
                levels = effort.values;
            } else if (Array.isArray(effort.levels)) {
                levels = effort.levels;
            } else {
                var knownLevels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
                for (var li = 0; li < knownLevels.length; li++) {
                    var lv = knownLevels[li];
                    if (effort[lv] && effort[lv].supported === true)
                        levels.push(lv);
                }
            }
            if (levels.length > 0) {
                rec.reasoning.efforts = normalizeEffortsList(levels);
                if (rec.reasoning.supported === null)
                    rec.reasoning.supported = true;
                hasSignal = true;
            }
        }
    }

    return hasSignal ? rec : null;
}

/**
 * Parse a single model item from OpenRouter GET /api/v1/models (or compatible
 * OpenAI-style model-list entries carrying `reasoning` / `supported_parameters`).
 */
function parseOpenRouterModelMeta(item) {
    if (!item || typeof item !== "object") return null;
    var rec = emptyRecord();
    var hasSignal = false;

    var params = Array.isArray(item.supported_parameters) ? item.supported_parameters : null;
    if (params) {
        hasSignal = true;
        var hasTemp = params.indexOf("temperature") !== -1;
        rec.supportsTemperature = hasTemp;
        var hasReasoningParam = params.indexOf("reasoning") !== -1
            || params.indexOf("reasoning_effort") !== -1
            || params.indexOf("include_reasoning") !== -1;
        if (!hasReasoningParam && !item.reasoning) {
            rec.reasoning.supported = false;
        } else if (hasReasoningParam) {
            rec.reasoning.supported = true;
        }
    }

    var r = item.reasoning;
    if (r && typeof r === "object") {
        hasSignal = true;
        rec.reasoning.supported = true;
        if (typeof r.mandatory === "boolean") {
            rec.reasoning.mandatory = r.mandatory;
            if (r.mandatory)
                rec.reasoning.supportsDisable = false;
            else
                rec.reasoning.supportsDisable = true;
        }
        if (typeof r.default_effort === "string" && r.default_effort.length > 0) {
            rec.reasoning.defaultEffort = normalizeEffortValue(r.default_effort);
        }
        if (Array.isArray(r.supported_efforts) && r.supported_efforts.length > 0) {
            var sorted = normalizeEffortsList(r.supported_efforts);
            rec.reasoning.efforts = sorted;
            if (sorted.indexOf("none") !== -1) {
                rec.reasoning.supportsDisable = true;
                rec.reasoning.mandatory = false;
            }
        }
    }

    var maxOut = (item.top_provider && typeof item.top_provider.max_completion_tokens === "number")
        ? item.top_provider.max_completion_tokens
        : (typeof item.max_completion_tokens === "number" ? item.max_completion_tokens : null);
    if (maxOut && maxOut > 0) {
        rec.maxOutputTokens = maxOut;
        hasSignal = true;
    }

    return hasSignal ? rec : null;
}

/**
 * Parse Ollama POST /api/show response.
 * Supports both `capabilities: ["completion", "tools", "thinking"]` and
 * explicit `thinking` (bool or effort-level array / object).
 */
function parseOllamaShowMeta(resp) {
    if (!resp || typeof resp !== "object") return null;
    var rec = emptyRecord();
    var hasSignal = false;

    if (Array.isArray(resp.capabilities) && resp.capabilities.length > 0) {
        hasSignal = true;
        var hasThinkCap = resp.capabilities.indexOf("thinking") !== -1;
        rec.reasoning.supported = hasThinkCap;
        if (hasThinkCap) {
            rec.reasoning.supportsDisable = true;
            rec.reasoning.mandatory = false;
        }
    }

    if (typeof resp.thinking === "boolean") {
        hasSignal = true;
        rec.reasoning.supported = resp.thinking;
        if (resp.thinking) {
            rec.reasoning.supportsDisable = true;
            rec.reasoning.mandatory = false;
        }
    } else if (Array.isArray(resp.thinking) && resp.thinking.length > 0) {
        hasSignal = true;
        rec.reasoning.supported = true;
        rec.reasoning.efforts = normalizeEffortsList(resp.thinking);
        rec.reasoning.supportsDisable = rec.reasoning.efforts.indexOf("none") !== -1 ? true : null;
        rec.reasoning.mandatory = rec.reasoning.supportsDisable === false;
    } else if (resp.thinking && typeof resp.thinking === "object") {
        hasSignal = true;
        if (typeof resp.thinking.supported === "boolean")
            rec.reasoning.supported = resp.thinking.supported;
        if (Array.isArray(resp.thinking.levels) && resp.thinking.levels.length > 0) {
            rec.reasoning.supported = true;
            rec.reasoning.efforts = normalizeEffortsList(resp.thinking.levels);
        }
    }

    return hasSignal ? rec : null;
}

/**
 * Merge a higher-priority capability record over a lower-priority one.
 * Only non-null / defined signals in `primary` override `secondary`.
 */
function mergeRecords(primary, secondary) {
    if (!primary && !secondary) return null;
    if (!primary) return cloneRecord(secondary);
    if (!secondary) return cloneRecord(primary);

    var a = cloneRecord(primary);
    var b = cloneRecord(secondary);
    var out = emptyRecord();

    out.reasoning.supported = (a.reasoning.supported !== null) ? a.reasoning.supported : b.reasoning.supported;
    out.reasoning.efforts = (a.reasoning.efforts && a.reasoning.efforts.length > 0)
        ? a.reasoning.efforts
        : b.reasoning.efforts;
    out.reasoning.defaultEffort = a.reasoning.defaultEffort || b.reasoning.defaultEffort;
    out.reasoning.usesBudget = (a.reasoning.usesBudget !== null)
        ? a.reasoning.usesBudget
        : b.reasoning.usesBudget;
    out.reasoning.supportsDisable = (a.reasoning.supportsDisable !== null)
        ? a.reasoning.supportsDisable
        : b.reasoning.supportsDisable;

    if (out.reasoning.supportsDisable === false)
        out.reasoning.mandatory = true;
    else if (out.reasoning.supportsDisable === true)
        out.reasoning.mandatory = false;
    else
        out.reasoning.mandatory = a.reasoning.mandatory || b.reasoning.mandatory;

    out.supportsTemperature = (a.supportsTemperature !== null) ? a.supportsTemperature : b.supportsTemperature;
    out.maxOutputTokens = a.maxOutputTokens || b.maxOutputTokens;
    return out;
}

/**
 * Static fallback when neither native metadata nor models.dev reports metadata
 * for the active model. Model-aware for Gemini so Gemini 3+/4+ still expose
 * thinking levels offline while Gemini 2.5 stays on thinkingBudget.
 */
function adapterFallbackRecord(apiType, modelId) {
    var rec = emptyRecord();
    rec.isFallback = true;
    switch (apiType) {
    case "decisions":
    case "exa":
        rec.reasoning.supported = false;
        return rec;
    case "anthropic":
    case "opencode":
        rec.reasoning.supported = true;
        rec.reasoning.efforts = ["none", "low", "medium", "high"];
        rec.reasoning.supportsDisable = true;
        return rec;
    case "gemini_interactions":
        rec.reasoning.supported = true;
        rec.reasoning.efforts = ["low", "medium", "high"];
        rec.reasoning.usesBudget = false;
        return rec;
    case "gemini": {
        rec.reasoning.supported = true;
        var gm = String(modelId || "").toLowerCase();
        if (/gemini-(3|4)(\.|-|$)/.test(gm)) {
            rec.reasoning.usesBudget = false;
            rec.reasoning.mandatory = true;
            rec.reasoning.supportsDisable = false;
            rec.reasoning.efforts = /(^|-)pro($|-)/.test(gm)
                ? ["low", "medium", "high"]
                : ["minimal", "low", "medium", "high"];
        } else {
            rec.reasoning.usesBudget = true;
        }
        return rec;
    }
    case "openai":
    default:
        rec.reasoning.supported = null;
        rec.reasoning.efforts = ["none", "low", "medium", "high"];
        rec.reasoning.supportsDisable = true;
        return rec;
    }
}

/**
 * Resolve final capability record in priority order:
 *   1. nativeMeta (native /v1/models, /api/v1/models, or Ollama /api/show)
 *   2. modelsDevMeta (models.dev/api.json overlay)
 *   3. adapterFallback (static adapter fallback, tagged isFallback: true)
 */
function resolveCapabilities(nativeMeta, modelsDevMeta, apiType, modelId) {
    var combined = mergeRecords(nativeMeta, modelsDevMeta);
    var fallback = adapterFallbackRecord(apiType, modelId);
    if (!combined) return fallback;
    var merged = mergeRecords(combined, fallback);
    merged.isFallback = false;
    return merged;
}

/**
 * Compute the dropdown / selector effort list for a resolved capability record.
 * Always keeps "default" at index 0 unless reasoning is known-unsupported, in
 * which case returns [].
 */
function availableEffortsFor(resolvedMeta) {
    if (!resolvedMeta || !resolvedMeta.reasoning)
        return ["default", "none", "low", "medium", "high"];
    var r = resolvedMeta.reasoning;
    if (r.supported === false)
        return [];

    var list = Array.isArray(r.efforts) ? r.efforts.slice() : [];
    if (list.length === 0) {
        // Budget-only model with no effort levels (e.g. Gemini 2.5 or Haiku 4.5).
        if (r.usesBudget && !r.supportsDisable)
            return [];
        if (r.usesBudget && r.supportsDisable)
            return ["default", "none"];
        list = ["low", "medium", "high"];
    }

    if (r.mandatory === true || r.supportsDisable === false) {
        list = list.filter(function(v) { return v !== "none"; });
    } else if (r.supportsDisable === true && list.indexOf("none") === -1) {
        list.push("none");
    }

    var sorted = normalizeEffortsList(list) || [];
    return ["default"].concat(sorted);
}

/** Map PlasmaLLM adapter/provider/endpoint to ordered models.dev provider IDs. */
function modelsDevProviderIds(apiType, providerName, endpoint, geminiAuthMethod) {
    var pn = String(providerName || "").toLowerCase();
    var ep = String(endpoint || "").toLowerCase();

    if (apiType === "anthropic")
        return ["anthropic"];
    if (apiType === "gemini" || apiType === "gemini_interactions") {
        return (geminiAuthMethod === "agentplatform")
            ? ["google-vertex", "google"]
            : ["google", "google-vertex"];
    }
    if (apiType === "opencode")
        return ["opencode", "anthropic", "openai", "google", "deepseek", "xai"];
    if (apiType === "exa" || apiType === "decisions")
        return [];

    // OpenAI-compatible presets
    if (pn.indexOf("openrouter") !== -1 || ep.indexOf("openrouter.ai") !== -1)
        return ["openrouter"];
    if (pn.indexOf("azure") !== -1 || ep.indexOf(".openai.azure.com") !== -1)
        return ["azure", "openai"];
    if (pn === "openai" || ep.indexOf("api.openai.com") !== -1)
        return ["openai"];
    if (pn.indexOf("anthropic") !== -1 || ep.indexOf("api.anthropic.com") !== -1)
        return ["anthropic"];
    if (pn.indexOf("gemini") !== -1 || ep.indexOf("generativelanguage.googleapis.com") !== -1)
        return ["google"];
    if (pn.indexOf("deepseek") !== -1 || ep.indexOf("api.deepseek.com") !== -1)
        return ["deepseek"];
    if (pn.indexOf("xai") !== -1 || pn.indexOf("grok") !== -1 || ep.indexOf("api.x.ai") !== -1)
        return ["xai"];
    if (pn.indexOf("groq") !== -1 || ep.indexOf("api.groq.com") !== -1)
        return ["groq"];
    if (pn.indexOf("mistral") !== -1 || ep.indexOf("api.mistral.ai") !== -1)
        return ["mistral"];
    if (pn.indexOf("together") !== -1 || ep.indexOf("api.together.xyz") !== -1)
        return ["togetherai"];
    if (pn.indexOf("fireworks") !== -1 || ep.indexOf("api.fireworks.ai") !== -1)
        return ["fireworks-ai"];
    if (pn.indexOf("cerebras") !== -1 || ep.indexOf("api.cerebras.ai") !== -1)
        return ["cerebras"];
    if (pn.indexOf("deepinfra") !== -1 || ep.indexOf("api.deepinfra.com") !== -1)
        return ["deepinfra"];
    if (pn.indexOf("perplexity") !== -1 || ep.indexOf("api.perplexity.ai") !== -1)
        return ["perplexity"];
    if (pn.indexOf("cohere") !== -1 || ep.indexOf("api.cohere.") !== -1)
        return ["cohere"];
    if (pn.indexOf("sambanova") !== -1 || ep.indexOf("api.sambanova.ai") !== -1)
        return ["sambanova"];
    if (pn.indexOf("novita") !== -1 || ep.indexOf("api.novita.ai") !== -1)
        return ["novita-ai"];
    if (pn.indexOf("poe") !== -1 || ep.indexOf("api.poe.com") !== -1)
        return ["poe", "openai", "anthropic", "google"];
    if (pn.indexOf("command code") !== -1 || ep.indexOf("commandcode.ai") !== -1)
        return ["anthropic", "openai", "google"];
    if (pn.indexOf("routerplus") !== -1 || ep.indexOf("routerplus.com") !== -1)
        return ["openrouter", "openai", "anthropic", "google"];

    return ["openai", "anthropic", "google", "deepseek", "xai", "mistral"];
}

/** Look up a model ID in a parsed models.dev catalog and return a normalized record or null. */
function lookupModelsDev(catalog, modelId, providerIds) {
    if (!catalog || typeof catalog !== "object" || !modelId) return null;
    var id = String(modelId).trim();
    if (!id) return null;
    var stripped = id.indexOf("/") !== -1 ? id.split("/").slice(1).join("/") : id;
    var list = Array.isArray(providerIds) && providerIds.length > 0
        ? providerIds
        : Object.keys(catalog);

    for (var i = 0; i < list.length; i++) {
        var entry = catalog[list[i]];
        if (!entry || !entry.models) continue;
        if (entry.models[id])
            return parseModelsDevEntry(entry.models[id]);
        if (stripped !== id && entry.models[stripped])
            return parseModelsDevEntry(entry.models[stripped]);
    }
    return null;
}

/** True when endpoint/providerName targets a local Ollama instance. */
function isOllamaTarget(providerName, endpoint) {
    var pn = String(providerName || "").toLowerCase();
    if (pn.indexOf("ollama") !== -1) return true;
    var ep = String(endpoint || "").toLowerCase();
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):11434(\/|$)/.test(ep);
}

/** Extract origin (scheme://host[:port]) from a URL for Ollama /api/show. */
function originOf(endpoint) {
    var m = String(endpoint || "").trim().match(/^(https?:\/\/[^\/?#]+)/i);
    return m ? m[1] : "";
}

// --- Network & cache helpers -------------------------------------------------

function getCachedModelsDevCatalog() {
    if (_modelsDevCatalog && (Date.now() - _modelsDevFetchedAt) < MODELS_DEV_TTL_MS)
        return _modelsDevCatalog;
    return null;
}

function setCachedModelsDevCatalog(catalog) {
    _modelsDevCatalog = catalog || null;
    _modelsDevFetchedAt = catalog ? Date.now() : 0;
}

function clearModelsDevCache() {
    _modelsDevCatalog = null;
    _modelsDevFetchedAt = 0;
    _modelsDevInFlight = false;
    _modelsDevWaiters = [];
}

/**
 * Fetch and cache https://models.dev/api.json in memory (coalescing concurrent
 * callers). Callback receives (err, catalog).
 */
function fetchModelsDevCatalog(callback, timeoutMs) {
    var cached = getCachedModelsDevCatalog();
    if (cached) {
        if (callback) callback(null, cached);
        return;
    }
    if (callback) _modelsDevWaiters.push(callback);
    if (_modelsDevInFlight) return;
    _modelsDevInFlight = true;

    function flush(err, data) {
        _modelsDevInFlight = false;
        var waiters = _modelsDevWaiters.slice();
        _modelsDevWaiters = [];
        for (var i = 0; i < waiters.length; i++) {
            try { waiters[i](err, data); } catch (e) {}
        }
    }

    var xhr = new XMLHttpRequest();
    xhr.open("GET", MODELS_DEV_URL);
    xhr.timeout = timeoutMs || 10000;
    xhr.ontimeout = function() {
        flush("Timed out fetching models.dev", null);
    };
    xhr.onerror = function() {
        flush("Network error fetching models.dev", null);
    };
    xhr.onreadystatechange = function() {
        if (xhr.readyState !== XMLHttpRequest.DONE) return;
        if (xhr.status === 200) {
            try {
                var parsed = JSON.parse(xhr.responseText);
                if (parsed && typeof parsed === "object") {
                    setCachedModelsDevCatalog(parsed);
                    flush(null, parsed);
                    return;
                }
            } catch (e) {
                flush("Failed to parse models.dev: " + e.message, null);
                return;
            }
        }
        flush("HTTP " + xhr.status + " fetching models.dev", null);
    };
    xhr.send();
}

/**
 * Shared replacement for duplicated fetchModelsDev() helpers across gemini.js,
 * gemini_interactions.js, and ttsAdapters/gemini_tts.js.
 * `providerIds` may be a string or array of strings.
 */
function fetchModelsDevIds(providerIds, filterFn, fallbackList, callback, timeoutMs) {
    var providers = Array.isArray(providerIds) ? providerIds : [providerIds];
    fetchModelsDevCatalog(function(err, catalog) {
        if (!err && catalog) {
            var seen = {};
            var ids = [];
            for (var p = 0; p < providers.length; p++) {
                var entry = catalog[providers[p]];
                if (!entry || !entry.models) continue;
                var keys = Object.keys(entry.models);
                for (var i = 0; i < keys.length; i++) {
                    var k = keys[i];
                    if (seen[k]) continue;
                    if (filterFn && !filterFn(k, entry.models[k])) continue;
                    seen[k] = true;
                    ids.push(k);
                }
            }
            if (ids.length > 0) {
                if (callback) callback(null, ids, 200);
                return;
            }
        }
        if (callback) callback(null, fallbackList, 200);
    }, timeoutMs);
}

/** Store native per-model capability records for a cache slot in memory. */
function setNativeSlotMetadata(slot, metaMap) {
    if (!slot || !metaMap || typeof metaMap !== "object") return;
    _nativeCache[slot] = metaMap;
}

function getNativeMetadata(slot, modelId) {
    if (!slot || !modelId) return null;
    var bucket = _nativeCache[slot];
    return (bucket && bucket[modelId]) ? bucket[modelId] : null;
}

/**
 * Query Ollama POST <origin>/api/show for per-model thinking metadata (free,
 * local, cached per origin+model). Callback receives (err, normalizedRecord).
 */
function probeOllamaModel(endpoint, modelId, callback) {
    var origin = originOf(endpoint);
    var mid = String(modelId || "").trim();
    if (!origin || !mid) {
        if (callback) callback(null, null);
        return;
    }
    var key = origin + "|" + mid;
    if (_ollamaShowCache.hasOwnProperty(key)) {
        if (callback) callback(null, _ollamaShowCache[key]);
        return;
    }
    if (_ollamaShowInFlight[key]) {
        if (callback) _ollamaShowInFlight[key].push(callback);
        return;
    }
    _ollamaShowInFlight[key] = callback ? [callback] : [];

    function done(err, rec) {
        var cbs = _ollamaShowInFlight[key] || [];
        delete _ollamaShowInFlight[key];
        for (var i = 0; i < cbs.length; i++) {
            try { cbs[i](err, rec); } catch (e) {}
        }
    }

    var xhr = new XMLHttpRequest();
    xhr.open("POST", origin + "/api/show");
    xhr.timeout = 5000;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.ontimeout = function() { done("Ollama /api/show timed out", null); };
    xhr.onerror = function() { done("Ollama /api/show error", null); };
    xhr.onreadystatechange = function() {
        if (xhr.readyState !== XMLHttpRequest.DONE) return;
        if (xhr.status === 200) {
            try {
                var parsed = JSON.parse(xhr.responseText);
                var rec = parseOllamaShowMeta(parsed);
                _ollamaShowCache[key] = rec;
                done(null, rec);
                return;
            } catch (e) {
                done(e.message, null);
                return;
            }
        }
        done("HTTP " + xhr.status, null);
    };
    try {
        xhr.send(JSON.stringify({ model: mid }));
    } catch (e) {
        done(String(e), null);
    }
}

function getCachedOllamaMeta(endpoint, modelId) {
    var origin = originOf(endpoint);
    var mid = String(modelId || "").trim();
    if (!origin || !mid) return null;
    var key = origin + "|" + mid;
    return _ollamaShowCache.hasOwnProperty(key) ? _ollamaShowCache[key] : null;
}

// --- Persisted capability map helpers (for KConfig `modelCapabilities`) ------

function parsePersistedMap(jsonStr) {
    if (!jsonStr || typeof jsonStr !== "string") return {};
    try {
        var obj = JSON.parse(jsonStr);
        return (obj && typeof obj === "object" && !Array.isArray(obj)) ? obj : {};
    } catch (e) {
        return {};
    }
}

/**
 * Strip null/default fields so the persisted KConfig JSON stays compact while
 * remaining round-trippable through cloneRecord().
 */
function compactRecord(rec) {
    if (!rec || typeof rec !== "object") return null;
    var out = {};
    if (rec.reasoning && typeof rec.reasoning === "object") {
        var r = {};
        var src = rec.reasoning;
        if (typeof src.supported === "boolean") r.supported = src.supported;
        if (src.mandatory === true) r.mandatory = true;
        if (Array.isArray(src.efforts) && src.efforts.length > 0) r.efforts = src.efforts;
        if (typeof src.defaultEffort === "string" && src.defaultEffort.length > 0)
            r.defaultEffort = src.defaultEffort;
        if (typeof src.usesBudget === "boolean") r.usesBudget = src.usesBudget;
        if (typeof src.supportsDisable === "boolean") r.supportsDisable = src.supportsDisable;
        if (Object.keys(r).length > 0) out.reasoning = r;
    }
    if (typeof rec.supportsTemperature === "boolean")
        out.supportsTemperature = rec.supportsTemperature;
    if (typeof rec.maxOutputTokens === "number" && rec.maxOutputTokens > 0)
        out.maxOutputTokens = rec.maxOutputTokens;
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * Build a compact per-slot map for `modelIds` by merging nativeMetaMap with
 * any cached models.dev entries.
 */
function buildSlotCapabilityMap(modelIds, nativeMetaMap, catalog, apiType, providerName, endpoint, geminiAuthMethod) {
    var out = {};
    var providerIds = modelsDevProviderIds(apiType, providerName, endpoint, geminiAuthMethod);
    var ids = Array.isArray(modelIds) ? modelIds : [];
    for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        var nat = nativeMetaMap && nativeMetaMap[id] ? nativeMetaMap[id] : null;
        var dev = catalog ? lookupModelsDev(catalog, id, providerIds) : null;
        var merged = mergeRecords(nat, dev);
        var compact = compactRecord(merged);
        if (compact) out[id] = compact;
    }
    return out;
}

function getPersistedRecord(persistedMap, slot, modelId) {
    if (!persistedMap || !slot || !modelId) return null;
    var bucket = persistedMap[slot];
    if (!bucket || typeof bucket !== "object") return null;
    return bucket[modelId] || null;
}
