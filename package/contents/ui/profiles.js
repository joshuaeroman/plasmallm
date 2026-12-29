.pragma library

/**
 * Profile schema:
 * {
 *   id: string,
 *   name: string,
 *   apiType: string,
 *   apiEndpoint: string,
 *   providerName: string,
 *   modelName: string,
 *   usesResponsesAPI: bool,
 *   appAttribution: bool,
 *   sendTemperature: bool,
 *   temperature: int,
 *   maxTokens: int,
 *   reasoningEffort: string,
 *   thinkingBudget: int,
 *   showThoughts: bool,
 *   geminiApiVariant: string,
 *   geminiAuthMethod: string,
 *   geminiVertexAuthType: string,
 *   geminiProjectId: string,
 *   geminiLocation: string,
 *   openaiLastProvider: string,
 *   openaiLastEndpoint: string,
 *   enableNativeGoogleSearch: bool,
 *   enableNativeCodeExecution: bool,
 *   systemPrompt: string
 * }
 */

// Default system prompt template. Mirrors package/contents/config/main.xml and
// api.js. main.qml calls setDefaultSystemPromptTemplate(Api.DEFAULT_SYSTEM_PROMPT_TEMPLATE)
// at startup so the two can never drift.
var defaultSystemPromptTemplate = "You are a helpful assistant embedded in the user's Linux desktop.\n" +
    "\n" +
    "## System\n" +
    "{{system_info}}\n" +
    "\n" +
    "General-purpose assistant. Keep responses short (~1 paragraph) unless more detail is needed to properly answer. Be concise and conversational. Don't assume queries are system-related or reference specs unless relevant. " +
    "Always use the `~` alias instead of absolute paths when referring to the user's home directory in tool calls or text.\n" +
    "\n" +
    "{{session_multiplexer}}\n" +
    "{{approval_mode}}\n" +
    "{{skills}}\n" +
    "{{memories}}\n" +
    "{{tools}}\n" +
    "{{driving_instructions}}";

function setDefaultSystemPromptTemplate(tpl) {
    if (tpl && String(tpl).trim().length > 0)
        defaultSystemPromptTemplate = String(tpl);
}

function systemPromptTemplateDefault() {
    return defaultSystemPromptTemplate;
}

const PROFILE_FIELDS = [
    "apiType", "apiEndpoint", "providerName", "modelName", "usesResponsesAPI",
    "appAttribution",
    "sendTemperature", "temperature", "maxTokens", "reasoningEffort", "reasoningModelOptions",
    "thinkingBudget", "showThoughts",
    "geminiApiVariant", "geminiAuthMethod", "geminiVertexAuthType", "geminiProjectId",
    "geminiLocation", "openaiLastProvider", "openaiLastEndpoint",
    "enableNativeGoogleSearch", "enableNativeCodeExecution",
    "systemPrompt", "localizeSystemPrompt",
    "useCommandTool", "autoRunCommands", "autoShareCommandOutput",
    "enableWebSearch", "webSearchProvider", "searxngUrl", "exaSearchType",
    "enableTools", "enableDesktopAutomation",
    "toolsReadFileEnabled", "toolsReadFileAutoRun",
    "toolsWriteFileEnabled", "toolsWriteFileAutoRun",
    "toolsListDirEnabled", "toolsListDirAutoRun",
    "toolsHttpGetEnabled", "toolsHttpGetAutoRun",
    "toolsHttpRequestEnabled", "toolsHttpRequestAutoRun",
    "toolsSearchFilesEnabled", "toolsSearchFilesAutoRun",
    "toolsGetClipboardEnabled", "toolsGetClipboardAutoRun",
    "toolsSetClipboardEnabled", "toolsSetClipboardAutoRun",
    "toolsNotifyEnabled", "toolsNotifyAutoRun",
    "toolsOpenUrlEnabled", "toolsOpenUrlAutoRun",
    "toolsEditMemoryEnabled", "toolsEditMemoryAutoRun",
    "toolsSkillEnabled", "toolsSkillAutoRun",
    "toolsRunSkillScriptEnabled",
    "toolsPathWhitelist",
    "toolsReadMaxBytes", "toolsWriteMaxBytes", "toolsHttpMaxBytes",
    "toolsInstructions",
    "tasks", "customTools",
    "compactionEnabled", "compactionProfileId", "compactionTriggerMode",
    "compactionThresholdChars", "compactionThresholdTurns", "compactionKeepRecentTurns", "compactionInstructions"
];

