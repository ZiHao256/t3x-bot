// 情况变了的时候：旧按钮作废、断线和发送失败、主人的话和自动干活同时来。
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { changesIn } from "../src/delivery.mjs";
import { news } from "../src/github.mjs";
import { ConnectionLost } from "../src/t3-client.mjs";
import { edited, homeProject, pr, quiet, repo, routine, run, said, setup, talk, task, texts, until, user, worker } from "./helpers.mjs";

const EARLIER = new Date(Date.now() - 61 * 60_000).toISOString();
const dispatched = (env) => env.t3.sent("message.dispatch");
const stops = (env) => env.t3.sent("run.interrupt").map((c) => c.threadId);

/** 派出去的活在副本里改好、主对话也汇报完的样子。 */
async function delivered(env, home, tree, { runs = 1, busy = false, ...extra } = {}) {
  env.t3.thread("w", { ...extra, createdBy: "agent", worktreePath: tree, title: "改一改", runs: Array.from({ length: runs }, (_, i) => run(`w${i + 1}`, i + 1, busy && i === runs - 1 ? "running" : "completed", i ? "t3" : "wm")), messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("t3"), said("w1", "结果")] });
  await until(() => dispatched(env).some((c) => c.text.includes("结果")), "汇报给主对话");
}
const report = (env, home, extra) => env.t3.thread(home, { ...extra, projectId: homeProject(env), runs: [run("h1", 1, "completed", "rep1")], messages: [user(dispatched(env).findLast((c) => c.senderThreadId === "w").messageId, { createdBy: "agent", senderThreadId: "w", runId: "h1" }), said("h1", "改好了")] });
async function withRepo() {
  const env = await setup();
  const home = await talk(env);
  const { root, tree, git } = repo();
  env.t3.projects[0].workspaceRoot = root;
  await env.stop();
  await env.start();
  writeFileSync(join(tree, "b.txt"), "新\n");
  return { env, home, root, tree, git };
}
const card = (env) => env.tg.waitFor((e) => e.method === "sendMessage" && env.tg.text(e).includes("改动待处理"));

test("交付卡：那个会话后来又动过，旧卡就作废", async () => {
  const { env, home, tree } = await withRepo();
  await delivered(env, home, tree);
  report(env, home);
  const old = await card(env);
  const before = dispatched(env).length;
  await delivered(env, home, tree, { runs: 2 }); // 主人在 T3 里又让它做了一轮
  env.tg.press(old, "丢弃");
  env.tg.press(await edited(env, "无法恢复"), "确认丢弃");
  await edited(env, "此操作已失效");
  assert.equal(dispatched(env).length, before);
});

test("交付卡：会话挪到了别的项目，旧卡就作废", async () => {
  const { env, home, tree } = await withRepo();
  env.bot.actions.setProjects(["p1", "p2"]);
  await delivered(env, home, tree);
  report(env, home);
  const old = await card(env);
  const before = dispatched(env).length;
  env.t3.thread("w", { projectId: "p2", createdBy: "agent", worktreePath: tree, title: "改一改", runs: [run("w1", 1, "completed", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: home })] });
  env.tg.press(old, "合并到 main");
  await edited(env, "该会话已清理、移动");
  assert.equal(dispatched(env).length, before);
});

test("交付卡：连着做完两轮，等第二轮也汇报完才给一张", async () => {
  const { env, home, tree } = await withRepo();
  const w = (n) => env.t3.thread("w", { createdBy: "agent", worktreePath: tree, title: "改一改", runs: Array.from({ length: n }, (_, i) => run(`w${i + 1}`, i + 1, "completed", `m${i + 1}`)), messages: Array.from({ length: n }, (_, i) => [user(`m${i + 1}`, { createdBy: "agent", senderThreadId: home }), said(`w${i + 1}`, `结果${i + 1}`)]).flat() });
  w(1);
  await until(() => dispatched(env).length === 1, "第一次汇报");
  w(2);
  await until(() => dispatched(env).length === 2, "第二次汇报");
  const told = (n) => env.t3.thread(home, { projectId: homeProject(env), runs: Array.from({ length: n }, (_, i) => run(`h${i + 1}`, i + 1, "completed", `rep${i}`)), messages: Array.from({ length: n }, (_, i) => [user(`rep${i}`, { id: dispatched(env)[i].messageId, createdBy: "agent", senderThreadId: "w", runId: `h${i + 1}` }), said(`h${i + 1}`, `说完${i + 1}`)]).flat() });
  told(1);
  await env.tg.waitFor((e) => env.tg.text(e).includes("说完1"));
  await quiet();
  assert.equal(texts(env, "改动待处理").length, 0);
  told(2);
  await card(env);
  await quiet();
  assert.equal(texts(env, "改动待处理").length, 1);
});

