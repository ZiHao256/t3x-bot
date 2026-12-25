// 不连 Telegram 也能用：在 T3 里开对话，结果、批准、进度都留在 T3。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { homeProject, quiet, repo, routine, run, said, setup, talk, task, texts, until, user, worker } from "./helpers.mjs";

const told = (env, id) => env.t3.sent("message.dispatch").filter((c) => c.threadId === id);
const posts = (env) => env.tg.sent.filter((e) => ["sendMessage", "sendDocument", "editMessageText"].includes(e.method));
/** 主人在 T3 里打字说了一句，agent 正在做，或做完了。 */
const chat = (env, id, { status = "completed", text = "好", n = 1, ...shell } = {}) =>
  env.t3.thread(id, { projectId: homeProject(env), title: "整理一下", runs: [run(`h${n}`, n, status, `hm${n}`)], messages: [user(`hm${n}`, { runId: `h${n}`, text: "整理一下" }), ...(status === "completed" ? [said(`h${n}`, text)] : [])], ...shell });
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const open = async (env) => (await env.bot.actions.newChat()).chat;

test("没连聊天软件：点一下就有一段空对话；连点、没说过话就再点，都是同一段；说过了才另开", async () => {
  const env = await setup({ channel: false });
  assert.deepEqual([env.bot.overview().state, env.bot.overview().latest, env.bot.overview().app], ["idle", null, null]);
  const [a, b] = await Promise.all([open(env), open(env)]);
  assert.equal(a, b);
  const made = env.t3.sent("thread.create");
  assert.deepEqual([made.length, made[0].projectId, made[0].title, made[0].runtimeMode, made[0].createdBy], [1, homeProject(env), "New thread", "auto", "user"]);
  assert.deepEqual([env.bot.overview().latest, env.bot.overview().own, env.bot.overview().chats.map((x) => x.title)], [a, [a], ["新对话"]]);
  env.bot.actions.setModel({ instanceId: "claudeAgent", model: "s" }); // 换了模型：空着的那段跟着换
  assert.equal(await open(env), a);
  assert.equal(env.t3.sent("thread.model-selection.set").at(-1).modelSelection.model, "s");
  chat(env, a);
  await quiet(100);
  const c = await open(env);
  assert.ok(c !== a && env.t3.sent("thread.create").length === 2);
  assert.match(readFileSync(join(env.dir, "home/AGENTS.md"), "utf8"), /主人在电脑上的 T3 里直接和你说话/);
});

test("没开成：账上不留；没连上 T3 就直说", async () => {
  const env = await setup({ channel: false });
  env.t3.refuse = (type) => (type === "thread.create" ? new RpcError("x", { message: "不行" }) : null);
  await assert.rejects(open(env), /不行/);
  assert.deepEqual([env.state().inT3, env.state().homes], [[], {}]);
  env.t3.refuse = null;
  env.t3.slow = 600;
  env.t3.drop();
  await until(() => env.bot.overview().state === "error", "断线");
  await assert.rejects(open(env), /未连接 T3/);
});

test("没连聊天软件：派出去的做完了叫醒那段对话；没授权的停掉并告诉它；只读项目照样自动拒绝；要批准的列在概况里", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  chat(env, home, { status: "running" });
  env.t3.thread("w", worker(home, { title: "修 bug" }));
  await until(() => env.state().workers.w?.home === home, "认得");
  env.t3.thread("w", worker(home, { title: "修 bug", runtimeMode: "approval-required", requests: [{ id: "q", status: "pending", kind: "command" }], turnItems: [{ requestId: "q", type: "approval_request", requestKind: "command", prompt: "ls" }] }));
  await until(() => env.bot.overview().state === "needs", "待处理");
  assert.deepEqual(env.bot.overview().needs, [{ id: "w", type: "approval", title: "demo · 修 bug", inT3: true }]);
  assert.equal(env.t3.sent("runtime-request.respond").length, 0);
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  assert.equal((await until(() => env.t3.sent("runtime-request.respond")[0], "拒绝")).decision, "decline");
  env.bot.actions.setAccess({ id: "p1", access: "run" });
  env.t3.thread("w", worker(home, { title: "修 bug", runs: [run("w1", 1, "completed", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: home, runId: "w1" }), said("w1", "修好了")] }));
  const back = await until(() => told(env, home).find((c) => c.text.startsWith("［派出去的活］")), "叫醒");
  assert.ok(back.text.includes("修好了") && back.senderThreadId === "w");
  env.t3.thread("x", worker(home, { projectId: "p2", title: "越界" }));
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "x"), "停掉");
  const note = await until(() => told(env, home).find((c) => c.text.startsWith("［程序通知］")), "告诉它");
  assert.ok(note.text.includes("未授权") && note.createdBy === "agent");
  assert.equal(posts(env).length, 0);
});

