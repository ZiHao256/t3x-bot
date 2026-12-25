// 关注授权项目里的 PR：T3 定时去 GitHub 看，有变化就告诉主人。不经过 agent，不花 token；主人点了按钮（或设成自动）才让 agent 去看。
import { MINE } from "./asks.mjs";
import { escapeHtml, line } from "./prompts.mjs";
import { TelegramError } from "./telegram.mjs";

export const AUTO = `${MINE}github:`; // 自动去查时，那句话的 id 以它开头
const EVERY_MS = 5 * 60_000;
const KEEP = 500; // 记多少个 PR 上次的样子

const KINDS = {
  review: { head: "👀 请求你审查 PR", label: "开始审查", ask: (pr) => `审一下这个 PR：${pr.url}。列出有风险的改动和缺的测试，写明文件和行号。只看不改，不要在 GitHub 上评论或批准。` },
  failing: { head: "❌ CI 失败", label: "检查原因", ask: (pr) => `这个 PR 的 CI 没过：${pr.url}。查清是偶发还是真问题，说明原因和建议的改法。先别改代码。` },
  conflict: { head: "⚠️ PR 存在冲突", label: "检查冲突", ask: (pr) => `这个 PR 和目标分支有冲突：${pr.url}。看看冲突在哪、怎么解决。先别改代码。` },
  passing: { head: "✅ CI 通过" },
  merged: { head: "✅ PR 已合并" },
};

const look = (e, before) => ({
  state: e.state,
  review: e.viewerReviewRequested,
  // 检查结果有时还没读到：沿用上次的，免得同一件事报两遍
  checks: e.checksState ?? before?.checks ?? null,
  merge: e.mergeability === "unknown" ? (before?.merge ?? null) : e.mergeability,
});

/** 和上次比，有哪些值得说的。`known` 是已经看过一遍的项目：第一次看的只记下来，不报。 */
export function news({ seen, known }, { entries, viewers }) {
  const next = {};
  const events = [];
  for (const e of entries) {
    const key = `${e.host}/${e.repository}#${e.number}`;
    const before = seen[key];
    const now = (next[key] = look(e, before));
    if (!known.includes(e.projectId)) continue;
    const mine = e.author?.login === (e.viewer ?? viewers[e.host]);
    const add = (kind) => events.push({ kind, pr: e });
    if (e.state === "open") {
      if (now.review && !before?.review) add("review");
      if (mine && now.checks === "failing" && before?.checks !== "failing") add("failing");
      if (mine && now.checks === "passing" && before?.checks !== "passing") add("passing");
      if (mine && now.merge === "conflicting" && before?.merge !== "conflicting") add("conflict");
    } else if (mine && e.state === "merged" && before?.state === "open") add("merged");
  }
  const older = Object.entries(seen).filter(([key]) => !Object.hasOwn(next, key)); // 刚看到的排在后面，不会先被清掉
  return { events, seen: Object.fromEntries([...older, ...Object.entries(next)].slice(-KEEP)) };
}

/** `ask(text, id, title, still)` 另开一段会话去做，同一个 id 重来不会做两遍，返回派没派出去；`allow(id)` 看今天无人值守的次数够不够，够就记一次，没派成用 `giveBack(id)` 还回去。 */
export function createGithub({ state, save, log, link, card, ask, allow, giveBack, everyMs = EVERY_MS }) {
  let busy = false;

  async function check() {
    const g = state.github;
    if (busy || g.mode === "off" || !state.owner || link.error || !state.projects.length) return;
    busy = true;
    try {
      const projects = state.projects.slice(0, 100); // shortcut: 只看前 100 个项目里最近动过的 100 个 PR，授权得更多时要分批
      const result = await link.call("pullRequests.list", { state: "all", projectIds: projects, limit: 100 });
      const { events, seen } = news(g, result);
      // 有的项目这次没读到：下次还当没看过，免得漏记的 PR 突然全报出来
      const failed = new Set(result.errors.map((e) => e.projectId));
      const queue = events.map(({ kind, pr: { projectId, repository, number, title, url, updatedAt, isDraft, mergeability, reviewDecision } }) => ({ kind, pr: { projectId, repository, number, title, url, updatedAt, isDraft, mergeability, reviewDecision } }));
      Object.assign(g, { seen, known: projects.filter((id) => g.known.includes(id) || !failed.has(id)), queue: [...g.queue, ...queue] });
      save();
      await flush();
    } catch (e) {
      log(`看 PR 失败：${e.message}`);
    } finally {
      busy = false;
    }
  }

  const wanted = (pr) => state.github.mode !== "off" && Boolean(state.owner) && state.projects.includes(pr.projectId);

  /** 一条条发，发成功才划掉；主人可能刚取消授权或关掉，发之前再对一遍。 */
  async function flush() {
    const g = state.github;
    for (const e of g.queue) {
      if (wanted(e.pr)) await tell(e).catch((err) => {
        if (!(err instanceof TelegramError && err.code === 400)) throw err;
        log(`这条 PR 通知 Telegram 不收，跳过：${err.message}`);
      });
      g.queue = g.queue.filter((x) => x !== e);
      save();
    }
  }

  async function tell({ kind, pr }) {
    const { head, label, ask: words } = KINDS[kind];
    const ready = kind === "passing" && !pr.isDraft && pr.mergeability === "mergeable" && (pr.reviewDecision ?? "approved") === "approved" ? "，可以合并" : "";
    const id = `${AUTO}${state.username}:${kind}:${pr.url}:${pr.updatedAt}`; // 带上名字：几个 bot 都盯着同一个 PR 时，T3 不会当成同一件
    let auto = Boolean(words && state.github.mode === "auto" && allow(id));
    // 没派成就退回给按钮，不耽误通知
    if (auto) auto = await ask(words(pr), id, `${pr.repository} #${pr.number}`, () => wanted(pr) && state.github.mode === "auto").catch((e) => (log(`没能自动去查 ${pr.url}：${e.message}`), false));
    if (words && !auto) giveBack(id);
    if (!wanted(pr)) return;
    const html = `<b>${head}${ready}</b>\n${escapeHtml(`${pr.repository} #${pr.number}`)}\n${escapeHtml(line(pr.title, 200))}${auto ? "\n\n已开始检查，完成后通知你。" : ""}`;
    await card(html, [...(words && !auto ? [{ label, say: words(pr), project: pr.projectId }] : []), { label: "打开 PR", url: pr.url }]);
  }

  const timer = setInterval(check, everyMs);
  timer.unref();
  return { check, stop: () => clearInterval(timer) };
}