test("交付卡：项目取消授权了，旧卡就作废", async () => {
  const { env, home, tree } = await withRepo();
  await delivered(env, home, tree);
  report(env, home);
  const old = await card(env);
  const before = dispatched(env).length;
  env.bot.actions.setProjects(["p2"]);
  env.tg.press(old, "合并到 main");
  await edited(env, "已取消授权");
  assert.equal(dispatched(env).length, before);
});

test("交付卡：会话早被清理了，按了不会派出去，也不会报错", async () => {
  const { env, home, tree } = await withRepo();
  const long = { latestRunCompletedAt: new Date(Date.now() - 3_600_000).toISOString() }; // 刚做完的不清理
  await delivered(env, home, tree, long);
  report(env, home, long);
  const old = await card(env);
  const before = dispatched(env).length;
  for (let i = 0; i < 11; i++) {
    env.tg.say("/new");
    env.tg.say(`另一段 ${i}`);
    await until(() => env.t3.sent("orchestration.launchThread").length === i + 2, "新对话");
  }
  await until(() => !env.state().workers.w, "清理");
  env.tg.press(old, "合并到 main");
  await edited(env, "该会话已清理");
  assert.equal(dispatched(env).length, before);
});

test("交付卡：汇报时那个会话又在忙，等它做完再给；发送失败会再试", async () => {
  const { env, home, tree } = await withRepo();
  await delivered(env, home, tree);
  await delivered(env, home, tree, { runs: 2, busy: true });
  report(env, home);
  await quiet();
  assert.equal(texts(env, "改动待处理").length, 0);
  let failed = 0;
  env.tg.failNext = (method, p) => method === "sendMessage" && p.text.includes("改动待处理") && !failed++ && { error_code: 400, description: "坏了" };
  await delivered(env, home, tree, { runs: 2 });
  await card(env);
  await quiet();
  assert.deepEqual([failed > 1, texts(env, "改动待处理").length], [true, 1]);
});

test("交付卡：看不了改了什么，直说一次", async () => {
  const { env, home, tree, git } = await withRepo();
  git(tree, "checkout", "-q", "--orphan", "alone");
  git(tree, "commit", "-qm", "没有共同的祖先");
  await delivered(env, home, tree);
  report(env, home);
  await env.tg.waitFor((e) => env.tg.text(e).includes("请在 T3 中处理"));
  await quiet(700); // 比再试的间隔长
  assert.equal(texts(env, "请在 T3 中处理").length, 1);
});

test("只在暂存区里的改动也算", async () => {
  const { root, tree, git } = repo();
  writeFileSync(join(tree, "a.txt"), "2\n");
  git(tree, "add", ".");
  writeFileSync(join(tree, "a.txt"), "1\n");
  assert.equal((await changesIn(tree, root)).files, 1);
});

test("上限只管没人看着的那几轮：主人接着说的不拦；定在主对话里的定时任务也算", async () => {
  const env = await setup();
  const home = await talk(env);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("每天 20 次")), "调整上限");
  env.tg.press(await edited(env, "自动运行上限</b>\n"), "每天 5 次");
  await until(() => env.state().limits.perDay === 5, "改好");
  env.t3.setTasks([task(env)]);
  for (let i = 1; i <= 5; i++) env.t3.thread(`r${i}`, routine(env, { id: `s${i}`, text: `结果 ${i}` })); // 看到时都跑完了
  await until(() => env.state().unattended.runs.length === 5, "跑完的也记");
  const first = routine(env, { id: "s1", text: "结果 1" });
  env.t3.thread("r1", { ...first, runs: [...first.runs, run("mine", 2, "running", "tgbot:x:1")], messages: [...first.messages, user("tgbot:x:1", { runId: "mine" })], activityRunStartedAt: EARLIER });
  await quiet();
  assert.deepEqual(stops(env), []);
  await env.bot.routines.patrol();
  await env.tg.waitFor((e) => env.tg.text(e).includes("运行已超过")); // 只提醒
  assert.deepEqual([stops(env), env.t3.tasks[0].enabled], [[], true]);
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h9", 1, "running", "sm9")], messages: [user("sm9", { scheduledTaskId: "t1", runId: "h9" })] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("已达上限"));
  assert.deepEqual([stops(env), env.t3.tasks[0].enabled], [[home], false]);
});

