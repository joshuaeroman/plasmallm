/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

.pragma library

var _ANSI_16 = [
    "#000000", "#cc0000", "#4e9a06", "#c4a000",
    "#3465a4", "#75507b", "#06989a", "#d3d7cf",
    "#555753", "#ef2929", "#8ae234", "#fce94f",
    "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec"
];

// Full ECMA-48 CSI, OSC, DCS/SOS/PM/APC, and 2-byte/intermediate ESC sequences.
var _STRIP_ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]|\x1b/g;

function _escapeHtml(str) {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function normalizeCr(text, keepSgr) {
    if (!text) return "";
    var normalized = text.replace(/\r\n/g, "\n");
    if (normalized.indexOf("\r") === -1) return normalized;
    var lines = normalized.split("\n");
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf("\r") !== -1) {
            line = line.replace(/\r+$/, "");
            var lastCr = line.lastIndexOf("\r");
            if (lastCr !== -1) {
                var prefix = line.slice(0, lastCr);
                var suffix = line.slice(lastCr + 1);
                if (keepSgr) {
                    var sgrMatches = prefix.match(/\x1b\[[0-9;]*m/g);
                    line = (sgrMatches ? sgrMatches.join("") : "") + suffix;
                } else {
                    line = suffix;
                }
            }
            lines[i] = line;
        }
    }
    return lines.join("\n");
}

function _dimHex(hex) {
    if (!hex || hex.length !== 7 || hex.charAt(0) !== "#") return "#9a9a9a";
    var r = Math.round(parseInt(hex.slice(1, 3), 16) * 0.65);
    var g = Math.round(parseInt(hex.slice(3, 5), 16) * 0.65);
    var b = Math.round(parseInt(hex.slice(5, 7), 16) * 0.65);
    return "#" +
        ("0" + r.toString(16)).slice(-2) +
        ("0" + g.toString(16)).slice(-2) +
        ("0" + b.toString(16)).slice(-2);
}

function _xterm256Color(n) {
    if (n < 0 || n > 255) return null;
    if (n < 16) return _ANSI_16[n];
    if (n < 232) {
        var idx = n - 16;
        var b = idx % 6;
        var g = Math.floor(idx / 6) % 6;
        var r = Math.floor(idx / 36);
        var steps = [0, 95, 135, 175, 215, 255];
        return "#" +
            ("0" + steps[r].toString(16)).slice(-2) +
            ("0" + steps[g].toString(16)).slice(-2) +
            ("0" + steps[b].toString(16)).slice(-2);
    }
    var gray = 8 + (n - 232) * 10;
    var hex = ("0" + gray.toString(16)).slice(-2);
    return "#" + hex + hex + hex;
}

function stripAnsi(text) {
    if (!text) return "";
    return text.replace(_STRIP_ANSI_RE, "");
}

function truncateAnsi(text, maxLen) {
    if (!text || text.length <= maxLen) return text || "";
    var cut = maxLen;
    // Avoid splitting a UTF-16 surrogate pair
    if (cut > 0) {
        var code = text.charCodeAt(cut - 1);
        if (code >= 0xD800 && code <= 0xDBFF) {
            cut--;
        }
    }
    var sliced = text.substring(0, cut);
    // Drop any trailing incomplete ANSI escape sequence at the cut boundary
    sliced = sliced.replace(/\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*|[PX^_][^\x1b]*|[ -/]+)?$/, "");
    // Reset active SGR styles so any appended truncation notice renders neutrally
    if (sliced.indexOf("\x1b") !== -1) {
        sliced += "\x1b[0m";
    }
    return sliced;
}

