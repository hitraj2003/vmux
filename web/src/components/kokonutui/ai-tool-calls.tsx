
/**
 * @author: @kokonutui
 * @description: AI Tool Calls
 * @version: 1.1.0
 * @date: 2026-10-31
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

import {
  CalendarCheck,
  ChevronRight,
  FileText,
  Search,
  Wrench,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { ToolDiagnostic } from "../../engine";

/**
 * The states an AI SDK tool part goes through, so `part.state` can be passed
 * straight in. `output-available`, `output-error` and `output-denied` end
 * a call; the rest show it running.
 */
export type ToolCallState =
  | "input-streaming"
  | "input-available"
  | "approval-requested"
  | "approval-responded"
  | "output-available"
  | "output-error"
  | "output-denied";

export interface ToolCallItem extends ToolDiagnostic {
  /** Stable across renders, e.g. the part's `toolCallId`. */
  id: string;
  /** The tool's name, such as `web_search`. Picks the icon. */
  tool: string;
  /** While it runs, e.g. "Searching the web". Defaults to the tool's name. */
  running?: string;
  /** Once done, e.g. "Searched the web". Defaults to `running`. */
  done?: string;
  /** The main argument: a query, a URL, a file. */
  detail?: string;
  /** A short result, e.g. "8 results". */
  result?: string;
  /**
   * Where the call is. Give every call a state to drive the list from your
   * stream; leave them all out and the calls play through on `duration`.
   */
  state?: ToolCallState;
  /** Shown in place of the result when the call fails. */
  error?: string;
  /** Demo only: how long the call takes, in ms. */
  duration?: number;
  icon?: ReactNode;
}

