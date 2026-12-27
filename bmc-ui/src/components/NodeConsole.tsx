import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import {
  CornerDownLeft,
  Eraser,
  Keyboard,
  Maximize,
  Minimize,
  Plug,
  TerminalSquare,
  Unplug,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { serialSocket } from "@/lib/api/hardware";
import { cn } from "@/lib/utils";

export type Status = "connecting" | "online" | "lost" | "offline";

export function NodeConsole({
  node,
  readOnly,
  visible,
  baud,
  status,
  changeStatus,
  big,
  expand,
}: {
  node: number;
  readOnly: boolean;
  visible: boolean;
  baud: string;
  status: Status;
  changeStatus: (index: number, status: Status) => void;
  big: boolean;
  expand: (big: boolean) => void;
}) {
  const { t } = useTranslation();
  const { token } = useAuth();
  const active = status === "connecting" || status === "online";
  const setStatus = useCallback(
    (next: Status) => changeStatus(node, next),
    [changeStatus, node]
  );
  const [input, enable] = useState(false);
  const [output, setOutput] = useState<"opening" | "empty" | "sent" | "text">(
    "opening"
  );
  const screen = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const writable = useRef(false);
  const connected = status === "online";
  function markEnter() {
    setOutput((previous) => (previous === "text" ? previous : "sent"));
  }
  function sendKey(key: string) {
    const ws = socket.current;
    if (!writable.current || ws?.readyState !== WebSocket.OPEN) return;
    ws.send(key);
    if (key === "\r") markEnter();
    terminal.current?.focus();
  }
  function lock(value: boolean) {
    writable.current = value;
    enable(value);
    if (terminal.current) {
      terminal.current.options.disableStdin = !value;
      if (value) terminal.current.focus();
    }
  }
  function close() {
    lock(false);
    socket.current = null;
    setStatus("offline");
  }
  useEffect(() => {
    if (!big || !visible) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !writable.current) expand(false);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [big, visible, expand]);
  // Hidden sessions keep reading, but only the selected terminal may write.
  useLayoutEffect(() => {
    writable.current = !readOnly && visible && connected && input;
    const term = terminal.current;
    if (!term) return;
    term.options.disableStdin = !writable.current;
    if (!visible) term.blur();
    else if (writable.current) term.focus();
  }, [readOnly, visible, connected, input]);
  useEffect(() => {
    if (!active || !token || !screen.current) return;
    const term = new Terminal({
      fontSize: 14,
      fontFamily: "Consolas, 'Liberation Mono', monospace",
      scrollback: 4000,
      theme: {
        background: "#101416",
        foreground: "#e0e7e5",
        cursor: "#dcfe8e",
        selectionBackground: "#4a6257",
      },
      cursorBlink: true,
      disableStdin: true,
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(screen.current);
    terminal.current = term;
    const host = screen.current;
    const observer = new ResizeObserver(() => {
      if (host.clientWidth && host.clientHeight) fit.fit();
    });
    observer.observe(screen.current);
    fit.fit();
    const ws = serialSocket(node, token);
    socket.current = ws;
    ws.binaryType = "arraybuffer";
    const send = (b: Uint8Array) => {
      if (
        !writable.current ||
        socket.current !== ws ||
        ws.readyState !== WebSocket.OPEN
      )
        return;
      for (let i = 0; i < b.length; i += 2048) ws.send(b.slice(i, i + 2048));
    };
    term.onData((s) => {
      send(new TextEncoder().encode(s));
      if (s === "\r" && writable.current && socket.current === ws) markEnter();
    });
    term.onBinary((s) => send(Uint8Array.from(s, (c) => c.charCodeAt(0))));
    let timer: number | undefined;
    let hasText = false;
    ws.onopen = () => {
      if (socket.current !== ws) return;
      setStatus("online");
      setOutput("opening");
      timer = window.setTimeout(() => {
        if (socket.current === ws)
          setOutput((previous) =>
            previous === "opening" ? "empty" : previous
          );
      }, 350);
    };
    ws.onmessage = (e) => {
      if (socket.current !== ws) return;
      const data = typeof e.data === "string" ? e.data : new Uint8Array(e.data);
      // UART history can contain only NUL, CR or terminal control sequences.
      // Let xterm interpret them before deciding whether there is text.
      term.write(
        data,
        hasText
          ? undefined
          : () => {
              if (hasText || socket.current !== ws) return;
              const buffer = term.buffer.active;
              for (let row = 0; row < term.rows; row++) {
                if (
                  buffer
                    .getLine(buffer.viewportY + row)
                    ?.translateToString(true)
                    .trim()
                ) {
                  hasText = true;
                  setOutput("text");
                  break;
                }
              }
            }
      );
    };
    ws.onclose = () => {
      if (socket.current === ws) {
        lock(false);
        socket.current = null;
        setStatus("lost");
      }
    };
    return () => {
      window.clearTimeout(timer);
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      if (
        ws.readyState === WebSocket.CONNECTING ||
        ws.readyState === WebSocket.OPEN
      )
        ws.close();
      observer.disconnect();
      term.dispose();
      terminal.current = null;
      socket.current = null;
      writable.current = false;
    };
  }, [active, node, token, setStatus]);
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-xl border border-neutral-700 bg-[#101416] text-neutral-200",
        big ? "min-h-64 flex-1" : "",
        !visible && "hidden"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#1a2023] px-4 py-3 text-sm">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "size-2 rounded-full",
              connected
                ? "bg-turing-btn"
                : active
                  ? "bg-amber-400"
                  : "bg-neutral-500"
            )}
          />
          <b>Node {node + 1}</b>
          <span className="font-mono text-xs text-neutral-400">
            {baud} · 8N1
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span role="status" className="text-xs">
            {t(`hardware.${status === "lost" ? "offline" : status}` as const)}
          </span>
          <button
            type="button"
            title={t("hardware.clear")}
            aria-label={t("hardware.clear")}
            disabled={!connected}
            className="p-1 disabled:opacity-40"
            onClick={() => terminal.current?.clear()}
          >
            <Eraser size={17} />
          </button>
          <button
            type="button"
            title={t(big ? "hardware.back" : "hardware.expand")}
            aria-label={t(big ? "hardware.back" : "hardware.expand")}
            onClick={() => expand(!big)}
          >
            {big ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </div>
      <div
        className={cn(
          "relative min-h-0 p-3",
          big ? "flex-1" : "h-[44vh] min-h-64"
        )}
      >
        <div className="size-full" ref={screen} />
        {connected && (output === "empty" || output === "sent") && (
          <div className="pointer-events-none absolute inset-3 flex flex-col items-center justify-center gap-3 text-center text-sm text-neutral-300">
            <TerminalSquare
              aria-hidden="true"
              size={30}
              strokeWidth={1.5}
              className="text-turing-btn"
            />
            <div role="status" className="max-w-md space-y-2">
              <p className="font-semibold text-neutral-100">
                {t("hardware.waitingTitle")}
              </p>
              <p className="leading-5 text-balance">
                {t(
                  readOnly
                    ? "settings.terminalRead"
                    : output === "sent"
                      ? "hardware.enterSent"
                      : input
                        ? "hardware.waitingWrite"
                        : "hardware.waitingRead"
                )}
              </p>
            </div>
            {input && output === "empty" && (
              <Button
                type="button"
                className="pointer-events-auto gap-2 normal-case"
                onClick={() => sendKey("\r")}
              >
                <CornerDownLeft size={15} aria-hidden="true" />
                {t("hardware.sendEnter")}
              </Button>
            )}
          </div>
        )}
        {!active && (
          <div className="absolute inset-4 flex flex-col items-center justify-center gap-4 text-center text-sm text-neutral-300">
            <TerminalSquare
              className="text-turing-btn"
              size={35}
              strokeWidth={1.4}
            />
            <p role="status">
              {t(status === "lost" ? "hardware.lost" : "hardware.disconnected")}
            </p>
            <Button
              onClick={() => {
                setStatus("connecting");
              }}
            >
              <Plug size={16} />
              {t("hardware.connect")}
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-white/10 bg-[#1a2023] p-3 text-xs">
        {readOnly ? (
          <span>{t("settings.terminalRead")}</span>
        ) : (
          <>
            <button
              disabled={!connected}
              aria-pressed={input}
              className={cn(
                "flex items-center gap-2 rounded-md border border-white/20 px-3 py-2 font-semibold disabled:opacity-50",
                input && "bg-turing-btn text-black"
              )}
              onClick={() => lock(!input)}
            >
              <Keyboard size={16} />
              {t(input ? "hardware.lock" : "hardware.input")}
            </button>
            {[
              ["Enter", "\r"],
              ["Ctrl+C", "\x03"],
              ["Tab", "\t"],
            ].map(([key, s]) => (
              <button
                key={key}
                disabled={!connected || !input}
                className="rounded border border-white/20 px-2 py-2 font-mono hover:bg-white/10 disabled:opacity-40"
                onClick={() => sendKey(s)}
              >
                {key}
              </button>
            ))}
          </>
        )}
        {active && (
          <button
            className="ml-auto flex items-center gap-2 px-2 py-2 hover:text-red-300"
            onClick={close}
          >
            <Unplug size={15} />
            {t("hardware.disconnect")}
          </button>
        )}
      </div>
    </div>
  );
}
