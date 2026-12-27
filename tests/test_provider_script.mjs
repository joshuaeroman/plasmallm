#!/usr/bin/env node
/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

// Offline unit + loopback integration tests for scripts/test-provider.mjs.
// Spins up a local http.createServer to exercise the real fetch-backed
// XMLHttpRequest shim and PlasmaLLM adapters end-to-end without external I/O.

import http from "http";
import path from "path";
import { execFile } from "child_process";
import { fileURLToPath } from "url";
import { promisify } from "util";

import {
    parseArgs,
    redactHeaders,
    runProbe
} from "../scripts/test-provider.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, "../scripts/test-provider.mjs");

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

function captureIO() {
    let stdout = "";
    let stderr = "";
    return {
        io: {
            out: (s) => { stdout += s; },
            err: (s) => { stderr += s; }
        },
        get stdout() { return stdout; },
        get stderr() { return stderr; }
    };
}

// --- 1. Header redaction -----------------------------------------------------
{
    const secret = "sk-test-secret-123456";
    const redacted = redactHeaders({
        Authorization: `Bearer ${secret}`,
        "x-api-key": secret,
        "x-goog-api-key": secret,
        "X-Custom-Leak": `prefix-${secret}-suffix`,
        "X-Title": "PlasmaLLM",
        "HTTP-Referer": "https://github.com/joshuaeroman/plasmallm"
    }, secret);
    eq(redacted.Authorization, "Bearer <redacted>", "redacts Bearer token while preserving prefix");
    eq(redacted["x-api-key"], "<redacted>", "redacts x-api-key");
    eq(redacted["x-goog-api-key"], "<redacted>", "redacts x-goog-api-key");
    eq(redacted["X-Custom-Leak"], "prefix-<redacted>-suffix", "redacts secret echoed in arbitrary header");
    eq(redacted["X-Title"], "PlasmaLLM", "preserves X-Title");
    eq(redacted["HTTP-Referer"], "https://github.com/joshuaeroman/plasmallm", "preserves HTTP-Referer");
}

// --- 2. --list covers presets across adapters --------------------------------
{
    const cap = captureIO();
    const res = await runProbe(parseArgs(["--list"]), cap.io);
    ok(res.ok, "--list succeeds");
    ok(cap.stdout.includes("OpenRouter"), "--list includes OpenRouter");
    ok(cap.stdout.includes("RouterPlus"), "--list includes RouterPlus");
    ok(cap.stdout.includes("anthropic"), "--list includes anthropic adapter");
    ok(cap.stdout.includes("decisions"), "--list includes decisions adapter");
}

// --- 3. --dry-run inspects URLs and redacted headers without network ---------
{
    const cap = captureIO();
    const res = await runProbe(parseArgs([
        "--provider", "OpenRouter",
        "--api-key", "sk-or-secret-value",
        "--session-id", "sess-or-1",
        "--dry-run"
    ]), cap.io);
    ok(res.ok, "OpenRouter dry-run succeeds");
    eq(res.requests.length, 2, "OpenRouter dry-run records models + responses requests");
    eq(res.requests[0].url, "https://openrouter.ai/api/v1/models", "OpenRouter models URL");
    eq(res.requests[1].url, "https://openrouter.ai/api/v1/responses", "OpenRouter defaults to Responses API");
    eq(res.requests[1].headers["Authorization"], "Bearer <redacted>", "OpenRouter dry-run redacts key");
    eq(res.requests[1].headers["X-OpenRouter-Title"], "PlasmaLLM", "OpenRouter dry-run sends attribution");
    eq(res.requests[1].headers["x-session-id"], "sess-or-1", "OpenRouter dry-run sends x-session-id");
    ok(!cap.stdout.includes("sk-or-secret-value"), "secret never appears in stdout");
}

