// Cards for a turn: what the agents did side by side (KokonutUI AI Agent Lanes) and the move to another provider
// (after KokonutUI AI Handoff, MIT, https://kokonutui.com/docs/ai/ai-handoff; that one is for support teams and
// loads faces from another site, this one shows the two providers and loads nothing).
import { ArrowRight, Check } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import type { Handoff, Message, Task } from "../store";
import AIAgentLanes, { type AgentLane, type AgentStep, type ToolKind } from "./kokonutui/ai-agent-lanes";
import { ProviderIcon } from "./provider-icon";

function kindOf(name: string): ToolKind {
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return "write";
  if (/^(Grep|Glob|WebSearch|ToolSearch)$/.test(name)) return "search";
  if (/^(Read|WebFetch)$/.test(name)) return "read";
  return "run";
}

const busy = (task: Task) => task.status === "running" || task.status === "attention";

/** Steps of a task since `from`, in seconds after it. */
function stepsOf(task: Task, from: number): AgentStep[] {
  const said = task.messages.filter((m): m is Message & { at: number } => (m.at ?? 0) >= from && m.role !== "user" && m.role !== "system" && m.role !== "review" && m.role !== "handoff");
  const last = busy(task) ? undefined : task.updated;
  const asked = Math.max(from, [...task.messages].reverse().find((m) => m.role === "user")?.at ?? from);
  const first = said[0]?.at ?? last;
  // Until its first step the agent starts up and waits for the model.
  const wait: AgentStep[] = first === undefined || first - asked > 300
    ? [{ tool: "think", label: "Starting", start: (asked - from) / 1000, end: first === undefined ? undefined : (first - from) / 1000 }] : [];
  return [...wait, ...said.map((m, i): AgentStep => {
    // A tool call says when it ended; other steps end where the next one starts.
    const end = m.tool ? m.tool.end ?? last : said[i + 1]?.at ?? last;
    return {
      tool: m.tool ? kindOf(m.tool.name) : m.role === "assistant" ? "write" : "think",
      label: m.tool ? m.tool.detail || m.tool.name.replace(/^mcp__/, "").replace(/__/g, ": ") : m.role === "assistant" ? "Reply" : m.role === "thinking" ? "Thinking" : m.text,
      start: (m.at - from) / 1000, end: end === undefined ? undefined : Math.max(end, m.at + 50) / 1000 - from / 1000,
      result: m.tool?.error || m.tool?.result,
    };
  })];
}

/** The current run of a task that started agents. Nothing is shown for a run without agents. */
export function RunLanes({ task, agents }: { task: Task; agents: Task[] }) {
  const from = [...task.messages].reverse().find((m) => m.role === "user")?.at;
  const mine = from ? agents.filter((a) => (a.messages[0]?.at ?? 0) >= from) : [];
  const live = busy(task) || mine.some(busy);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live || !mine.length) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [live, mine.length]);
  if (!from || !mine.length) return null;
  const lanes: AgentLane[] = [
    { id: task.id, name: "Lead", steps: stepsOf(task, from) },
    ...mine.map((agent) => ({
      id: agent.id, name: agent.title, steps: stepsOf(agent, from),
      summary: busy(agent) ? undefined : [...agent.messages].reverse().find((m) => m.role === "assistant")?.text.trim().split("\n")[0].slice(0, 120),
      outcome: agent.status === "error" ? "error" as const : agent.outcome === "stopped" ? "stopped" as const : "done" as const,
    })),
  ];
  const end = Math.max(0, ...lanes.flatMap((l) => l.steps.map((s) => s.end ?? s.start)));
  return <AIAgentLanes task={`${mine.length} ${mine.length === 1 ? "agent" : "agents"} in this turn`} lanes={lanes} answer=""
    elapsed={live ? Math.max(end, (now - from) / 1000) : end} className="message max-w-none" />;
}

export function HandoffCard({ handoff, joined, failed }: { handoff: Handoff; joined: boolean; failed: boolean }) {
  const state = joined ? "took over" : failed ? "did not take over" : "is taking over";
  return (
    <div className="message rounded-xl border line p-1">
      <div className="flex items-center gap-2 px-3 py-2 text-small" role="status">
        <ProviderIcon provider={handoff.from} /><ArrowRight className="size-3 text-muted-foreground" /><ProviderIcon provider={handoff.to} />
        <span className="min-w-0 flex-1 truncate"><span className="font-medium">{handoff.to}</span> {state} from {handoff.from}</span>
        <span className="text-tiny text-muted-foreground">{handoff.model}</span>
      </div>
      <div className="rounded-lg bg-muted px-3 py-2">
        <p className="text-tiny text-muted-foreground">{handoff.to} gets this, so you do not repeat yourself</p>
        <ul className="mt-1 flex flex-col gap-1 text-small">
          {handoff.shared.map((item, i) => (
            <motion.li key={item} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.1 + i * 0.1 }} className="flex items-center gap-2">
              <Check className="size-3 shrink-0 text-active" /><span className="min-w-0 truncate">{item}</span>
            </motion.li>
          ))}
        </ul>
      </div>
    </div>
  );
}
