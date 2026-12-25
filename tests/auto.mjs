// 自己开工、交付、通知卡片。
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { changesIn } from "../src/delivery.mjs";
import { news } from "../src/github.mjs";
import { describe, isQuiet, TEMPLATES } from "../src/routines.mjs";
import { edited, homeProject, labels, pr, quiet, repo, routine, run, said, setup, talk, task, texts, until, user, worker } from "./helpers.mjs";

test("定时任务的结果发到 Telegram 一次；没有新情况不发；回复那条就接着和它说，不换正在用的对话", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.setTasks([task(env)]);
  env.t3.thread("r", routine(env, { text: "有两个分支没合并" }));
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("两个分支"));
  assert.ok(env.tg.text(m).startsWith("⏰ **晨间汇报**"), env.tg.text(m));
  env.t3.thread("r2", routine(env, { id: "s2", text: "没有新情况。" }));
  await quiet();
  assert.equal(texts(env, "没有新情况").length, 0);
  await env.stop();
  await env.start();
  await quiet();
  assert.equal(texts(env, "两个分支").length, 1);
  env.tg.say("先合并第一个", { reply: m.message_id });
  assert.equal((await until(() => env.t3.sent("message.dispatch").find((c) => c.text.endsWith("先合并第一个")), "接着说")).threadId, "r");
  env.tg.say("另外一件事");
  assert.equal((await until(() => env.t3.sent("message.dispatch").find((c) => c.text.endsWith("另外一件事")), "主对话")).threadId, home);
});

test("主人自己在 bot 的项目里开的会话，不当成定时任务", async () => {
  const env = await setup();
  await talk(env);
  env.t3.thread("own", { projectId: homeProject(env), runs: [run("x1", 1, "completed", "m1")], messages: [user("m1"), said("x1", "这是在 T3 里问的")] });
  await quiet();
  assert.equal(texts(env, "这是在 T3 里问的").length, 0);
});

test("/tasks：从模板添加、跑一次、暂停、删除；网址不出现在 Telegram 里，只在设置页", async () => {
  const env = await setup({ projects: ["p1", "p2"] });
  await talk(env);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("定时任务</b>")), "从模板添加");
  const pick = await edited(env, "从模板添加</b>");
  assert.equal(labels(pick).length, TEMPLATES.filter((x) => !x.google).length + 1); // 没填 Google 账号就不列看邮件的
  env.tg.press(pick, "晨间汇报");
  const where = await edited(env, "选择项目");
  assert.deepEqual(labels(where), ["全部已授权项目", "demo", "other", "‹ 返回"]);
  env.tg.press(where, "demo");
  const added = await edited(env, "已添加定时任务");
  const [sent] = env.t3.sent("scheduledTasks.upsert");
  assert.deepEqual([sent.projectId, sent.threadMode, sent.runtimeMode, sent.schedule], [homeProject(env), "fresh_session", "auto", { type: "fixed_time", timeOfDay: "09:00" }]);
  assert.ok(sent.prompt.includes("/demo") && sent.prompt.includes("只看不改"));
  env.tg.press(added, "立即运行");
  await until(() => env.t3.sent("scheduledTasks.runNow")[0]?.id === sent.id, "跑一次");

  let at = env.tg.sent.length;
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.sent.indexOf(e) >= at && env.tg.text(e).includes("晨间汇报 · demo</b>\n   每天 09:00")), "晨间汇报");
  env.tg.press(await edited(env, "已运行：0 次", at), "暂停");
  env.tg.press(await edited(env, "已暂停。", at), "返回");
  env.tg.press(await edited(env, " · 已暂停", at), "晨间汇报");
  env.tg.press(await until(() => env.tg.sent.find((e) => e.method === "editMessageText" && env.tg.sent.indexOf(e) >= at && labels(e).includes("恢复")), "详情"), "删除");
  assert.equal(env.t3.tasks.length, 1); // 先确认
  env.tg.press(await edited(env, "删除后无法恢复", at), "确认删除");
  await until(() => env.t3.tasks.length === 0, "删掉");

  at = env.tg.sent.length;
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.sent.indexOf(e) >= at && env.tg.text(e).includes("暂无")), "从模板添加");
  env.tg.press(await edited(env, "从模板添加</b>", at), "外部程序触发");
  await edited(env, "触发网址", at);
  assert.equal(env.t3.sent("scheduledTasks.upsert")[1].runtimeMode, "approval-required"); // 外面来的内容：动手前先问
  assert.ok(!JSON.stringify(env.tg.sent).includes("/api/hooks/"));
  assert.match(env.bot.actions.status().hooks[0].path, /^\/api\/hooks\//);
  assert.throws(() => env.bot.actions.setHookBase("ftp://x"));
  assert.equal(env.bot.actions.setHookBase("https://a.ts.net/").hookBase, "https://a.ts.net");
});

