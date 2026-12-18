/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

import QtQuick
import org.kde.syntaxhighlighting 1.0 as SyntaxHighlighting

import "codeBlocks.js" as CodeBlocks

SyntaxHighlighting.SyntaxHighlighter {
    id: highlighter

    property var targetTextEdit: null
    property string language: ""

    textEdit: targetTextEdit
    theme: SyntaxHighlighting.Repository.defaultTheme(SyntaxHighlighting.Repository.DarkTheme)
    definition: resolveDefinition(language)

    function resolveDefinition(lang) {
        if (CodeBlocks.isPlainTextLanguage(lang)) {
            return SyntaxHighlighting.Repository.definitionForName("");
        }
        var mapped = CodeBlocks.syntaxDefinitionName(lang);
        if (mapped) {
            var defByName = SyntaxHighlighting.Repository.definitionForName(mapped);
            if (defByName && defByName.name && defByName.name.length > 0) return defByName;
        }
        var raw = String(lang).trim();
        if (raw && raw !== mapped) {
            var defRaw = SyntaxHighlighting.Repository.definitionForName(raw);
            if (defRaw && defRaw.name && defRaw.name.length > 0) return defRaw;
        }
        var defByExt = SyntaxHighlighting.Repository.definitionForFileName("file." + raw);
        if (defByExt && defByExt.name && defByExt.name.length > 0) return defByExt;
        return SyntaxHighlighting.Repository.definitionForFileName(raw);
    }
}
