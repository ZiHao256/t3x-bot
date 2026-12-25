// 派出去的活在独立副本里改了东西：看清改了多少，给主人按钮决定开 PR、合并还是丢弃。这里只读 git，动手的是那个会话。
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { escapeHtml, whereLine } from "./prompts.mjs";

const run = promisify(execFile);
const git = async (cwd, ...args) => (await run("git", ["--no-optional-locks", "-C", cwd, ...args], { timeout: 15_000, maxBuffer: 16 << 20 })).stdout.trim();
const lines = (s) => s.split("\n").filter(Boolean);

/** 副本比主文件夹现在的分支多出来的改动；没有就返回 null。 */
export async function changesIn(worktree, root) {
  const base = await git(root, "rev-parse", "--abbrev-ref", "HEAD");
  const from = await git(worktree, "merge-base", base === "HEAD" ? await git(root, "rev-parse", "HEAD") : base, "HEAD");
  const files = new Set([...lines(await git(worktree, "diff", "--name-only", from)), ...lines(await git(worktree, "diff", "--cached", "--name-only", from)), ...lines(await git(worktree, "ls-files", "--others", "--exclude-standard"))]);
  return files.size ? { base, files: files.size, remote: lines(await git(root, "remote")).length > 0 } : null;
}

/** 问主人怎么处理的那张卡，只对会话 `t` 现在这一轮的改动有效。 */
export function deliveryCard(t, where, { base, files, remote }) {
  const at = { to: t.id, run: t.latestRunId, project: t.projectId };
  const ONLY = "只动这个副本和它的分支";
  const merge = base === "HEAD" ? [] : [{ label: `合并到 ${base}`, ...at, say: `我点了按钮“合并到 ${base}”：把这次的改动提交好，合并到本地的 ${base} 分支。有冲突，或主文件夹里有没提交的改动会被影响时，先停下告诉我。不要推送。` }];
  return {
    html: `📦 <b>改动待处理</b>\n${whereLine(where)}\n改动：${files} 个文件，位于独立副本，尚未影响${base === "HEAD" ? "主文件夹" : ` ${escapeHtml(base)} 分支`}。`,
    actions: [
      ...(remote ? [{ label: "创建 PR", style: "success", ...at, say: "我点了按钮“创建 PR”：把这次的改动提交好，推送这个副本的分支，开一个 PR（已经开过就推上去更新它），然后把链接告诉我。不要合并。" }] : []),
      ...merge,
      { label: "暂时保留" },
      { label: "丢弃", style: "danger", ...at, sure: "丢弃后，该副本中的改动无法恢复。", say: `我点了按钮“丢弃”并确认过：这次的改动不要了。撤掉这个副本里的全部改动和这次的提交，${ONLY}，别的都不碰。` },
    ],
  };
}