test("没人看着时：超过每天次数就停下并暂停任务，超时的停下；自己派的活只提醒，点了才停", async () => {
  const env = await setup();
  const home = await talk(env);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("每天 20 次")), "调整上限");
  env.tg.press(await edited(env, "自动运行上限</b>\n"), "每天 5 次");
  await until(() => env.state().limits.perDay === 5, "改好上限");
  env.t3.setTasks([task(env)]);
  const old = new Date(Date.now() - 61 * 60_000).toISOString();
  for (let i = 1; i <= 5; i++) env.t3.thread(`r${i}`, routine(env, { id: `s${i}`, status: i === 5 ? "running" : "completed", text: i === 5 ? "" : "没有新情况", ...(i === 5 ? { activityRunStartedAt: old } : {}) }));
  await until(() => Object.keys(env.state().routines).length === 5, "认出来");
  assert.equal(env.t3.sent("run.interrupt").length, 0);
  await env.bot.routines.patrol();
  await env.tg.waitFor((e) => env.tg.text(e).includes("超过 60 分钟"));
  assert.deepEqual(env.t3.sent("run.interrupt").map((c) => c.threadId), ["r5"]);
  assert.equal(env.state().unattended.runs.length, 5); // 看到时已经跑完的也算
  env.t3.thread("over", routine(env, { id: "s10", status: "running", text: "" }));
  await env.tg.waitFor((e) => env.tg.text(e).includes("已达上限"));
  assert.equal(env.t3.sent("run.interrupt").at(-1).threadId, "over");
  assert.equal(env.t3.tasks[0].enabled, false);

  env.t3.thread("w", { ...worker(home), activityRunStartedAt: old });
  await until(() => env.state().workers.w, "认出来");
  await env.bot.routines.patrol();
  await env.bot.routines.patrol(); // 只提醒一次
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("运行已超过"));
  assert.equal(texts(env, "运行已超过").length, 1);
  assert.notEqual(env.t3.sent("run.interrupt").at(-1).threadId, "w");
  env.tg.press(card, "停止");
  await until(() => env.t3.sent("run.interrupt").at(-1).threadId === "w", "停下");
});

test("PR 的动静：第一次只记下，之后每件事只报一次；检查结果一时读不到不算变化", () => {
  const viewers = { "github.com": "me" };
  let g = { seen: {}, known: [] };
  const see = (...entries) => {
    const r = news(g, { entries, viewers });
    g = { seen: r.seen, known: ["p1"] };
    return r.events.map((e) => `${e.kind}#${e.pr.number}`);
  };
  assert.deepEqual(see(pr({ checksState: "failing" })), []);
  assert.deepEqual(see(pr({ checksState: "passing" })), ["passing#1"]);
  assert.deepEqual(see(pr({})), []);
  assert.deepEqual(see(pr({ checksState: "passing" }), pr({ number: 2, author: { login: "maya" }, viewerReviewRequested: true, checksState: "failing" })), ["review#2"]);
  assert.deepEqual(see(pr({ checksState: "failing", mergeability: "conflicting" })), ["failing#1", "conflict#1"]);
  assert.deepEqual(see(pr({ checksState: "failing", mergeability: "unknown" })), []);
  assert.deepEqual(see(pr({ state: "merged" })), ["merged#1"]);
  assert.deepEqual(see(pr({ state: "merged" })), []);
});

