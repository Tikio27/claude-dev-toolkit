#!/usr/bin/env python3
"""Drive a real interactive Claude Code session with Context Guardian loaded
(--plugin-dir) through a pseudo-terminal and check what the band and pane draw.

Isolation: user settings, user plugins and MCP servers are not loaded
(--setting-sources project, --strict-mcp-config); thresholds are lowered for
this session only via --settings (nothing is saved). The prompt uses no tools.
Interactive sessions always save a transcript under ~/.claude/projects.

Usage: python3 scripts/guardian-live-ui.py [workdir]
"""
import fcntl, json, os, pty, re, select, struct, sys, termios, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOD = os.path.join(ROOT, "plugins", "context-guardian")
WORKDIR = sys.argv[1] if len(sys.argv) > 1 else ROOT
COLS, ROWS = 170, 50
SETTINGS = json.dumps({"pluginConfigs": {"context-guardian": {"options": {"warn_percent": 1, "critical_percent": 2}}}})
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78DEHMc]")
# alertText: "Context at N% (...)" on the window basis, "Auto-compaction ≈N% of the way" on the auto-compact basis (the default).
ALERT = r"Context at \d+% \(|Auto-compaction ≈\d+% of the way"
# Claude Code's end-of-turn line; the verb varies ("Worked for 0s · done 5:59 PM", "Sautéed for 1s · done 5:58 PM").
# It never appears in the typed prompt.
DONE = r"\w+ for \d[^\n·]*· done"

def suppression_verdict(window):
    """(turn completed, no alert) for the text of one turn. No completion means no PASS."""
    completed = bool(re.search(DONE, window))
    return completed, completed and not re.search(ALERT, window)

pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORKDIR)
    os.environ["TERM"] = "xterm-256color"
    os.execvp("claude", ["claude", "--plugin-dir", MOD, "--setting-sources", "project", "--strict-mcp-config", "--settings", SETTINGS])

fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
raw = []

def pump(seconds, until=None, since=None):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                return False
            if not data:
                return False
            raw.append(data.decode("utf-8", "replace"))
            seen = "".join(raw[since:]) if since is not None else "".join(raw[-50:])  # since: only output after that mark
            if until and re.search(until, ANSI.sub("", seen)):
                return True
    return False

def screen_text():
    return ANSI.sub("", "".join(raw))

pty_closed = []

def send(s, pause=0.3):
    # Keep going when the child has closed the PTY (EIO), so the capture below is still written.
    for ch in s:
        try:
            os.write(fd, ch.encode())
        except OSError as err:
            pty_closed.append(f"{s!r}: {err}")
            return
        time.sleep(0.02)
    time.sleep(pause)

print(f"workdir: {os.path.realpath(WORKDIR)}")
print(f"CLAUDE_CONFIG_DIR (inherited by the child): {os.environ.get('CLAUDE_CONFIG_DIR', '<unset>')}")
checks = {}
t0 = time.time()
pump(25, until=r"CTX")                       # session starts, band drawn (band.ctxNone: "CTX —", minimal "CTX -")
checks["band drawn before first response"] = "CTX —" in screen_text() or "CTX -" in screen_text()
checks["band waiting text (no invented figures)"] = "waiting for the first response" in screen_text()
mark = len(raw)
send("Reply with exactly: OK", 0.5); send("\r")
pump(60, until=r"CTX \d+%")
pump(4)
after = ANSI.sub("", "".join(raw[mark:]))
m = re.findall(r"CTX (\d+)%", after)
checks["band shows measured fill after response"] = bool(m)
# band.inOut: "in <tokens> out <tokens>" (the band no longer says "last turn")
checks["band shows last-turn tokens"] = bool(re.search(r"\bin [\d.]+[kM]? out [\d.]+[kM]?", after))
checks["band shows cache share"] = bool(re.search(r"cache \d+%", after))
# Ink redraws only changed cells, so words can arrive with letters missing in the stream.
# status.crit "✖CRIT" (status.critPlain "CRIT" in minimal); the band button is band.handoff "Handoff".
check_crit = re.search(r"CRIT", after)
checks["critical state reached with lowered thresholds"] = bool(check_crit)
checks["Handoff button drawn in the band"] = "Handoff" in after
first_alerts = re.findall(ALERT, after)
checks["first alert toast shown"] = bool(first_alerts)
mark = len(raw)
send("/guardian", 0.8); send("\r")
pump(10, until=r"in = all input tokens")
pump(2)
pane = ANSI.sub("", "".join(raw[mark:]))
checks["/guardian opens the pane"] = "warn 1% · critical 2%" in pane or "alerts once per crossing" in pane
checks["pane per-turn table header"] = "c.read" in pane and "c.write" in pane
checks["pane trend sparkline"] = bool(re.search(r"trend\s*[▁▂▃▄▅▆▇█·]+", pane))
checks["pane rate limits line (reported or 'not reported')"] = ("limit" in pane)
checks["Prepare handoff drawn in the pane"] = "Prepare handoff" in pane
send("\x1b", 0.5)                            # Esc: back to the prompt
mark = len(raw)
send("Reply with exactly: OK2", 0.5); send("\r")
# Wait for the end-of-turn line printed after this prompt (not the echo of "OK2"), then a grace period for a late toast.
pump(60, until=DONE, since=mark)
pump(5)
second = ANSI.sub("", "".join(raw[mark:]))
completed, suppressed = suppression_verdict(second)
checks["second turn completed (end-of-turn line seen)"] = completed
checks["no repeated alert on the next turn (suppressed)"] = suppressed
send("/exit", 0.5); send("\r")
pump(8)
try:
    os.kill(pid, 15)
except ProcessLookupError:
    pass

log = os.path.join(os.environ.get("TMPDIR", "/tmp"), "guardian-live-ui.txt")
with open(log, "w") as f:
    f.write(screen_text())
for k, v in checks.items():
    print(f"{'PASS' if v else 'FAIL'}  {k}")
print(f"measured fill values seen: {sorted(set(m))}")
print(f"alert matches in the first turn: {first_alerts}")
if pty_closed:
    print(f"PTY closed by the child while sending: {pty_closed}")
print(f"elapsed {time.time() - t0:.0f}s; raw screen text: {log}")
sys.exit(0 if all(checks.values()) else 1)