export interface AIToolCallsProps {
  /** The user's message, drawn as a bubble. Only the demo draws one by default. */
  prompt?: string;
  /** The calls in this reply, oldest first. Demo calls when omitted. */
  calls?: ToolCallItem[];
  /** The reply under the calls, shown once every call has ended. */
  answer?: ReactNode;
  /** More calls may come: stay open between two calls. */
  live?: boolean;
  className?: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const FOLD_DELAY = 650;
const DEMO_DURATION = 1000;
const SEARCH_TOOL = /search/;
const READ_TOOL = /read|fetch|page|file/;
const BOOK_TOOL = /calendar|availab|book/;
const SEPARATORS = /[_-]+/g;

const DEMO_PROMPT = "Find me a quiet hotel in Alfama for Nov 14–16, under €200";

const DEMO_CALLS: ToolCallItem[] = [
  {
    id: "search",
    tool: "web_search",
    running: "Searching the web",
    done: "Searched the web",
    detail: "quiet hotels Alfama Lisbon",
    result: "8 results",
    duration: 1300,
  },
  {
    id: "read",
    tool: "read_page",
    running: "Reading",
    done: "Read",
    detail: "memmo-alfama.com/rooms",
    result: "1 page",
    duration: 900,
  },
  {
    id: "rooms",
    tool: "check_availability",
    running: "Checking rooms",
    done: "Checked rooms",
    detail: "Memmo Alfama · Nov 14–16",
    result: "€184 / night",
    duration: 1200,
  },
];

const DEMO_ANSWER =
  "Memmo Alfama has a terrace room free for Nov 14–16 at €184 a night. It sits on a pedestrian lane above the river, so it stays quiet after dark, and breakfast is included.";

const iconFor = (tool: string) => {
  if (SEARCH_TOOL.test(tool)) {
    return Search;
  }
  if (READ_TOOL.test(tool)) {
    return FileText;
  }
  if (BOOK_TOOL.test(tool)) {
    return CalendarCheck;
  }
  return Wrench;
};


const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const ended = (state?: ToolCallState) =>
  state === "output-available" ||
  state === "output-error" ||
  state === "output-denied";

const failed = (state?: ToolCallState) =>
  state === "output-error" || state === "output-denied";

const runningLabel = (call: ToolCallItem) =>
  call.running ?? call.tool.replace(SEPARATORS, " ");

/**
 * Plays calls one after another on their `duration`, as the states a stream
 * would give them. Only runs while `active`.
 */
function usePlayback(calls: ToolCallItem[], active: boolean) {
  const [current, setCurrent] = useState(0);

  useEffect(() => {
    if (!active || current >= calls.length) {
      return;
    }
    const next = setTimeout(
      () => setCurrent((i) => i + 1),
      calls[current].duration ?? DEMO_DURATION
    );
    return () => clearTimeout(next);
  }, [active, current, calls]);

  return calls
    .slice(0, Math.min(current + 1, calls.length))
    .map<ToolCallItem>((call, i) => ({
      ...call,
      state: i < current ? "output-available" : "input-available",
    }));
}

/**
 * When each call started and ended, as this component saw it. Calls that
 * were already over when it mounted (an older message) have no times, so
 * their reply shows no duration rather than a wrong one.
 */
function useTimings(calls: ToolCallItem[]) {
  const times = useRef(new Map<string, { start?: number; end?: number }>());
  const mounted = useRef(false);
  const [now, setNow] = useState(0);
  const anyRunning = calls.some((call) => !ended(call.state));

  for (const call of calls) {
    const entry = times.current.get(call.id);
    if (!entry) {
      const fresh = mounted.current || !ended(call.state);
      times.current.set(call.id, fresh ? { start: performance.now() } : {});
    } else if (ended(call.state) && entry.start !== undefined && !entry.end) {
      entry.end = performance.now();
    }
  }

  useEffect(() => {
    mounted.current = true;
  }, []);

  useEffect(() => {
    if (!anyRunning) {
      return;
    }
    const tick = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(tick);
  }, [anyRunning]);

  const elapsed = (id: string) => {
    const entry = times.current.get(id);
    if (entry?.start === undefined) {
      return;
    }
    return (entry.end ?? Math.max(now, entry.start)) - entry.start;
  };

  return { elapsed };
}

/** A value, or the demo's when the component runs as the demo. */
function withDemo<T>(value: T | undefined, isDemo: boolean, demo: T) {
  return value ?? (isDemo ? demo : undefined);
}

/** The calls as they stand: from props when they carry states, else played. */
function useCalls(source: ToolCallItem[]) {
  const playing = source.every((call) => call.state === undefined);
  const played = usePlayback(source, playing);
  return playing ? played : source;
}

/** What the header and the screen reader line say about the calls. */
function summarize(
  calls: ToolCallItem[],
  elapsed: (id: string) => number | undefined
) {
  const finished = calls.length > 0 && calls.every((call) => ended(call.state));
  const failures = calls.filter((call) => failed(call.state)).length;
  const durations = calls.map((call) => elapsed(call.id));
  const timed = calls.length > 0 && durations.every((d) => d !== undefined);
  const noun = calls.length === 1 ? "tool" : "tools";
  const failedNote = failures > 0 ? `, ${failures} failed` : "";
  return {
    finished,
    summary: `Used ${calls.length} ${noun}${failedNote}`,
    total: timed
      ? durations.reduce<number>((sum, d) => sum + (d ?? 0), 0)
      : undefined,
    active: calls.find((call) => !ended(call.state)),
  };
}

/**
 * Folds the list away a beat after the last call ends, then shows the
 * answer. A reply that was already done when it mounted starts folded.
 */
function useFold(finished: boolean) {
  const [doneAtMount] = useState(finished);
  const [open, setOpen] = useState(!doneAtMount);
  const [answered, setAnswered] = useState(doneAtMount);

  useEffect(() => {
    if (!finished) {
      setAnswered(false);
      return;
    }
    if (answered) {
      return;
    }
    const fold = setTimeout(() => {
      setOpen(false);
      setAnswered(true);
    }, FOLD_DELAY);
    return () => clearTimeout(fold);
  }, [finished, answered]);

  return { doneAtMount, open, setOpen, answered };
}

export default function AIToolCalls({
  prompt,
  calls: callsProp,
  answer,
  live = false,
  className,
}: AIToolCallsProps) {
  const listId = useId();
  const isDemo = callsProp === undefined;
  const calls = useCalls(callsProp ?? DEMO_CALLS);
  const { elapsed } = useTimings(calls);
  const { finished: allEnded, summary, total, active } = summarize(calls, elapsed);
  const finished = allEnded && !live;
  const { doneAtMount, open, setOpen, answered } = useFold(finished);
  // The demo brings its own question and answer; a real reply only shows
  // what it's given, since the app draws the conversation around it.
  const shownPrompt = withDemo(prompt, isDemo, DEMO_PROMPT);
  const shownAnswer = withDemo(answer, isDemo, DEMO_ANSWER);

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn("flex w-full max-w-md flex-col gap-4", className)}
        data-state={finished ? "done" : "running"}
      >
        {shownPrompt ? (
          <p className="max-w-[85%] self-end text-pretty rounded-lg bg-muted px-3 py-2 text-body text-foreground wrap-anywhere">
            {shownPrompt}
          </p>
        ) : null}