test("没连聊天软件：改好的独立副本不发卡，也不会一直报错重试；到了上限、超了时的定时任务照样停", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  const { root, tree } = repo();
  env.t3.projects[0].workspaceRoot = root;
  env.t3.emit({ kind: "project.updated", sequence: 1, project: env.t3.projects[0] });
  const w = (extra) => worker(home, { title: "改代码", worktreePath: tree, ...extra });
  env.t3.thread("w", w({ runs: [run("w1", 1, "completed", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: home, runId: "w1" }), said("w1", "改好了")] }));
  const back = await until(() => told(env, home)[0], "汇报");
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "completed", back.messageId)], messages: [user(back.messageId, { createdBy: "agent", senderThreadId: "w", runId: "h1" }), said("h1", "改好了，在那个会话里")] });
  await until(() => env.state().workers.w.done === 1 && env.state().workers.w.offer === false && env.state().workers.w.ready === null, "收尾");
  env.bot.actions.setLimits({ perDay: 1, minutes: 15 });
  assert.throws(() => env.bot.actions.setLimits({ perDay: 0, minutes: 15 }));
  env.t3.setTasks([task(env)]);
  env.t3.thread("s", routine(env, { id: "s1", status: "running", text: "", activityRunStartedAt: new Date(Date.now() - 16 * 60_000).toISOString() }));
  await until(() => env.state().unattended.runs.length === 1, "记一次");
  await env.bot.routines.patrol();
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "s"), "超时停下");
  env.t3.thread("s2", routine(env, { id: "s2", status: "running", text: "" }));
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "s2") && !env.t3.tasks[0].enabled, "到上限停下");
  assert.equal(told(env, "s").length + told(env, "s2").length + posts(env).length, 0);
});

test("连着 Telegram：T3 里开的对话什么都不发过去，也不占用那边正在聊的；/resume 接过来以后才发", async () => {
  const env = await setup();
  const tgHome = await talk(env);
  const home = await open(env);
  assert.deepEqual([env.state().current, env.state().inT3, env.bot.overview().home.id, env.bot.overview().latest], [tgHome, [home], tgHome, home]);
  const before = posts(env).length;
  const ask = { requests: [{ id: "q", status: "pending", kind: "command" }], turnItems: [{ requestId: "q", type: "approval_request", requestKind: "command", prompt: "ls" }] };
  chat(env, home);
  env.t3.thread("w", worker(home, { title: "修 bug", ...ask }));
  await until(() => env.bot.overview().needs.length === 1, "待处理");
  const report = user("tgbot:report:x", { createdBy: "agent", senderThreadId: "w", runId: "h2" });
  env.t3.thread(home, { projectId: homeProject(env), title: "整理一下", runs: [run("h1", 1, "completed", "hm1"), run("h2", 2, "completed", report.id)], messages: [user("hm1", { runId: "h1" }), said("h1", "好"), report, said("h2", "只在 T3 里说")] });
  await until(() => env.state().homes[home] === 2, "报到第二轮");
  await quiet();
  assert.equal(posts(env).length, before);
  env.tg.say("/pending");
  await env.tg.waitFor((e) => env.tg.text(e).includes("在 T3 中处理") && env.tg.text(e).includes("修 bug"));
  env.tg.say("/resume");
  env.tg.press(await env.tg.waitFor((e) => e.reply_markup && env.tg.text(e).includes("切换对话")), env.tg.sent.at(-1).reply_markup.inline_keyboard.flat().find((x) => x.text.startsWith("整理一下")).text);
  await until(() => env.state().current === home && env.state().inT3.length === 0, "接过来");
  env.t3.thread(home, { projectId: homeProject(env), title: "整理一下", runs: [run("h1", 1, "completed", "hm1"), run("h2", 2, "completed", report.id), run("h3", 3, "completed", "r3")], messages: [user("r3", { createdBy: "agent", senderThreadId: "w", runId: "h3" }), said("h3", "这句发过去")] });
  await until(() => texts(env, "这句发过去").length === 1, "发到 Telegram");
  await open(env); // 还没起名的，不露出 T3 的英文标题
  env.tg.say("/resume");
  await env.tg.waitFor((e) => e.reply_markup && JSON.stringify(e.reply_markup).includes("新对话 · "));
  assert.ok(!JSON.stringify(env.tg.sent).includes("New thread"));
});

