/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

.pragma library

var _FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function hasCodeFence(text) {
    if (!text) return false;
    var lines = text.replace(/\r\n/g, "\n").split("\n");
    for (var i = 0; i < lines.length; i++) {
        var m = _FENCE_OPEN_RE.exec(lines[i]);
        if (m) {
            var fence = m[1];
            var info = m[2] || "";
            // CommonMark: backtick fence info strings cannot contain backticks
            if (fence.charAt(0) === "`" && info.indexOf("`") !== -1) {
                continue;
            }
            return true;
        }
    }
    return false;
}

/**
 * Splits markdown text into ordered prose and fenced-code segments:
 *   { type: "text" | "code", content: string, language: string, closed: bool }
 *
 * Follows CommonMark fenced code block rules (backtick/tilde, nested fence
 * lengths, no backticks in backtick info strings) and supports unclosed
 * fences during live streaming (closed: false).
 */
function splitCodeBlocks(text) {
    if (!text) return [];
    var lines = text.replace(/\r\n/g, "\n").split("\n");
    var segments = [];
    var textLines = [];

    var inFence = false;
    var fenceChar = "";
    var fenceLen = 0;
    var language = "";
    var codeLines = [];

    function flushText() {
        var start = 0;
        while (start < textLines.length && /^[ \t]*$/.test(textLines[start])) start++;
        var end = textLines.length - 1;
        while (end >= start && /^[ \t]*$/.test(textLines[end])) end--;
        if (start <= end) {
            segments.push({
                type: "text",
                content: textLines.slice(start, end + 1).join("\n"),
                language: "",
                closed: true
            });
        }
        textLines = [];
    }

    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!inFence) {
            var openMatch = _FENCE_OPEN_RE.exec(line);
            if (openMatch) {
                var fence = openMatch[1];
                var info = openMatch[2] || "";
                if (fence.charAt(0) === "`" && info.indexOf("`") !== -1) {
                    textLines.push(line);
                    continue;
                }
                flushText();
                inFence = true;
                fenceChar = fence.charAt(0);
                fenceLen = fence.length;
                language = info.trim().split(/\s+/)[0] || "";
                codeLines = [];
            } else {
                textLines.push(line);
            }
        } else {
            var closeRe = new RegExp("^ {0,3}" + fenceChar + "{" + fenceLen + ",}[ \\t]*$");
            if (closeRe.test(line)) {
                segments.push({
                    type: "code",
                    content: codeLines.join("\n"),
                    language: language,
                    closed: true
                });
                inFence = false;
                fenceChar = "";
                fenceLen = 0;
                language = "";
                codeLines = [];
            } else {
                codeLines.push(line);
            }
        }
    }

    if (inFence) {
        segments.push({
            type: "code",
            content: codeLines.join("\n"),
            language: language,
            closed: false
        });
    } else {
        flushText();
    }

    return segments;
}

function _escapeHtml(str) {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

var _INLINE_CODE_ENTITIES = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
    "\\": "&#92;",
    "*": "&#42;",
    "_": "&#95;",
    "[": "&#91;",
    "]": "&#93;",
    "(": "&#40;",
    ")": "&#41;",
    "`": "&#96;",
    "~": "&#126;",
    "!": "&#33;",
    "#": "&#35;",
    "|": "&#124;"
};

// Escape HTML entities plus Markdown inline metacharacters in a single pass
// so md4c never parses emphasis/links/escapes/tables inside <code>...</code>.
function _escapeInlineCodeBody(str) {
    return str.replace(/[&<>"'\\*_\[\]()\`~!#|]/g, function(ch) {
        return _INLINE_CODE_ENTITIES[ch];
    });
}

/**
 * Highlights inline backticked code spans (`code` / ``code``) with a distinct
 * text color while leaving fenced code blocks, HTML tags, and Markdown link
 * destinations/titles untouched.
 */
