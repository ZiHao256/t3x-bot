// 聊天体验：图片和文件、话题、实时进度、每个项目的权限、整理记忆。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { outgoing } from "../src/files.mjs";
import { createMemory } from "../src/memory.mjs";
import { doing } from "../src/progress.mjs";
import { outcomeOf, renderApproval, renderQuestion } from "../src/prompts.mjs";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { edited, homeProject, labels, quiet, repo, routine, run, said, setup, talk, task, texts, until, user, worker } from "./helpers.mjs";

const dispatched = (env) => env.t3.sent("message.dispatch");
const sentAs = (env, method) => env.tg.sent.filter((e) => e.method === method);
const progress = (env) => env.tg.waitFor((e) => e.method === "sendMessage" && env.tg.text(e).includes("⏳ <b>处理中"));

test("主人发文件：存进 bot 的文件夹，路径告诉 agent；图片直接给 agent 看；相册算一句话", async () => {
  const env = await setup();
  env.tg.sendFiles([{ name: "../../.ssh/报 表?.pdf", data: Buffer.from("PDF") }], { caption: "看看这个" });
  const first = await until(() => env.t3.sent("orchestration.launchThread")[0], "开对话");
  const path = first.initialMessage.text.match(/- (\/.*)$/m)[1];
  assert.ok(path.startsWith(join(env.dir, "home/files/")) && path.endsWith("-报_表_.pdf"), path);
  assert.equal(readFileSync(path, "utf8"), "PDF");
  assert.ok(first.initialMessage.text.startsWith("看看这个\n") && first.initialMessage.attachments.length === 0);

  const before = env.tg.queue.length;
  env.tg.sendFiles([{ data: Buffer.from("A") }, { data: Buffer.from("B") }, { data: Buffer.from("C") }], { caption: "三张图" });
  const next = await until(() => dispatched(env)[0], "相册");
  assert.equal(next.attachments.length, 3);
  assert.equal(next.attachments[0].mimeType, "image/jpeg");
  assert.ok(next.text.includes("三张图") && next.text.match(/图片\.jpg/g).length === 3, next.text);
  await until(() => env.state().offset === env.tg.queue[before + 2].update_id + 1, "一起往后挪");
  await quiet();
  assert.equal(dispatched(env).length, 1);
});

test("主人发文件：太大的说清楚；下载失败的报错里没有 token", async () => {
  const env = await setup();
  env.tg.push({ message: { message_id: 1, from: { id: 7, is_bot: false }, chat: { id: 7, type: "private" }, document: { file_id: "big", file_name: "片子.mov", file_size: 21 << 20 } } });
  await env.tg.waitFor((e) => env.tg.text(e).includes("超过 20 MB"));
  env.tg.push({ message: { message_id: 2, from: { id: 7, is_bot: false }, chat: { id: 7, type: "private" }, document: { file_id: "gone", file_name: "a.txt", file_size: 3 } } });
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("没下载下来"));
  assert.ok(env.tg.text(m).includes("404") && !env.tg.text(m).includes("xxxxx"));
  assert.equal(env.t3.sent("orchestration.launchThread").length, 0);
});

test("别人发的文件不下载、不理会", async () => {
  const env = await setup();
  env.tg.push({ message: { message_id: 3, from: { id: 8, is_bot: false }, chat: { id: 8, type: "private" }, document: { file_id: "x", file_name: "a.txt", file_size: 3 } } });
  await quiet();
  assert.ok(!existsSync(join(env.dir, "home/files")) && env.t3.sent("orchestration.launchThread").length === 0);
});

test("agent 发文件：只发写成图片的、在能碰的文件夹里的；密钥、绕出去的快捷方式不发", () => {
  const { root } = repo();
  const { root: outside } = repo();
  writeFileSync(join(root, "图.png"), "x");
  writeFileSync(join(root, "a b.pdf"), "x");
  writeFileSync(join(root, ".env.local"), "K=1");
  writeFileSync(join(outside, "秘密.txt"), "x");
  mkdirSync(join(root, ".ssh"));
  writeFileSync(join(root, ".ssh/config"), "x");
  symlinkSync(join(outside, "秘密.txt"), join(root, "link.txt"));
  const md = ["图.png", "a%20b.pdf", ".env.local", ".ssh/config", "link.txt", "没有.png", ".git/config"].map((f) => `![${f}](${root}/${f})`).join(" ") + ` [只是链接](${root}/a.txt) ![网上的](https://example.com/a.png) ![x](${root}-copy/a.txt)`;
  const { send, refused } = outgoing(md, [root]);
  assert.deepEqual(send.map((f) => [f.caption, f.photo]), [["", true], ["a%20b.pdf", false]]);
  assert.equal(refused.length, 6);
});

test("agent 的回答带图：文字先到，图跟着；回复那张图也接着和那段说；发不了的说一声，不重发文字", async () => {
  const env = await setup();
  const home = await talk(env);
  const { root } = repo();
  env.t3.projects[0].workspaceRoot = root;
  await env.stop();
  await env.start();
  writeFileSync(join(root, "图.png"), "x");
  const reply = (n, text) => env.t3.thread(home, { projectId: homeProject(env), runs: Array.from({ length: n }, (_, i) => run(`h${i + 1}`, i + 1, "completed", `tgbot:${i + 1}`)), messages: Array.from({ length: n }, (_, i) => [user(`tgbot:${i + 1}`, { runId: `h${i + 1}` }), said(`h${i + 1}`, i + 1 === n ? text : "旧的")]).flat() });
  reply(1, `做好了 ![截图](${root}/图.png)`);
  const photo = await env.tg.waitFor((e) => e.method === "sendPhoto");
  assert.ok(photo.caption === "截图" && photo.photo.name === "图.png");
  assert.equal(env.tg.text(env.tg.sent[env.tg.sent.indexOf(photo) - 1]), "做好了 截图");
  await until(() => env.state().sent.some(([id, to]) => id === photo.message_id && to === home), "记下");
  env.tg.failNext = (method) => /Photo|Document/.test(method) && { error_code: 400, description: "不行" };
  reply(2, `第二次 ![截图](${root}/图.png)`);
  await env.tg.waitFor((e) => env.tg.text(e).includes("以下文件未能发送"));
  await quiet(500);
  assert.equal(texts(env, "第二次").length, 1);
});