test("在 T3 里聊的留最近 50 段；清理掉的旧对话，在 T3 里又聊起来就重新管", async () => {
  const env = await setup();
  const home = await open(env);
  chat(env, home);
  for (let i = 0; i < 12; i++) env.tg.say("/new"), env.tg.say(`第 ${i} 件`), await until(() => env.t3.sent("orchestration.launchThread").length === i + 1, "开一段");
  await quiet(100);
  assert.ok(Object.hasOwn(env.state().homes, home));
  const old = "tgbot:old";
  const past = [run("o1", 1, "completed", "tgbot:x:1")];
  const talked = [user("tgbot:x:1", { runId: "o1" }), said("o1", "以前说的")];
  env.t3.thread(old, { projectId: homeProject(env), title: "以前的", runs: past, messages: talked });
  await quiet(100);
  assert.ok(!Object.hasOwn(env.state().homes, old));
  env.t3.thread(old, { projectId: homeProject(env), title: "以前的", runs: [...past, run("o2", 2, "running", "om2")], messages: [...talked, user("om2", { runId: "o2" })] });
  await until(() => env.state().inT3.includes(old), "重新认");
  assert.equal(env.state().homes[old], 1);
  env.t3.thread("late", worker(old, { projectId: "p2" }));
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "late"), "照样拦");
  await quiet();
  assert.equal(texts(env, "以前说的").length, 0);
});

test("用 T3 自己的“新会话”在 bot 的项目里开的：聊起来就算它的，派活照样管；没在聊的、开在别的项目里的不管", async () => {
  const env = await setup({ channel: false });
  await open(env);
  const turn = (id, status, extra = {}) => env.t3.thread(id, { projectId: homeProject(env), title: id, runs: [run(`${id}1`, 1, status, `${id}m`)], messages: [user(`${id}m`, { runId: `${id}1` })], ...extra });
  turn("done", "completed", { runs: [{ ...run("done1", 1, "completed", "donem"), requestedAt: ago(25) }] });
  turn("mine", "running", { projectId: "p1" });
  turn("native", "running", { runtimeMode: "full-access" });
  await until(() => env.state().inT3.includes("native"), "认得");
  env.t3.thread("ok", worker("native"));
  env.t3.thread("bad", worker("native", { projectId: "p2" }));
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "bad") && env.state().workers.ok, "拦下没授权的");
  await until(() => told(env, "native").some((c) => c.text.startsWith("［程序通知］")), "告诉它");
  await quiet();
  assert.deepEqual([env.state().inT3.length, env.t3.sent("run.interrupt").length, env.bot.overview().own.includes("native")], [2, 1, true]);
});

test("移除 bot：T3 里的对话正在做的也停；连上聊天软件不影响 T3 里的对话，以前的结果也不补发", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  chat(env, home, { text: "以前说的" });
  await until(() => env.state().homes[home] === 1, "看过了");
  await env.bot.actions.setToken(`1:${"x".repeat(35)}`);
  assert.equal(env.bot.overview().state, "setup");
  env.tg.say(`/start ${env.state().pair.code}`);
  await env.tg.waitFor((e) => env.tg.text(e).includes("绑定成功"));
  await quiet();
  assert.deepEqual([env.state().inT3, texts(env, "以前说的").length, env.state().current], [[home], 0, null]);
  chat(env, home, { status: "running", n: 2 });
  await until(() => env.bot.overview().state === "working", "在做");
  await env.bot.actions.retire();
  assert.ok(env.t3.sent("thread.stop").some((c) => c.threadId === home));
});

