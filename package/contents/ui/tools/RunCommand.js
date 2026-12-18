/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

.pragma library

var name = "plm_run_command";
var displayName = "Run Any Terminal Command";
var description = "Execute a shell command on the user's system and return its output.";
var longDescription = "Execute a shell command on the user's system and return its output. " +
    "Guidelines:\n" +
    "- Use `pkexec` instead of `sudo` for any command requiring superuser privileges.\n" +
    "- Chain steps with `&&`.\n" +
    "- Commands run non-interactively (by default inside a PTY). Never use interactive TUIs, pagers (pass `--no-pager` or `PAGER=cat`), or commands that wait for user input (like `read`).\n" +
    "- Use `kdialog` if you need to prompt the user for input or show a message box (e.g., `kdialog --inputbox \"Prompt\"`).\n" +
    "- NEVER install packages, modify system configuration, reboot, or take any action that alters the system or disrupts the user without explicit permission.\n" +
    "- When permission is needed, ask the user in plain text first.\n" +
    "- For auto-run tools: Be conservative and prefer read-only commands. If an action is potentially disruptive, describe it in plain text and wait for explicit user approval before calling the tool.\n" +
    "- You MUST prefer other, more specific tools (like plm_read_file, plm_write_file, plm_search_files, etc.) if they can accomplish the task. Only use this tool if no other tool is suitable.";
var parameters = {
    type: "object",
    properties: {
        justification: { type: "string", description: "A brief 1 sentence justification for why you are trying to run this command." },
        command: { type: "string", description: "The shell command to execute" }
    },
    required: ["justification", "command"]
};
var sandboxed = false;
var sideEffect = true;
var outputScheme = "console style";

// Helper to run non-multiplexed commands with a PTY on stdout so CLI tools
// emit ANSI colors while keeping stderr separated and stdin non-interactive.
function wrapPtyCommand(rawCmd, marker) {
    return `
if command -v python3 >/dev/null 2>&1; then
CMD_FILE=\$(mktemp)
trap 'rm -f "\$CMD_FILE"' EXIT
cat << 'EOF_PLM_${marker}' > "\$CMD_FILE"
${rawCmd}
EOF_PLM_${marker}
python3 - "\$CMD_FILE" << 'EOF_PY_${marker}'
import fcntl, os, pty, select, struct, subprocess, sys, termios
cmd_file = sys.argv[1]
master = -1
slave = -1
rc = 1
try:
    master, slave = pty.openpty()
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 120, 0, 0))
    except OSError:
        pass
    env = os.environ.copy()
    env.pop("NO_COLOR", None)
    if not env.get("TERM") or env.get("TERM") == "dumb":
        env["TERM"] = "xterm-256color"
    env.setdefault("COLORTERM", "truecolor")
    env.setdefault("CLICOLOR_FORCE", "1")
    env.setdefault("FORCE_COLOR", "1")
    env["PAGER"] = "cat"
    env["GIT_PAGER"] = "cat"
    env["SYSTEMD_PAGER"] = "cat"
    env["MANPAGER"] = "cat"
    proc = subprocess.Popen(
        ["bash", cmd_file],
        stdin=subprocess.DEVNULL,
        stdout=slave,
        stderr=None,
        close_fds=True,
        env=env,
    )
    os.close(slave)
    slave = -1
    out = sys.stdout.buffer
    pending_cr = False
    while True:
        r, _, _ = select.select([master], [], [], 0.2)
        if r:
            try:
                data = os.read(master, 65536)
                if not data:
                    break
                if pending_cr:
                    data = b"\\r" + data
                    pending_cr = False
                if data.endswith(b"\\r"):
                    pending_cr = True
                    data = data[:-1]
                if data:
                    out.write(data.replace(b"\\r\\n", b"\\n"))
                    out.flush()
            except OSError:
                break
        elif proc.poll() is not None:
            break
    if pending_cr:
        out.write(b"\\r")
        out.flush()
    rc = proc.wait()
finally:
    if slave >= 0:
        try:
            os.close(slave)
        except OSError:
            pass
    if master >= 0:
        try:
            os.close(master)
        except OSError:
            pass
    try:
        os.unlink(cmd_file)
    except OSError:
        pass
sys.exit(rc)
EOF_PY_${marker}
else
export CLICOLOR_FORCE=1 FORCE_COLOR=1
${rawCmd}
fi
    `.trim();
}

