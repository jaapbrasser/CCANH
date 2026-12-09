# ADR 0014: One-click demo executable

- Status: accepted
- Date: 2026-12-09
- Phase: 13 (issue #42)

## Context

Demo mode (`crane --demo`) needs a command line, a data folder and a free
port, and then someone has to open the browser. For demos, training and sales
the owner wants a program you double-click: it starts the demo and opens the
site. It may rely on `crane.exe` or be self-contained.

## Decisions

- **A second binary, `cranedemo`, in the `crane` package**, built from the
  same library, not a launcher that starts `crane.exe`. It embeds the same UI
  and demo clips, so it can be copied on its own (USB stick, laptop), needs no
  path lookup or child process, and can never start a production server by
  mistake. Cost: a second exe of about the same size in the downloads.
- **Shared startup:** the server startup (logging, TLS, database, seeding,
  serve) moved from `main.rs` to `backend/src/startup.rs`, which both
  executables include as a module. It stays out of the library because it
  uses `anyhow`, which is reserved for the executables. `default-run = "crane"`
  keeps `cargo run -p crane` working.
- **Always demo, local only:** built-in defaults with `mode = demo`,
  `127.0.0.1`, plain HTTP; no `config.toml` or `CRANE_*`, so a production
  config next to it can't change it. Data in `%LOCALAPPDATA%\CCANH\demo`.
- **Port:** 8080, else 8081–8089, else any free port. A port counts as taken
  if something already accepts connections on 127.0.0.1 there, because on
  Windows binding 127.0.0.1 can succeed while the CCANH service listens on
  0.0.0.0 with the same port.
- **Single instance:** the data folder holds `cranedemo.instance` with the
  port. A new start that finds a demo answering `/api/v1/health` with
  `mode: demo` there opens the browser at it and exits; a stale file is
  ignored. No new dependency: the check is a plain HTTP/1.0 request.
- **Browser:** opened only after the listener is bound and the state is
  ready, with the shell (`rundll32 url.dll,FileProtocolHandler` on Windows,
  `open`/`xdg-open` elsewhere). Failing to open it prints the address.
- **Console:** stays open with the address, the demo accounts and how to
  stop. Closing the console window (CTRL_CLOSE_EVENT) shuts down gracefully,
  for `crane` in a console too. On a startup error the window waits for Enter
  so the message can be read.
- **Packaging:** both exes get version info and the icon (`build.rs`,
  `compile_for` per binary; FileDescription "CCANH Demo"), CI checks both for
  non-Windows DLLs, `scripts/cranedemo-test.ps1` checks the port fallback and
  the single instance, the offline zip has `cranedemo.exe` at the top, and
  the installer adds it with a Start menu entry as an optional, unticked task.

## Consequences

- The release downloads grow by one exe.
- Ports below 1024 and firewalls aren't a concern: loopback only.