test("T3 里的对话归档了：做完的结果不发到 Telegram；通知被 T3 拒绝就不再试", async () => {
  const env = await setup();
  const home = await open(env);
  chat(env, home);
  env.t3.thread("w", worker(home, { title: "修 bug" }));
  env.t3.thread("x", worker(home, { title: "越界" }));
  await until(() => env.state().workers.w && env.state().workers.x, "认得");
  const before = posts(env).length;
  let tries = 0;
  env.t3.refuse = (type) => (type === "message.dispatch" ? (tries++, new RpcError("x", { message: "归档了" })) : null);
  env.t3.thread("w", worker(home, { title: "修 bug", runs: [run("w1", 1, "completed", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: home, runId: "w1" }), said("w1", "只在 T3 里的结果")] }));
  await until(() => env.state().workers.w.done === 1, "收尾");
  tries = 0;
  env.t3.thread("x", worker(home, { title: "越界", projectId: "p2" }));
  await until(() => tries === 1, "通知一次");
  await quiet(700); // 重试间隔是 300 毫秒
  assert.deepEqual([tries, posts(env).length], [1, before]);
});

test("在 T3 里回答派出去的活的提问：接着做的那一轮照样汇报，只读照样拦", async () => {
  const env = await setup({ channel: false });
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  const home = await open(env);
  chat(env, home);
  const first = [user("wm", { createdBy: "agent", senderThreadId: home, runId: "w1" }), said("w1", "先问一句")];
  const answer = user("async-answer:q", { runId: "w2" });
  const w = (status, extra = {}) => env.t3.thread("w", worker(home, { runtimeMode: "approval-required", runs: [run("w1", 1, "completed", "wm"), run("w2", 2, status, answer.id)], messages: [...first, answer, ...(status === "completed" ? [said("w2", "最后的结果")] : [])], ...extra }));
  w("running", { requests: [{ id: "q2", status: "pending", kind: "command" }], turnItems: [{ requestId: "q2", type: "approval_request", requestKind: "command", prompt: "rm x" }] });
  assert.equal((await until(() => env.t3.sent("runtime-request.respond")[0], "拒绝")).decision, "decline");
  w("completed");
  await until(() => told(env, home).some((c) => c.text.includes("最后的结果")), "汇报第二轮");
});

test("/resume 把 T3 里的对话接到手机上：派到别的电脑的照样管；派出去的活正等着的批准也补发", async () => {
  const env = await setup({ before: (t3) => (t3.machines = [{ environmentId: "mac2", label: "书房" }]) });
  await until(() => env.bot.actions.status().machines.length, "看到电脑");
  env.bot.actions.setMachines(["mac2"]);
  const home = await open(env);
  chat(env, home, { subagents: [{ id: "s1", runId: "h1", status: "running", remoteChild: { environmentId: "mac2", label: "书房" } }] });
  env.t3.thread("w", worker(home, { title: "修 bug", requests: [{ id: "q", status: "pending", kind: "command" }], turnItems: [{ requestId: "q", type: "approval_request", requestKind: "command", prompt: "ls" }] }));
  await until(() => env.bot.overview().needs.length === 1, "待处理");
  env.tg.say("/resume");
  env.tg.press(await env.tg.waitFor((e) => e.reply_markup && env.tg.text(e).includes("切换对话")), env.tg.sent.at(-1).reply_markup.inline_keyboard.flat().find((x) => x.text.startsWith("整理一下")).text);
  await env.tg.waitFor((e) => env.tg.text(e).includes("等待批准"));
  assert.equal(env.t3.sent("thread.stop").length, 0);
  env.bot.actions.setMachines([]);
  await until(() => env.t3.sent("thread.stop").some((c) => c.threadId === home), "停掉");
});

test("第一轮很快就做完的、重新聊起来以后接着派两天前那件活的，都照样管", async () => {
  const env = await setup({ channel: false });
  await open(env);
  env.t3.thread("late", worker("quick", { projectId: "p2" })); // 派出去的比派它的先看到
  env.t3.thread("quick", { projectId: homeProject(env), runs: [{ ...run("k1", 1, "completed", "km"), requestedAt: ago(0) }], messages: [user("km", { runId: "k1" })] });
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "late"), "拦下");
  const sent = (n) => user(`om${n}`, { createdBy: "agent", senderThreadId: "quick", runId: `o${n}` });
  env.t3.thread("old", { projectId: "p1", createdBy: "agent", createdAt: ago(48), latestUserMessageAt: ago(0), runs: [{ ...run("o1", 1, "completed", "om1"), completedAt: ago(47) }, { ...run("o2", 2, "completed", "om2"), completedAt: ago(0) }], messages: [sent(1), said("o1", "前天的"), sent(2), said("o2", "今天的")] });
  await until(() => told(env, "quick").some((c) => c.text.includes("今天的")), "汇报");
  await quiet();
  assert.ok(!told(env, "quick").some((c) => c.text.includes("前天的")));
});