function ansiToHtml(text, fontFamily, noWrap) {
    if (!text) return "";
    text = normalizeCr(text, true);

    var state = {
        fg: null,
        bg: null,
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        inverse: false,
        strike: false
    };

    function openSpan() {
        var styles = [];
        var effFg = state.inverse ? (state.bg || "#000000") : state.fg;
        var effBg = state.inverse ? (state.fg || "#ffffff") : state.bg;
        if (state.dim) {
            effFg = _dimHex(effFg || "#ffffff");
        }
        if (effFg) styles.push("color:" + effFg);
        if (effBg) styles.push("background-color:" + effBg);
        if (state.bold) styles.push("font-weight:bold");
        if (state.italic) styles.push("font-style:italic");
        var deco = [];
        if (state.underline) deco.push("underline");
        if (state.strike) deco.push("line-through");
        if (deco.length > 0) styles.push("text-decoration:" + deco.join(" "));
        if (styles.length === 0) return "";
        return "<span style=\"" + styles.join(";") + "\">";
    }

    function applySgr(params) {
        if (params.length === 0) params = [0];
        for (var i = 0; i < params.length; i++) {
            var code = params[i];
            if (code === 0) {
                state.fg = null;
                state.bg = null;
                state.bold = false;
                state.dim = false;
                state.italic = false;
                state.underline = false;
                state.inverse = false;
                state.strike = false;
            } else if (code === 1) {
                state.bold = true;
            } else if (code === 2) {
                state.dim = true;
            } else if (code === 3) {
                state.italic = true;
            } else if (code === 4) {
                state.underline = true;
            } else if (code === 7) {
                state.inverse = true;
            } else if (code === 9) {
                state.strike = true;
            } else if (code === 22) {
                state.bold = false;
                state.dim = false;
            } else if (code === 23) {
                state.italic = false;
            } else if (code === 24) {
                state.underline = false;
            } else if (code === 27) {
                state.inverse = false;
            } else if (code === 29) {
                state.strike = false;
            } else if (code >= 30 && code <= 37) {
                state.fg = _ANSI_16[code - 30];
            } else if (code === 38) {
                if (params[i + 1] === 5 && i + 2 < params.length) {
                    state.fg = _xterm256Color(params[i + 2]);
                    i += 2;
                } else if (params[i + 1] === 2 && i + 4 < params.length) {
                    var r = Math.max(0, Math.min(255, params[i + 2]));
                    var g = Math.max(0, Math.min(255, params[i + 3]));
                    var b = Math.max(0, Math.min(255, params[i + 4]));
                    state.fg = "#" +
                        ("0" + r.toString(16)).slice(-2) +
                        ("0" + g.toString(16)).slice(-2) +
                        ("0" + b.toString(16)).slice(-2);
                    i += 4;
                }
            } else if (code === 39) {
                state.fg = null;
            } else if (code >= 40 && code <= 47) {
                state.bg = _ANSI_16[code - 40];
            } else if (code === 48) {
                if (params[i + 1] === 5 && i + 2 < params.length) {
                    state.bg = _xterm256Color(params[i + 2]);
                    i += 2;
                } else if (params[i + 1] === 2 && i + 4 < params.length) {
                    var br = Math.max(0, Math.min(255, params[i + 2]));
                    var bg = Math.max(0, Math.min(255, params[i + 3]));
                    var bb = Math.max(0, Math.min(255, params[i + 4]));
                    state.bg = "#" +
                        ("0" + br.toString(16)).slice(-2) +
                        ("0" + bg.toString(16)).slice(-2) +
                        ("0" + bb.toString(16)).slice(-2);
                    i += 4;
                }
            } else if (code === 49) {
                state.bg = null;
            } else if (code >= 90 && code <= 97) {
                state.fg = _ANSI_16[code - 90 + 8];
            } else if (code >= 100 && code <= 107) {
                state.bg = _ANSI_16[code - 100 + 8];
            }
        }
    }

    var safeFamily = fontFamily ? fontFamily.replace(/['"\\;<>]/g, "") : "";
    var family = safeFamily ? _escapeHtml(safeFamily) : "monospace";
    var ws = noWrap ? "pre" : "pre-wrap";
    var out = "<pre style=\"margin:0; white-space:" + ws + "; font-family:'" + family + "', monospace;\">";
    var spanOpen = false;
    // Match SGR (\x1b[...m) first, then strip all other CSI/OSC/DCS/2-byte ESC sequences
    var re = /\x1b\[([0-9;]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]|\x1b/g;
    var lastIndex = 0;
    var match;

    while ((match = re.exec(text)) !== null) {
        if (match.index > lastIndex) {
            out += _escapeHtml(text.slice(lastIndex, match.index));
        }
        if (match[1] !== undefined) {
            if (spanOpen) {
                out += "</span>";
                spanOpen = false;
            }
            var rawParams = match[1] === "" ? [0] : match[1].split(";").map(function(s) {
                return s === "" ? 0 : parseInt(s, 10);
            });
            applySgr(rawParams);
            var tag = openSpan();
            if (tag) {
                out += tag;
                spanOpen = true;
            }
        }
        lastIndex = re.lastIndex;
    }

    if (lastIndex < text.length) {
        out += _escapeHtml(text.slice(lastIndex));
    }
    if (spanOpen) {
        out += "</span>";
    }
    out += "</pre>";
    return out;
}
