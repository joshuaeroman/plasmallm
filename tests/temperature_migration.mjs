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

const raw = fs.readFileSync(path.join(__dirname, "../package/contents/ui/profiles.js"), "utf8");
const src = raw.replace(/^\s*\.(import|pragma)\s+.*$/gm, "")
    + "\n;this.PROFILE_FIELDS = PROFILE_FIELDS; this.PROFILE_DEFAULTS = PROFILE_DEFAULTS;";
const P = { console };
vm.createContext(P);
vm.runInContext(src, P);

ok(P.PROFILE_FIELDS.indexOf("sendTemperature") !== -1, "sendTemperature in PROFILE_FIELDS");
eq(P.PROFILE_DEFAULTS.sendTemperature, false, "sendTemperature defaults to false");
eq(P.PROFILE_DEFAULTS.temperature, 100, "temperature defaults to 100");

const PRESET_URLS = [
    "http://localhost:11434/v1",
    "https://api.openai.com/v1",
    "https://api.anthropic.com",
    "https://generativelanguage.googleapis.com",
    "https://aiplatform.googleapis.com"
];

const profiles = [
    // Unedited legacy preset (temp 70) -> false, temperature preserved
    { id: "p1", providerName: "OpenAI", apiEndpoint: "https://api.openai.com/v1", temperature: 70 },
    // Unedited preset with trailing slash and temp 100 -> false
    { id: "p2", providerName: "Ollama (local)", apiEndpoint: "http://localhost:11434/v1/", temperature: 100 },
    // Edited temperature (non-70, non-100) on preset -> true, temperature preserved
    { id: "p3", providerName: "OpenAI", apiEndpoint: "https://api.openai.com/v1", temperature: 30 },
    // Edited temperature 0 on preset -> true, temperature preserved
    { id: "p4", providerName: "OpenAI", apiEndpoint: "https://api.openai.com/v1", temperature: 0 },
    // Custom providerName -> true even with default temp 70
    { id: "p5", providerName: "Custom", apiEndpoint: "https://api.openai.com/v1", temperature: 70 },
    // Non-preset endpoint (e.g. local proxy) -> true
    { id: "p6", providerName: "", apiEndpoint: "https://my-proxy.example/v1", temperature: 70 },
    // Gemini Agent Platform preset URL -> false
    { id: "p7", providerName: "Google Gemini", apiEndpoint: "https://aiplatform.googleapis.com", temperature: 70 },
    // Azure OpenAI with deployment URL and untouched temp -> false
    { id: "p8", providerName: "Azure OpenAI", apiEndpoint: "https://myres.openai.azure.com/openai/v1", temperature: 70 },
    // Azure OpenAI with edited temp -> true
    { id: "p9", providerName: "Azure OpenAI", apiEndpoint: "https://myres.openai.azure.com/openai/v1", temperature: 25 },
    // Already-migrated profile keeps explicit boolean value
    { id: "p10", providerName: "Custom", apiEndpoint: "https://my-proxy.example/v1", temperature: 20, sendTemperature: false }
];

P.seedSendTemperature(profiles, PRESET_URLS);

eq(profiles[0].sendTemperature, false, "p1: preset with legacy 70 -> false");
eq(profiles[0].temperature, 70, "p1: legacy temperature 70 preserved");
eq(profiles[1].sendTemperature, false, "p2: preset with trailing slash and 100 -> false");
eq(profiles[2].sendTemperature, true, "p3: preset with edited temp 30 -> true");
eq(profiles[2].temperature, 30, "p3: edited temperature 30 preserved");
eq(profiles[3].sendTemperature, true, "p4: preset with edited temp 0 -> true");
eq(profiles[3].temperature, 0, "p4: edited temperature 0 preserved");
eq(profiles[4].sendTemperature, true, "p5: Custom provider -> true");
eq(profiles[5].sendTemperature, true, "p6: unknown endpoint URL -> true");
eq(profiles[6].sendTemperature, false, "p7: Gemini Agent Platform -> false");
eq(profiles[7].sendTemperature, false, "p8: Azure OpenAI untouched temp -> false");
eq(profiles[8].sendTemperature, true, "p9: Azure OpenAI edited temp -> true");
eq(profiles[9].sendTemperature, false, "p10: explicit sendTemperature:false preserved");

// v3 -> v4 backfillProfiles with skipFields leaves sendTemperature undefined so
// v7 -> v8 still seeds Custom / edited-temperature profiles accurately.
const legacyV3 = [
    { id: "v3_custom", providerName: "Custom", apiEndpoint: "https://custom.local/v1", temperature: 70 },
    { id: "v3_edited", providerName: "OpenAI", apiEndpoint: "https://api.openai.com/v1", temperature: 40 }
];
P.backfillProfiles(legacyV3, ["sendTemperature"]);
eq(legacyV3[0].sendTemperature, undefined, "backfillProfiles skips sendTemperature when requested");
eq(legacyV3[1].sendTemperature, undefined, "backfillProfiles skips sendTemperature on preset too");
P.seedSendTemperature(legacyV3, PRESET_URLS);
eq(legacyV3[0].sendTemperature, true, "v3 -> v4 -> v8 seeds Custom profile to true");
eq(legacyV3[1].sendTemperature, true, "v3 -> v4 -> v8 seeds edited-temp profile to true");

// Top-level config fallback when no active profile exists.
eq(P.shouldSeedSendTemperature({ providerName: "OpenAI", apiEndpoint: "https://api.openai.com/v1", temperature: 100 }, PRESET_URLS),
    false, "top-level fallback: preset + 100 -> false");
eq(P.shouldSeedSendTemperature({ providerName: "Custom", apiEndpoint: "https://x.example/v1", temperature: 100 }, PRESET_URLS),
    true, "top-level fallback: Custom -> true");

if (failed) {
    console.error(failed + " failure(s)");
    process.exit(1);
}
console.log("temperature_migration: ok");