        <div>
          <button
            aria-controls={listId}
            aria-expanded={open}
            className="interactive group flex h-7 items-center gap-2 rounded-md text-small"
            disabled={!finished}
            onClick={() => setOpen((o) => !o)}
            type="button"
          >
            <AnimatePresence initial={false} mode="popLayout">
              {finished ? (
                <motion.span
                  animate={{ opacity: 1 }}
                  className="flex items-center"
                  initial={{ opacity: 0 }}
                  key="stack"
                  transition={{ duration: 0.2 }}
                >
                  <IconStack calls={calls} still={doneAtMount} />
                </motion.span>
              ) : (
                <motion.span
                  className="flex size-5 items-center justify-center"
                  exit={{ opacity: 0 }}
                  key="spin"
                >
                  <Spinner />
                </motion.span>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                className={cn(
                  "font-medium transition-colors duration-150",
                  finished
                    ? "text-muted-foreground group-hover:text-foreground"
                    : "text-foreground"
                )}
                exit={{ opacity: 0, y: -4, filter: "blur(2px)" }}
                initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
                key={finished ? "used" : "working"}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                {finished ? summary : "Working"}
              </motion.span>
            </AnimatePresence>
            {total === undefined ? null : (
              <span className="font-mono text-tiny text-muted-foreground tabular-nums">
                {seconds(total)}
              </span>
            )}
            {finished && (
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-3.5 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  open && "rotate-90"
                )}
              />
            )}
          </button>

          <AnimatePresence initial={false}>
            {open && calls.length > 0 && (
              <motion.div
                animate={{ height: "auto", opacity: 1 }}
                className="overflow-hidden"
                exit={{ height: 0, opacity: 0 }}
                id={listId}
                initial={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.3, ease: EASE_OUT }}
              >
                <ol className="ml-2 border-border border-l pt-1 pl-4">
                  <AnimatePresence initial={false}>
                    {calls.map((call) => (
                      <CallRow
                        call={call}
                        elapsed={elapsed(call.id)}
                        key={call.id}
                      />
                    ))}
                  </AnimatePresence>
                </ol>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <AnimatePresence>
          {answered && shownAnswer ? (
            <motion.div
              animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
              className="text-pretty text-body text-foreground wrap-anywhere"
              initial={
                doneAtMount ? false : { opacity: 0, filter: "blur(4px)", y: 4 }
              }
              transition={{ duration: 0.4, ease: EASE_OUT, delay: 0.1 }}
            >
              {shownAnswer}
            </motion.div>
          ) : null}
        </AnimatePresence>
        <p aria-live="polite" className="sr-only">
          {finished ? summary : active && runningLabel(active)}
        </p>
      </div>
    </MotionConfig>
  );
}

function IconStack({
  calls,
  still,
}: {
  calls: ToolCallItem[];
  still: boolean;
}) {
  return calls.slice(0, 8).map((call, i) => {
    const Icon = iconFor(call.tool);
    return (
      <motion.span
        animate={{ x: 0, opacity: 1 }}
        className={cn(
          "-ml-1.5 flex size-5 items-center justify-center rounded-full border first:ml-0",
          failed(call.state)
            ? "border-destructive bg-destructive-bg text-destructive"
            : "border-border bg-card text-muted-foreground"
        )}
        initial={still ? false : { x: -6 * i, opacity: 0 }}
        key={call.id}
        style={{ zIndex: calls.length - i }}
        transition={{ duration: 0.3, ease: EASE_OUT }}
      >
        {call.icon ?? <Icon className="size-2.5" />}
      </motion.span>
    );
  });
}