test("话题：每个话题一段对话；结果、批准、汇报都回到各自的话题；/new 只管这一个", async () => {
  const env = await setup();
  env.tg.say("外面的事");
  const a = (await until(() => env.t3.sent("orchestration.launchThread")[0], "外面")).threadId;
  env.tg.say("话题里的事", { topic: 55 });
  const b = (await until(() => env.t3.sent("orchestration.launchThread")[1], "话题")).threadId;
  env.tg.say("接着外面说");
  env.tg.say("接着话题说", { topic: 55 });
  await until(() => dispatched(env).length === 2, "各接各的");
  assert.deepEqual(dispatched(env).map((c) => c.threadId), [a, b]);
  const answer = (id, text) => env.t3.thread(id, { projectId: homeProject(env), runs: [run(`${text}1`, 1, "completed", `tgbot:${text}`)], messages: [user(`tgbot:${text}`, { runId: `${text}1` }), said(`${text}1`, text)] });
  answer(a, "外面答");
  answer(b, "话题答");
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e) === "话题答")).message_thread_id, 55);
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e) === "外面答")).message_thread_id, undefined);
  env.t3.thread("w", worker(b, { requests: [{ id: "q1", status: "pending" }], turnItems: [{ requestId: "q1", type: "approval_request", requestKind: "command", prompt: "ls" }] }));
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("<pre>ls</pre>"))).message_thread_id, 55);
  env.tg.say("/new", { topic: 55 });
  await env.tg.waitFor((e) => env.tg.text(e).includes("已新建对话") && e.message_thread_id === 55);
  env.tg.say("外面还是原来那段");
  assert.equal((await until(() => dispatched(env)[2], "外面")).threadId, a);
  env.tg.say("话题里的新事", { topic: 55 });
  await until(() => env.t3.sent("orchestration.launchThread").length === 3, "话题里新开一段");
});

test("话题被删了：发到外面，不丢", async () => {
  const env = await setup();
  const id = await (async () => (env.tg.say("话题里的事", { topic: 9 }), (await until(() => env.t3.sent("orchestration.launchThread")[0], "话题")).threadId))();
  await until(() => env.state().topics[9] === id, "记下");
  env.tg.failNext = (method, p) => p.message_thread_id === 9 && { error_code: 400, description: "Bad Request: message thread not found" };
  env.t3.thread(id, { projectId: homeProject(env), runs: [run("r1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "r1" }), said("r1", "结果在这")] });
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e) === "结果在这")).message_thread_id, undefined);
  await until(() => !env.state().topicOf[id], "忘掉那个话题");
});

test("/topics：打开、关上", async () => {
  const env = await setup();
  env.tg.say("/topics");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("话题模式</b>")), "开启话题");
  await edited(env, "话题模式：已开启");
  assert.equal(env.tg.topics, true);
  const at = env.tg.sent.length;
  env.tg.say("/topics");
  env.tg.press(await env.tg.waitFor((e) => env.tg.sent.indexOf(e) >= at && env.tg.text(e).includes("当前：已开启")), "关闭话题");
  await edited(env, "话题模式：已关闭", at);
  assert.equal(env.tg.topics, false);
});