function styleInlineCode(text, textColor, fontFamily) {
    if (!text || text.indexOf("`") === -1) return text || "";
    text = text.replace(/\r\n/g, "\n");

    var safeColor = textColor ? String(textColor).replace(/[^#0-9a-zA-Z(),.% ]/g, "") : "";
    var safeFamily = fontFamily ? String(fontFamily).replace(/['"\\;<>]/g, "") : "";
    var familyCss = safeFamily ? ("'" + _escapeHtml(safeFamily) + "', monospace") : "monospace";
    var styleParts = [];
    if (safeColor) styleParts.push("color:" + safeColor);
    styleParts.push("font-family:" + familyCss);
    var openTag = "<code style=\"" + styleParts.join(";") + "\">";

    function replaceInlineInChunk(chunk) {
        var out = "";
        var i = 0;
        var len = chunk.length;
        while (i < len) {
            var ch = chunk.charAt(i);

            // Skip HTML comments (<!-- ... -->)
            if (ch === "<" && chunk.slice(i, i + 4) === "<!--") {
                var commentEnd = chunk.indexOf("-->", i + 4);
                if (commentEnd !== -1) {
                    out += chunk.slice(i, commentEnd + 3);
                    i = commentEnd + 3;
                    continue;
                }
            }

            // Skip raw HTML tags (<tag ...>, </tag>, <br/>) without catching prose comparisons like x<y
            if (ch === "<" && (i === 0 || !/[A-Za-z0-9_]/.test(chunk.charAt(i - 1)))) {
                var rest = chunk.slice(i);
                var tagOpenMatch = /^<\/?[A-Za-z][A-Za-z0-9-]*(?=[\s/>])/.exec(rest);
                if (tagOpenMatch) {
                    var tagEnd = i + tagOpenMatch[0].length;
                    var quote = "";
                    var validTag = false;
                    while (tagEnd < len) {
                        var tc = chunk.charAt(tagEnd);
                        if (quote) {
                            if (tc === quote) quote = "";
                        } else if (tc === "\"" || tc === "'") {
                            quote = tc;
                        } else if (tc === ">") {
                            validTag = true;
                            break;
                        } else if (tc === "<" || tc === "\n") {
                            break;
                        }
                        tagEnd++;
                    }
                    if (validTag) {
                        out += chunk.slice(i, tagEnd + 1);
                        i = tagEnd + 1;
                        continue;
                    }
                }
            }

            // Skip Markdown inline link destinations/titles: ](url "title")
            if (ch === "]" && i + 1 < len && chunk.charAt(i + 1) === "(") {
                var destEnd = i + 2;
                var depth = 1;
                var linkQuote = "";
                while (destEnd < len && depth > 0) {
                    var lc = chunk.charAt(destEnd);
                    if (lc === "\\" && destEnd + 1 < len) {
                        destEnd += 2;
                        continue;
                    }
                    if (linkQuote) {
                        if (lc === linkQuote) linkQuote = "";
                    } else if ((lc === "\"" || lc === "'") && destEnd > i + 2 && /\s/.test(chunk.charAt(destEnd - 1))) {
                        linkQuote = lc;
                    } else if (lc === "(") {
                        depth++;
                    } else if (lc === ")") {
                        depth--;
                    } else if (lc === "\n" && destEnd + 1 < len && chunk.charAt(destEnd + 1) === "\n") {
                        break;
                    }
                    destEnd++;
                }
                if (depth === 0) {
                    out += chunk.slice(i, destEnd);
                    i = destEnd;
                    continue;
                }
            }

            if (ch === "`") {
                // CommonMark: a backtick preceded by an odd number of backslashes is escaped
                var bsCount = 0;
                var k = i - 1;
                while (k >= 0 && chunk.charAt(k) === "\\") {
                    bsCount++;
                    k--;
                }
                if (bsCount % 2 === 1) {
                    out += "`";
                    i++;
                    continue;
                }

                var tickStart = i;
                while (i < len && chunk.charAt(i) === "`") i++;
                var tickLen = i - tickStart;
                var ticks = chunk.slice(tickStart, i);

                // Find matching closing backtick run of exact length tickLen (not across blank lines)
                var searchPos = i;
                var closeIdx = -1;
                while (searchPos < len) {
                    var idx = chunk.indexOf(ticks, searchPos);
                    if (idx === -1) break;
                    var beforeOk = (idx === 0 || chunk.charAt(idx - 1) !== "`");
                    var afterOk = (idx + tickLen >= len || chunk.charAt(idx + tickLen) !== "`");
                    if (beforeOk && afterOk) {
                        var candidate = chunk.slice(i, idx);
                        if (!/\n[ \t]*\n/.test(candidate)) {
                            closeIdx = idx;
                        }
                        break;
                    }
                    searchPos = idx + 1;
                }

                if (closeIdx !== -1) {
                    var inner = chunk.slice(i, closeIdx);
                    // CommonMark: strip one leading + trailing space if both present and not all spaces
                    if (inner.length >= 2 && inner.charAt(0) === " " && inner.charAt(inner.length - 1) === " " && /[^ ]/.test(inner)) {
                        inner = inner.slice(1, -1);
                    }
                    out += openTag + _escapeInlineCodeBody(inner) + "</code>";
                    i = closeIdx + tickLen;
                } else {
                    out += ticks;
                }
            } else {
                out += ch;
                i++;
            }
        }
        return out;
    }

    // Preserve any fenced code blocks untouched if present (e.g. in user messages)
    if (!hasCodeFence(text)) {
        return replaceInlineInChunk(text);
    }

    var lines = text.split("\n");
    var resultLines = [];
    var inFence = false;
    var fenceChar = "";
    var fenceLen = 0;
    var textBuf = [];

    function flushBuf() {
        if (textBuf.length > 0) {
            resultLines.push(replaceInlineInChunk(textBuf.join("\n")));
            textBuf = [];
        }
    }

    for (var li = 0; li < lines.length; li++) {
        var line = lines[li];
        if (!inFence) {
            var openMatch = _FENCE_OPEN_RE.exec(line);
            if (openMatch) {
                var f = openMatch[1];
                var info = openMatch[2] || "";
                if (!(f.charAt(0) === "`" && info.indexOf("`") !== -1)) {
                    flushBuf();
                    inFence = true;
                    fenceChar = f.charAt(0);
                    fenceLen = f.length;
                    resultLines.push(line);
                    continue;
                }
            }
            textBuf.push(line);
        } else {
            resultLines.push(line);
            var closeRe = new RegExp("^ {0,3}" + fenceChar + "{" + fenceLen + ",}[ \\t]*$");
            if (closeRe.test(line)) {
                inFence = false;
            }
        }
    }
    flushBuf();
    return resultLines.join("\n");
}

var _PLAIN_TEXT_LANGS = {
    "text": true,
    "txt": true,
    "plaintext": true,
    "plain": true,
    "none": true
};

var _SYNTAX_ALIASES = {
    "py": "Python",
    "python": "Python",
    "python3": "Python",
    "js": "JavaScript",
    "javascript": "JavaScript",
    "mjs": "JavaScript",
    "cjs": "JavaScript",
    "jsx": "JavaScript React (JSX)",
    "ts": "TypeScript",
    "typescript": "TypeScript",
    "tsx": "TypeScript React (TSX)",
    "sh": "Bash",
    "bash": "Bash",
    "shell": "Bash",
    "console": "Bash",
    "zsh": "Zsh",
    "fish": "Fish",
    "c": "C",
    "h": "C",
    "cpp": "C++",
    "c++": "C++",
    "cxx": "C++",
    "hpp": "C++",
    "cs": "C#",
    "csharp": "C#",
    "rs": "Rust",
    "rust": "Rust",
    "go": "Go",
    "golang": "Go",
    "java": "Java",
    "kt": "Kotlin",
    "kotlin": "Kotlin",
    "rb": "Ruby",
    "ruby": "Ruby",
    "php": "PHP/PHP",
    "pl": "Perl",
    "perl": "Perl",
    "lua": "Lua",
    "r": "R Script",
    "swift": "Swift",
    "qml": "QML",
    "json": "JSON",
    "jsonc": "JSON",
    "yaml": "YAML",
    "yml": "YAML",
    "toml": "TOML",
    "ini": "INI Files",
    "xml": "XML",
    "html": "HTML",
    "htm": "HTML",
    "css": "CSS",
    "scss": "SCSS",
    "less": "LESSCSS",
    "sql": "SQL",
    "md": "Markdown",
    "markdown": "Markdown",
    "diff": "Diff",
    "patch": "Diff",
    "dockerfile": "Dockerfile",
    "docker": "Dockerfile",
    "makefile": "Makefile",
    "make": "Makefile",
    "cmake": "CMake",
    "cfm": "ColdFusion",
    "cfml": "ColdFusion",
    "coldfusion": "ColdFusion",
    "cfc": "ColdFusion",
    "nix": "Nix",
    "zig": "Zig",
    "haskell": "Haskell",
    "hs": "Haskell",
    "elixir": "Elixir",
    "ex": "Elixir",
    "erlang": "Erlang",
    "scala": "Scala",
    "dart": "Dart",
    "groovy": "Groovy",
    "powershell": "PowerShell",
    "ps1": "PowerShell",
    "latex": "LaTeX",
    "tex": "LaTeX",
    "graphql": "GraphQL",
    "proto": "Protobuf",
    "protobuf": "Protobuf"
};

function isPlainTextLanguage(lang) {
    if (!lang) return true;
    return !!_PLAIN_TEXT_LANGS[String(lang).trim().toLowerCase()];
}

var _syntaxHighlightingUnavailable = false;

function isSyntaxHighlightingAvailable() {
    return !_syntaxHighlightingUnavailable;
}

function markSyntaxHighlightingUnavailable() {
    _syntaxHighlightingUnavailable = true;
}

function syntaxDefinitionName(lang) {
    if (!lang) return "";
    var key = String(lang).trim().toLowerCase();
    if (_PLAIN_TEXT_LANGS[key]) return "";
    return _SYNTAX_ALIASES[key] || String(lang).trim();
}

function iconForLanguage(lang) {
    if (!lang) return "code-context";
    var l = lang.toLowerCase();
    if (l === "bash" || l === "sh" || l === "zsh" || l === "fish" || l === "shell" || l === "console" || l === "terminal") {
        return "utilities-terminal";
    }
    if (l === "py" || l === "python" || l === "python3") {
        return "text-x-python";
    }
    if (l === "js" || l === "javascript" || l === "ts" || l === "typescript" || l === "jsx" || l === "tsx") {
        return "text-x-script";
    }
    if (l === "md" || l === "markdown") {
        return "text-markdown";
    }
    if (l === "html" || l === "xml" || l === "svg") {
        return "text-html";
    }
    if (l === "css" || l === "scss" || l === "less") {
        return "text-css";
    }
    if (l === "sql") {
        return "text-x-sql";
    }
    return "code-context";
}