test("到上限：停止失败会再试；定时任务的清单还没到，也照样暂停", async () => {
  const env = await setup();
  await talk(env);
  env.t3.setTasks([task(env)]);
  await env.stop();
  const file = join(env.dir, "state.json");
  writeFileSync(file, JSON.stringify({ ...env.state(), limits: { perDay: 1, minutes: 60 }, unattended: { day: new Date().toLocaleDateString("sv"), runs: ["别的"] } }));
  env.t3.thread("r", routine(env, { status: "running", text: "" }));
  env.t3.tasksLate = true;
  let refused = 0;
  env.t3.refuse = (type) => type === "run.interrupt" && !refused++ && new Error("停止失败");
  await env.start();
  await env.tg.waitFor((e) => env.tg.text(e).includes("已达上限"));
  assert.ok(refused > 1);
  assert.deepEqual(env.t3.sent("scheduledTasks.setEnabled").map((c) => [c.id, c.enabled]), [["t1", false]]);
});

test("超时：停止失败下一次再停；提醒卡只停当时那一轮", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.setTasks([task(env)]);
  env.t3.thread("r", routine(env, { status: "running", text: "", activityRunStartedAt: EARLIER }));
  await until(() => env.state().unattended.runs.length === 1, "认出来");
  let refused = 0;
  env.t3.refuse = (type) => type === "run.interrupt" && !refused++ && new Error("停止失败");
  await env.bot.routines.patrol();
  assert.equal(texts(env, "已停止").length, 0);
  await env.bot.routines.patrol();
  await env.tg.waitFor((e) => env.tg.text(e).includes("已停止"));

  env.t3.thread("w", { ...worker(home), activityRunStartedAt: EARLIER });
  await until(() => env.state().workers.w, "认出来");
  await env.bot.routines.patrol();
  const late = await env.tg.waitFor((e) => env.tg.text(e).includes("运行已超过"));
  env.t3.thread("w", worker(home, { runs: [run("w1", 1, "completed", "wm"), run("w2", 2, "running", "wm2")] }));
  const before = stops(env).length;
  env.tg.press(late, "停止");
  await edited(env, "任务已结束");
  assert.equal(stops(env).length, before);
});

test("立即运行：T3 收到后断了线，不会再跑一次", async () => {
  const env = await setup();
  await talk(env);
  env.t3.setTasks([task(env), task(env, { id: "h", title: "外部触发", schedule: { type: "webhook" } })]);
  const at = env.tg.sent.length;
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.sent.indexOf(e) >= at && env.tg.text(e).includes("外部触发")), "晨间汇报");
  env.t3.refuse = (type) => type === "scheduledTasks.runNow" && new ConnectionLost("断了");
  env.tg.press(await edited(env, "已运行：1 次"), "立即运行");
  await edited(env, "无法确认");
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(env.t3.sent("scheduledTasks.runNow").length, 1);
});

test("立即运行：T3 没跑起来就直说", async () => {
  const env = await setup();
  await talk(env);
  env.t3.setTasks([task(env)]);
  env.t3.runNow = { lastRunStatus: "failed", lastRunError: "模型不在了" };
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("晨间汇报")), "晨间汇报");
  env.tg.press(await edited(env, "已运行：1 次"), "立即运行");
  await edited(env, "启动失败：模型不在了");
});

test("webhook 触发不能“立即运行”，不给这个按钮", async () => {
  const env = await setup();
  await talk(env);
  env.t3.setTasks([task(env, { schedule: { type: "webhook" } })]);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("外部程序触发")), "晨间汇报");
  assert.ok(!JSON.stringify((await edited(env, "已运行：1 次")).reply_markup).includes("立即运行"));
});