test("实时进度：跑久了发一条，自己更新，做完就收起再说结果；没人看着的不发", async () => {
  const env = await setup();
  const home = await talk(env);
  const working = (item, extra = {}) => env.t3.thread(home, { projectId: homeProject(env), title: "查一查", runs: [run("h1", 1, "running", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" })], turnItems: [{ runId: "h1", status: "running", ...item }], activityRunStartedAt: new Date(Date.now() - 130_000).toISOString(), ...extra });
  working({ type: "command_execution", input: "npm test\n<b>假的</b>" });
  await until(() => env.state().homes[home] === 0, "认出来");
  await quiet(100);
  await env.bot.progress.check();
  const m = await progress(env);
  assert.ok(m.text.includes("2 分钟") && !m.text.includes("查一查") && m.text.includes("正在运行命令") && !m.text.includes("npm"), m.text);
  assert.ok(m.disable_notification && labels(m).join() === "停止");
  await env.bot.progress.check(); // 没变化就不动
  assert.equal(sentAs(env, "editMessageText").length, 0);
  working({ type: "dynamic_tool", toolName: "Read" }, { plans: [{ kind: "todo_list", runId: "h1", steps: [{ text: "看代码", status: "completed" }, { text: "改登录", status: "running" }] }] });
  await env.bot.progress.check();
  assert.ok((await edited(env, "进度：1/2 · 改登录")).text.includes("正在使用工具：Read"));
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" }), said("h1", "查好了")] });
  const done = await env.tg.waitFor((e) => env.tg.text(e) === "查好了");
  const gone = env.tg.sent.findIndex((e) => e.method === "deleteMessage" && e.message_id === m.message_id);
  assert.ok(gone > 0 && gone < env.tg.sent.indexOf(done));
  assert.deepEqual(env.state().progress, {});

  env.t3.setTasks([task(env)]);
  env.t3.thread("r", routine(env, { status: "running", text: "", activityRunStartedAt: new Date(0).toISOString() }));
  await until(() => env.state().unattended.runs.length === 1, "认出来");
  await env.bot.progress.check();
  assert.equal(texts(env, "⏳ <b>处理中").filter((e) => e.method === "sendMessage").length, 1);
});

test("实时进度：点“停止”只停那一轮；重启后接着更新同一条", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", { ...worker(home), activityRunStartedAt: new Date(Date.now() - 1000).toISOString() });
  await until(() => env.state().workers.w, "认出来");
  await env.bot.progress.check();
  const m = await progress(env);
  await env.stop();
  await env.start();
  await env.bot.progress.check();
  assert.equal(texts(env, "⏳ <b>处理中").filter((e) => e.method === "sendMessage").length, 1);
  env.tg.press(m, "停止");
  await until(() => env.t3.sent("run.interrupt")[0]?.runId === "w1", "停下");
  const over = await edited(env, "已停止");
  assert.ok(!over.text.includes("在做") && over.text.includes("\n") && !over.reply_markup, over.text);
});

test("进度里的这一步：优先说正在跑的，不把主人的话当成它在做的", () => {
  const items = [{ runId: "a", type: "command_execution", status: "running", input: "ls" }, { runId: "a", type: "reasoning", status: "completed" }, { runId: "b", type: "file_change", status: "running", fileName: "x" }, { runId: "a", type: "user_message", status: "completed", text: "你好" }];
  assert.deepEqual([doing(items, "a"), doing(items, "b"), doing([], "a")], ["正在运行命令", "正在修改：x", "正在思考"]);
});

const approval = (kind, id = `q-${kind}`) => ({ requests: [{ id, status: "pending" }], turnItems: [{ requestId: id, type: "approval_request", requestKind: kind, prompt: `要${kind}` }] });
const answers = (env) => env.t3.sent("runtime-request.respond").map((c) => [c.requestId, c.decision]);

test("权限：只读的项目，改文件和跑命令自动拒绝，不打扰主人；读别处的文件照样问；主人自己在 T3 里做的照样问", async () => {
  const env = await setup();
  const home = await talk(env);
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  env.t3.thread("w", worker(home, { runtimeMode: "approval-required", ...approval("command") }));
  await until(() => answers(env).length === 1, "自动拒绝");
  env.t3.thread("w2", worker(home, { runtimeMode: "approval-required", ...approval("file-change") }));
  await until(() => answers(env).length === 2, "自动拒绝");
  assert.deepEqual(answers(env), [["q-command", "decline"], ["q-file-change", "decline"]]);
  env.t3.thread("w3", worker(home, { runtimeMode: "approval-required", ...approval("file-read") }));
  await env.tg.waitFor((e) => env.tg.text(e).includes("要file-read"));
  env.t3.thread("w4", { createdBy: "agent", runtimeMode: "approval-required", runs: [run("a", 1, "completed", "wm"), run("b", 2, "running", "mine")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("mine")], ...approval("command", "q-mine") });
  await env.tg.waitFor((e) => env.tg.text(e).includes("要command"));
  assert.equal(answers(env).length, 2);
  assert.equal(texts(env, "等待批准").length, 2);
});

test("权限：派活用的权限比给的高就停；调低了，正在跑的也停；给够的不拦", async () => {
  const env = await setup({ projects: ["p1", "p2"] });
  const home = await talk(env);
  env.bot.actions.setAccess({ id: "p1", access: "edit" });
  env.t3.thread("ok", worker(home, { runtimeMode: "auto-accept-edits" }));
  env.t3.thread("high", worker(home, { runtimeMode: "auto" }));
  env.t3.thread("p2w", worker(home, { projectId: "p2", runtimeMode: "auto" }));
  await env.tg.waitFor((e) => env.tg.text(e).includes("的权限（读写文件）"));
  await quiet();
  assert.deepEqual(env.t3.sent("run.interrupt").map((c) => c.threadId), ["high"]);
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  await until(() => env.t3.sent("run.interrupt").length === 2, "调低就停");
  assert.equal(env.t3.sent("run.interrupt")[1].threadId, "ok");
  assert.throws(() => env.bot.actions.setAccess({ id: "p1", access: "随便" }));
});

test("/projects：看到每个项目的权限，点一下就能改；主对话会知道新的", async () => {
  const env = await setup();
  await talk(env);
  env.tg.say("/projects");
  const list = await env.tg.waitFor((e) => env.tg.text(e).includes("项目与权限</b>"));
  assert.ok(list.text.includes("demo：读写与命令"));
  env.tg.press(list, "demo");
  env.tg.press(await edited(env, "在该项目中的权限"), "只读");
  await edited(env, "demo：只读");
  assert.equal(env.state().access.p1, "read");
  assert.match(readFileSync(join(env.dir, "home/AGENTS.md"), "utf8"), /demo.*只读：派活用 `approval-required`/);
  env.tg.say("看看 demo");
  assert.ok((await until(() => dispatched(env)[0], "说话")).text.includes("只读"));
});

test("整理记忆：换上新的、留一份旧的、能撤销；之后又改过就不撤", async () => {
  const env = await setup();
  await talk(env);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("定时任务</b>")), "从模板添加");
  env.tg.press(await edited(env, "从模板添加</b>"), "整理记忆");
  await edited(env, "已添加定时任务");
  const [t] = env.t3.sent("scheduledTasks.upsert");
  assert.ok(t.prompt.includes("MEMORY.new.md") && !t.prompt.includes("只看不改，也不派活"));
  const home = join(env.dir, "home");
  const memory = join(home, "MEMORY.md");
  const old = readFileSync(memory, "utf8");
  utimesSync(memory, new Date(0), new Date(0));
  const tidy = (n, text) => {
    const r = routine(env, { id: `s${n}`, text });
    r.runs[0].startedAt = new Date(Date.now() - 5000).toISOString();
    r.messages[0].scheduledTaskId = t.id;
    env.t3.thread(`m${n}`, r);
  };
  writeFileSync(join(home, "MEMORY.new.md"), "- 喜欢简短\n");
  tidy(1, "合并了两条重复的。");
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("记忆已整理"));
  assert.equal(readFileSync(memory, "utf8"), "- 喜欢简短\n");
  assert.ok(!existsSync(join(home, "MEMORY.new.md")));
  env.tg.press(card, "撤销");
  await edited(env, "已选择：撤销");
  assert.equal(readFileSync(memory, "utf8"), old);

  tidy(2, "没有新情况");
  await quiet();
  assert.equal(texts(env, "记忆已整理").filter((e) => e.method === "sendMessage").length, 1);
  writeFileSync(join(home, "MEMORY.new.md"), "- 新的\n"); // 刚撤销过，MEMORY.md 比这一轮开始得晚
  tidy(3, "改了一条。");
  await env.tg.waitFor((e) => env.tg.text(e).includes("怕盖掉新记的"));
  assert.equal(readFileSync(memory, "utf8"), old);
});

