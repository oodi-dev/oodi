"""Terminal programs for typing-bench.ts: one echoes keys, one writes paced output."""
import hashlib
import json
import os
import signal
import sys
import termios
import time
import tty


def write(data):
    view = memoryview(data)
    while view:
        view = view[os.write(1, view) :]


def save(path, value):
    # Readers poll for the final name.
    with open(path + ".tmp", "w") as f:
        json.dump(value, f)
    os.rename(path + ".tmp", path)


def echo(status, rows):
    """Answer key n with "[n:key]" on row n % rows until Ctrl+D."""
    received = b""
    write(b"\x1b[?1049h\x1b[2JECHO_READY")
    while True:
        for key in os.read(0, 4096):
            if key == 4:
                write(b"\x1b[?1049l")
                return save(status, received.decode("latin1"))
            n = len(received)
            received += bytes([key])
            write(b"\x1b[%d;1H\x1b[K[%06d:%c]" % (n % rows + 1, n, key))


def redraw(i, cols, rows):
    """A full screen in colored runs of eight cells."""
    out = []
    for r in range(rows):
        out.append("\x1b[%d;1H" % (r + 1))
        for c in range(0, cols, 8):
            out.append("\x1b[38;5;%dm\x1b[48;5;%dm" % ((r * 7 + c + i) % 256, (r + c // 8 + i) % 24 + 232))
            out.append("".join(chr(65 + (c + k + i + r) % 26) for k in range(min(8, cols - c))))
    return "".join(out).encode() + b"\x1b[0m"


def log(i, cols, _rows):
    """Ten lines of build output with a colored label."""
    body = "".join(chr(97 + (k * 7 + i) % 26) for k in range(cols - 20))
    return b"".join(b"\x1b[3%dmline %02d\x1b[0m %s\r\n" % (j % 7 + 1, j, body.encode()) for j in range(10))


def load(kind, status, count, rate):
    cols, rows = os.get_terminal_size()
    end = b"<<END %s>>" % kind.encode()
    if kind == "fill":  # Unpaced, more than the 8 MiB replay journal holds.
        kind, enter, leave = "log", b"", b""
    else:
        enter, leave = (b"\x1b[?1049h", b"\x1b[?1049l") if kind == "redraw" else (b"", b"")
    bodies = [(redraw if kind == "redraw" else log)(i, cols, rows) for i in range(52)]
    started_at = time.time() * 1000
    digest, size, late, start = hashlib.sha256(), 0, 0.0, time.monotonic()
    write(enter + b"<<BEGIN>>")
    for i in range(count):
        if rate:
            wait = start + i / rate - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            late = max(late, -wait)
        chunk = bodies[i % 52] + (b"\x1b[H#%06d" % i if kind == "redraw" else b"#%06d\r\n" % i)
        digest.update(chunk)
        size += len(chunk)
        write(chunk)
    termios.tcdrain(1)
    result = dict(
        cols=cols,
        rows=rows,
        count=count,
        seconds=time.monotonic() - start,
        startedAt=started_at,
        endedAt=time.time() * 1000,
        lateMs=late * 1000,
    )
    digest.update(leave)
    write(leave + end)
    save(status, dict(result, bytes=size + len(leave), sha256=digest.hexdigest()))


if __name__ == "__main__":
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    saved = termios.tcgetattr(0)
    tty.setraw(0)  # No line editing, echo or newline conversion.
    try:
        mode, path = sys.argv[1:3]
        if mode == "echo":
            echo(path, int(sys.argv[3]))
        else:
            load(mode, path, int(sys.argv[3]), float(sys.argv[4]))
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, saved)
