#!/usr/bin/env python3
"""Record a scripted, real Claude Code session as an asciicast v2 file, for the README media.

Modes:
  handoff   session 1: a coding prompt, /session-handoff:handoff, /exit; session 2: /session-handoff:resume
  guardian  a coding prompt, then /guardian, /guardian tokens, composition and help

It drives the real `claude` CLI through a pseudo-terminal with this repository's plugins (--plugin-dir),
user settings and MCP servers not loaded, Haiku, edits auto-accepted and only `npm test` pre-allowed.
Permission prompts are answered "Yes" once; the workspace trust prompt is accepted. This makes real
model requests. Handoffs go to <outdir>/state, not to your handoff store.

Usage: python3 scripts/media/record.py <handoff|guardian> <demo repo> <outdir>
"""
import codecs, shutil, fcntl, json, os, pty, re, select, struct, sys, termios, time

MODE, WORKDIR, OUTDIR = sys.argv[1], os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3])
os.makedirs(OUTDIR, exist_ok=True)
OUT, MARKS = os.path.join(OUTDIR, f"{MODE}.cast"), os.path.join(OUTDIR, f"{MODE}.marks.json")
PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "plugins")
CLAUDE = shutil.which("claude") or sys.exit("claude not found on PATH")
NODE = shutil.which("node") or sys.exit("node not found on PATH (Session Handoff needs it)")
STATE = os.path.join(OUTDIR, "state")
COLS, ROWS = 110, 32
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78DEHMc]")
DONE = r"\w+for\d[^\n·]*·done"
T0 = time.time()
events, marks = [], {}


def log(msg):
    print(f"[{time.time() - T0:6.1f}s] {msg}", flush=True)


class Session:
    def __init__(self):
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir(WORKDIR)
            env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "ANTHROPIC_"))}
            env.update(TERM="xterm-256color", COLORTERM="truecolor", XDG_STATE_HOME=STATE,
                       PATH=f"{os.path.dirname(NODE)}:{os.path.dirname(CLAUDE)}:/usr/bin:/bin:/usr/sbin:/sbin")
            os.execvpe(CLAUDE, [
                "claude", "--model", "haiku",
                "--plugin-dir", os.path.join(PUB, "session-handoff"),
                "--plugin-dir", os.path.join(PUB, "context-guardian"),
                "--setting-sources", "project", "--strict-mcp-config",
                "--permission-mode", "acceptEdits",
                "--allowedTools", "Bash(npm test)", "Bash(npm test:*)", "Bash(node --test:*)",
            ], env)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        self.buf = []
        self.alive = True
        self.trusted = False
        self.dec = codecs.getincrementaldecoder('utf-8')('replace')

    def text(self, since=0):
        return re.sub(r"\s+", "", ANSI.sub("", "".join(self.buf[since:])))

    def pump(self, seconds, until=None, since=None, answer_prompts=True):
        end = time.time() + seconds
        answered_at = 0
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.2)
            if r:
                try:
                    data = os.read(self.fd, 65536)
                except OSError:
                    self.alive = False
                    return False
                if not data:
                    self.alive = False
                    return False
                s = self.dec.decode(data)
                self.buf.append(s)
                events.append([round(time.time() - T0, 3), "o", s])
            tail = re.sub(r"\s+", "", ANSI.sub("", "".join(self.buf[-40:])))
            if answer_prompts and time.time() - answered_at > 2:
                if re.search(r"Doyouwanttoproceed\?|Doyouwanttomakethisedit|Doyouwanttocreate", tail):
                    log("permission prompt: answering Yes (once)")
                    self.send("\r"); answered_at = time.time()
                elif not self.trusted and "Itrustthisfolder" in tail and time.time() - answered_at > 1:
                    yes, no = tail.rfind("❯Yes,Itrust"), tail.rfind("❯No,exit")
                    if yes > no:
                        log("trust prompt: Yes highlighted, Enter"); self.send("\r"); self.trusted = True
                    else:
                        log("trust prompt: moving to Yes"); self.send("\x1b[B")
                    answered_at = time.time() - 1
            if until and re.search(until, self.text(since or 0)):
                return True
        return False

    def send(self, s):
        os.write(self.fd, s.encode())

    def type(self, s, delay=0.045):
        for ch in s:
            self.send(ch)
            self.pump(delay, answer_prompts=False)

    def mark(self):
        return len(self.buf)


def run_turn(sess, text, timeout, label):
    m = sess.mark()
    sess.type(text)
    sess.pump(0.6, answer_prompts=False)
    sess.send("\r")
    ok = sess.pump(timeout, until=DONE, since=m)
    log(f"{label}: {'done' if ok else 'TIMEOUT'}")
    sess.pump(2.0)
    return ok


def wait_ready(sess):
    ok = sess.pump(45, until=r"CTX(\d|—)")
    log(f"band visible: {ok}")
    sess.pump(1.5)
    return ok




def record_handoff():
    # Session 1
    s1 = Session()
    wait_ready(s1)
    run_turn(s1, "Add a deleteTodo(id) function to src/todos.js with a test, then run npm test", 240, "coding turn")
    marks["screenshot"] = round(time.time() - T0, 3)
    log("screenshot mark")
    s1.pump(1.0)
    marks["handoff_start"] = round(time.time() - T0, 3)
    run_turn(s1, "/session-handoff:handoff", 300, "handoff")
    s1.pump(1.5)
    s1.type("/exit"); s1.pump(0.4, answer_prompts=False); s1.send("\r")
    s1.pump(8)
    events.append([round(time.time() - T0, 3), "o", "\x1b[0m\x1b[2J\x1b[3J\x1b[H$ claude\r\n"])
    marks["session2"] = round(time.time() - T0, 3)

    # Session 2
    s2 = Session()
    wait_ready(s2)
    run_turn(s2, "/session-handoff:resume", 240, "resume")
    s2.pump(3)
    marks["end"] = round(time.time() - T0, 3)
    s2.type("/exit"); s2.pump(0.4, answer_prompts=False); s2.send("\r")
    s2.pump(6)



def view(sess, cmd, hold, mark=None):
    sess.type(cmd); sess.pump(0.5, answer_prompts=False); sess.send("\r")
    sess.pump(hold)
    if mark: marks[mark] = round(time.time() - T0, 3); log(f"mark {mark}")
    sess.pump(0.8)
    sess.send("\x1b"); sess.pump(1.2)

def record_guardian():
    s = Session()
    wait_ready(s)
    run_turn(s, "Add a countTodos() function that returns how many todos are open, with a test, then run npm test", 240, "coding turn")
    marks["gif_start"] = round(time.time() - T0, 3)
    view(s, "/guardian", 4.0, "still_guardian")
    view(s, "/guardian tokens", 3.5, "still_tokens")
    view(s, "/guardian composition", 4.0, "still_composition")
    view(s, "/guardian help", 4.5, "still_help")
    marks["gif_end"] = round(time.time() - T0, 3)
    s.type("/exit"); s.pump(0.4, answer_prompts=False); s.send("\r"); s.pump(5)


{"handoff": record_handoff, "guardian": record_guardian}.get(MODE, lambda: sys.exit("mode must be handoff or guardian"))()

with open(OUT, "w") as f:
    f.write(json.dumps({"version": 2, "width": COLS, "height": ROWS, "timestamp": int(T0)}) + "\n")
    for e in events:
        f.write(json.dumps(e) + "\n")
with open(MARKS, "w") as f:
    json.dump(marks, f)
log(f"wrote {len(events)} events to {OUT}")
