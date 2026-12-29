#!/usr/bin/env node
/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/
// Static QML load-error checks (zero external dependencies; no qmllint needed).
// Catches fatal QML compiler/loader errors that Node adapter tests cannot see:
//   - Duplicate `function name(...)` in the same QML object / Connections block
//   - Duplicate `property ... name` in the same QML object
//   - Duplicate signal/change handler (`onXxx:` or collision with `function onXxx`)
//   - Duplicate `id:` in the same QML component scope
//   - Unbalanced `{ }`, `( )`, `[ ]` delimiters
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, "../package/contents/ui");

function listQmlFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listQmlFiles(full));
        else if (entry.name.endsWith(".qml")) out.push(full);
    }
    return out.sort();
}

// Minimal QML/JS tokenizer preserving line numbers and skipping comments,
// strings, template literals, and regex literals cleanly.
function tokenize(src) {
    const tokens = [];
    const n = src.length;
    let i = 0;
    let line = 1;

    function prevSigToken() {
        return tokens.length > 0 ? tokens[tokens.length - 1] : null;
    }

    function canStartRegex() {
        const prev = prevSigToken();
        if (!prev) return true;
        if (prev.type === "punct") {
            return "=(,:;!?{[&|+-*%^~".includes(prev.value);
        }
        if (prev.type === "ident") {
            return ["return", "case", "throw", "typeof", "void", "delete", "in", "of", "new", "else", "do"].includes(prev.value);
        }
        return false;
    }

    function skipTemplate() {
        i++; // opening `
        while (i < n) {
            const ch = src[i];
            if (ch === "\\") {
                if (src[i + 1] === "\n") line++;
                i += 2;
                continue;
            }
            if (ch === "`") {
                i++;
                return;
            }
            if (ch === "$" && src[i + 1] === "{") {
                i += 2;
                let depth = 1;
                while (i < n && depth > 0) {
                    const c = src[i];
                    if (c === "\n") { line++; i++; }
                    else if (c === "\\" ) { i += 2; }
                    else if (c === "`") { skipTemplate(); }
                    else if (c === "'" || c === '"') { skipString(c); }
                    else if (c === "/" && src[i + 1] === "/") { skipLineComment(); }
                    else if (c === "/" && src[i + 1] === "*") { skipBlockComment(); }
                    else if (c === "{") { depth++; i++; }
                    else if (c === "}") { depth--; i++; }
                    else { i++; }
                }
                continue;
            }
            if (ch === "\n") line++;
            i++;
        }
    }

    function skipString(quote) {
        i++; // opening quote
        while (i < n) {
            const ch = src[i];
            if (ch === "\\") {
                if (src[i + 1] === "\n") line++;
                i += 2;
                continue;
            }
            if (ch === quote) {
                i++;
                return;
            }
            if (ch === "\n") line++;
            i++;
        }
    }

    function skipLineComment() {
        i += 2;
        while (i < n && src[i] !== "\n") i++;
    }

    function skipBlockComment() {
        i += 2;
        while (i < n) {
            if (src[i] === "*" && src[i + 1] === "/") { i += 2; return; }
            if (src[i] === "\n") line++;
            i++;
        }
    }

    function skipRegex() {
        i++; // opening /
        let inClass = false;
        while (i < n) {
            const ch = src[i];
            if (ch === "\\") { i += 2; continue; }
            if (ch === "[") { inClass = true; i++; continue; }
            if (ch === "]") { inClass = false; i++; continue; }
            if (ch === "/" && !inClass) {
                i++;
                while (i < n && /[a-zA-Z]/.test(src[i])) i++;
                return;
            }
            if (ch === "\n") { line++; i++; return; }
            i++;
        }
    }

    while (i < n) {
        const ch = src[i];
        if (ch === "\n") {
            tokens.push({ type: "nl", value: "\n", line });
            line++;
            i++;
            continue;
        }
        if (ch === " " || ch === "\t" || ch === "\r") { i++; continue; }
        if (ch === "/" && src[i + 1] === "/") { skipLineComment(); continue; }
        if (ch === "/" && src[i + 1] === "*") { skipBlockComment(); continue; }
        if (ch === '"' || ch === "'") {
            const startLine = line;
            skipString(ch);
            tokens.push({ type: "lit", value: "str", line: startLine });
            continue;
        }
        if (ch === "`") {
            const startLine = line;
            skipTemplate();
            tokens.push({ type: "lit", value: "tpl", line: startLine });
            continue;
        }
        if (ch === "/" && canStartRegex()) {
            const startLine = line;
            skipRegex();
            tokens.push({ type: "lit", value: "re", line: startLine });
            continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
            const start = i;
            while (i < n && /[A-Za-z0-9_$]/.test(src[i])) i++;
            tokens.push({ type: "ident", value: src.slice(start, i), line });
            continue;
        }
        if (/[0-9]/.test(ch)) {
            const start = i;
            while (i < n && /[0-9a-fA-FxXoObBeE._]/.test(src[i])) i++;
            tokens.push({ type: "lit", value: src.slice(start, i), line });
            continue;
        }
        tokens.push({ type: "punct", value: ch, line });
        i++;
    }
    return tokens;
}

