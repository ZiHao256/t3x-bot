// 实时进度：一轮跑久了，发一条会自己更新的消息，带“停下它”；做完就删掉，结果另外发。
import { escapeHtml, line, stopButton, whereLine } from "./prompts.mjs";

const AFTER_MS = 20_000; // 很快做完的不打扰
const EVERY_MS = 10_000;

/** 正在做的这一步写成一句话。agent 和命令的原文只当文字显示。 */
export function doing(items, runId) {
  const mine = items.filter((i) => i.runId === runId && i.type !== "user_message" && i.type !== "checkpoint");
  const step = mine.findLast((i) => ["pending", "running", "waiting"].includes(i.status)) ?? mine.at(-1);
  const text = (s) => line(String(s ?? ""), 120);
  switch (step?.type) {
    case "command_execution": return "正在运行命令"; // 不写原文：里面可能有口令
    case "file_change": return `正在修改：${text(step.fileName)}`;
    case "dynamic_tool": return `正在使用工具：${text(step.toolName)}`;
    case "assistant_message": return text(step.text) || "正在生成回答";
    default: return "正在思考";
  }
}

/** `skip(id)` 是没人看着的，`byHand(p, runId)` 是主人自己在 T3 里说的，都不发进度；`insideOf(id, f)` 发到那个会话的话题里。 */
export function createProgress({ state, save, log, link, threads, cards, skip, byHand, insideOf, place, afterMs = AFTER_MS, everyMs = EVERY_MS }) {
  let busy = null;
  let closed = false;

  /** 那一轮已经不在跑了：收起它的进度。 */
  async function settle(id) {
    const shown = state.progress[id];
    if (!shown || shown.run === threads.get(id)?.activeRunId) return;
    delete state.progress[id];
    save();
    await cards.remove(shown.key).catch((e) => log(`进度没收起：${e.message}`));
  }

  async function look(id) {
    await settle(id);
    const t = threads.get(id);
    const run = t?.activeRunId;
    const since = Date.parse(t?.activityRunStartedAt ?? t?.latestRunStartedAt ?? "");
    // 等主人批准时另有一条消息；那时它没在干活，进度先不动
    if (!run || t.pendingRuntimeRequest || skip(id) || !(Date.now() - since > afterMs)) return;
    const { turnItems, plans, ...p } = await link.read(id, ["turnItems", "plans", "runs", "messages"]);
    if (byHand(p, run)) return;
    const steps = plans?.findLast((p) => p.kind === "todo_list" && (p.reportedByRunId ?? p.runId) === run)?.steps ?? [];
    const now = steps.find((s) => s.status === "running");
    const done = steps.filter((s) => s.status === "completed").length;
    const minutes = Math.floor((Date.now() - since) / 60_000);
    const html = [
      `⏳ <b>处理中${minutes ? ` · ${minutes} 分钟` : ""}</b>`,
      whereLine(place(t)),
      steps.length ? escapeHtml(`进度：${done}/${steps.length}${now ? ` · ${line(now.text, 120)}` : ""}`) : null,
      `<i>${escapeHtml(doing(turnItems, run))}</i>`,
    ].filter(Boolean).join("\n");
    if (closed || threads.get(id)?.activeRunId !== run) return; // 读的时候刚好做完了
    if (state.progress[id]) return cards.update(state.progress[id].key, html);
    const key = await cards.card(html, [stopButton(id, run, place(t))], { disable_notification: true });
    state.progress[id] = { run, key };
    save();
  }

  async function all() {
    if (link.error || !state.owner) return;
    for (const id of new Set([...Object.keys(state.progress), ...Object.keys(state.homes), ...Object.keys(state.workers)])) {
      await insideOf(id, () => look(id)).catch((e) => log(`进度没更新：${e.message}`));
    }
  }
  /** 看一遍所有在跑的；上一遍还没完就等它，不同时跑两遍。 */
  const check = () => (busy ??= all().finally(() => (busy = null)));
  const timer = setInterval(check, everyMs);
  timer.unref();

  return { check, settle, close: () => ((closed = true), clearInterval(timer), busy) };
}