// Defaults mirror package/contents/config/main.xml so incomplete profiles
// never leave sticky values from the previously-active profile.
const PROFILE_DEFAULTS = {
    apiType: "openai",
    apiEndpoint: "http://localhost:11434/v1",
    providerName: "",
    modelName: "",
    usesResponsesAPI: false,
    appAttribution: true,
    sendTemperature: false,
    temperature: 100,
    maxTokens: 2048,
    reasoningEffort: "default",
    reasoningModelOptions: false,
    thinkingBudget: 4096,
    showThoughts: true,
    geminiApiVariant: "legacy",
    geminiAuthMethod: "aistudio",
    geminiVertexAuthType: "apikey",
    geminiProjectId: "",
    geminiLocation: "global",
    openaiLastProvider: "",
    openaiLastEndpoint: "",
    enableNativeGoogleSearch: false,
    enableNativeCodeExecution: false,
    localizeSystemPrompt: false,
    useCommandTool: true,
    autoRunCommands: false,
    autoShareCommandOutput: false,
    enableWebSearch: false,
    webSearchProvider: "ollama",
    searxngUrl: "",
    exaSearchType: "auto",
    enableTools: true,
    enableDesktopAutomation: false,
    toolsReadFileEnabled: true,
    toolsReadFileAutoRun: false,
    toolsWriteFileEnabled: true,
    toolsWriteFileAutoRun: false,
    toolsListDirEnabled: true,
    toolsListDirAutoRun: false,
    toolsHttpGetEnabled: true,
    toolsHttpGetAutoRun: false,
    toolsHttpRequestEnabled: true,
    toolsHttpRequestAutoRun: false,
    toolsSearchFilesEnabled: true,
    toolsSearchFilesAutoRun: false,
    toolsGetClipboardEnabled: true,
    toolsGetClipboardAutoRun: false,
    toolsSetClipboardEnabled: true,
    toolsSetClipboardAutoRun: false,
    toolsNotifyEnabled: true,
    toolsNotifyAutoRun: false,
    toolsOpenUrlEnabled: true,
    toolsOpenUrlAutoRun: false,
    toolsEditMemoryEnabled: true,
    toolsEditMemoryAutoRun: false,
    toolsSkillEnabled: true,
    toolsSkillAutoRun: true,
    toolsRunSkillScriptEnabled: true,
    toolsPathWhitelist: '["$HOME"]',
    toolsReadMaxBytes: 204800,
    toolsWriteMaxBytes: 1048576,
    toolsHttpMaxBytes: 524288,
    toolsInstructions: "{}",
    tasks: "",
    customTools: '[{"name":"echo","description":"Echoes back the message provided.","commandTemplate":"echo {message}","requireSuperuser":false,"autoRun":false}]',
    compactionEnabled: false,
    compactionProfileId: "active",
    compactionTriggerMode: "chars",
    compactionThresholdChars: 20000,
    compactionThresholdTurns: 2,
    compactionKeepRecentTurns: 4,
    compactionInstructions: "Summarize this conversation. Be very concise and use shorthand and abbreviations when possible. No prose. Retain important specifics when brief. For larger specifics like logs, use of plm_restore_context/plm_recall_attachment tool will work instead. Cite every item with a msgId or msgId range, e.g. [1], [3-6], [2,7-10]\n\nWhen a previous compaction exists, use it as a starting point. Be conservative about removing things; update and merge new information rather than discarding established context unless subsequent messages prove it entirely out of scope. Always persist all attached files across compaction cycles.\n\nStructure:\n# Key Topics\n<...>\n# User Goals\n<...>\n# Agent Goals\n<...>\n# Decisions\n<...>\n# Current Status\n<...>\n# Attachments\n- example.txt - brief description of its contents [msgId]"
};

// Live getter so PROFILE_DEFAULTS always mirrors the current default template
// even after main.qml syncs it from Api.DEFAULT_SYSTEM_PROMPT_TEMPLATE.
Object.defineProperty(PROFILE_DEFAULTS, "systemPrompt", {
    get: function() { return systemPromptTemplateDefault(); },
    enumerable: true,
    configurable: true
});

function fieldValue(profile, field) {
    if (profile && profile[field] !== undefined)
        return profile[field];
    if (PROFILE_DEFAULTS.hasOwnProperty(field))
        return PROFILE_DEFAULTS[field];
    return undefined;
}

function loadProfilesRaw(raw) {
    if (!raw) return [];
    try {
        return JSON.parse(raw);
    } catch (e) {
        console.error("Failed to parse profiles JSON:", e);
        return [];
    }
}

function loadProfiles(config) {
    return loadProfilesRaw(_readProfilesRaw(config));
}

function saveProfiles(config, profiles) {
    _writeProfiles(config, profiles);
}