test("整理记忆：空的不换；以前剩下的不算；后来改过就不撤", () => {
  const { root } = repo();
  const m = createMemory(root);
  const file = (name, text, at) => (writeFileSync(join(root, name), text), at && utimesSync(join(root, name), at, at));
  const start = new Date(Date.now() - 1000);
  file("MEMORY.md", "旧\n", new Date(0));
  assert.equal(m.apply(start), null);
  file("MEMORY.new.md", " \n");
  assert.throws(() => m.apply(start), /空的/);
  file("MEMORY.new.md", "剩下的\n", new Date(1000));
  assert.equal(m.apply(start), null);
  file("MEMORY.new.md", "新\n");
  const name = m.apply(start);
  file("MEMORY.md", "新\n后来又记的\n");
  assert.match(m.undo(name), /又改过/);
  assert.equal(readFileSync(join(root, "MEMORY.md"), "utf8"), "新\n后来又记的\n");
  assert.equal(readdirSync(join(root, "memory-history")).length, 2);
});

// ---- 审查里找到的 ----

test("发了批准卡以后才调成只读：替主人拒绝、收起旧卡；旧卡上的“允许”不算数；拒绝不成也不给“允许”", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home, { runtimeMode: "approval-required", ...approval("command") }));
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("要command"));
  env.t3.refuse = (type) => (type === "runtime-request.respond" ? new RpcError("x", { message: "忙" }) : null);
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  await until(() => answers(env).length === 1, "去拒绝");
  await edited(env, "自动拒绝未成功");
  env.tg.press(card, "允许一次");
  await until(() => env.tg.sent.some((e) => e.method === "answerCallbackQuery" && e.text?.includes("失效")), "不让按");
  env.t3.thread("w2", worker(home, { runtimeMode: "approval-required", ...approval("file-change") }));
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("需在 T3 中处理"))).reply_markup, undefined);
  assert.ok(answers(env).every(([, decision]) => decision === "decline"), JSON.stringify(answers(env)));
  env.t3.refuse = null;
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  await edited(env, "已自动拒绝");
  assert.ok(!Object.values(env.state().prompts).some((x) => x.requestId === "q-command"));
});

test("调低权限：派出去的活和主对话自己开的子代理也停；同时主人开始了新的一轮就不停", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home, { runtimeMode: "auto-accept-edits" }));
  await until(() => env.state().workers.w, "认出来");
  const child = (root) => ({ root, createdBy: "agent", runs: [run(`${root}-c1`, 1, "running", "cm")], messages: [user("cm", { createdBy: "agent", senderThreadId: root })] });
  env.t3.thread("wc", child("w"));
  env.t3.thread("hc", child(home));
  // 清单上还写着旧的那一轮，其实它做完了，主人在 T3 里开始了新的
  env.t3.thread("mine", { ...worker(home), runs: [run("w1", 1, "completed", "wm"), run("u2", 2, "running", "um")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("um")], activeRunId: "w1" });
  await until(() => env.state().workers.mine, "认出来");
  await quiet();
  assert.equal(env.t3.sent("run.interrupt").length, 0);
  env.bot.actions.setAccess({ id: "p1", access: "edit" });
  await until(() => env.t3.sent("run.interrupt").length === 2, "停掉子代理");
  await quiet();
  assert.deepEqual(env.t3.sent("run.interrupt").map((c) => c.threadId).sort(), ["hc", "wc"]);
  assert.equal(env.t3.sent("thread.stop").length, 0);
});

test("换了一个话题接着派：重连后批准发进新的话题", async () => {
  const env = await setup();
  const a = await talk(env);
  env.tg.say("话题里的事", { topic: 55 });
  const b = (await until(() => env.t3.sent("orchestration.launchThread")[1], "话题")).threadId;
  env.t3.thread("w", worker(a));
  await until(() => env.state().workers.w?.home === a, "认出来");
  await env.stop();
  env.t3.thread("w", { createdBy: "agent", runs: [run("w1", 1, "completed", "wm"), run("w2", 2, "running", "wm2")], messages: [user("wm", { createdBy: "agent", senderThreadId: a }), user("wm2", { createdBy: "agent", senderThreadId: b })], ...approval("command") });
  await env.start();
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("要command"))).message_thread_id, 55);
});

test("断网时发来的相册：连上以后照样处理，一张不少；命令不重来", async () => {
  const env = await setup();
  await talk(env);
  env.tg.down = true;
  env.tg.say("/status");
  env.tg.sendFiles([{ data: Buffer.from("A") }, { data: Buffer.from("B") }], { caption: "两张" });
  await until(() => env.bot.actions.status().status.telegram, "知道断网了", 8000);
  assert.equal(dispatched(env).length, 0);
  env.tg.down = false;
  const got = await until(() => dispatched(env)[0], "再来一次", 8000);
  assert.ok(got.text.includes("两张") && got.attachments.length === 2);
  assert.equal(texts(env, "现在的对话").length, 0);
  assert.match(got.text, /files\/1700000000-\d+-图片\.jpg/); // 换了 bot，消息编号会重来，光靠它会盖掉旧的
});

test("相册里几张各有说明：都带上，对得上是哪一张", async () => {
  const env = await setup();
  env.tg.sendFiles([{ name: "a.txt", data: Buffer.from("1"), about: "旧版" }, { name: "b.txt", data: Buffer.from("2"), about: "新版，请比较两者" }]);
  const { text } = (await until(() => env.t3.sent("orchestration.launchThread")[0], "开对话")).initialMessage;
  assert.ok(text.startsWith("旧版\n新版，请比较两者\n"), text);
  assert.match(text, /- “旧版”：\/.*a\.txt\n- “新版，请比较两者”：\/.*b\.txt$/);
});