{
    const cap = captureIO();
    const res = await runProbe(parseArgs([
        "--provider", "RouterPlus",
        "--adapter", "anthropic",
        "--api-key", "tm_vk_secret_value",
        "--session-id", "sess-rp-1",
        "--dry-run"
    ]), cap.io);
    ok(res.ok, "RouterPlus Anthropic dry-run succeeds");
    eq(res.requests[0].url, "https://api.routerplus.com/v1/models", "RouterPlus Anthropic models URL");
    eq(res.requests[1].url, "https://api.routerplus.com/v1/messages", "RouterPlus Anthropic messages URL");
    eq(res.requests[1].headers["x-api-key"], "<redacted>", "RouterPlus Anthropic redacts x-api-key");
    eq(res.requests[1].headers["X-Title"], "PlasmaLLM", "RouterPlus Anthropic sends X-Title");
    eq(res.requests[1].headers["x-session-id"], "sess-rp-1", "RouterPlus Anthropic sends x-session-id");
    ok(!cap.stdout.includes("tm_vk_secret_value"), "Anthropic secret never appears in stdout");
}

{
    const cap = captureIO();
    const res = await runProbe(parseArgs([
        "--provider", "RouterPlus",
        "--adapter", "anthropic",
        "--no-attribution",
        "--dry-run"
    ]), cap.io);
    ok(res.ok, "RouterPlus --no-attribution dry-run succeeds");
    ok(!("X-Title" in res.requests[1].headers), "--no-attribution omits X-Title");
    ok(!("HTTP-Referer" in res.requests[1].headers), "--no-attribution omits HTTP-Referer");
}

{
    const cap = captureIO();
    const res = await runProbe(parseArgs([
        "--provider", "RouterPlus (decisions)",
        "--dry-run"
    ]), cap.io);
    ok(res.ok, "RouterPlus decisions dry-run succeeds");
    eq(res.requests[0].url, "https://api.routerplus.com/v1/models?output_modalities=decisions", "decisions models URL");
    eq(res.requests[1].url, "https://api.routerplus.com/v1/decisions", "decisions eval URL");
}

// --- 4. Live loopback HTTP mock (OpenAI Chat, Responses, Anthropic, Decisions) -
const seen = [];
const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });

        if (req.headers["authorization"] === "Bearer bad-key") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
            return;
        }

        if (req.method === "GET" && req.url === "/v1/models") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ data: [{ id: "mock-chat-1" }, { id: "mock-chat-2" }] }));
            return;
        }

        if (req.method === "POST" && req.url === "/v1/chat/completions") {
            const parsed = JSON.parse(body || "{}");
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
                res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"plm_echo","arguments":"{\\"text\\":"}}]}}]}\n\n');
                setTimeout(() => {
                    res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"ping\\"}"}}]}}]}\n\n');
                    res.write("data: [DONE]\n\n");
                    res.end();
                }, 15);
            } else {
                res.write('data: {"choices":[{"delta":{"reasoning_content":"checking..."}}]}\n\n');
                setTimeout(() => {
                    res.write('data: {"choices":[{"delta":{"content":"O"}}]}\n\n');
                    res.write('data: {"choices":[{"delta":{"content":"K"}}]}\n\n');
                    res.write("data: [DONE]\n\n");
                    res.end();
                }, 15);
            }
            return;
        }

        if (req.method === "POST" && req.url === "/v1/responses") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write('data: {"type":"response.output_text.delta","delta":"OK"}\n\n');
            res.write('data: {"type":"response.completed"}\n\n');
            res.end();
            return;
        }

        if (req.method === "POST" && req.url === "/v1/messages") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\n');
            res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
            res.end();
            return;
        }

        if (req.method === "POST" && req.url === "/v1/systemone") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                model: "jev-mock",
                answers: {
                    answer: {
                        type: "choice",
                        choice: "yes",
                        confidence: 0.99,
                        probabilities: { yes: 0.99, no: 0.01, uncertain: 0.0 }
                    }
                }
            }));
            return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "not found" } }));
    });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const baseV1 = `http://127.0.0.1:${port}/v1`;
const baseRoot = `http://127.0.0.1:${port}`;

