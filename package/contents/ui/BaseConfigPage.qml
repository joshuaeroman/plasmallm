/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

import QtQuick
import org.kde.kcmutils
import "profiles.js" as Profiles

SimpleKCM {
    id: basePage
    
    readonly property var rootItem: basePage

    // Declared here because Plasma injects all cfg_ properties onto every config page.
    // By centralizing them in this base component, we avoid duplication and console warnings.

    property bool _switchingProfile: false
    property bool _initialized: false
    // Snapshot of the pre-v7 global attribution setting so switching or editing
    // profiles in Settings before main.qml runs v6 -> v7 never leaks one
    // profile's edit onto unmigrated sibling profiles.
    property var _preMigrationAttribution: undefined
    property bool _appAttributionTouched: false
    property bool _sendTemperatureTouched: false

    // Config transaction: multi-field writes set _configTxnDepth > 0 so
    // onCfg_* handlers skip side effects (wallet/models/capture). endConfigTxn
    // bumps _configGen and runs reconcileConfig once on complete state.
    property int _configTxnDepth: 0
    property int _configGen: 0
    readonly property bool inConfigTxn: _configTxnDepth > 0

    Component.onCompleted: {
        // Use a timer to ensure all child components have finished their own onCompleted
        // and any initial bindings have settled.
        Qt.callLater(() => {
            Profiles.ensureDefault(basePage, i18n("Default"));
            if (cfg_profilesSchemaVersion < 7)
                _preMigrationAttribution = (cfg_openrouterAttribution === true);
            _initialized = true;
            // Re-sync model/provider combos after init so opening settings does
            // not leave ComboBox stuck on index 0 after model assignment.
            if (typeof syncModelComboIndex === "function")
                syncModelComboIndex();
            if (typeof syncEndpointPresetIndex === "function")
                syncEndpointPresetIndex();
        });
    }

    function seedPreMigrationAttribution(profiles) {
        if (cfg_profilesSchemaVersion < 7 && typeof _preMigrationAttribution === "boolean")
            Profiles.seedMissingField(profiles, "appAttribution", _preMigrationAttribution);
    }

    function effectiveFallbackAttribution() {
        return (cfg_profilesSchemaVersion < 7 && typeof _preMigrationAttribution === "boolean")
            ? _preMigrationAttribution
            : (cfg_appAttribution === true);
    }

    function effectiveActiveAttribution() {
        if (cfg_profilesSchemaVersion < 7 && typeof _preMigrationAttribution === "boolean") {
            var list = Profiles.loadProfilesRaw(cfg_profiles);
            var active = Profiles.getActive(list, cfg_activeProfileId);
            return Profiles.resolveAttribution(active, _preMigrationAttribution);
        }
        return cfg_appAttribution === true;
    }

    function captureNow() {
        captureDebounce.stop();
        if (!_initialized || _switchingProfile || inConfigTxn) return;
        var profiles = Profiles.loadProfilesRaw(cfg_profiles);
        seedPreMigrationAttribution(profiles);
        var active = Profiles.getActive(profiles, cfg_activeProfileId);
        if (!active) return;
        var updated = Profiles.captureFromKCM(active, basePage);
        // On a pre-v7 config where cfg_appAttribution still holds its KConfig
        // default (true) while the user edited an unrelated setting, keep the
        // seeded/existing profile value rather than overwriting an opt-out.
        if (cfg_profilesSchemaVersion < 7 && !_appAttributionTouched &&
                typeof active.appAttribution === "boolean") {
            updated.appAttribution = active.appAttribution;
        }
        // On a pre-v8 config, leave sendTemperature undefined in the profile
        // blob unless the user explicitly changed it, so main.qml's v7 -> v8
        // migration still seeds it from the profile's endpoint/temperature.
        if (cfg_profilesSchemaVersion < 8 && !_sendTemperatureTouched &&
                active.sendTemperature === undefined) {
            delete updated.sendTemperature;
        }
        for (var i = 0; i < profiles.length; i++) {
            if (profiles[i].id === updated.id) {
                profiles[i] = updated;
                break;
            }
        }
        var newBlob = JSON.stringify(profiles);
        if (cfg_profiles !== newBlob) {
            cfg_profiles = newBlob;
        }
    }

    Timer {
        id: captureDebounce
        interval: 250
        repeat: false
        onTriggered: captureNow()
    }

    // Debounced fallback when cfg changes arrive outside an explicit entry
    // point (KCM Apply, external write). Coalesces a burst of property updates
    // into one reconcile.
    Timer {
        id: fallbackReconcileDebounce
        interval: 80
        repeat: false
        onTriggered: {
            if (!_initialized || inConfigTxn || _switchingProfile) return;
            _configGen++;
            if (typeof reconcileConfig === "function")
                reconcileConfig({}, _configGen);
            else
                triggerCapture();
        }
    }

    function beginConfigTxn() {
        _configTxnDepth++;
    }

    function endConfigTxn(opts) {
        if (_configTxnDepth > 0)
            _configTxnDepth--;
        if (_configTxnDepth > 0)
            return;
        _configGen++;
        if (typeof reconcileConfig === "function")
            reconcileConfig(opts || {}, _configGen);
        else
            triggerCapture();
    }

    // Schedule a single reconcile for out-of-band cfg changes.
    function scheduleFallbackReconcile() {
        if (!_initialized || inConfigTxn || _switchingProfile) return;
        fallbackReconcileDebounce.restart();
    }

    function triggerCapture() {
        if (!_initialized || _switchingProfile || inConfigTxn) return;
        captureDebounce.restart();
    }

    property string cfg_apiEndpoint
    property string cfg_apiEndpointDefault
    property string cfg_apiType
    property string cfg_apiTypeDefault
    property string cfg_providerName
    property string cfg_providerNameDefault
    property string cfg_modelName
    property string cfg_modelNameDefault
    property string cfg_apiKey
    property string cfg_apiKeyDefault
    property bool cfg_sendTemperature
    property bool cfg_sendTemperatureDefault
    property int cfg_temperature
    property int cfg_temperatureDefault
    property int cfg_maxTokens
    property int cfg_maxTokensDefault
    property string cfg_reasoningEffort
    property string cfg_reasoningEffortDefault
    property bool cfg_reasoningModelOptions
    property bool cfg_reasoningModelOptionsDefault
    property int cfg_thinkingBudget
    property int cfg_thinkingBudgetDefault
    property bool cfg_showThoughts
    property bool cfg_showThoughtsDefault
    property bool cfg_showNotificationsMinimized
    property bool cfg_showNotificationsMinimizedDefault
    property bool cfg_usesResponsesAPI
    property bool cfg_usesResponsesAPIDefault
    property bool cfg_appAttribution
    property bool cfg_appAttributionDefault
    property bool cfg_openrouterAttribution
    property bool cfg_openrouterAttributionDefault
    property string cfg_geminiApiVariant
    property string cfg_geminiApiVariantDefault
    property string cfg_geminiAuthMethod
    property string cfg_geminiAuthMethodDefault
    property string cfg_geminiVertexAuthType
    property string cfg_geminiVertexAuthTypeDefault
    property string cfg_geminiProjectId
    property string cfg_geminiProjectIdDefault
    property string cfg_geminiLocation
    property string cfg_geminiLocationDefault
    property int cfg_chatSpacing
    property int cfg_chatSpacingDefault
    property string cfg_userName
    property string cfg_userNameDefault
    property string cfg_assistantName
    property string cfg_assistantNameDefault
    property bool cfg_showModelNameAsAssistant
    property bool cfg_showModelNameAsAssistantDefault
    property bool cfg_useCustomUserColor
    property bool cfg_useCustomUserColorDefault
    property color cfg_userColor
    property color cfg_userColorDefault
    property bool cfg_useCustomAssistantColor
    property bool cfg_useCustomAssistantColorDefault
    property color cfg_assistantColor
    property color cfg_assistantColorDefault
    property bool cfg_useCustomFont
    property bool cfg_useCustomFontDefault
    property string cfg_customFontFamily
    property string cfg_customFontFamilyDefault
    property int cfg_customFontSize
    property int cfg_customFontSizeDefault
    property bool cfg_useCustomCodeFont
    property bool cfg_useCustomCodeFontDefault
    property string cfg_customCodeFontFamily
    property string cfg_customCodeFontFamilyDefault
    property int cfg_customCodeFontSize
    property int cfg_customCodeFontSizeDefault
    property bool cfg_useCustomThoughtsFont
    property bool cfg_useCustomThoughtsFontDefault
    property string cfg_customThoughtsFontFamily
    property string cfg_customThoughtsFontFamilyDefault
    property int cfg_customThoughtsFontSize
    property int cfg_customThoughtsFontSizeDefault
    property string cfg_customSystemPrompt
    property string cfg_customSystemPromptDefault
    property string cfg_systemPrompt
    property string cfg_systemPromptDefault
    property bool cfg_systemPromptMigrated
    property bool cfg_systemPromptMigratedDefault
    property bool cfg_localizeSystemPrompt
    property bool cfg_localizeSystemPromptDefault
    property bool cfg_resizeImageAttachments
    property bool cfg_resizeImageAttachmentsDefault
    property bool cfg_saveChatHistory
    property bool cfg_saveChatHistoryDefault
    property string cfg_chatSaveFormat
    property string cfg_chatSaveFormatDefault
    property bool cfg_autoShareCommandOutput
    property bool cfg_autoShareCommandOutputDefault
    property bool cfg_autoRunCommands
    property bool cfg_autoRunCommandsDefault
    property bool cfg_showProviderInTitle
    property bool cfg_showProviderInTitleDefault
    property bool cfg_sysInfoOS
    property bool cfg_sysInfoOSDefault
    property bool cfg_sysInfoShell
    property bool cfg_sysInfoShellDefault
    property bool cfg_sysInfoHostname
    property bool cfg_sysInfoHostnameDefault
    property bool cfg_sysInfoKernel
    property bool cfg_sysInfoKernelDefault
    property bool cfg_sysInfoDesktop
    property bool cfg_sysInfoDesktopDefault
    property bool cfg_sysInfoUser
    property bool cfg_sysInfoUserDefault
    property bool cfg_sysInfoCPU
    property bool cfg_sysInfoCPUDefault
    property bool cfg_sysInfoMemory
    property bool cfg_sysInfoMemoryDefault
    property bool cfg_sysInfoGPU
    property bool cfg_sysInfoGPUDefault
    property bool cfg_sysInfoDisk
    property bool cfg_sysInfoDiskDefault
    property bool cfg_sysInfoNetwork
    property bool cfg_sysInfoNetworkDefault
    property bool cfg_sysInfoLocale
    property bool cfg_sysInfoLocaleDefault
    property bool cfg_xdgMigrationDone
    property bool cfg_xdgMigrationDoneDefault
    property bool cfg_sysInfoDateTime
    property bool cfg_sysInfoDateTimeDefault
    property string cfg_gatheredSysInfo
    property string cfg_gatheredSysInfoDefault
    property int cfg_apiKeyVersion
    property int cfg_apiKeyVersionDefault
    property string cfg_apiKeysFallback
    property string cfg_apiKeysFallbackDefault
    property bool cfg_apiKeyMigrated
    property bool cfg_apiKeyMigratedDefault
    property int cfg_apiKeySlotSchemeVersion
    property int cfg_apiKeySlotSchemeVersionDefault
    property int cfg_autoClearMode
    property int cfg_autoClearModeDefault
    property int cfg_autoClearSeconds
    property int cfg_autoClearSecondsDefault
    property int cfg_autoClearMinutes
    property int cfg_autoClearMinutesDefault
    property string cfg_lastClosedTimestamp
    property string cfg_lastClosedTimestampDefault
    property string cfg_availableModels
    property string cfg_availableModelsDefault
    property string cfg_modelCapabilities
    property string cfg_modelCapabilitiesDefault
    property bool cfg_enableWebSearch
    property bool cfg_enableWebSearchDefault

    property bool cfg_enableNativeGoogleSearch
    property bool cfg_enableNativeGoogleSearchDefault

    property bool cfg_enableNativeCodeExecution
    property bool cfg_enableNativeCodeExecutionDefault
    property string cfg_webSearchProvider
    property string cfg_webSearchProviderDefault
    property string cfg_searxngUrl
    property string cfg_searxngUrlDefault
    property string cfg_searxngApiKey
    property string cfg_searxngApiKeyDefault
    property int cfg_searxngApiKeyVersion
    property int cfg_searxngApiKeyVersionDefault
    property string cfg_exaApiKey
    property string cfg_exaApiKeyDefault
    property int cfg_exaApiKeyVersion
    property int cfg_exaApiKeyVersionDefault
    property string cfg_exaSearchType
    property string cfg_exaSearchTypeDefault
    property string cfg_ollamaApiKey
    property string cfg_ollamaApiKeyDefault
    property string cfg_ollamaSearchApiKey
    property string cfg_ollamaSearchApiKeyDefault
    property int cfg_ollamaApiKeyVersion
    property int cfg_ollamaApiKeyVersionDefault
    property int cfg_ollamaSearchApiKeyVersion
    property int cfg_ollamaSearchApiKeyVersionDefault
    property bool cfg_webSearchMigrated
    property bool cfg_webSearchMigratedDefault
    property string cfg_openaiLastProvider
    property string cfg_openaiLastProviderDefault
    property string cfg_openaiLastEndpoint
    property string cfg_openaiLastEndpointDefault
    property string cfg_profiles
    property string cfg_profilesDefault
    property string cfg_activeProfileId
    property string cfg_activeProfileIdDefault
    property int cfg_profilesSchemaVersion
    property int cfg_profilesSchemaVersionDefault
    property string cfg_sttProfileId
    property string cfg_sttProfileIdDefault
    property bool cfg_sttEnabled
    property bool cfg_sttEnabledDefault
    property string cfg_sttProviderName
    property string cfg_sttProviderNameDefault
    property string cfg_sttApiEndpoint
    property string cfg_sttApiEndpointDefault
    property string cfg_sttModelName
    property string cfg_sttModelNameDefault
    property string cfg_sttBackend
    property string cfg_sttBackendDefault
    property string cfg_sttCliBinary
    property string cfg_sttCliBinaryDefault
    property string cfg_sttCliTask
    property string cfg_sttCliTaskDefault
    property string cfg_sttCliDevice
    property string cfg_sttCliDeviceDefault
    property bool cfg_sttCliFp16
    property bool cfg_sttCliFp16Default
    property int cfg_sttCliThreads
    property int cfg_sttCliThreadsDefault
    property string cfg_sttCliInitialPrompt
    property string cfg_sttCliInitialPromptDefault
    property string cfg_sttCliExtraArgs
    property string cfg_sttCliExtraArgsDefault
    property string cfg_sttLanguage
    property string cfg_sttLanguageDefault
    property int cfg_sttMaxSeconds
    property int cfg_sttMaxSecondsDefault
    property string cfg_sttMicMode
    property string cfg_sttMicModeDefault
    property int cfg_sttAutoHoldMs
    property int cfg_sttAutoHoldMsDefault
    property string cfg_sttPanelShortcut
    property string cfg_sttPanelShortcutDefault
    property string cfg_sttAvailableModels
    property string cfg_sttAvailableModelsDefault
    property bool cfg_sttMigratedFromProfile
    property bool cfg_sttMigratedFromProfileDefault

    property bool cfg_ttsEnabled
    property bool cfg_ttsEnabledDefault
    property bool cfg_ttsAutoRead
    property bool cfg_ttsAutoReadDefault
    property bool cfg_ttsAutoReadOnlyVoicePrompted
    property bool cfg_ttsAutoReadOnlyVoicePromptedDefault
    property bool cfg_ttsWaitUntilReady
    property bool cfg_ttsWaitUntilReadyDefault
    property string cfg_ttsStyleHint
    property string cfg_ttsStyleHintDefault
    property bool cfg_ttsAllowAgentStyleControl
    property bool cfg_ttsAllowAgentStyleControlDefault
    property string cfg_ttsBackend
    property string cfg_ttsBackendDefault
    property string cfg_ttsProviderName
    property string cfg_ttsProviderNameDefault
    property string cfg_ttsApiEndpoint
    property string cfg_ttsApiEndpointDefault
    property string cfg_ttsModelName
    property string cfg_ttsModelNameDefault
    property string cfg_ttsVoice
    property string cfg_ttsVoiceDefault
    property string cfg_ttsResponseFormat
    property string cfg_ttsResponseFormatDefault
    property int cfg_ttsRate
    property int cfg_ttsRateDefault
    property int cfg_ttsPitch
    property int cfg_ttsPitchDefault
    property string cfg_ttsLanguage
    property string cfg_ttsLanguageDefault
    property string cfg_ttsCliBinary
    property string cfg_ttsCliBinaryDefault
    property string cfg_ttsCliTemplate
    property string cfg_ttsCliTemplateDefault
    property string cfg_ttsCliExtraArgs
    property string cfg_ttsCliExtraArgsDefault
    property string cfg_ttsAvailableModels
    property string cfg_ttsAvailableModelsDefault
    property bool cfg_useCommandTool
    property bool cfg_useCommandToolDefault
    property bool cfg_commandValidatorEnabled
    property bool cfg_commandValidatorEnabledDefault
    property string cfg_commandValidatorProfileId
    property string cfg_commandValidatorProfileIdDefault
    property string cfg_commandValidatorBackend
    property string cfg_commandValidatorBackendDefault
    property double cfg_commandValidatorThreshold
    property double cfg_commandValidatorThresholdDefault
    property bool cfg_pin
    property bool cfg_pinDefault
    property string cfg_tasks
    property string cfg_tasksDefault
    property bool cfg_runCommandUsePty
    property bool cfg_runCommandUsePtyDefault
    property bool cfg_useSessionMultiplexer
    property bool cfg_useSessionMultiplexerDefault
    property string cfg_sessionMultiplexer
    property string cfg_sessionMultiplexerDefault
    property string cfg_sessionName
    property string cfg_sessionNameDefault

    property bool cfg_showIconProfile
    property bool cfg_showIconProfileDefault
    property bool cfg_showIconTasks
    property bool cfg_showIconTasksDefault
    property bool cfg_showIconAuto
    property bool cfg_showIconAutoDefault
    property bool cfg_showIconHistory
    property bool cfg_showIconHistoryDefault
    property string cfg_chatSummaryMode
    property string cfg_chatSummaryModeDefault
    property int cfg_chatSummaryInterval
    property int cfg_chatSummaryIntervalDefault
    property string cfg_chatSummaryProfileId
    property string cfg_chatSummaryProfileIdDefault
    property string cfg_chatHistoryLayout
    property string cfg_chatHistoryLayoutDefault
    property bool cfg_historySidebarCollapsed
    property bool cfg_historySidebarCollapsedDefault
    property bool cfg_showIconCopy
    property bool cfg_showIconCopyDefault
    property bool cfg_showIconCompacted
    property bool cfg_showIconCompactedDefault
    property bool cfg_showIconClear
    property bool cfg_showIconClearDefault
    property bool cfg_showIconSettings
    property bool cfg_showIconSettingsDefault
    property bool cfg_showIconPin
    property bool cfg_showIconPinDefault

    property bool cfg_enableTools
    property bool cfg_enableToolsDefault
    property bool cfg_enableDesktopAutomation
    property bool cfg_enableDesktopAutomationDefault
    property string cfg_desktopAutomationToken
    property string cfg_desktopAutomationTokenDefault

    property bool cfg_toolsReadFileEnabled
    property bool cfg_toolsReadFileEnabledDefault
    property bool cfg_toolsReadFileAutoRun
    property bool cfg_toolsReadFileAutoRunDefault
    property bool cfg_toolsWriteFileEnabled
    property bool cfg_toolsWriteFileEnabledDefault
    property bool cfg_toolsWriteFileAutoRun
    property bool cfg_toolsWriteFileAutoRunDefault
    property bool cfg_toolsListDirEnabled
    property bool cfg_toolsListDirEnabledDefault
    property bool cfg_toolsListDirAutoRun
    property bool cfg_toolsListDirAutoRunDefault
    property bool cfg_toolsHttpGetEnabled
    property bool cfg_toolsHttpGetEnabledDefault
    property bool cfg_toolsHttpGetAutoRun
    property bool cfg_toolsHttpGetAutoRunDefault
    property bool cfg_toolsHttpRequestEnabled
    property bool cfg_toolsHttpRequestEnabledDefault
    property bool cfg_toolsHttpRequestAutoRun
    property bool cfg_toolsHttpRequestAutoRunDefault
    property bool cfg_toolsSearchFilesEnabled
    property bool cfg_toolsSearchFilesEnabledDefault
    property bool cfg_toolsSearchFilesAutoRun
    property bool cfg_toolsSearchFilesAutoRunDefault
    property bool cfg_toolsGetClipboardEnabled
    property bool cfg_toolsGetClipboardEnabledDefault
    property bool cfg_toolsGetClipboardAutoRun
    property bool cfg_toolsGetClipboardAutoRunDefault
    property bool cfg_toolsSetClipboardEnabled
    property bool cfg_toolsSetClipboardEnabledDefault
    property bool cfg_toolsSetClipboardAutoRun
    property bool cfg_toolsSetClipboardAutoRunDefault
    property bool cfg_toolsNotifyEnabled
    property bool cfg_toolsNotifyEnabledDefault
    property bool cfg_toolsNotifyAutoRun
    property bool cfg_toolsNotifyAutoRunDefault
    property bool cfg_toolsOpenUrlEnabled
    property bool cfg_toolsOpenUrlEnabledDefault
    property bool cfg_toolsOpenUrlAutoRun
    property bool cfg_toolsOpenUrlAutoRunDefault
    property bool cfg_toolsEditMemoryEnabled
    property bool cfg_toolsEditMemoryEnabledDefault
    property bool cfg_toolsEditMemoryAutoRun
    property bool cfg_toolsEditMemoryAutoRunDefault
    property string cfg_toolsPathWhitelist
    property string cfg_toolsPathWhitelistDefault
    property int cfg_toolsReadMaxBytes
    property int cfg_toolsReadMaxBytesDefault
    property int cfg_toolsWriteMaxBytes
    property int cfg_toolsWriteMaxBytesDefault
    property int cfg_toolsHttpMaxBytes
    property int cfg_toolsHttpMaxBytesDefault
    property string cfg_toolsInstructions
    property string cfg_toolsInstructionsDefault
    property string cfg_toolsCollapseResults
    property string cfg_toolsCollapseResultsDefault
    property bool cfg_enableToolCallLimit
    property bool cfg_enableToolCallLimitDefault
    property int cfg_maxToolCallDepth
    property int cfg_maxToolCallDepthDefault
    property int cfg_latexRenderMode
    property int cfg_latexRenderModeDefault
    property string cfg_customTools
    property string cfg_customToolsDefault
    property string cfg_memoryPhrases
    property string cfg_memoryPhrasesDefault

    // Skills (per-skill toggles and scan dirs are global, not profile-captured)
    property bool cfg_skillsEnabled
    property bool cfg_skillsEnabledDefault
    property bool cfg_toolsSkillEnabled
    property bool cfg_toolsSkillEnabledDefault
    property bool cfg_toolsSkillAutoRun
    property bool cfg_toolsSkillAutoRunDefault
    property bool cfg_toolsRunSkillScriptEnabled
    property bool cfg_toolsRunSkillScriptEnabledDefault
    property string cfg_skillsDisabledList
    property string cfg_skillsDisabledListDefault
    property string cfg_skillsScriptsAutoRun
    property string cfg_skillsScriptsAutoRunDefault
    property bool cfg_skillsScanClaude
    property bool cfg_skillsScanClaudeDefault
    property bool cfg_skillsScanAgents
    property bool cfg_skillsScanAgentsDefault
    property string cfg_skillsExtraDirs
    property string cfg_skillsExtraDirsDefault
    property string cfg_skillsCache
    property string cfg_skillsCacheDefault
    property int cfg_skillsRescan
    property int cfg_skillsRescanDefault

    property bool cfg_compactionEnabled
    property bool cfg_compactionEnabledDefault
    property string cfg_compactionProfileId
    property string cfg_compactionProfileIdDefault
    property string cfg_compactionTriggerMode
    property string cfg_compactionTriggerModeDefault
    property int cfg_compactionThresholdChars
    property int cfg_compactionThresholdCharsDefault
    property int cfg_compactionThresholdTurns
    property int cfg_compactionThresholdTurnsDefault
    property int cfg_compactionKeepRecentTurns
    property int cfg_compactionKeepRecentTurnsDefault
    property string cfg_compactionInstructions
    property string cfg_compactionInstructionsDefault
}