test("回答提问算哪一轮的，看是哪一轮问的：中间插了主人自己的一轮也不认错；/resume 前后都照样拦、照样汇报", async () => {
  const env = await setup();
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  const home = await open(env);
  chat(env, home);
  const asked = (id, runId) => ({ id: `i${id}`, type: "user_input_request", requestId: id, runId, questions: [] });
  const runs = (last, status) => [run("w1", 1, "completed", "wm"), run("w2", 2, "completed", "hand"), run("w3", 3, status, last)];
  const base = [user("wm", { createdBy: "agent", senderThreadId: home, runId: "w1" }), said("w1", "先问一句"), user("hand", { runId: "w2" }), said("w2", "主人自己问的")];
  const w = (id, last, from, status, extra = {}) => env.t3.thread(id, worker(home, { title: id, runtimeMode: "approval-required", runs: runs(last, status), messages: [...base, user(last, { runId: "w3" }), ...(status === "completed" ? [said("w3", `${id} 的结果`)] : [])], turnItems: [asked(last.slice(13), from), ...(extra.items ?? [])], ...extra }));
  w("job", "async-answer:q1", "w1", "running");
  await until(() => env.state().workers.job, "认得");
  env.tg.say("/resume");
  env.tg.press(await env.tg.waitFor((e) => e.reply_markup && env.tg.text(e).includes("切换对话")), env.tg.sent.at(-1).reply_markup.inline_keyboard.flat().find((x) => x.text.startsWith("整理一下")).text);
  await until(() => env.state().inT3.length === 0, "接过来");
  w("job", "async-answer:q1", "w1", "running", { requests: [{ id: "a1", status: "pending", kind: "command" }], items: [{ requestId: "a1", type: "approval_request", requestKind: "command", prompt: "rm x" }] });
  assert.equal((await until(() => env.t3.sent("runtime-request.respond")[0], "拒绝")).decision, "decline");
  w("job", "async-answer:q1", "w1", "completed");
  await until(() => told(env, home).some((c) => c.text.includes("job 的结果")), "汇报");
  w("mine", "async-answer:q2", "w2", "completed"); // 这一问是主人自己那轮问的
  await until(() => env.state().workers.mine?.done === 3, "看过了");
  assert.ok(!told(env, home).some((c) => c.text.includes("mine 的结果")));
});