test("文件还在传：回复那段文字已经认得出；这时取消授权，剩下的不发", async () => {
  const env = await setup();
  const home = await talk(env);
  const { root } = repo();
  env.t3.projects[0].workspaceRoot = root;
  await env.stop();
  await env.start();
  for (const f of ["1.txt", "2.txt"]) writeFileSync(join(root, f), "x");
  let go;
  const wait = new Promise((r) => (go = r));
  env.tg.hold = (method) => method === "sendDocument" && wait;
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" }), said("h1", `两份 ![一](${root}/1.txt) ![二](${root}/2.txt)`)] });
  const m = await env.tg.waitFor((e) => env.tg.text(e).startsWith("两份"));
  await quiet(100);
  env.tg.say("第二份改一下", { reply: m.message_id, quoted: "两份" });
  assert.equal((await until(() => dispatched(env)[0], "认出是哪段")).threadId, home);
  env.bot.actions.setProjects([]);
  go();
  await env.tg.waitFor((e) => env.tg.text(e).includes("二：现在不能发了"));
  assert.equal(sentAs(env, "sendDocument").length, 1);
});

test("记忆换好了、撤销的卡没发出去：过会儿补发，不说成没换，结果也不重发", async () => {
  const env = await setup();
  await talk(env);
  const home = join(env.dir, "home");
  utimesSync(join(home, "MEMORY.md"), new Date(0), new Date(0));
  writeFileSync(join(home, "MEMORY.new.md"), "- 新的\n");
  let failed = 0;
  env.tg.failNext = (_, p) => p.text?.includes("记忆已整理") && !failed++ && { error_code: 400, description: "不行" };
  const r = routine(env, { text: "合并了两条。" });
  r.runs[0].startedAt = new Date(Date.now() - 5000).toISOString();
  r.messages[0].scheduledTaskId = "tgbot:task:memory-1";
  env.t3.thread("m1", r);
  await env.tg.waitFor((e) => env.tg.text(e).includes("记忆已整理"));
  assert.ok(failed === 2 && texts(env, "没有换").length === 0 && texts(env, "合并了两条").length === 1);
  await until(() => env.state().undo === null, "销账");
});

test("整理记忆：只清自己存的旧份，主人放进去的不动", () => {
  const { root } = repo();
  const m = createMemory(root);
  const dir = join(root, "memory-history");
  mkdirSync(dir);
  writeFileSync(join(dir, "01-手工备份.md"), "我的");
  for (let i = 10; i < 45; i++) for (const end of ["md", "md.after"]) writeFileSync(join(dir, `2026-01-01T00-00-${i}-000Z.${end}`), "旧");
  writeFileSync(join(dir, "2025-01-01T120000Z.md"), "也是我的");
  writeFileSync(join(root, "MEMORY.new.md"), "新\n");
  m.apply(new Date(Date.now() - 1000));
  assert.equal(readFileSync(join(dir, "01-手工备份.md"), "utf8"), "我的");
  assert.equal(readFileSync(join(dir, "2025-01-01T120000Z.md"), "utf8"), "也是我的");
  assert.equal(readdirSync(dir).length, 62);
});

test("主人自己在 T3 里聊的、T3 自己在后台压缩的：不发进度，也不发结果", async () => {
  const env = await setup();
  const home = await talk(env);
  const since = { projectId: homeProject(env), activityRunStartedAt: new Date(0).toISOString() };
  env.t3.thread(home, { ...since, runs: [run("h1", 1, "running", "mine")], messages: [user("mine", { runId: "h1" })] });
  await quiet(100);
  await env.bot.progress.check();
  env.t3.thread(home, { ...since, runs: [run("h1", 1, "completed", "mine"), run("h2", 2, "completed", "auto")], messages: [user("mine", { runId: "h1" }), said("h1", "只在 T3 里"), user("auto", { runId: "h2", createdBy: "agent", text: "/compact" })] });
  await until(() => env.state().homes[home] === 2, "看过了");
  assert.equal(texts(env, "⏳").length + texts(env, "只在 T3 里").length + texts(env, "上下文已压缩").length, 0);
});

test("/resume 的旧菜单：那段对话后来被清理掉了，就说不在了，不接着用", async () => {
  const env = await setup();
  const old = await talk(env, "最早的");
  env.tg.say("/new");
  env.tg.say("现在的");
  const now = (await until(() => env.t3.sent("orchestration.launchThread")[1], "新开")).threadId;
  await until(() => env.state().current === now, "记下");
  env.tg.say("/resume");
  const menu = await env.tg.waitFor((e) => env.tg.text(e).includes("切换对话</b>"));
  for (let i = 1; i <= 10; i++) env.tg.say(`话题 ${i}`, { topic: i });
  await until(() => env.t3.sent("orchestration.launchThread").length === 12 && !Object.hasOwn(env.state().homes, old), "清理掉", 8000);
  env.tg.press(menu, "最早的");
  await edited(env, "已不存在");
  assert.equal(env.state().current, now);
});

test("批准和提问：T3 以后加了新的决定也不崩；选项太多请主人回 T3；“始终允许”说清管多宽", () => {
  const item = (options) => ({ requestKind: "command", prompt: "ls", options });
  const card = renderApproval(item([{ decision: "accept", label: "Allow" }, { decision: "新的", label: "?" }, { decision: "acceptAlways", label: "Always allow" }]), "x");
  assert.deepEqual(card.options.map((o) => o.decision), ["accept", "acceptAlways"]);
  assert.ok(card.html.includes("其他会话中也可能不再询问"));
  assert.equal(outcomeOf({ decision: "新的" }), "✅ 已处理");
  const q = (n) => renderQuestion({ step: 0, questions: [{ question: "?", options: Array.from({ length: n }, (_, i) => ({ label: `A${i}` })) }] }, "k", "x");
  assert.ok(q(99) && q(100) === null);
});