test("取消授权项目：只看它的定时任务暂停，一个没成不耽误别的；清单晚到也补上；旧菜单跑不了、恢复不了、加不进去", async () => {
  const env = await setup({ projects: ["p1", "p2"] });
  await talk(env);
  const of = (id, project) => task(env, { id: `tgbot:task:${id}~${project}`, title: `${id} 的任务` });
  env.t3.setTasks([of("a", "p1"), of("b", "p1"), of("c", "p2"), task(env), of("d", "p1"), of("e", "p1")]);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("a 的任务")), "a 的任务");
  const detail = await edited(env, "已运行：1 次");
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.sent.indexOf(e) > env.tg.sent.indexOf(detail) && env.tg.text(e).includes("a 的任务")), "从模板添加");
  env.tg.press(await edited(env, "从模板添加</b>"), "安全检查");
  const pick = await edited(env, "选择项目");
  let refused = 0;
  env.t3.refuse = (type) => type === "scheduledTasks.setEnabled" && !refused++ && new Error("没成");
  env.bot.actions.setProjects(["p2"]);
  await until(() => env.t3.tasks.filter((t) => !t.enabled).length === 4, "都暂停了，没成的那个再来一次");
  assert.deepEqual(env.t3.tasks.map((t) => t.enabled), [false, false, true, true, false, false]);
  await env.tg.waitFor((e) => env.tg.text(e).includes("对应项目已取消授权"));
  await env.tg.waitFor((e) => env.tg.text(e).includes("e 的任务**"));
  await quiet();
  assert.equal(texts(env, "对应项目已取消授权").length, 4); // 各说一次
  env.tg.press(detail, "立即运行");
  await edited(env, "已取消授权");
  assert.equal(env.t3.sent("scheduledTasks.runNow").length, 0);
  const from = env.tg.sent.length;
  env.tg.press(pick, "demo");
  await edited(env, "已取消授权", from);
  assert.equal(env.t3.sent("scheduledTasks.upsert").length, 0);

  await env.stop();
  env.t3.setTasks(env.t3.tasks.map((t) => ({ ...t, enabled: true }))); // 断线时在 T3 里又打开了
  await env.start();
  await until(() => !env.t3.tasks[0].enabled && !env.t3.tasks[1].enabled, "连上后补上");
});

test("第一次见到的定时会话，一天以前的结果不补发", async () => {
  const env = await setup();
  await talk(env);
  const long = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const now = routine(env, { id: "s2", text: "今天的" });
  env.t3.thread("r", { ...now, runs: [{ ...run("s1", 1, "completed", "scheduled-task-message:s1"), completedAt: long }, { ...now.runs[0], ordinal: 2 }], messages: [user("scheduled-task-message:s1", { scheduledTaskId: "t1", runId: "s1" }), said("s1", "前天的"), ...now.messages] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("今天的"));
  assert.equal(texts(env, "前天的").length, 0);
});

/** 改成自动去查，并记下 PR 现在的样子。 */
async function autoReview(env, entries) {
  env.t3.prs.entries = entries;
  await env.bot.github.check();
  env.tg.say("/github");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("GitHub 通知</b>")), "通知并检查");
  await until(() => env.state().github.mode === "auto", "自动");
}

test("自动查 PR 和主人的话同时来：各开各的，主人的对话不被换掉", async () => {
  const env = await setup();
  await autoReview(env, [pr({ checksState: "passing" })]);
  env.t3.prs.entries = [pr({ checksState: "failing" })];
  env.t3.launchMs = 200;
  env.tg.say("你好");
  await until(() => env.t3.sent("orchestration.launchThread").length, "正在开");
  await env.bot.github.check();
  const opened = env.t3.sent("orchestration.launchThread");
  assert.deepEqual(opened.map((c) => c.initialMessage.text.slice(0, 8)), ["你好", "这个 PR 的 "]);
  await until(() => env.state().current === opened[0].threadId, "主人的对话");
  env.tg.say("接着说");
  assert.equal((await until(() => dispatched(env)[0], "接着说")).threadId, opened[0].threadId);
  assert.equal(texts(env, "处理失败").length, 0);
});

