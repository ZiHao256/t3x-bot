// 两份测试共用的：起一套假的 Telegram、假的 T3 和真的 bot。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { createBot } from "../src/bot.mjs";
import { openStore } from "../src/store.mjs";
import { createTelegram } from "../src/telegram.mjs";
import { fakeT3 } from "./fake-t3.mjs";
import { fakeTelegram } from "./fake-telegram.mjs";

export const TOKEN = `1:${"x".repeat(35)}`;
export const cleanups = [];
after(async () => {
  for (const f of cleanups.reverse()) await f();
});
export const until = async (check, what, ms = 4000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 20))) {
    const hit = check();
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
  }
};
export const quiet = (ms = 250) => new Promise((r) => setTimeout(r, ms)); // 等着看“不该发生的”有没有发生

/** 起一套假的 Telegram、假的 T3 和真的 bot；默认已经绑定主人（7）并授权了 p1。`channel: false` 是没连聊天软件的。 */
export async function setup({ channel = true, paired = channel, projects = ["p1"], bot = {}, before, root, name, t3 = fakeT3() } = {}) {
  const dir = root ? join(root, "bots", name) : mkdtempSync(join(tmpdir(), "t3x-bot-")); // `root` 是第一个 bot 的文件夹：这是后加的
  const tg = await fakeTelegram();
  before?.(t3);
  const passes = [];
  let env;
  const make = () =>
    createBot({
      store: openStore(dir, root), t3Home: dir, log: () => {}, connectT3: t3.connect, origin: async () => "http://t3", retryMs: 300, progressMs: { afterMs: 60, everyMs: 1e6 },
      telegram: (token) => createTelegram(token, { base: tg.base, retryMs: [20, 200] }),
      cli: { issue: async () => (passes.push("live"), { sessionId: `s${passes.length}`, token: "t" }), revoke: async (id) => {
        if (env.revokeFails) throw new Error("撤不掉");
        passes[Number(id.slice(1)) - 1] = "revoked";
      } }, ...bot,
    });
  env = { dir, tg, t3, passes, state: () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) };
  env.start = async () => {
    env.bot = make();
    env.running = env.bot.start();
    await until(() => env.bot.actions.status().status.t3 === null, "连上 T3");
  };
  env.stop = async () => (await env.bot.stop(), await env.running);
  await env.start();
  cleanups.push(async () => (await env.stop(), await tg.close(), rmSync(dir, { recursive: true, force: true })));
  if (channel) await env.bot.actions.setToken(TOKEN);
  env.bot.actions.setProjects(projects);
  env.bot.actions.setModel({ instanceId: "claudeAgent", model: "m" });
  if (paired) {
    tg.say(`/start ${env.state().pair.code}`);
    await tg.waitFor((e) => tg.text(e).includes("绑定成功"));
  }
  return env;
}
/** 主人说一句话，返回主对话的会话 id。 */
export async function talk(env, text = "你好") {
  env.tg.say(text);
  return (await until(() => env.t3.sent("orchestration.launchThread").at(-1), "开主对话")).threadId;
}
export const run = (id, ordinal, status, userMessageId) => ({ id, ordinal, status, userMessageId });
export const user = (id, extra = {}) => ({ id, role: "user", text: "", createdBy: "user", ...extra });
export const said = (runId, text) => ({ id: `${runId}:a`, role: "assistant", runId, text });
export const worker = (home, extra = {}) => ({ createdBy: "agent", runs: [run("w1", 1, "running", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: home })], ...extra });

export const labels = (e) => e.reply_markup.inline_keyboard.flat().map((b) => b.text);
export const edited = (env, text, from = 0) => env.tg.waitFor((e) => env.tg.sent.indexOf(e) >= from && e.method === "editMessageText" && e.text.includes(text));
export const texts = (env, text) => env.tg.sent.filter((e) => env.tg.text(e).includes(text));
export const homeProject = (env) => env.state().homeProjectId;
/** 定时任务跑了一轮的会话。 */
export const routine = (env, { status = "completed", text = "一切正常", id = "s1", ...shell } = {}) => ({
  projectId: homeProject(env), runs: [run(id, 1, status, `scheduled-task-message:${id}`)],
  messages: [user(`scheduled-task-message:${id}`, { scheduledTaskId: "t1", runId: id }), ...(text ? [said(id, text)] : [])], ...shell,
});
export const task = (env, extra = {}) => ({ id: "t1", title: "晨间汇报", prompt: "看看", enabled: true, projectId: homeProject(env), schedule: { type: "fixed_time", timeOfDay: "09:00" }, runCount: 1, lastRunStatus: "succeeded", nextRunAt: null, ...extra });
export const pr = (extra) => ({ projectId: "p1", host: "github.com", repository: "me/demo", number: 1, title: "加功能", url: "https://github.com/me/demo/pull/1", author: { login: "me" }, state: "open", viewerReviewRequested: false, mergeability: "mergeable", updatedAt: "1", ...extra });
/** 一个 Git 仓库和它的独立副本。 */
export const repo = () => {
  const root = mkdtempSync(join(tmpdir(), "t3x-git-"));
  const tree = `${root}-copy`;
  cleanups.push(() => [root, tree].forEach((d) => rmSync(d, { recursive: true, force: true })));
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe" });
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "1\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "1");
  git(root, "worktree", "add", "-q", "-b", "job", tree);
  return { root, tree, git };
};