test("手机上开的旧对话，清理后在 T3 里又聊起来：主人自己派到别的电脑的不停；手机上再回复它，等着的批准和结果都回到原来的话题；没交成就还留在 T3", async () => {
  const env = await setup();
  env.tg.say("头一件", { topic: 55 });
  const home = (await until(() => env.t3.sent("orchestration.launchThread")[0], "开主对话")).threadId;
  const past = [run("o1", 1, "completed", "tgbot:x:1")];
  const first = [user("tgbot:x:1", { runId: "o1", text: "头一件" }), said("o1", "头一件好了")];
  const old = (runs, messages, extra) => env.t3.thread(home, { projectId: homeProject(env), title: "头一件", runs: [...past, ...runs], messages: [...first, ...messages], ...extra });
  old([], []);
  const note = await env.tg.waitFor((e) => env.tg.text(e).includes("头一件好了"));
  old([{ ...run("o2", 2, "completed", "om2"), requestedAt: ago(1) }], [user("om2", { runId: "o2" })], { latestRunCompletedAt: ago(1) });
  await until(() => env.state().homes[home] === 2, "看过了");
  env.tg.say("/new", { topic: 55 });
  for (let i = 0; i < 11; i++) env.tg.say("/new"), env.tg.say(`第 ${i} 件`), await until(() => env.t3.sent("orchestration.launchThread").length === i + 2, "开一段");
  await until(() => !Object.hasOwn(env.state().homes, home), "清理了");
  old([{ ...run("o2", 2, "completed", "om2"), requestedAt: ago(1) }, { ...run("o3", 3, "running", "om3"), requestedAt: ago(0) }], [user("om2", { runId: "o2" }), user("om3", { runId: "o3" })], { subagents: [{ id: "s1", runId: "o3", status: "running", remoteChild: { environmentId: "mac2", label: "书房" } }] });
  await until(() => env.state().inT3.includes(home), "重新认");
  await quiet();
  assert.equal(env.t3.sent("thread.stop").length, 0);
  env.t3.thread("w", worker(home, { title: "等批准", requests: [{ id: "a1", status: "pending", kind: "command" }], turnItems: [{ requestId: "a1", type: "approval_request", requestKind: "command", prompt: "ls -a" }] }));
  await until(() => env.state().workers.w, "认得派出去的");
  const reply = (text) => env.tg.say(text, { reply: note.message_id, quoted: "头一件好了", topic: 55 });
  env.t3.refuse = (type) => (type === "message.dispatch" ? new RpcError("x", { message: "归档了" }) : null);
  reply("没交成的");
  await env.tg.waitFor((e) => env.tg.text(e).includes("处理失败"));
  env.t3.refuse = null;
  assert.deepEqual([env.state().inT3, texts(env, "ls -a").length], [[home], 0]);
  // T3 已经做完了，“收到了”还没回来就断了线：结果先到，也要发到手机
  env.t3.during = async (_method, p) => {
    if (p.type !== "message.dispatch" || p.threadId !== home) return;
    env.t3.during = null;
    old([{ ...run("o3", 3, "completed", "om3"), requestedAt: ago(0) }, run("o4", 4, "completed", p.messageId)], [user("om3", { runId: "o3" }), user(p.messageId, { runId: "o4" }), said("o4", "抢先到的")]);
    await until(() => env.state().homes[home] === 4, "看过了");
    throw new ConnectionLost("断了");
  };
  reply("接着说");
  const sent = await until(() => told(env, home).find((c) => c.text.includes("接着说")), "交给它");
  assert.equal(texts(env, "抢先到的").at(-1)?.message_thread_id, 55);
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("ls -a"))).message_thread_id, 55);
  await until(() => !env.state().inT3.length, "改到手机上");
  reply("再说一句");
  const next = await until(() => told(env, home).find((c) => c.text.includes("再说一句")), "再交给它");
  old([{ ...run("o3", 3, "completed", "om3"), requestedAt: ago(0) }, run("o4", 4, "completed", sent.messageId), run("o5", 5, "completed", next.messageId)], [user("om3", { runId: "o3" }), user(sent.messageId, { runId: "o4" }), user(next.messageId, { runId: "o5" }), said("o5", "回到手机上")]);
  assert.equal((await env.tg.waitFor((e) => env.tg.text(e).includes("回到手机上"))).message_thread_id, 55);
});

test("清理掉的对话派过的活，另一段对话接着派：跟着现在这段管；别的 agent 开的会话不认", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  chat(env, home);
  const by = (id, from, n) => user(id, { createdBy: "agent", senderThreadId: from, runId: `r${n}` });
  const put = (id, from, extra = []) => env.t3.thread(id, { projectId: "p2", createdBy: "agent", createdAt: ago(48), runs: [{ ...run(`${id}1`, 1, "completed", `${id}a`), completedAt: ago(47) }, ...extra.map((_, i) => run(`${id}${i + 2}`, i + 2, "running", `${id}b`))], messages: [by(`${id}a`, from, 1), ...extra] });
  put("kept", "tgbot:gone"), put("other", "someone");
  await quiet(100);
  put("kept", "tgbot:gone", [by("keptb", home, 2)]), put("other", "someone", [by("otherb", home, 2)]);
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "kept"), "拦下");
  assert.equal(env.state().workers.kept.home, home);
  await quiet();
  assert.ok(!env.state().workers.other && !env.t3.sent("run.interrupt").some((c) => c.threadId === "other"));
});

test("bot 没开着时聊过的，最后一轮是 T3 自己叫起来的也认；T3 自己压缩的不算聊过；汇报过的不再汇报一遍", async () => {
  const env = await setup({ channel: false });
  await open(env);
  const messages = [user("m1", { runId: "a1" }), user("sys", { createdBy: "agent", runId: "a2" }), user("tgbot:report:w1", { createdBy: "agent", senderThreadId: "w", runId: "a2" })];
  env.t3.thread("w", worker("away", { runs: [{ ...run("w1", 1, "completed", "wm"), completedAt: ago(1) }], messages: [user("wm", { createdBy: "agent", senderThreadId: "away", runId: "w1" }), said("w1", "早说过了")] }));
  env.t3.thread("away", { projectId: homeProject(env), runs: [{ ...run("a1", 1, "completed", "m1"), requestedAt: ago(2) }, { ...run("a2", 2, "completed", "sys"), requestedAt: ago(1) }], messages });
  await until(() => env.state().inT3.includes("away") && env.state().workers.w, "都认得");
  env.t3.thread("tgbot:packed", { projectId: homeProject(env), runs: [run("c1", 1, "completed", "tgbot:x:9"), { ...run("c2", 2, "completed", "auto"), requestedAt: ago(1) }], messages: [user("tgbot:x:9", { runId: "c1" }), user("auto", { createdBy: "agent", text: "/compact", runId: "c2" })] });
  await quiet();
  assert.deepEqual([told(env, "away").length, env.state().workers.w.done, env.state().workers.w.report ?? null, env.state().inT3.includes("tgbot:packed")], [0, 1, null, false]);
});