// Helper to wrap commands if session multiplexing is enabled
function wrapCommand(rawCmd, cfg, marker) {
    var be = cfg.sessionMultiplexer === "screen" ? "screen" : "tmux";
    var sess = (cfg.sessionName || "").replace(/[^A-Za-z0-9_-]/g, "") || "plasmallm";
    var usePty = cfg.runCommandUsePty !== false;
    var heredocDelim = "EOF_PLM_" + marker;

    if (be === "tmux") {
        if (usePty) {
            return `
SESSION='${sess}'
M='${marker}'
OUT=$(mktemp)
CMD_FILE=$(mktemp)
RAW_FILE=""
trap 'tmux pipe-pane -t "\${SESSION}:" 2>/dev/null; rm -f "\${OUT}" "\${CMD_FILE}" "\${RAW_FILE}"' EXIT
if ! tmux has-session -t "\${SESSION}" 2>/dev/null; then
    tmux new-session -d -s "\${SESSION}" -x 200 -y 50
fi
for _i in 1 2 3 4 5 6 7 8 9 10; do
    PANE_SHELL=\$(tmux display-message -p -t "\${SESSION}:" '#{pane_current_command}' 2>/dev/null)
    case "\${PANE_SHELL}" in
        ""|tmux) sleep 0.05 ;;
        *) break ;;
    esac
done
if [ "\${PANE_SHELL}" = "fish" ]; then
    RAW_FILE=\$(mktemp)
    cat << 'EOF_RAW_${marker}' > "$RAW_FILE"
${rawCmd}
EOF_RAW_${marker}
    cat << '${heredocDelim}' > "$CMD_FILE"
set _plm_out "$argv[1]"
set _plm_raw "$argv[2]"
set -lx CLICOLOR_FORCE 1
set -lx FORCE_COLOR 1
set -lx PAGER cat
set -lx GIT_PAGER cat
set -lx SYSTEMD_PAGER cat
set -lx MANPAGER cat
printf '\\033[1;36m▶ Running command:\\033[0m\\n'
cat "$_plm_raw"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
tmux pipe-pane -t "$TMUX_PANE" "cat > '$_plm_out'"
printf '__PLM_BEGIN_${marker}__\\n'
fish -n "$_plm_raw"; and source "$_plm_raw"
set _plm_exit $status
printf '\\n__PLM_END_${marker}_%d__\\n' "$_plm_exit"
set _plm_i 0
while test $_plm_i -lt 100
    if grep -q "__PLM_END_${marker}_" "$_plm_out" 2>/dev/null; break; end
    set _plm_i (math $_plm_i + 1)
    sleep 0.05
end
tmux pipe-pane -t "$TMUX_PANE"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
printf '__PLM_DONE_${marker}_%d\\n' "$_plm_exit"
${heredocDelim}
    PCMD="source '\${CMD_FILE}' '\${OUT}' '\${RAW_FILE}'; rm -f '\${CMD_FILE}' '\${RAW_FILE}'"
else
    cat << '${heredocDelim}' > "$CMD_FILE"
OUT_FILE="$1"
export CLICOLOR_FORCE=1 FORCE_COLOR=1 PAGER=cat GIT_PAGER=cat SYSTEMD_PAGER=cat MANPAGER=cat
printf '\\033[1;36m▶ Running command:\\033[0m\\n'
cat << 'EOF_RAW_${marker}'
${rawCmd}
EOF_RAW_${marker}
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
tmux pipe-pane -t "$TMUX_PANE" "cat > '$OUT_FILE'"
printf '__PLM_BEGIN_${marker}__\\n'
{
${rawCmd}
}
EXIT_CODE=$?
printf '\\n__PLM_END_${marker}_%d__\\n' "$EXIT_CODE"
_plm_i=0
while [ "$_plm_i" -lt 100 ]; do
    if grep -q "__PLM_END_${marker}_" "$OUT_FILE" 2>/dev/null; then break; fi
    _plm_i=$((_plm_i + 1))
    sleep 0.05
done
tmux pipe-pane -t "$TMUX_PANE"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
printf '__PLM_DONE_${marker}_%d\\n' "$EXIT_CODE"
${heredocDelim}
    case "\${PANE_SHELL}" in
        bash|zsh|ksh|dash|sh) PCMD=". '\${CMD_FILE}' '\${OUT}'; rm -f '\${CMD_FILE}'" ;;
        *) PCMD="bash '\${CMD_FILE}' '\${OUT}'; rm -f '\${CMD_FILE}'" ;;
    esac
fi
tmux send-keys -t "\${SESSION}:" "\${PCMD}" ENTER
while ! tmux capture-pane -t "\${SESSION}:" -p -S -200 | grep -q "__PLM_DONE_${marker}_"; do sleep 0.1; done
tmux pipe-pane -t "\${SESSION}:" 2>/dev/null
EXIT=\$(tmux capture-pane -t "\${SESSION}:" -p -S -200 | grep -o "__PLM_DONE_${marker}_[0-9]*" | tail -1 | awk -F_ '{print \$NF}')
awk -v b="__PLM_BEGIN_${marker}__" -v e="__PLM_END_${marker}_" '
    { sub(/\\r\$/, "") }
    index(\$0, b) > 0 { p = 1; next }
    index(\$0, e) == 1 { p = 0; exit }
    p { lines[++n] = \$0 }
    END {
        if (n > 0 && lines[n] == "") n--
        for (i = 1; i <= n; i++) print lines[i]
    }
' "\${OUT}"
exit "\${EXIT}"
            `.trim();
        }
        return `
SESSION='${sess}'
M='${marker}'
OUT=$(mktemp)
CMD_FILE=$(mktemp)
RAW_FILE=""
trap 'rm -f "\${OUT}" "\${CMD_FILE}" "\${RAW_FILE}"' EXIT
if ! tmux has-session -t "\${SESSION}" 2>/dev/null; then
    tmux new-session -d -s "\${SESSION}" -x 200 -y 50
fi
for _i in 1 2 3 4 5 6 7 8 9 10; do
    PANE_SHELL=\$(tmux display-message -p -t "\${SESSION}:" '#{pane_current_command}' 2>/dev/null)
    case "\${PANE_SHELL}" in
        ""|tmux) sleep 0.05 ;;
        *) break ;;
    esac
done
if [ "\${PANE_SHELL}" = "fish" ]; then
    RAW_FILE=\$(mktemp)
    cat << 'EOF_RAW_${marker}' > "$RAW_FILE"
${rawCmd}
EOF_RAW_${marker}
    cat << '${heredocDelim}' > "$CMD_FILE"
set _plm_out "$argv[1]"
set _plm_raw "$argv[2]"
set -lx CLICOLOR_FORCE 1
set -lx FORCE_COLOR 1
printf '\\033[1;36m▶ Running command:\\033[0m\\n'
cat "$_plm_raw"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
set _plm_fifo_dir (mktemp -d)
set _plm_fifo "$_plm_fifo_dir/fifo"
mkfifo "$_plm_fifo"
sh -c 'tee "$1" < "$2"' _ "$_plm_out" "$_plm_fifo" &
set _plm_tee_pid $last_pid
begin
    fish -n "$_plm_raw"; and source "$_plm_raw"
end >"$_plm_fifo" 2>&1
set _plm_exit $status
for _plm_i in 1 2 3 4 5
    if not kill -0 $_plm_tee_pid 2>/dev/null; break; end
    sleep 0.1
end
kill $_plm_tee_pid 2>/dev/null
wait $_plm_tee_pid 2>/dev/null
rm -rf "$_plm_fifo_dir"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
printf '__PLM_DONE_${marker}_%d\\n' "$_plm_exit"
${heredocDelim}
    PCMD="source '\${CMD_FILE}' '\${OUT}' '\${RAW_FILE}'; rm -f '\${CMD_FILE}' '\${RAW_FILE}'"
else
    cat << '${heredocDelim}' > "$CMD_FILE"
OUT_FILE="$1"
export CLICOLOR_FORCE=1 FORCE_COLOR=1
printf '\\033[1;36m▶ Running command:\\033[0m\\n'
cat << 'EOF_RAW_${marker}'
${rawCmd}
EOF_RAW_${marker}
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
FIFO_DIR=$(mktemp -d)
FIFO="$FIFO_DIR/fifo"
mkfifo "$FIFO"
tee "$OUT_FILE" < "$FIFO" &
TEE_PID=$!
{
${rawCmd}
} >"$FIFO" 2>&1
EXIT_CODE=$?
for i in 1 2 3 4 5; do
    if ! kill -0 $TEE_PID 2>/dev/null; then break; fi
    sleep 0.1
done
kill $TEE_PID 2>/dev/null
wait $TEE_PID 2>/dev/null
rm -rf "$FIFO_DIR"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
printf '__PLM_DONE_${marker}_%d\\n' "$EXIT_CODE"
${heredocDelim}
    case "\${PANE_SHELL}" in
        bash|zsh|ksh|dash|sh) PCMD=". '\${CMD_FILE}' '\${OUT}'; rm -f '\${CMD_FILE}'" ;;
        *) PCMD="bash '\${CMD_FILE}' '\${OUT}'; rm -f '\${CMD_FILE}'" ;;
    esac
fi
tmux send-keys -t "\${SESSION}:" "\${PCMD}" ENTER
while ! tmux capture-pane -t "\${SESSION}:" -p -S -200 | grep -q "__PLM_DONE_${marker}_"; do sleep 0.1; done
EXIT=\$(tmux capture-pane -t "\${SESSION}:" -p -S -200 | grep -o "__PLM_DONE_${marker}_[0-9]*" | tail -1 | awk -F_ '{print \$NF}')
cat "\${OUT}"; rm -f "\${OUT}" "\${CMD_FILE}" "\${RAW_FILE}"; exit "\${EXIT}"
        `.trim();
    } else {
        return `
SESSION='${sess}'
M='${marker}'
OUT=$(mktemp)
CMD_FILE=$(mktemp)
CAP="/tmp/plasmallm-cap-${marker}"
trap 'rm -f "\${OUT}" "\${CMD_FILE}" "\${CAP}"' EXIT
cat << '${heredocDelim}' > "$CMD_FILE"
OUT_FILE="$1"
export CLICOLOR_FORCE=1 FORCE_COLOR=1
printf '\\033[1;36m▶ Running command:\\033[0m\\n'
cat << 'EOF_RAW_${marker}'
${rawCmd}
EOF_RAW_${marker}
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
FIFO_DIR=$(mktemp -d)
FIFO="$FIFO_DIR/fifo"
mkfifo "$FIFO"
tee "$OUT_FILE" < "$FIFO" &
TEE_PID=$!
{
${rawCmd}
} >"$FIFO" 2>&1
EXIT_CODE=$?
for i in 1 2 3 4 5; do
    if ! kill -0 $TEE_PID 2>/dev/null; then break; fi
    sleep 0.1
done
kill $TEE_PID 2>/dev/null
wait $TEE_PID 2>/dev/null
rm -rf "$FIFO_DIR"
printf '\\033[1;36m────────────────────────────────────────\\033[0m\\n'
printf '__PLM_DONE_${marker}_%d\\n' "$EXIT_CODE"
${heredocDelim}
screen -ls "\${SESSION}" | grep -q "\\.\${SESSION}\\b" || { screen -dmS "\${SESSION}"; sleep 0.7; }
screen -S "\${SESSION}" -p 0 -X eval "stuff \\". '\${CMD_FILE}' '\${OUT}'; rm -f '\${CMD_FILE}'\\"" "stuff \\015"
CAP="/tmp/plasmallm-cap-${marker}"
while true; do
    screen -S "\${SESSION}" -p 0 -X hardcopy "\${CAP}"
    if [ -f "\${CAP}" ] && grep -q "__PLM_DONE_${marker}_" "\${CAP}"; then break; fi
    sleep 0.2
done
EXIT=\$(grep -o "__PLM_DONE_${marker}_[0-9]*" "\${CAP}" | tail -1 | awk -F_ '{print \$NF}')
rm -f "\${CAP}"
cat "\${OUT}"; rm -f "\${OUT}"; rm -f "\${CMD_FILE}"; exit "\${EXIT}"
        `.trim();
    }
}

function execute(args, context) {
    var rawCmd = args.command;
    if (!rawCmd) {
        context.error(context.i18n("No command provided."));
        return;
    }

    var marker = Math.random().toString(36).substring(2, 15);
    var usePty = context.config.runCommandUsePty !== false;
    var wrapped = context.config.useSessionMultiplexer
        ? wrapCommand(rawCmd, context.config, marker)
        : (usePty ? wrapPtyCommand(rawCmd, marker) : "export CLICOLOR_FORCE=1 FORCE_COLOR=1\n" + rawCmd);
    
    // We pass the raw command as part of args for UI display purposes if needed.
    args._rawCommand = rawCmd;
    args._marker = marker;

    context.exec(wrapped, name, args);
}