// Check a single QML source string and return an array of error strings.
function checkQmlSource(src, label) {
    const tokens = tokenize(src);
    const errors = [];

    // 1. Delimiter balance check.
    const delimStack = [];
    const matchClose = { "}": "{", ")": "(", "]": "[" };
    for (const t of tokens) {
        if (t.type !== "punct") continue;
        if (t.value === "{" || t.value === "(" || t.value === "[") {
            delimStack.push(t);
        } else if (t.value === "}" || t.value === ")" || t.value === "]") {
            const open = delimStack.pop();
            if (!open || open.value !== matchClose[t.value]) {
                errors.push(`${label}:${t.line}: unexpected '${t.value}'`);
                return errors;
            }
        }
    }
    if (delimStack.length > 0) {
        const unclosed = delimStack[delimStack.length - 1];
        errors.push(`${label}:${unclosed.line}: unclosed '${unclosed.value}'`);
        return errors;
    }

    // 2. Scope walk over QML objects vs JS blocks.
    // Ignore newlines via helper lookahead.
    const sig = tokens.filter((t) => t.type !== "nl");

    function makeQmlScope(typeName, compIdScope) {
        return {
            kind: "qml",
            typeName,
            compIds: compIdScope,
            methods: new Map(),     // name -> line
            properties: new Map(),  // name -> line
            handlers: new Map()     // onXxx -> line
        };
    }

    const rootCompIds = new Map();
    const stack = []; // entries: { kind: "qml" | "js", ... }

    // Helper: does token index `k` start a qualified QML TypeName (e.g. `Item` or `QQC2.Button`)
    // immediately followed by `{`?
    function matchQmlTypeBrace(k) {
        let j = k;
        if (j >= sig.length || sig[j].type !== "ident") return -1;
        let lastIdent = sig[j].value;
        j++;
        while (j + 1 < sig.length && sig[j].type === "punct" && sig[j].value === "." && sig[j + 1].type === "ident") {
            lastIdent = sig[j + 1].value;
            j += 2;
        }
        if (j < sig.length && sig[j].type === "punct" && sig[j].value === "{" && /^[A-Z]/.test(lastIdent)) {
            return { braceIdx: j, typeName: lastIdent };
        }
        return -1;
    }

    // Track whether the previous statement-start token was `delegate:` or a `Component`
    // so inline delegates get their own QML id scope (as in Qt/QML).
    let nextObjectNewCompScope = false;

    let idx = 0;
    while (idx < sig.length) {
        const t = sig[idx];
        const cur = stack.length > 0 ? stack[stack.length - 1] : null;

        // Inside a JS block: just track `{` / `}` depth.
        if (cur && cur.kind === "js") {
            if (t.type === "punct" && t.value === "{") {
                stack.push({ kind: "js" });
            } else if (t.type === "punct" && t.value === "}") {
                stack.pop();
            }
            idx++;
            continue;
        }

        // Closing a QML object scope.
        if (t.type === "punct" && t.value === "}") {
            stack.pop();
            idx++;
            continue;
        }

        // Top-level imports / pragmas before root QML object.
        if (!cur) {
            const tm = matchQmlTypeBrace(idx);
            if (tm !== -1) {
                stack.push(makeQmlScope(tm.typeName, rootCompIds));
                idx = tm.braceIdx + 1;
                continue;
            }
            idx++;
            continue;
        }

        // Inside a QML object scope (`cur.kind === "qml"`).
        // Skip semicolons.
        if (t.type === "punct" && t.value === ";") {
            idx++;
            continue;
        }

        // A. Nested QML object: `TypeName {` or `Ns.TypeName {`
        const tm = matchQmlTypeBrace(idx);
        if (tm !== -1) {
            const newComp = nextObjectNewCompScope || tm.typeName === "Component";
            nextObjectNewCompScope = false;
            stack.push(makeQmlScope(tm.typeName, newComp ? new Map() : cur.compIds));
            idx = tm.braceIdx + 1;
            continue;
        }

        // B. QML method: `function name(...) { ... }`
        if (t.type === "ident" && t.value === "function" && idx + 1 < sig.length && sig[idx + 1].type === "ident") {
            const nameTok = sig[idx + 1];
            const name = nameTok.value;
            if (cur.methods.has(name)) {
                errors.push(`${label}:${nameTok.line}: duplicate method '${name}' (first defined at line ${cur.methods.get(name)})`);
            } else if (cur.handlers.has(name)) {
                errors.push(`${label}:${nameTok.line}: method '${name}' duplicates handler at line ${cur.handlers.get(name)}`);
            } else {
                cur.methods.set(name, nameTok.line);
            }
            // Advance to opening `{` of function body and push JS scope.
            let j = idx + 2;
            let paren = 0;
            while (j < sig.length) {
                if (sig[j].type === "punct" && sig[j].value === "(") paren++;
                else if (sig[j].type === "punct" && sig[j].value === ")") paren--;
                else if (paren === 0 && sig[j].type === "punct" && sig[j].value === "{") {
                    stack.push({ kind: "js" });
                    j++;
                    break;
                }
                j++;
            }
            idx = j;
            continue;
        }

        // C. Property declaration: `[default|readonly|required] property <type> <name>`
        if (t.type === "ident" && (t.value === "property" || t.value === "readonly" || t.value === "default" || t.value === "required")) {
            let j = idx;
            while (j < sig.length && sig[j].type === "ident" && ["readonly", "default", "required"].includes(sig[j].value)) {
                j++;
            }
            if (j < sig.length && sig[j].type === "ident" && sig[j].value === "property") {
                j++; // past `property`
                // Type may be `list<Foo>`, `Ns.Type`, or single ident (`int`, `var`, `alias`, etc.)
                if (j < sig.length && sig[j].type === "ident") {
                    j++;
                    if (j < sig.length && sig[j].type === "punct" && sig[j].value === "<") {
                        while (j < sig.length && !(sig[j].type === "punct" && sig[j].value === ">")) j++;
                        j++;
                    } else {
                        while (j + 1 < sig.length && sig[j].type === "punct" && sig[j].value === "." && sig[j + 1].type === "ident") {
                            j += 2;
                        }
                    }
                    if (j < sig.length && sig[j].type === "ident") {
                        const propTok = sig[j];
                        if (cur.properties.has(propTok.value)) {
                            errors.push(`${label}:${propTok.line}: duplicate property '${propTok.value}' (first declared at line ${cur.properties.get(propTok.value)})`);
                        } else {
                            cur.properties.set(propTok.value, propTok.line);
                        }
                        idx = j + 1;
                        // If followed by `:` and `{`, the `{` is a JS binding block (unless it's a QML object).
                        if (idx < sig.length && sig[idx].type === "punct" && sig[idx].value === ":") {
                            idx++;
                            if (idx < sig.length && sig[idx].type === "punct" && sig[idx].value === "{") {
                                stack.push({ kind: "js" });
                                idx++;
                            }
                        }
                        continue;
                    }
                }
            }
        }

        // D. Signal declaration: `signal foo(...)`
        if (t.type === "ident" && t.value === "signal" && idx + 1 < sig.length && sig[idx + 1].type === "ident") {
            idx += 2;
            continue;
        }

        // E. `id: <ident>`
        if (t.type === "ident" && t.value === "id" && idx + 2 < sig.length
                && sig[idx + 1].type === "punct" && sig[idx + 1].value === ":"
                && sig[idx + 2].type === "ident") {
            const idTok = sig[idx + 2];
            if (cur.compIds.has(idTok.value)) {
                errors.push(`${label}:${idTok.line}: duplicate id '${idTok.value}' (first defined at line ${cur.compIds.get(idTok.value)})`);
            } else {
                cur.compIds.set(idTok.value, idTok.line);
            }
            idx += 3;
            continue;
        }

        // F. Property / handler binding: `name:` (or `dotted.name:`)
        if (t.type === "ident") {
            let j = idx + 1;
            let fullName = t.value;
            while (j + 1 < sig.length && sig[j].type === "punct" && sig[j].value === "." && sig[j + 1].type === "ident") {
                fullName += "." + sig[j + 1].value;
                j += 2;
            }
            if (j < sig.length && sig[j].type === "punct" && sig[j].value === ":") {
                const rhs = j + 1;
                // Check duplicate signal/change handler `onXxx:` (single identifier starting with `on` + uppercase).
                if (fullName.indexOf(".") === -1 && /^on[A-Z]/.test(fullName)) {
                    if (cur.handlers.has(fullName)) {
                        errors.push(`${label}:${t.line}: duplicate handler '${fullName}' (first defined at line ${cur.handlers.get(fullName)})`);
                    } else if (cur.methods.has(fullName)) {
                        errors.push(`${label}:${t.line}: handler '${fullName}' duplicates method at line ${cur.methods.get(fullName)}`);
                    } else {
                        cur.handlers.set(fullName, t.line);
                    }
                }
                // `delegate: Item { ... }` starts a new component scope for ids.
                if (fullName === "delegate" || fullName === "header" || fullName === "footer" || fullName === "contentItem") {
                    nextObjectNewCompScope = (fullName === "delegate");
                }
                // RHS starts with `{` -> JS block (binding or handler body)
                if (rhs < sig.length && sig[rhs].type === "punct" && sig[rhs].value === "{") {
                    stack.push({ kind: "js" });
                    idx = rhs + 1;
                    continue;
                }
                // RHS starts with `function(...) {` -> JS block
                if (rhs < sig.length && sig[rhs].type === "ident" && sig[rhs].value === "function") {
                    let k = rhs + 1;
                    let paren = 0;
                    while (k < sig.length) {
                        if (sig[k].type === "punct" && sig[k].value === "(") paren++;
                        else if (sig[k].type === "punct" && sig[k].value === ")") paren--;
                        else if (paren === 0 && sig[k].type === "punct" && sig[k].value === "{") {
                            stack.push({ kind: "js" });
                            k++;
                            break;
                        }
                        k++;
                    }
                    idx = k;
                    continue;
                }
                idx = rhs;
                continue;
            }
        }

        // Any other bare `{` inside a QML expression (e.g. `({ a: 1 })` or arrow fn) is a JS block.
        if (t.type === "punct" && t.value === "{") {
            stack.push({ kind: "js" });
            idx++;
            continue;
        }

        idx++;
    }

    return errors;
}