test("自动查 PR：派之前取消授权就不派；派出去了、通知没发成，下次只补通知；派不成就退回给按钮", async () => {
  const env = await setup();
  await talk(env);
  await autoReview(env, [pr({ checksState: "passing" })]);
  const launched = () => env.t3.sent("orchestration.launchThread").length;
  env.t3.prs.entries = [pr({ checksState: "failing" })];
  env.t3.prs.during = () => env.bot.actions.setProjects(["p2"]);
  await env.bot.github.check();
  assert.deepEqual([launched(), texts(env, "❌ CI 失败").length], [1, 0]);
  env.t3.prs.during = undefined;
  env.bot.actions.setProjects(["p1"]);
  await env.bot.github.check(); // 重新授权的当第一次看，只记下
  assert.equal(launched(), 1);
  env.t3.prs.entries = [pr({ checksState: "failing", mergeability: "conflicting" })];
  let failed = 0;
  env.tg.failNext = (method, p) => method === "sendMessage" && p.text.includes("PR 存在冲突") && !failed++ && { error_code: 403, description: "暂时不行" };
  await env.bot.github.check();
  assert.deepEqual([launched(), texts(env, "PR 存在冲突").length], [2, 0]);
  env.tg.say("/new");
  await env.tg.waitFor((e) => env.tg.text(e).includes("已新建对话"));
  await env.bot.github.check();
  assert.deepEqual([launched(), texts(env, "PR 存在冲突").length], [2, 1]);
  env.t3.refuse = (type) => type === "orchestration.launchThread" && new Error("开不了");
  env.t3.prs.entries = [pr({ checksState: "failing", mergeability: "conflicting" }), pr({ number: 2, viewerReviewRequested: true })];
  await env.bot.github.check();
  assert.ok(JSON.stringify((await env.tg.waitFor((e) => env.tg.text(e).includes("请求你审查 PR"))).reply_markup).includes("开始审查"));
});

test("没人看着的那一轮还在跑时主人回复它：排在后面，不插进去", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.setTasks([task(env)]);
  env.t3.thread("r", routine(env, { text: "昨天的汇报" }));
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("昨天的汇报"));
  const first = routine(env, { text: "昨天的汇报" });
  env.t3.thread("r", { ...first, runs: [...first.runs, run("s2", 2, "running", "scheduled-task-message:s2")], messages: [...first.messages, user("scheduled-task-message:s2", { scheduledTaskId: "t1", runId: "s2" })] });
  await until(() => env.state().unattended.runs.length === 2, "认出来");
  env.tg.say("接着昨天的说", { reply: m.message_id, quoted: "" });
  env.tg.say("主对话里的话");
  await until(() => dispatched(env).length === 2, "都交到");
  assert.deepEqual(dispatched(env).map((c) => [c.threadId, c.deliveryIntent]), [["r", undefined], [home, "auto"]]);
});

test("重连时，太久以前的对话里还没报完的活不会被忘掉", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home));
  await until(() => env.state().workers.w, "认出来");
  for (let i = 0; i < 11; i++) {
    env.tg.say("/new");
    env.tg.say(`另一段 ${i}`);
    await until(() => env.t3.sent("orchestration.launchThread").length === i + 2, "新对话");
  }
  await env.stop();
  env.t3.thread("w", worker(home, { runs: [run("w1", 1, "completed", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), said("w1", "迟到的结果")] }));
  await env.start();
  assert.equal((await until(() => dispatched(env).find((c) => c.text.includes("迟到的结果")), "汇报")).threadId, home);
});

test("回复已经归档的对话、认不出是哪段的消息：都不派给别的对话", async () => {
  const env = await setup();
  await talk(env);
  env.t3.setTasks([task(env)]);
  env.t3.thread("r", routine(env, { text: "有两个分支没合并" }));
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("两个分支"));
  env.t3.thread("r", routine(env, { text: "有两个分支没合并", archivedAt: "2026-01-01T00:00:00Z" }));
  await quiet();
  env.tg.say("先合并第一个", { reply: m.message_id, quoted: "" });
  await env.tg.waitFor((e) => env.tg.text(e).includes("已无法继续"));
  env.tg.say("按第一个做", { reply: 9999, quoted: "很早的一条汇报，有正文" });
  await env.tg.waitFor((e) => env.tg.text(e).includes("无法识别所回复消息"));
  assert.equal(dispatched(env).length, 0);
});

