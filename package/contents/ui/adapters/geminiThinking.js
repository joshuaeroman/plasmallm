/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

// Pure helpers for Gemini generateContent thinkingConfig.
// Node tests load this with vm.runInContext (no QML imports).
//
// Platform differences (live-verified via curl):
//   Gemini 2.5 (AI Studio & Agent Platform / Vertex):
//     Rejects thinkingLevel ("thinking_level is not supported by this model")
//     → always use thinkingBudget
//   Gemini 3+ / 4+ (AI Studio & Agent Platform / Vertex):
//     Accepts thinkingLevel ("MINIMAL", "LOW", "MEDIUM", "HIGH")
//     Pro models (e.g. gemini-3.1-pro-preview) & gemini-flash-latest reject MINIMAL
//     AI Studio gemini-flash-lite-latest / 3.5-flash-lite / 3.6-flash-lite reject thinkingBudget:0

function isAgentPlatform(authMethod) {
    return authMethod === "agentplatform";
}

// AI Studio models that 400 on thinkingBudget:0.
function rejectsBudgetZeroOnAiStudio(model) {
    var m = String(model || "").toLowerCase();
    if (!m)
        return false;
    if (m === "gemini-flash-lite-latest")
        return true;
    // 3.5 / 3.6 flash-lite on AI Studio rejected budget 0 in testing.
    if (m.indexOf("3.5-flash-lite") !== -1 || m.indexOf("3.6-flash-lite") !== -1)
        return true;
    // Rolling lite aliases that currently map to the above.
    if (m.indexOf("flash-lite-latest") !== -1)
        return true;
    return false;
}

// gemini-flash-latest and Pro models (e.g. gemini-3.1-pro-preview) reject MINIMAL.
function supportsMinimalThinkingLevel(model) {
    var m = String(model || "").toLowerCase();
    if (m === "gemini-flash-latest")
        return false;
    if (/(^|-)pro($|-)/.test(m))
        return false;
    return true;
}

// True when this Gemini model accepts thinkingLevel (Gemini 3+ / 4+ or
// authoritative effort metadata). Gemini 2.5 / 2.0 always reject thinkingLevel.
function supportsThinkingLevel(model, modelCaps) {
    var m = String(model || "").toLowerCase();
    if (m.indexOf("gemini-2.5") !== -1 || m.indexOf("gemini-2.0") !== -1)
        return false;
    if (modelCaps && !modelCaps.isFallback && modelCaps.reasoning) {
        if (Array.isArray(modelCaps.reasoning.efforts) && modelCaps.reasoning.efforts.length > 0)
            return true;
        if (modelCaps.reasoning.usesBudget === true)
            return false;
    }
    if (!m) return false;
    if (/gemini-(3|4)(\.|-|$)/.test(m))
        return true;
    return false;
}

function budgetToThinkingLevel(budget, model) {
    var b = budget | 0;
    if (b <= 0) {
        if (supportsMinimalThinkingLevel(model))
            return "MINIMAL";
        return "LOW";
    }
    if (b <= 1024)
        return "LOW";
    if (b <= 8192)
        return "MEDIUM";
    return "HIGH";
}

// Build generationConfig.thinkingConfig for streamGenerateContent / generateContent.
// Never send both thinkingBudget and thinkingLevel (API 400).
// authMethod: "aistudio" | "agentplatform" | other/empty treated as aistudio.
// reasoningEffort (optional): canonical effort string ("default", "none",
// "minimal", "low", "medium", "high", "xhigh"). When omitted (undefined),
// preserves legacy 4-arg budget behavior.
function buildThinkingConfig(model, thinkingBudget, showThoughts, authMethod, reasoningEffort, modelCaps) {
    var cfg = {};
    if (showThoughts)
        cfg.includeThoughts = true;

    // Unified effort path when caller passes reasoningEffort explicitly.
    if (reasoningEffort !== undefined) {
        var eff = String(reasoningEffort || "").trim().toLowerCase();
        if (!eff || eff === "off") eff = "default";

        if (supportsThinkingLevel(model, modelCaps)) {
            if (eff === "default" || eff === "auto" || eff === "adaptive") {
                return cfg;
            }
            var level = null;
            if (eff === "none" || eff === "minimal") {
                level = supportsMinimalThinkingLevel(model) ? "MINIMAL" : "LOW";
            } else if (eff === "low") {
                level = "LOW";
            } else if (eff === "medium") {
                level = "MEDIUM";
            } else if (eff === "high" || eff === "xhigh" || eff === "max") {
                level = "HIGH";
            }
            if (level)
                cfg.thinkingLevel = level;
            return cfg;
        }

        // Budget-only models (e.g. Gemini 2.5): map "none" to budget 0.
        var effortBudget = (eff === "none") ? 0 : (thinkingBudget | 0);
        if (effortBudget < 0) effortBudget = 0;
        if (!isAgentPlatform(authMethod) && effortBudget === 0 && rejectsBudgetZeroOnAiStudio(model)) {
            cfg.thinkingLevel = budgetToThinkingLevel(0, model);
            return cfg;
        }
        cfg.thinkingBudget = effortBudget;
        return cfg;
    }

    var budget = thinkingBudget | 0;
    if (budget < 0)
        budget = 0;

    // Legacy 4-arg Vertex / Agent Platform behavior: never send thinkingLevel.
    if (isAgentPlatform(authMethod)) {
        cfg.thinkingBudget = budget;
        return cfg;
    }

    // Legacy 4-arg AI Studio behavior: only switch to thinkingLevel when budget:0 is invalid.
    if (budget === 0 && rejectsBudgetZeroOnAiStudio(model)) {
        cfg.thinkingLevel = budgetToThinkingLevel(0, model);
        return cfg;
    }

    cfg.thinkingBudget = budget;
    return cfg;
}