try {
    // OpenAI Chat streaming + auto-selected model + reasoning_content + session header
    {
        const cap = captureIO();
        const res = await runProbe(parseArgs([
            "--provider", "OpenRouter",
            "--endpoint", baseV1,
            "--api-key", "good-key",
            "--thinking", "low",
            "--session-id", "sess-live-1",
            "--show-headers"
        ]), cap.io);
        ok(res.ok, "loopback OpenAI chat succeeds");
        eq(res.models, ["mock-chat-1", "mock-chat-2"], "loopback fetched models");
        eq(res.text, "OK", "loopback reassembled streamed text chunks");
        eq(res.thinking, "checking...", "loopback captured thinking chunks");
        ok(cap.stdout.includes("Authorization: Bearer <redacted>"), "stdout redacts live Bearer key");
        ok(!cap.stdout.includes("good-key"), "live key never leaks to stdout");
        const chatReq = seen[seen.length - 1];
        eq(chatReq.headers["x-session-id"], "sess-live-1", "wire request carried x-session-id");
        eq(chatReq.headers["x-openrouter-title"], "PlasmaLLM", "wire request carried OpenRouter attribution");
    }

    // OpenAI Chat --tool-test
    {
        const cap = captureIO();
        const res = await runProbe(parseArgs([
            "--endpoint", baseV1,
            "--api-key", "good-key",
            "--model", "mock-chat-1",
            "--skip-models",
            "--tool-test"
        ]), cap.io);
        ok(res.ok, "loopback --tool-test succeeds");
        eq(res.toolCalls.length, 1, "loopback parsed 1 tool call");
        eq(res.toolCalls[0]["function"].name, "plm_echo", "loopback tool call name");
        eq(res.toolCalls[0]["function"].arguments, '{"text":"ping"}', "loopback tool call arguments");
    }

    // OpenAI Responses streaming
    {
        const cap = captureIO();
        const res = await runProbe(parseArgs([
            "--endpoint", baseV1,
            "--api-key", "good-key",
            "--model", "mock-chat-1",
            "--responses",
            "--skip-models"
        ]), cap.io);
        ok(res.ok, "loopback OpenAI responses succeeds");
        eq(res.text, "OK", "loopback responses text");
    }

    // Anthropic Messages streaming
    {
        const cap = captureIO();
        const res = await runProbe(parseArgs([
            "--adapter", "anthropic",
            "--endpoint", baseRoot,
            "--api-key", "good-key",
            "--model", "mock-claude"
        ]), cap.io);
        ok(res.ok, "loopback Anthropic succeeds");
        eq(res.text, "OK", "loopback Anthropic text");
    }

    // Decisions evaluation
    {
        const cap = captureIO();
        const res = await runProbe(parseArgs([
            "--adapter", "decisions",
            "--endpoint", baseV1,
            "--api-key", "good-key",
            "--model", "jev-mock"
        ]), cap.io);
        ok(res.ok, "loopback Decisions succeeds");
        eq(res.verdict.choice, "yes", "loopback Decisions choice");
    }

    // CLI subprocess exit code 0 on pass and 1 on HTTP 401 failure
    {
        const { stdout } = await execFileAsync(process.execPath, [
            SCRIPT_PATH,
            "--endpoint", baseV1,
            "--api-key", "good-key",
            "--model", "mock-chat-1"
        ]);
        ok(stdout.includes("[PASS] fetchModels"), "CLI stdout reports fetchModels PASS");
        ok(stdout.includes("[PASS] sendStreaming"), "CLI stdout reports sendStreaming PASS");
    }

    {
        let exitCode = 0;
        let out = "";
        try {
            await execFileAsync(process.execPath, [
                SCRIPT_PATH,
                "--endpoint", baseV1,
                "--api-key", "bad-key",
                "--model", "mock-chat-1"
            ]);
        } catch (err) {
            exitCode = err.code;
            out = (err.stdout || "") + (err.stderr || "");
        }
        eq(exitCode, 1, "CLI exits with code 1 on HTTP 401");
        ok(out.includes("[FAIL]"), "CLI prints [FAIL] on HTTP 401");
    }
} finally {
    await new Promise((resolve) => server.close(resolve));
}

if (failed > 0) {
    console.error(`test_provider_script: ${failed} failure(s)`);
    process.exit(1);
}
console.log("test_provider_script: ok");