test("话题的新建、改名、关闭、置顶不当成主人的话；在话题里直接打字就能回答提问", async () => {
  const env = await setup();
  const from = { message_id: 500, date: 1, from: { id: 7, is_bot: false }, chat: { id: 7, type: "private" }, message_thread_id: 55 };
  env.tg.push({ message: { ...from, forum_topic_created: { name: "事" } } });
  env.tg.push({ message: { ...from, forum_topic_edited: { name: "新名" } } });
  env.tg.push({ message: { ...from, pinned_message: { message_id: 3 } } });
  env.tg.say("话题里的事", { topic: 55 });
  const home = (await until(() => env.t3.sent("orchestration.launchThread")[0], "话题")).threadId;
  assert.equal(texts(env, "这种消息我看不了").length, 0);
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "running", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" })], requests: [{ id: "q", status: "pending" }], turnItems: [{ requestId: "q", type: "user_input_request", questions: [{ id: "a", question: "哪个？", options: [{ label: "甲" }] }] }] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("哪个？") && e.message_thread_id === 55);
  env.tg.push({ message: { ...from, message_id: 501, text: "都不要", reply_to_message: { message_id: 55, from: { id: 1, is_bot: true }, forum_topic_created: { name: "事" } } } });
  assert.deepEqual((await until(() => env.t3.sent("runtime-request.respond")[0], "回答")).answers, { a: "都不要" });
});

test("Telegram 自动起名的话题，标题起好后由 bot 改名，只改一次；主人起的、改过的不动", async () => {
  const env = await setup();
  const at = (topic, what) => env.tg.push({ message: { message_id: topic, date: 1, from: { id: 7, is_bot: false }, chat: { id: 7, type: "private" }, message_thread_id: topic, ...what } });
  const named = () => sentAs(env, "editForumTopic").map((e) => [e.message_thread_id, e.name]);
  at(61, { forum_topic_created: { name: "新聊天", is_name_implicit: true } });
  at(62, { forum_topic_created: { name: "我起的" } });
  at(63, { forum_topic_created: { name: "新聊天", is_name_implicit: true } });
  at(63, { forum_topic_edited: { name: "我改的" } });
  const homes = [];
  for (const topic of [61, 62, 63]) {
    env.tg.say(`话题 ${topic} 的事`, { topic });
    homes.push((await until(() => env.t3.sent("orchestration.launchThread")[homes.length], "开了")).threadId);
  }
  const title = (id, text) => env.t3.thread(id, { projectId: homeProject(env), title: text });
  homes.forEach((id, i) => title(id, `话题 ${61 + i} 的事`)); // 还只是第一句话
  await quiet(100);
  assert.deepEqual(named(), []);
  homes.forEach((id) => title(id, "起好的标题"));
  await until(() => named().length, "改名");
  title(homes[0], "后来又变了");
  await quiet(100);
  assert.deepEqual(named(), [[61, "起好的标题"]]);
});

test("话题只是关上了：先发到外面，不忘掉它是哪段对话", async () => {
  const env = await setup();
  env.tg.say("话题里的事", { topic: 9 });
  const id = (await until(() => env.t3.sent("orchestration.launchThread")[0], "话题")).threadId;
  env.tg.failNext = (_, p) => p.message_thread_id === 9 && { error_code: 400, description: "Bad Request: TOPIC_CLOSED" };
  env.t3.thread(id, { projectId: homeProject(env), runs: [run("r1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "r1" }), said("r1", "结果在这")] });
  await env.tg.waitFor((e) => env.tg.text(e) === "结果在这");
  assert.equal(env.state().topics[9], id);
});

test("话题里刚开的对话：“开好了”还没回来，批准已经到了，也发进那个话题", async () => {
  const env = await setup();
  env.t3.launchMs = 600;
  env.tg.say("话题里的事", { topic: 55 });
  const { threadId } = await until(() => env.t3.sent("orchestration.launchThread")[0], "开着");
  env.t3.thread(threadId, { projectId: homeProject(env), runs: [run("h1", 1, "running", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" })], ...approval("command") });
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("要command"))).message_thread_id, 55);
});

test("图片直接交给 agent 时断线：不反复重来，改给路径", async () => {
  const env = await setup();
  await talk(env);
  env.t3.refuse = (type) => (type === "assets.persistChatAttachments" ? new ConnectionLost("太大了") : null);
  env.tg.sendFiles([{ data: Buffer.from("A") }], { caption: "大图" });
  const got = await until(() => dispatched(env)[0], "交过去");
  assert.ok(got.attachments.length === 0 && /files\/.*图片\.jpg/.test(got.text));
  assert.equal(env.t3.sent("assets.persistChatAttachments").length, 1);
});

test("发图时 Telegram 出错：不换成文件再发一份；只有它嫌图不合适才换", async () => {
  const env = await setup();
  const home = await talk(env);
  const { root } = repo();
  env.t3.projects[0].workspaceRoot = root;
  await env.stop();
  await env.start();
  writeFileSync(join(root, "图.png"), "x");
  env.tg.failNext = (method) => method === "sendPhoto" && { error_code: 502, description: "Bad Gateway" };
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" }), said("h1", `好了 ![图](${root}/图.png)`)] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("以下文件未能发送"));
  assert.equal(sentAs(env, "sendDocument").length, 0);
});

test("权限：T3 以后加了新的权限名，当成太高，停掉；等批准时没写在跑哪一轮，主人自己让它做的也照样问", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("new", worker(home, { runtimeMode: "以后才有的" }));
  assert.equal((await until(() => env.t3.sent("run.interrupt")[0], "停掉")).threadId, "new");
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  env.t3.thread("w", { createdBy: "agent", runtimeMode: "approval-required", status: "waiting", activeRunId: null, runs: [run("a", 1, "completed", "wm"), run("b", 2, "waiting", "mine")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("mine")], ...approval("command") });
  await env.tg.waitFor((e) => env.tg.text(e).includes("要command"));
  assert.equal(answers(env).length, 0);
});

test("/topics：只开了话题、主人自己还新建不了，算没开", async () => {
  const env = await setup();
  env.tg.topics = "只能 bot 建";
  env.tg.say("/topics");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("当前：已关闭")), "开启话题");
  await edited(env, "话题模式：已开启");
  assert.equal(env.tg.topics, true);
});

// ---- 复查里找到的 ----

test("原来那轮已经结束的提问，在 Telegram 里回答后另起的一轮：结果、汇报照样来，权限照样管", async () => {
  const env = await setup();
  const home = await talk(env);
  const ask = (id) => ({ requests: [{ id, status: "pending", responseCapability: { type: "message" } }], turnItems: [{ requestId: id, type: "user_input_request", questions: [{ id: "a", question: `${id}？`, options: [{ label: "甲" }] }] }] });
  const first = { runs: [run("h1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" })] };
  env.t3.thread(home, { projectId: homeProject(env), ...first, ...ask("qh") });
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("qh？")), "甲");
  await until(() => env.t3.sent("runtime-request.respond").length === 1, "回答");
  env.t3.thread(home, { projectId: homeProject(env), runs: [...first.runs, run("h2", 2, "completed", "async-answer:qh")], messages: [...first.messages, user("async-answer:qh", { runId: "h2" }), said("h2", "按甲做好了")] });
  await env.tg.waitFor((e) => env.tg.text(e) === "按甲做好了");

  const w = { ...worker(home), runs: [run("w1", 1, "completed", "wm")] };
  env.t3.thread("w", { ...w, ...ask("qw") });
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("qw？")), "甲");
  await until(() => env.t3.sent("runtime-request.respond").length === 2, "回答");
  const again = (n, status) => env.t3.thread("w", { ...w, runs: [...w.runs, run(`w${n}`, n, status, "async-answer:qw")], messages: [...w.messages, user("async-answer:qw"), said(`w${n}`, "接着做完了")] });
  again(2, "completed");
  await until(() => dispatched(env).some((c) => c.threadId === home && c.text.includes("接着做完了")), "汇报");
  env.bot.actions.setAccess({ id: "p1", access: "edit" });
  again(3, "running");
  assert.equal((await until(() => env.t3.sent("run.interrupt")[0], "超了权限照样停")).runId, "w3");
});