test("PR：查的时候取消了授权，就不去查也不通知；没发出去的下次再发；草稿不说能合并", async () => {
  const env = await setup();
  await talk(env);
  const passing = (n, extra) => pr({ number: n, url: `https://github.com/me/demo/pull/${n}`, checksState: "passing", ...extra });
  env.t3.prs.entries = [pr({ number: 1 }), pr({ number: 2 }), pr({ number: 3 })];
  await env.bot.github.check();
  env.t3.prs.entries = [passing(1, { isDraft: true }), passing(2, { reviewDecision: "review-required" }), passing(3)];
  env.t3.prs.during = () => env.bot.actions.setProjects(["p2"]);
  await env.bot.github.check();
  assert.equal(texts(env, "CI 通过").length, 0);
  env.t3.prs.during = undefined;
  env.bot.actions.setProjects(["p1"]);
  env.t3.prs.entries = [pr({ number: 1, checksState: "failing" }), pr({ number: 2, checksState: "failing" }), pr({ number: 3, checksState: "failing" })];
  await env.bot.github.check(); // 重新授权的当第一次看
  env.t3.prs.entries = [passing(1, { isDraft: true }), passing(2, { reviewDecision: "review-required" }), passing(3)];
  let failed = 0;
  env.tg.failNext = (method, p) => method === "sendMessage" && p.text.includes("CI 通过") && !failed++ && { error_code: 403, description: "暂时不行" };
  await env.bot.github.check();
  assert.equal(texts(env, "CI 通过").length, 0);
  await env.bot.github.check();
  assert.deepEqual(texts(env, "CI 通过").map((e) => [e.text.match(/#\d/)[0], e.text.includes("可以合并")]), [["#1", false], ["#2", false], ["#3", true]]);
});

test("PR：不同网站上的同名仓库分开记", () => {
  const entries = [pr({ checksState: "passing" }), pr({ host: "git.example.com", viewer: "me", checksState: "failing" })];
  const { seen } = news({ seen: {}, known: [] }, { entries, viewers: { "github.com": "me" } });
  assert.deepEqual(news({ seen, known: ["p1"] }, { entries, viewers: { "github.com": "me" } }).events, []);
});

test("/stop 回复哪段就停哪段；认不出是哪段就不停", async () => {
  const env = await setup();
  const a = await talk(env);
  const busy = (id, n) => env.t3.thread(id, { projectId: homeProject(env), title: `对话${n}`, runs: [run(`${n}1`, 1, "completed", `tgbot:${n}1`), run(`${n}2`, 2, "running", `tgbot:${n}2`)], messages: [user(`tgbot:${n}1`, { runId: `${n}1` }), said(`${n}1`, `${n} 说的话`), user(`tgbot:${n}2`, { runId: `${n}2` })] });
  busy(a, "A");
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("A 说的话"));
  env.tg.say("/new");
  env.tg.say("另一件事");
  await until(() => env.t3.sent("orchestration.launchThread").length === 2, "新对话");
  busy(env.t3.sent("orchestration.launchThread")[1].threadId, "B");
  await env.tg.waitFor((e) => env.tg.text(e).includes("B 说的话"));
  env.tg.say("/stop", { reply: 9999, quoted: "很早的一条" });
  await env.tg.waitFor((e) => env.tg.text(e).includes("无法识别所回复消息"));
  env.tg.say("/stop", { reply: m.message_id, quoted: "" });
  await env.tg.waitFor((e) => env.tg.text(e).includes("已停止：\n• 对话A"));
  assert.deepEqual(env.t3.sent("thread.stop").map((c) => c.threadId), [a]);
});

test("/stop：没有在跑的，也把搁住的排队的话撤掉", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "failed", "tgbot:1"), run("h2", 2, "queued", "tgbot:2")], messages: [user("tgbot:1", { runId: "h1" }), user("tgbot:2", { runId: "h2" })], status: "failed" });
  await env.tg.waitFor((e) => env.tg.text(e).includes("未完成"));
  env.tg.say("/stop");
  await env.tg.waitFor((e) => env.tg.text(e).includes("已撤回排队中的消息：1 条"));
  assert.deepEqual(env.t3.sent("queued-run.cancel").map((c) => c.runId), ["h2"]);
});