let failed = 0;

// --- Self-tests verifying each failure class is caught ---
const selfTests = [
    {
        name: "duplicate Connections method",
        src: "Item { Connections { target: foo; function onApiTypeChanged() {} function onApiTypeChanged() {} } }",
        expect: /duplicate method 'onApiTypeChanged'/
    },
    {
        name: "duplicate property",
        src: "Item { property int x: 1\n property string x: 'a' }",
        expect: /duplicate property 'x'/
    },
    {
        name: "duplicate handler",
        src: "Button { onClicked: foo(); onClicked: bar(); }",
        expect: /duplicate handler 'onClicked'/
    },
    {
        name: "handler vs method collision",
        src: "Item { onWidthChanged: {} function onWidthChanged() {} }",
        expect: /duplicates handler/
    },
    {
        name: "duplicate id in same component",
        src: "Item { Item { id: dup } Item { id: dup } }",
        expect: /duplicate id 'dup'/
    },
    {
        name: "unbalanced brace",
        src: "Item { RowLayout { }",
        expect: /unclosed '\{'/
    },
    {
        name: "same handler in sibling objects is allowed",
        src: "Item { Button { onClicked: a() } Button { onClicked: b() } }",
        expect: null
    },
    {
        name: "same id in separate Component scopes is allowed",
        src: "Item { Component { Item { id: row } } Component { Item { id: row } } }",
        expect: null
    }
];

for (const st of selfTests) {
    const errs = checkQmlSource(st.src, "<selftest>");
    if (st.expect) {
        if (!errs.some((e) => st.expect.test(e))) {
            failed++;
            console.error(`FAIL selftest '${st.name}': expected ${st.expect}, got ${JSON.stringify(errs)}`);
        }
    } else if (errs.length > 0) {
        failed++;
        console.error(`FAIL selftest '${st.name}': expected no errors, got ${JSON.stringify(errs)}`);
    }
}

// --- Scan every QML file in package/contents/ui ---
const qmlFiles = listQmlFiles(UI_DIR);
for (const file of qmlFiles) {
    const rel = path.relative(path.dirname(UI_DIR), file);
    const src = fs.readFileSync(file, "utf8");
    const errs = checkQmlSource(src, rel);
    for (const e of errs) {
        failed++;
        console.error("FAIL", e);
    }
}

if (failed > 0) {
    console.error(`${failed} failure(s)`);
    process.exit(1);
}

console.log(`qml_static: ok (${qmlFiles.length} QML files, ${selfTests.length} self-tests)`);