test("按“允许”时看不到现在的情况：不允许", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home, { runtimeMode: "approval-required", ...approval("command") }));
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("要command"));
  env.t3.unreadable = new RpcError("x", { message: "读不了" });
  env.tg.press(card, "允许一次");
  await until(() => env.tg.sent.some((e) => e.method === "answerCallbackQuery" && e.text?.includes("无法读取")), "说看不到");
  assert.equal(answers(env).length, 0);
  env.t3.unreadable = null;
  env.tg.press(card, "允许一次");
  await until(() => answers(env).length === 1, "看得到了就能按");
});

test("/stop 不动主人自己在 T3 里让那个会话做的事", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home));
  env.t3.thread("mine", { ...worker(home), runs: [run("m1", 1, "completed", "wm"), run("m2", 2, "running", "typed")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("typed")] });
  await until(() => env.state().workers.w && env.state().workers.mine, "认出来");
  env.tg.say("/stop");
  const m = await env.tg.waitFor((e) => env.tg.text(e).startsWith("<b>停止任务</b>"));
  assert.ok(env.tg.text(m).includes("已停止：\n• w\n") && env.tg.text(m).includes("由你在 T3 中直接发起）：\n• mine"), env.tg.text(m));
  assert.deepEqual(env.t3.sent("thread.stop").map((c) => c.threadId), ["w"]);
});

test("别的话题中途插进来接着派：批准和汇报都跟着后来的", async () => {
  const env = await setup();
  const a = await talk(env);
  env.tg.say("话题里的事", { topic: 55 });
  const b = (await until(() => env.t3.sent("orchestration.launchThread")[1], "话题")).threadId;
  const w = { createdBy: "agent", runs: [run("w1", 1, "running", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: a, runId: "w1" })] };
  env.t3.thread("w", w);
  await until(() => env.state().workers.w?.home === a, "认出来");
  const messages = [...w.messages, user("wm2", { createdBy: "agent", senderThreadId: b, runId: "w1" })];
  env.t3.thread("w", { ...w, messages });
  await until(() => env.state().workers.w.home === b, "插进来就算");
  env.t3.thread("w", { ...w, messages, ...approval("command") });
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("要command"))).message_thread_id, 55);
  env.t3.thread("w", { ...w, runs: [run("w1", 1, "completed", "wm")], messages: [...messages, said("w1", "两件都好了")] });
  assert.equal((await until(() => dispatched(env).find((c) => c.text.includes("两件都好了")), "汇报")).threadId, b);
});

test("断线期间派出去的活又开了子代理：重连后子代理也管得住", async () => {
  const env = await setup();
  const home = await talk(env);
  await env.stop();
  env.t3.thread("child", { root: "w", createdBy: "agent", runtimeMode: "full-access", runs: [run("c1", 1, "running", "cm")], messages: [user("cm", { createdBy: "agent", senderThreadId: "w" })] });
  env.t3.thread("w", worker(home));
  await env.start();
  assert.equal((await until(() => env.t3.sent("run.interrupt")[0], "停掉")).threadId, "child");
});

test("定时任务已经加好、画面没更新：旧按钮不能再按出第二个", async () => {
  const env = await setup();
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("定时任务</b>")), "从模板添加");
  const list = await edited(env, "从模板添加</b>");
  env.tg.failNext = (method) => method === "editMessageText" && { error_code: 400, description: "不行" };
  env.tg.press(list, "外部程序触发");
  await env.tg.waitFor((e) => env.tg.text(e).includes("处理失败"));
  env.tg.failNext = null;
  env.tg.press(list, "外部程序触发");
  await until(() => env.tg.sent.some((e) => e.method === "answerCallbackQuery" && e.text?.includes("失效")), "失效");
  assert.equal(env.t3.sent("scheduledTasks.upsert").length, 1);
});