function CallRow({ call, elapsed }: { call: ToolCallItem; elapsed?: number }) {
  const [copied, setCopied] = useState("");
  const diagnostic = [call.input ?? call.detail, call.output ?? call.result, call.errorText ?? call.error].filter(Boolean).join("\n\n");
  const Icon = iconFor(call.tool);
  const running = !ended(call.state);
  const error = failed(call.state);
  let trailing: ReactNode = call.result;
  if (running) {
    trailing = elapsed === undefined ? null : seconds(elapsed);
  } else if (error) {
    trailing =
      call.error ?? (call.state === "output-denied" ? "Denied" : "Failed");
  }
  return (
    <motion.li
      animate={{ height: "auto", opacity: 1, filter: "blur(0px)" }}
      className="list-none"
      data-state={running ? "running" : call.state}
      initial={{ height: 0, opacity: 0, filter: "blur(3px)" }}
      transition={{ duration: 0.3, ease: EASE_OUT }}
    >
      <details>
      <summary className="interactive flex cursor-pointer items-center gap-2 rounded-md py-2 text-small">
        <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
        <Icon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            error ? "text-foreground" : "text-muted-foreground"
          )}
        />
        <span
          className={cn(
            "shrink-0",
            running ? "text-foreground" : "text-muted-foreground"
          )}
        >
          {running ? runningLabel(call) : (call.done ?? runningLabel(call))}
        </span>
        {call.detail ? (
          <span className="min-w-0 truncate font-mono text-tiny text-foreground" title={call.detail}>
            {call.detail}
          </span>
        ) : null}
        <span className="ml-auto min-w-0 shrink truncate pl-2 text-tiny tabular-nums" title={typeof trailing === "string" ? trailing : undefined}>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              className={cn(
                "block",
                "truncate",
                running && "font-mono text-muted-foreground",
                !running && error && "text-foreground",
                !(running || error) && "text-muted-foreground"
              )}
              exit={{ opacity: 0, y: -4, filter: "blur(2px)" }}
              initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
              key={running ? "time" : "result"}
              transition={{ duration: 0.18, ease: EASE_OUT }}
            >
              {trailing}
            </motion.span>
          </AnimatePresence>
        </span>
      </summary>
      <div className="rounded-md bg-muted p-2 text-small text-foreground">
        <button type="button" className="interactive rounded-md px-2 py-1 text-primary" onClick={async () => {
          try { await navigator.clipboard.writeText(diagnostic); setCopied("Copied"); } catch { setCopied("Copy failed"); }
        }}>Copy diagnostic</button>
        <span role="status">{copied}</span>
        <div tabIndex={0} role="region" aria-label={`${call.tool} diagnostic`} className="max-h-80 overflow-auto">
          <pre className="whitespace-pre-wrap wrap-anywhere">{call.input ?? call.detail}</pre>
          <pre className="whitespace-pre-wrap wrap-anywhere">{call.output ?? call.result}</pre>
          <pre className="whitespace-pre-wrap wrap-anywhere border-l-2 border-destructive pl-2 text-foreground">{call.errorText ?? call.error}</pre>
        </div>
        {call.truncated && <p>Output truncated.{call.logPath ? ` Full log: ${call.logPath}` : " Full log unavailable."}</p>}
        {call.logError && <p role="alert" className="text-destructive">{call.logError}</p>}
      </div>
      </details>
    </motion.li>
  );
}

function Spinner() {
  return (
    <motion.svg
      animate={{ rotate: 360 }}
      aria-hidden="true"
      className="size-3.5 text-foreground"
      fill="none"
      transition={{
        duration: 0.6,
        ease: "linear",
        repeat: Number.POSITIVE_INFINITY,
      }}
      viewBox="0 0 16 16"
    >
      <circle
        cx="8"
        cy="8"
        opacity="0.15"
        r="6.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.5"
      />
    </motion.svg>
  );
}
