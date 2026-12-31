---
title: "Resources"
sidebar:
  order: 7
---

The Resources page shows what your sessions use: CPU, memory, disk, and
ports, down to the single process. Use it to find what keeps the server busy,
which window holds a port, or a process to stop.

Open **Resources** in the [side nav](../agents/index.md#side-nav-and-pages),
press `<prefix> + r`, or go to `/resources`. It isn't on phones.

![The Resources page with a session selected: CPU, memory, cores, network and disk at the top, the sessions as a tree, and the selected session's last minute, ports and busiest processes on the right](../../../assets/screenshots/resources-dark.png)
![The Resources page with a session selected: CPU, memory, cores, network and disk at the top, the sessions as a tree, and the selected session's last minute, ports and busiest processes on the right](../../../assets/screenshots/resources-light.png)

## The whole server

The two bars at the top show the CPU and memory in use. Each is split into the
selected row, the other panes, everything outside your panes, and what is
free.

Memory is the resident memory of all processes. Memory that several
processes share counts once for each, so the sum can be more than is really
in use. Swap in use is beside it.

If the server's operating system reports memory pressure, Memory shows
**Pressure: warning** with a triangle or **Pressure: critical** with an octagon.
The Resources icon in the side nav shows the same sign on every page.

- **Cores** has a bar for the load of each core, and the busiest core's number.
  With more than 53 cores, neighbors share a bar, which shows the busiest of
  them.
- **Network** is the last minute, sent above the middle row and received below
  it. The scale is logarithmic, so light traffic shows beside large transfers.
  It keeps recording while you are on other pages, except in a narrow window
  while the side nav is closed. Times without a reading stay unlit.
- **Disk** is the volume with the server's home directory.

Hover or tap one for details.

## Sessions, windows, panes, and processes

The tree has one row per session. Unfold it for its windows, panes, and what
runs in each pane. Sessions, windows, and panes add up everything in them. A
process shows only its own numbers, without the processes below it.

- A session with a single window, or a window with a single pane, shows its
  name beside the parent's instead of in a row of its own.
- A pane's row stands for its shell too. The processes below it are what the
  shell runs.
- A pane with an agent shows the agent's icon.
- For CPU, 100% is one core. The small bars are the share of what all your
  panes use.
- Three or more sessions that only wait, under 1% CPU and 50 MB of memory and
  without ports, share one row. Sessions that can't be counted keep their own.
- **Outside panes** is everything else on the server: the system, other apps,
  oodi itself, and daemons that detached from the pane that started them. It is
  one total: oodi doesn't list these processes, find them with the filter, or
  signal them.
- Ports are those that wait for connections: listening TCP ports, and UDP
  ports below 32768.

Numbers refresh every second and ports every 3 seconds. The busiest rows come
first. Click a column to sort by it instead. Rows change places only when one
clearly uses more than another for a few seconds.

The filter finds names, commands, directories, agents, PIDs, and ports, such
as `5174` or `:5174`.

Programs in [sandboxed sessions](sandbox.md), and on Windows in Git Bash and
WSL panes, aren't counted. On Windows, such panes say so.

## Details

The selected row's details are on the right, or below the tree in a narrow
window: its CPU and memory over the last minute, disk reads and writes, its
ports with their addresses, and its busiest processes. Click a process to
select it in the tree.

**Go to** opens the session, window, or pane. A process also has its PID,
parent, running time, and command, and **Terminate** asks it to exit.

## Keys

| Key                     | Action                                              |
| ----------------------- | --------------------------------------------------- |
| `j` / `k`, Down / Up    | Move                                                |
| `h` / `l`, Left / Right | Fold / unfold, or go to the row above / below       |
| `Space`                 | Fold or unfold                                      |
| `g` / `G`               | First / last row                                    |
| `Ctrl+D` / `Ctrl+U`     | Half a page down / up                               |
| `Enter`                 | Go to the session, window, or pane                  |
| `/`                     | Filter. `Enter` goes to the results, `Esc` clears it |
| `s`                     | Sort by CPU, memory, disk, or name                  |
| `x` / `X`               | Terminate / kill the process (asks first)           |
| Page Down / Page Up     | Scroll the details                                  |