test("文件没传成、正要重试时取消了授权：不再传", async () => {
  const env = await setup();
  const home = await talk(env);
  const { root } = repo();
  env.t3.projects[0].workspaceRoot = root;
  await env.stop();
  await env.start();
  writeFileSync(join(root, "图.png"), "x");
  let tries = 0;
  env.tg.failNext = (method) => /Photo|Document/.test(method) && (tries++, env.bot.actions.setProjects([]), { error_code: 502, description: "Bad Gateway" });
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" }), said("h1", `好了 ![图](${root}/图.png)`)] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("图：现在不能发了"));
  assert.equal(tries, 1);
});

test("相册一张一张慢慢到：等齐了一起交给 agent", async () => {
  const env = await setup();
  await talk(env);
  for (let i = 0; i < 3; i++) {
    env.tg.files.set(`p${i}`, Buffer.from("x"));
    env.tg.push({ message: { message_id: 700 + i, date: 1, from: { id: 7, is_bot: false }, chat: { id: 7, type: "private" }, media_group_id: "g", photo: [{ file_id: `p${i}`, file_size: 1 }], ...(i ? {} : { caption: "比较这三张" }) } });
    await quiet(500);
  }
  assert.equal((await until(() => dispatched(env)[0], "交过去")).attachments.length, 3);
  await quiet();
  assert.equal(dispatched(env).length, 1);
});

// ---- 第三轮 ----

test("开跑以后才把会话的权限调低：这一轮还按开跑时的算，项目调成只读就停", async () => {
  const env = await setup();
  const home = await talk(env);
  const w = worker(home, { runtimeMode: "approval-required", attempts: [{ id: "at", startedModes: { runtimeMode: "auto" } }] });
  w.runs[0].activeAttemptId = "at";
  env.t3.thread("w", w);
  await until(() => env.state().workers.w, "认出来");
  await quiet();
  assert.equal(env.t3.sent("run.interrupt").length, 0);
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  assert.equal((await until(() => env.t3.sent("run.interrupt")[0], "停下")).runId, "w1");
});

test("派活的那段主对话归档了：结果直接给主人，只给一遍，后面的也不耽误", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.refuse = (type) => (type === "message.dispatch" ? new RpcError("x", { message: "已归档" }) : null);
  const w = worker(home);
  env.t3.thread("w", { ...w, title: "改登录", runs: [run("w1", 1, "completed", "wm")], messages: [...w.messages, said("w1", "登录改好了")] });
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("登录改好了"));
  assert.ok(env.tg.text(m).startsWith("**改登录**"));
  await quiet(700);
  assert.equal(texts(env, "登录改好了").length, 1);
  assert.equal(dispatched(env).length, 1);
  assert.equal(env.state().workers.w.done, 1);
});

test("/stop 时断线：不等重连后再补发，照实说停止失败；排队的回答也撤掉", async () => {
  const env = await setup();
  const home = await talk(env);
  const messages = [user("tgbot:1", { runId: "h1" })];
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "running", "tgbot:1")], messages, requests: [{ id: "q", status: "pending", responseCapability: { type: "message" } }], turnItems: [{ requestId: "q", type: "user_input_request", questions: [{ id: "a", question: "哪个？", options: [{ label: "甲" }] }] }] });
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("哪个？")), "甲");
  await until(() => env.t3.sent("runtime-request.respond").length === 1, "回答");
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "running", "tgbot:1"), run("h2", 2, "queued", "async-answer:q")], messages: [...messages, user("async-answer:q")], status: "running" });
  env.t3.refuse = (type) => (type === "thread.stop" ? new ConnectionLost("断了") : null);
  env.tg.say("/stop");
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("停止失败"));
  assert.ok(env.tg.text(m).includes("已撤回排队中的消息：1 条"));
  await quiet(700);
  assert.equal(env.t3.sent("thread.stop").length, 1);
});

test("在 Telegram 里的回答被 T3 拒绝，主人改在 T3 里答：算主人自己的，结果不发", async () => {
  const env = await setup();
  const home = await talk(env);
  const first = { projectId: homeProject(env), runs: [run("h1", 1, "completed", "tgbot:1")], messages: [user("tgbot:1", { runId: "h1" })] };
  env.t3.thread(home, { ...first, requests: [{ id: "q", status: "pending", responseCapability: { type: "message" } }], turnItems: [{ requestId: "q", type: "user_input_request", questions: [{ id: "a", question: "哪个？", options: [{ label: "甲" }] }] }] });
  env.t3.refuse = (type) => (type === "runtime-request.respond" ? new RpcError("x", { message: "停用了" }) : null);
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("哪个？")), "甲");
  await edited(env, "提交失败");
  env.t3.thread(home, { ...first, runs: [...first.runs, run("h2", 2, "completed", "async-answer:q")], messages: [...first.messages, user("async-answer:q", { runId: "h2" }), said("h2", "T3 里答的")] });
  await until(() => env.state().homes[home] === 2, "看过了");
  assert.equal(texts(env, "T3 里答的").length, 0);
});

test("断线期间别的话题接着派、已经做完：留下的提问发进后来的话题", async () => {
  const env = await setup();
  const a = await talk(env);
  env.tg.say("话题里的事", { topic: 55 });
  const b = (await until(() => env.t3.sent("orchestration.launchThread")[1], "话题")).threadId;
  env.t3.thread("w", worker(a));
  await until(() => env.state().workers.w?.home === a, "认出来");
  await env.stop();
  env.t3.thread("w", { createdBy: "agent", runs: [run("w1", 1, "completed", "wm"), run("w2", 2, "completed", "wm2")], messages: [user("wm", { createdBy: "agent", senderThreadId: a }), user("wm2", { createdBy: "agent", senderThreadId: b })], requests: [{ id: "q", status: "pending", responseCapability: { type: "message" } }], turnItems: [{ requestId: "q", type: "user_input_request", questions: [{ id: "a", question: "哪个？", options: [{ label: "甲" }] }] }] });
  await env.start();
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("哪个？"))).message_thread_id, 55);
});