test("收到消息以后换了一个 bot：旧消息不当成新 bot 的派出去", async () => {
  const env = await setup();
  await talk(env);
  env.t3.slow = 400;
  env.t3.drop();
  await until(() => env.bot.overview().state === "error", "断线");
  env.tg.say("旧的那句");
  await quiet(100);
  await env.bot.actions.setToken(`2:${"y".repeat(35)}`);
  env.tg.say(`/start ${env.state().pair.code}`);
  await until(() => env.state().owner, "绑定");
  await until(() => env.bot.overview().state !== "error", "连上了");
  await quiet();
  assert.ok(!env.t3.sent("message.dispatch").some((c) => c.text.includes("旧的那句")));
});

test("空对话挪到了别的项目：再点就另开，不在那个项目里跑", async () => {
  const env = await setup({ channel: false });
  const a = await open(env);
  env.t3.thread(a, { projectId: "p1", title: "New thread" });
  await quiet(50);
  assert.notEqual(await open(env), a);
});

test("全新的 T3：没选过模型、也没聊过，在 T3 和手机上都照样能开；一个能用的都没有才报错", async () => {
  const phone = await setup();
  phone.bot.actions.setModel(null);
  await talk(phone);
  assert.equal(phone.t3.sent("orchestration.launchThread")[0].modelSelection.model, "m");
  const env = await setup({ channel: false });
  env.bot.actions.setModel(null);
  await open(env);
  assert.deepEqual(env.t3.sent("thread.create")[0].modelSelection, { instanceId: "claudeAgent", model: "m" });
  const none = await setup({ channel: false, before: (t3) => (t3.providers = []) });
  none.bot.actions.setModel(null);
  await assert.rejects(open(none), /选择/);
});

test("只改一个上限，不带回另一个的旧值；边干边问的提问不耽误超时停下", async () => {
  const env = await setup({ channel: false });
  await open(env);
  env.bot.actions.setLimits({ perDay: 5 });
  assert.deepEqual(env.bot.actions.setLimits({ minutes: 15 }).limits, { perDay: 5, minutes: 15 });
  env.t3.setTasks([task(env)]);
  const long = (id, blocking) => env.t3.thread(id, routine(env, { id: `${id}1`, status: "running", text: "", requests: [{ id: `${id}q`, status: "pending", kind: "user_input", blocking }], activityRunStartedAt: new Date(Date.now() - 16 * 60_000).toISOString() }));
  long("a", false), long("b", true);
  await until(() => env.state().unattended.runs.length === 2, "都认得");
  await env.bot.routines.patrol();
  await until(() => env.t3.sent("run.interrupt").length, "停下");
  assert.deepEqual(env.t3.sent("run.interrupt").map((c) => c.threadId), ["a"]);
});

test("说明跟着渠道变：没绑定、断开以后写的是在 T3 里说话；中途换了聊天软件，旧消息的编号不带过去", async () => {
  const env = await setup({ paired: false });
  const rules = () => readFileSync(join(env.dir, "home/AGENTS.md"), "utf8");
  assert.match(rules(), /在电脑上的 T3 里直接/);
  env.tg.say(`/start ${env.state().pair.code}`);
  await env.tg.waitFor((e) => env.tg.text(e).includes("绑定成功"));
  assert.match(rules(), /手机上的 Telegram/);
  env.t3.launchMs = 300;
  env.tg.say("做到一半");
  await until(() => env.t3.sent("orchestration.launchThread").length, "正在开");
  env.bot.actions.removeToken();
  assert.match(rules(), /在电脑上的 T3 里直接/);
  await quiet(600);
  assert.deepEqual([env.state().offset, env.bot.overview().home], [0, null]);
});