test("/github：默认只通知，点了才让主对话去查；重启后按钮还能按；设成自动就通知并检查", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.prs.entries = [pr({ checksState: "passing" })];
  await env.bot.github.check();
  env.t3.prs.entries = [pr({ checksState: "failing", title: "加<b>功能\n假的一行" })];
  await env.bot.github.check();
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("CI 失败"));
  assert.ok(card.text.endsWith("me/demo #1\n加&lt;b&gt;功能 假的一行"), card.text);
  assert.deepEqual(card.reply_markup.inline_keyboard.flat().map((b) => b.text), ["检查原因", "打开 PR"]);
  assert.equal(env.t3.sent("message.dispatch").length, 0);
  await env.stop();
  await env.start();
  env.tg.press(card, "检查原因", { from: 8 });
  await env.tg.waitFor((e) => env.tg.text(e) === "仅绑定的账号可操作");
  env.tg.press(card, "检查原因");
  const asked = await until(() => env.t3.sent("message.dispatch")[0], "去查");
  assert.ok(asked.threadId === home && asked.text.includes("https://github.com/me/demo/pull/1") && !asked.text.includes("加<b>"));
  await edited(env, "已选择：检查原因");
  env.tg.press(card, "检查原因");
  await env.tg.waitFor((e) => env.tg.text(e).includes("该事项已处理"));

  env.tg.say("/github");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("GitHub 通知</b>")), "通知并检查");
  await until(() => env.state().github.mode === "auto", "改成自动");
  env.t3.prs.entries = [pr({ checksState: "failing" }), pr({ number: 2, url: "https://github.com/me/demo/pull/2", author: { login: "maya" }, viewerReviewRequested: true })];
  await env.bot.github.check();
  const aside = await until(() => env.t3.sent("orchestration.launchThread").find((c) => c.initialMessage.text.includes("pull/2")), "自动去审");
  assert.ok(aside.threadId !== home && env.state().current === home); // 另开一段，不掺进正在用的对话
  env.t3.thread(aside.threadId, { projectId: homeProject(env), title: aside.title, runs: [run("g1", 1, "completed", aside.commandId)], messages: [user(aside.commandId, { runId: "g1" }), said("g1", "可以合")] });
  const found = await env.tg.waitFor((e) => env.tg.text(e).includes("可以合"));
  assert.equal(env.tg.text(found), "🔎 **me/demo #2**\n\n可以合");
  assert.equal(env.state().unattended.runs.length, 1);
});