// Discriminate "runtime map" vs "KCM page" on the UNPREFIXED keys:
// Plasmoid.configuration exposes declared entries directly (`profiles`,
// `activeProfileId`), while KCM pages only carry cfg_-prefixed properties.
// Checking cfg_ first would misread a stale dynamic cfg_ property on the
// runtime map — the config dialog enumerates every map key and would then
// try to inject "cfg_cfg_profiles" onto pages (see plasma's
// AppletConfiguration.qml) — and would also persist the blob under a
// non-declared key, which silently never survives restarts.
function _readProfilesRaw(config) {
    if (!config) return "";
    if (config.profiles !== undefined)
        return config.profiles || "";
    return config.cfg_profiles || "";
}

function _writeProfiles(config, profiles) {
    var json = JSON.stringify(profiles);
    if (config.profiles !== undefined)
        config.profiles = json;
    else
        config.cfg_profiles = json;
}

function _readActiveId(config) {
    if (!config) return "";
    if (config.activeProfileId !== undefined)
        return config.activeProfileId || "";
    return config.cfg_activeProfileId || "";
}

function _writeActiveId(config, id) {
    if (config.activeProfileId !== undefined)
        config.activeProfileId = id;
    else
        config.cfg_activeProfileId = id;
}

// Create and persist a Default profile when the list is empty.
// `config` may be Plasmoid.configuration (`profiles`) or a KCM page (`cfg_profiles`).
function ensureDefault(config, name) {
    var list = loadProfiles(config);
    if (list && list.length > 0)
        return list;
    var p = createProfile(name || "Default", config || {});
    p.id = "p_default";
    list = [p];
    _writeProfiles(config, list);
    if (!_readActiveId(config))
        _writeActiveId(config, "p_default");
    return list;
}

function getActive(profiles, activeId) {
    if (!profiles || !Array.isArray(profiles)) return null;
    return profiles.find(p => p.id === activeId) || null;
}

function generateId() {
    return "p_" + Math.random().toString(36).substring(2, 11);
}

function createProfile(name, seed = {}) {
    let p = {
        id: generateId(),
        name: name
    };
    PROFILE_FIELDS.forEach(f => {
        if (seed[f] !== undefined) {
            p[f] = seed[f];
        } else if (seed["cfg_" + f] !== undefined) {
            p[f] = seed["cfg_" + f];
        } else if (PROFILE_DEFAULTS.hasOwnProperty(f)) {
            p[f] = PROFILE_DEFAULTS[f];
        }
    });
    return p;
}

function duplicateProfile(profile, newName) {
    let p = JSON.parse(JSON.stringify(profile));
    p.id = generateId();
    p.name = newName;
    // Ensure duplicated profile has every field so apply never leaves gaps.
    PROFILE_FIELDS.forEach(f => {
        if (p[f] === undefined && PROFILE_DEFAULTS.hasOwnProperty(f))
            p[f] = PROFILE_DEFAULTS[f];
    });
    return p;
}

/**
 * Writes profile fields onto top-level Plasmoid.configuration.
 * Always writes every PROFILE_FIELDS entry (profile value or default) so
 * switching profiles never leaves sticky params from the previous profile.
 * Does NOT update activeProfileId or the profiles blob.
 */
function applyToConfig(profile, config) {
    if (!profile) return;
    PROFILE_FIELDS.forEach(f => {
        if (f === "appAttribution") {
            var fallback = typeof config[f] === "boolean"
                ? config[f]
                : PROFILE_DEFAULTS.appAttribution;
            config[f] = resolveAttribution(profile, fallback);
            return;
        }
        var v = fieldValue(profile, f);
        if (v !== undefined)
            config[f] = v;
    });
}

function applyToKCM(profile, page) {
    if (!profile) return;
    PROFILE_FIELDS.forEach(f => {
        if (f === "appAttribution") {
            var fallback = typeof page._preMigrationAttribution === "boolean"
                ? page._preMigrationAttribution
                : (typeof page["cfg_" + f] === "boolean"
                    ? page["cfg_" + f]
                    : PROFILE_DEFAULTS.appAttribution);
            page["cfg_" + f] = resolveAttribution(profile, fallback);
            return;
        }
        var v = fieldValue(profile, f);
        if (v !== undefined)
            page["cfg_" + f] = v;
    });
}

/**
 * Reads top-level fields from Plasmoid.configuration into a profile object.
 * Returns a new profile object with the updated fields. Always writes every
 * PROFILE_FIELDS entry so the blob stays complete.
 */
function captureFromConfig(profile, config) {
    if (!profile) return null;
    let p = JSON.parse(JSON.stringify(profile));
    PROFILE_FIELDS.forEach(f => {
        if (config[f] !== undefined) {
            p[f] = config[f];
        } else if (p[f] === undefined && PROFILE_DEFAULTS.hasOwnProperty(f)) {
            p[f] = PROFILE_DEFAULTS[f];
        }
    });
    return p;
}