test("换了一段主对话接着给同一个会话派活：结果和 /stop 都跟着现在这段", async () => {
  const env = await setup();
  const a = await talk(env);
  const done = [run("w1", 1, "completed", "m1")];
  const asked = [user("m1", { createdBy: "agent", senderThreadId: a }), said("w1", "第一次的结果")];
  env.t3.thread("w", { createdBy: "agent", runs: done, messages: asked });
  await until(() => dispatched(env).length === 1, "向 A 汇报");
  env.tg.say("/new");
  env.tg.say("另一件事");
  const b = (await until(() => env.t3.sent("orchestration.launchThread")[1], "新对话")).threadId;
  const again = [...asked, user("m2", { createdBy: "agent", senderThreadId: b })];
  env.t3.thread("w", { createdBy: "agent", runs: [...done, run("w2", 2, "running", "m2")], messages: again });
  await until(() => env.state().workers.w.home === b, "跟着 B");
  env.t3.thread("w", { createdBy: "agent", runs: [...done, run("w2", 2, "completed", "m2")], messages: [...again, said("w2", "第二次的结果")] });
  const c = await until(() => dispatched(env).find((x) => x.text.includes("第二次的结果")), "向 B 汇报");
  assert.equal(c.threadId, b);
});

test("交付卡：派的时候断线，不会等连上后原样再派", async () => {
  const { env, home, tree } = await withRepo();
  await delivered(env, home, tree);
  report(env, home);
  const old = await card(env);
  const before = dispatched(env).length;
  let lost = 0;
  env.t3.refuse = (type) => type === "message.dispatch" && !lost++ && new ConnectionLost("断了");
  env.tg.press(old, "合并到 main");
  await edited(env, "未能派出");
  await quiet(700);
  assert.equal(dispatched(env).length, before + 1); // 只有断线那一次
});

test("在卡片上点的活正在做，项目取消授权了就停；主人自己在 T3 里说的不停", async () => {
  const { env, home, tree } = await withRepo();
  await delivered(env, home, tree);
  report(env, home);
  env.tg.press(await card(env), "合并到 main");
  const sent = await until(() => dispatched(env).find((c) => c.threadId === "w"), "派出去");
  const w = (id, asked) => env.t3.thread(id, { createdBy: "agent", worktreePath: tree, runs: [run(`${id}1`, 1, "completed", "wm"), run(`${id}2`, 2, "running", asked), run(`${id}3`, 3, "queued", "t3-queued")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user(asked), user("t3-queued")], status: "running" });
  w("w", sent.messageId);
  w("mine", "t3-typed");
  await until(() => env.state().workers.mine, "认出来");
  env.bot.actions.setProjects(["p2"]);
  await until(() => env.t3.sent("run.interrupt").length, "停下");
  await quiet();
  assert.deepEqual(env.t3.sent("run.interrupt").map((c) => c.threadId), ["w"]);
});

test("还没认出那一轮是谁叫起来的：主人的话先排在后面", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "running", "还没写进去")], messages: [] });
  await quiet();
  env.tg.say("接着说");
  assert.equal((await until(() => dispatched(env)[0], "交到")).deliveryIntent, undefined);
});

test("自动查 PR 没派成：次数还回去", async () => {
  const env = await setup();
  await talk(env);
  await autoReview(env, [pr({ checksState: "passing" })]);
  env.t3.refuse = (type) => type === "orchestration.launchThread" && new Error("模型不可用");
  env.t3.prs.entries = [pr({ checksState: "failing" })];
  await env.bot.github.check();
  await env.tg.waitFor((e) => env.tg.text(e).includes("❌ CI 失败"));
  assert.equal(env.state().unattended.runs.length, 0);
});

test("交付卡发出以后调低了权限：那个会话用的更高，就不让它接着做", async () => {
  const { env, home, tree } = await withRepo();
  await delivered(env, home, tree);
  report(env, home);
  const old = await card(env);
  env.bot.actions.setAccess({ id: "p1", access: "edit" });
  env.tg.press(old, "合并到 main");
  await edited(env, "权限已调低");
  assert.equal(dispatched(env).filter((c) => c.threadId === "w").length, 0);
});