test("改了多少：提交了的、没提交的、新文件都算，主文件夹后来的提交不算；没改动就没有", async () => {
  const { root, tree, git } = repo();
  assert.equal(await changesIn(tree, root), null);
  writeFileSync(join(root, "main.txt"), "主文件夹后来加的\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "2");
  assert.equal(await changesIn(tree, root), null);
  writeFileSync(join(tree, "b.txt"), "新\n");
  git(tree, "add", ".");
  git(tree, "commit", "-qm", "b");
  writeFileSync(join(tree, "a.txt"), "2\n");
  writeFileSync(join(tree, "c.txt"), "没跟踪\n");
  assert.deepEqual(await changesIn(tree, root), { base: "main", files: 3, remote: false });
  git(root, "remote", "add", "origin", "https://example.com/x.git");
  assert.equal((await changesIn(tree, root)).remote, true);
});

test("交付：主对话汇报完才给按钮；点了交给那个会话去做，做完照样汇报；丢弃要再确认", async () => {
  const env = await setup();
  const home = await talk(env);
  const { root, tree } = repo();
  env.t3.projects[0].workspaceRoot = root;
  await env.stop();
  await env.start();
  writeFileSync(join(tree, "b.txt"), "新\n");
  const done = (n, asked) => ({ createdBy: "agent", worktreePath: tree, title: "改一改", runs: Array.from({ length: n }, (_, i) => run(`w${i + 1}`, i + 1, "completed", i ? asked : "wm")), messages: [user("wm", { createdBy: "agent", senderThreadId: home }), ...(asked ? [user(asked)] : []), said(`w${n}`, `结果${n}`)] });
  env.t3.thread("w", done(1));
  const report = await until(() => env.t3.sent("message.dispatch")[0], "汇报给主对话");
  await quiet();
  assert.equal(texts(env, "改动待处理").length, 0);
  const told = (n) => env.t3.thread(home, { projectId: homeProject(env), runs: Array.from({ length: n }, (_, i) => run(`h${i + 1}`, i + 1, "completed", report.messageId)), messages: Array.from({ length: n }, (_, i) => [user(report.messageId, { createdBy: "agent", senderThreadId: "w" }), said(`h${i + 1}`, `改好了${i + 1}`)]).flat() });
  told(1);
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("改动待处理"));
  assert.ok(env.tg.sent.indexOf(card) > env.tg.sent.findIndex((e) => env.tg.text(e) === "改好了1"));
  assert.ok(card.text.includes("demo · 改一改") && card.text.includes("改动：1 个文件"), card.text);
  assert.deepEqual(labels(card), ["合并到 main", "暂时保留", "丢弃"]); // 没有远端，就没有创建 PR
  env.tg.press(card, "丢弃");
  const sure = await edited(env, "无法恢复");
  assert.equal(env.t3.sent("message.dispatch").length, 1);
  env.tg.press(sure, "取消");
  await until(() => env.tg.sent.at(-1).method === "editMessageText" && labels(env.tg.sent.at(-1)).includes("合并到 main"), "按钮回来");
  env.tg.press(card, "合并到 main");
  const ask = await until(() => env.t3.sent("message.dispatch")[1], "交给会话");
  assert.deepEqual([ask.threadId, ask.createdBy], ["w", "user"]);
  await edited(env, "已选择：合并到 main");
  env.t3.thread("w", done(2, ask.commandId));
  const second = await until(() => env.t3.sent("message.dispatch")[2], "再汇报");
  assert.ok(second.threadId === home && second.text.includes("结果2") && second.text.includes("点按钮点出来的") && !report.text.includes("点按钮点出来的") && report.commandId !== second.commandId);
});

test("/pending：列出等着的，回复到原来那条上", async () => {
  const env = await setup();
  const home = await talk(env);
  env.tg.say("/pending");
  await env.tg.waitFor((e) => env.tg.text(e).includes("没有待处理的事项"));
  env.t3.thread("w", worker(home, { requests: [{ id: "q1", status: "pending" }], turnItems: [{ requestId: "q1", type: "approval_request", requestKind: "command", prompt: "ls" }] }));
  const ask = await env.tg.waitFor((e) => env.tg.text(e).includes("<pre>ls</pre>"));
  env.tg.say("/pending");
  const at = await env.tg.waitFor((e) => e.reply_parameters);
  assert.ok(at.reply_parameters.message_id === ask.message_id && at.text.includes("等待批准\ndemo · w"));
});

test("时间写成人话；“没有新情况”只认整句", () => {
  assert.equal(describe({ type: "interval", everyMs: 4 * 3_600_000 }), "每 4 小时");
  assert.equal(describe({ type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 3] }), "周一、周三 09:30");
  assert.ok(isQuiet(" 没有新情况。") && !isQuiet("没有新情况，但 CI 挂了"));
});