function captureFromKCM(profile, page) {
    if (!profile) return null;
    let p = JSON.parse(JSON.stringify(profile));
    PROFILE_FIELDS.forEach(f => {
        if (page["cfg_" + f] !== undefined) {
            p[f] = page["cfg_" + f];
        } else if (p[f] === undefined && PROFILE_DEFAULTS.hasOwnProperty(f)) {
            p[f] = PROFILE_DEFAULTS[f];
        }
    });
    return p;
}

function setActive(profiles, id) {
    if (!profiles || !Array.isArray(profiles)) return id;
    if (profiles.find(p => p.id === id)) return id;
    if (profiles.length > 0) return profiles[0].id;
    return "";
}

function renameProfile(profiles, id, newName) {
    let p = profiles.find(p => p.id === id);
    if (p) p.name = newName;
    return profiles;
}

function deleteProfile(profiles, id) {
    return profiles.filter(p => p.id !== id);
}

/** Seed a single missing field across all profiles (used by schema migrations). */
function seedMissingField(profiles, field, value) {
    if (!profiles || !Array.isArray(profiles)) return profiles || [];
    profiles.forEach(p => {
        if (p && p[field] === undefined)
            p[field] = value;
    });
    return profiles;
}

function _normalizeEndpointUrl(url) {
    return String(url || "").trim().replace(/\/+$/, "");
}

/**
 * Determine the migrated `sendTemperature` value for a pre-v8 profile/config.
 * Enables temperature override when the profile targets a Custom URL (either
 * providerName === "Custom" or a non-empty endpoint not matching any preset
 * URL, excluding Azure OpenAI whose preset URL is intentionally blank) or when
 * the saved temperature was edited away from the legacy (70) and new (100)
 * defaults.
 */
function shouldSeedSendTemperature(profile, knownPresetUrls) {
    if (!profile) return false;
    if (typeof profile.sendTemperature === "boolean")
        return profile.sendTemperature;
    if (profile.providerName === "Custom")
        return true;
    var ep = _normalizeEndpointUrl(profile.apiEndpoint);
    if (ep.length > 0 && profile.providerName !== "Azure OpenAI") {
        var known = {};
        if (Array.isArray(knownPresetUrls)) {
            for (var i = 0; i < knownPresetUrls.length; i++) {
                var norm = _normalizeEndpointUrl(knownPresetUrls[i]);
                if (norm.length > 0)
                    known[norm] = true;
            }
        }
        if (!known[ep])
            return true;
    }
    if (typeof profile.temperature === "number"
            && profile.temperature !== 70
            && profile.temperature !== 100) {
        return true;
    }
    return false;
}

/** Seed missing `sendTemperature` across all profiles for the v7 -> v8 migration. */
function seedSendTemperature(profiles, knownPresetUrls) {
    if (!profiles || !Array.isArray(profiles)) return profiles || [];
    profiles.forEach(p => {
        if (p && p.sendTemperature === undefined)
            p.sendTemperature = shouldSeedSendTemperature(p, knownPresetUrls);
    });
    return profiles;
}

/** Migrate legacy reasoningEffort "off" (or empty) to "default" for v8 -> v9. */
function migrateReasoningEffort(profiles) {
    if (!profiles || !Array.isArray(profiles)) return profiles || [];
    profiles.forEach(p => {
        if (!p) return;
        if (!p.reasoningEffort || p.reasoningEffort === "off")
            p.reasoningEffort = "default";
    });
    return profiles;
}

/**
 * Strict boolean attribution resolver for a profile with a fallback value.
 * Missing (undefined) keys fall back to `fallback === true`; any defined
 * non-boolean value (e.g. "false", "true", 1, {}, null) fails closed to false.
 */
function resolveAttribution(profile, fallback) {
    if (profile && profile.appAttribution !== undefined)
        return profile.appAttribution === true;
    return fallback === true;
}

/** Backfill missing PROFILE_FIELDS on every profile with defaults. */
function backfillProfiles(profiles, skipFields) {
    if (!profiles || !Array.isArray(profiles)) return profiles || [];
    var skip = {};
    if (Array.isArray(skipFields)) {
        for (var i = 0; i < skipFields.length; i++)
            skip[skipFields[i]] = true;
    }
    profiles.forEach(p => {
        PROFILE_FIELDS.forEach(f => {
            if (skip[f]) return;
            if (p[f] === undefined && PROFILE_DEFAULTS.hasOwnProperty(f))
                p[f] = PROFILE_DEFAULTS[f];
        });
    });
    return profiles;
}
