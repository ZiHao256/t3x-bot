// 几个 bot 互相交活：两个 bot 连着同一个假的 T3。
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPeers } from "../src/peers.mjs";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { writePeers } from "../src/store.mjs";
import { homeProject, labels, quiet, run, said, setup, talk, task, texts, until, user } from "./helpers.mjs";

/** 第一个 bot（代码）和后加的“写作”；`allow` 是谁能交给谁。 */
async function two(allow = { "": ["写作"] }, options = {}) {
  const a = await setup({ projects: ["p1"] });
  const b = await setup({ root: a.dir, name: "写作", t3: a.t3, projects: ["p2"], ...options });
  const link = async (next) => {
    writePeers(a.dir, next);
    a.bot.actions.peersChanged(), b.bot.actions.peersChanged();
    await until(() => !Object.values(next).flat().includes("写作") || homeProject(b), "写作的项目建好");
    await quiet(50);
  };
  await link(allow);
  const home = await talk(a, "写篇文章");
  const t3 = a.t3;
  /** 主对话把活交到写作那边：T3 里多了一段会话。 */
  const hand = (id = "job", extra = {}) => t3.thread(id, { projectId: homeProject(b), createdBy: "agent", title: "写文章", runs: [run(`${id}1`, 1, "running", `${id}m`)], messages: [user(`${id}m`, { createdBy: "agent", senderThreadId: home, runId: `${id}1` })], ...extra });
  const told = (id) => t3.sent("message.dispatch").filter((c) => c.threadId === id);
  return { a, b, t3, home, hand, told, link };
}
const done = (id, text) => ({ runs: [run(`${id}1`, 1, "completed", `${id}m`)], text });

test("交活：说明里写上能交给谁；接活的那边做完，结果只送回交活的对话，不在自己的聊天里重复", async () => {
  const { a, b, t3, home, hand, told } = await two();
  const rules = readFileSync(join(a.dir, "home/AGENTS.md"), "utf8");
  assert.ok(rules.includes("交给别的 bot") && rules.includes(homeProject(b)) && !readFileSync(join(b.dir, "home/AGENTS.md"), "utf8").includes("## 交给别的 bot"));
  hand();
  await until(() => b.state().handed.job, "接下");
  assert.equal(a.state().workers.job.peer, "写作");
  await quiet();
  assert.equal(t3.sent("run.interrupt").length + t3.sent("thread.stop").length, 0);
  // 写作自己又派了一件到它的项目：交活的那边不能当成越界停掉
  t3.thread("sub", { projectId: "p2", createdBy: "agent", title: "查资料", runs: [run("s1", 1, "running", "sm")], messages: [user("sm", { createdBy: "agent", senderThreadId: "job", runId: "s1" })] });
  await until(() => b.state().workers.sub?.home === "job" && a.state().workers.sub, "两边都认得");
  hand("job", { runs: [run("job1", 1, "completed", "jobm")], messages: [user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" }), said("job1", "派出去查资料了")] });
  await quiet();
  assert.equal(told(home).length, 0); // 它派的还没回来，先不说
  t3.thread("sub", { projectId: "p2", createdBy: "agent", title: "查资料", runs: [run("s1", 1, "completed", "sm")], messages: [user("sm", { createdBy: "agent", senderThreadId: "job", runId: "s1" }), said("s1", "资料")] });
  const report = await until(() => told("job")[0], "写作的活汇报给写作");
  assert.equal(told(home).length, 0);
  hand("job", { runs: [run("job1", 1, "completed", "jobm"), run("job2", 2, "completed", report.messageId)], messages: [user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" }), said("job1", "派出去查资料了"), user(report.messageId, { createdBy: "agent", senderThreadId: "sub", runId: "job2" }), said("job2", "文章写好了")] });
  const back = await until(() => told(home)[0], "送回去");
  assert.ok(back.text.startsWith("［别的 bot 交回的活］") && back.text.includes("文章写好了") && back.senderThreadId === "job");
  await quiet();
  assert.equal(told(home).length, 1);
  assert.equal(texts(b, "文章写好了").length + t3.sent("run.interrupt").length + t3.sent("thread.stop").length, 0);
});

test("交活：在 T3 里交的，那段对话归档了，结果不发到接活那个 bot 的手机上", async () => {
  const { a, b, t3 } = await two();
  const { chat } = await a.bot.actions.newChat();
  t3.thread(chat, { projectId: homeProject(a), runs: [run("h1", 1, "completed", "hm")], messages: [user("hm", { runId: "h1" })] });
  const job = (status, extra = []) => t3.thread("local", { projectId: homeProject(b), createdBy: "agent", title: "写文章", runs: [run("l1", 1, status, "lm")], messages: [user("lm", { createdBy: "agent", senderThreadId: chat, runId: "l1" }), ...extra] });
  job("running");
  await until(() => b.state().handed.local, "接下");
  t3.refuse = (type) => (type === "message.dispatch" ? new RpcError("x", { message: "归档了" }) : null);
  job("completed", [said("l1", "只在 T3 里看")]);
  await until(() => b.state().homes.local === 1, "收尾");
  t3.refuse = null;
  await quiet();
  assert.equal(texts(b, "只在 T3 里看").length + texts(a, "只在 T3 里看").length, 0);
});

test("交活：在 T3 里交的，又转交了一道，送不回去时也不发到最后那个 bot 的手机上", async () => {
  const { a, b, t3, link } = await two();
  const c = await setup({ root: a.dir, name: "画图", t3, projects: ["p2"] });
  await link({ "": ["写作"], 写作: ["画图"] });
  c.bot.actions.peersChanged();
  c.tg.say("你好"); // 用过了，T3 里有它的项目
  await until(() => homeProject(c), "画图的项目");
  const { chat } = await a.bot.actions.newChat();
  t3.thread(chat, { projectId: homeProject(a), runs: [run("h1", 1, "completed", "hm")], messages: [user("hm", { runId: "h1" })] });
  const pass = (id, env, from, status, extra = []) => t3.thread(id, { projectId: homeProject(env), createdBy: "agent", title: id, runs: [run(`${id}1`, 1, status, `${id}m`)], messages: [user(`${id}m`, { createdBy: "agent", senderThreadId: from, runId: `${id}1` }), ...extra] });
  pass("mid", b, chat, "running");
  await until(() => b.state().handed.mid, "写作接下");
  pass("end", c, "mid", "running");
  await until(() => c.state().handed.end, "画图接下");
  const leaf = (status, extra = []) => t3.thread("leaf", { projectId: "p2", createdBy: "agent", title: "画一张", runs: [run("leaf1", 1, status, "leafm")], messages: [user("leafm", { createdBy: "agent", senderThreadId: "end", runId: "leaf1" }), ...extra] });
  leaf("running"); // 画图自己又派了一件
  await until(() => c.state().workers.leaf, "认得它派的");
  t3.refuse = (type) => (type === "message.dispatch" ? new RpcError("x", { message: "归档了" }) : null);
  leaf("completed", [said("leaf1", "只在 T3 里看")]);
  await until(() => c.state().workers.leaf.done === 1, "它派的收尾");
  pass("end", c, "mid", "completed", [said("end1", "只在 T3 里看")]);
  await until(() => c.state().homes.end === 1, "收尾");
  t3.refuse = null;
  await quiet();
  assert.equal([a, b, c].flatMap((x) => texts(x, "只在 T3 里看")).length, 0);
});

test("交活：没让交的，照没授权的项目停掉；中途取消的也停，连它接着派的", async () => {
  const { a, b, t3, home, hand, told, link } = await two({});
  b.tg.say("你好"); // 写作用过了，T3 里有它的项目
  await until(() => homeProject(b), "写作的项目");
  hand();
  await until(() => t3.sent("run.interrupt").some((c) => c.threadId === "job"), "停掉");
  assert.ok(!b.state().handed.job);
  await link({ "": ["写作"] });
  hand("job2");
  await until(() => a.state().workers.job2?.peer === "写作" && b.state().handed.job2, "接下");
  t3.thread("sub2", { projectId: "p2", createdBy: "agent", runs: [run("s1", 1, "running", "sm")], messages: [user("sm", { createdBy: "agent", senderThreadId: "job2", runId: "s1" })] });
  await until(() => a.state().workers.sub2?.peer === "写作", "也记着");
  await link({});
  await until(() => ["job2", "sub2"].every((id) => t3.sent("thread.stop").some((c) => c.threadId === id)), "都停掉");
  await quiet();
  assert.equal(told(home).length, 0);
});

test("交活：不能交回给经手过的；外面的内容叫起来的、权限太高的不接，都说明原因", async () => {
  const { a, b, t3, home, hand, told } = await two({ "": ["写作"], 写作: [""] });
  hand();
  await until(() => b.state().handed.job, "接下");
  t3.thread("back", { projectId: homeProject(a), createdBy: "agent", title: "你来写", runs: [run("k1", 1, "running", "km")], messages: [user("km", { createdBy: "agent", senderThreadId: "job", runId: "k1" })] });
  await until(() => t3.sent("run.interrupt").some((c) => c.threadId === "back"), "停掉");
  assert.ok((await until(() => told("job")[0], "告诉它")).text.includes("经手过"));
  hand("high", { runtimeMode: "full-access" });
  assert.ok((await until(() => told(home).find((c) => c.text.includes("没接")), "告诉它")).text.includes("权限太高"));
  // webhook 叫起来的那段
  t3.setTasks([task(a, { id: "hook", schedule: { type: "webhook" } })]);
  t3.thread("outer", { projectId: homeProject(a), runs: [run("o1", 1, "running", "om")], messages: [user("om", { scheduledTaskId: "hook", runId: "o1" })] });
  hand("sneaky", { messages: [user("sneakym", { createdBy: "agent", senderThreadId: "outer", runId: "sneaky1" })] });
  assert.ok((await until(() => told("outer")[0], "告诉它")).text.includes("外面的内容"));
  assert.ok(["high", "sneaky"].every((id) => t3.sent("run.interrupt").some((c) => c.threadId === id)));
});

test("交活：接活的没连聊天软件也接，要批准的在 T3 里处理；连着的只在接活的那边问；交活的那边发 /stop 停得到", async () => {
  const lone = await two({ "": ["写作"] }, { paired: false });
  const ask = { requests: [{ id: "q0", status: "pending", kind: "command" }], turnItems: [{ type: "approval_request", requestId: "q0", requestKind: "command", prompt: "npm test" }] };
  lone.hand("job", ask);
  await until(() => lone.b.bot.overview().needs.length, "等着批准");
  assert.deepEqual(lone.b.bot.overview().needs, [{ id: "job", type: "approval", title: "写文章", inT3: true }]);
  lone.hand("job", { runs: [run("job1", 1, "completed", "jobm")], messages: [user("jobm", { createdBy: "agent", senderThreadId: lone.home, runId: "job1" }), said("job1", "写好了")] });
  assert.ok((await until(() => lone.told(lone.home)[0], "送回")).text.includes("写好了"));
  assert.deepEqual([lone.b.tg.sent.filter((e) => e.method === "sendMessage").length, lone.b.bot.overview().needs], [0, []]);
  const { a, b, t3, home, hand } = await two();
  hand("job", { requests: [{ id: "q1", status: "pending" }], turnItems: [{ type: "approval_request", requestId: "q1", requestKind: "command", prompt: "npm test" }] });
  await b.tg.waitFor((e) => b.tg.text(e).includes("等待批准"));
  await quiet();
  assert.equal(texts(a, "等待批准").length, 0);
  a.tg.say("/stop");
  await until(() => t3.sent("thread.stop").some((c) => c.threadId === "job"), "停下");
  assert.ok(a.state().workers.job.home === home);
});

test("交活：算进接活那边没人看着的次数和时长；它自己派的活回来汇报不算", async () => {
  const { a, b, t3, home, hand } = await two();
  b.bot.actions.setModel({ instanceId: "claudeAgent", model: "m" });
  b.tg.say("/tasks");
  b.tg.press(await b.tg.waitFor((e) => b.tg.text(e).includes("定时") && labels(e).includes("调整上限")), "调整上限");
  b.tg.press(await b.tg.waitFor((e) => e.reply_markup && labels(e).includes("每天 5 次")), "每天 5 次");
  await until(() => b.state().limits.perDay === 5, "改好上限");
  hand("job", { activityRunStartedAt: new Date(Date.now() - 61 * 60_000).toISOString() });
  await until(() => b.state().unattended.runs.length === 1, "记一次");
  await quiet();
  await b.bot.routines.patrol();
  await until(() => t3.sent("run.interrupt").some((c) => c.threadId === "job"), "超时停下");
  t3.thread("sub", { projectId: "p2", createdBy: "agent", runs: [run("s1", 1, "completed", "sm")], messages: [user("sm", { createdBy: "agent", senderThreadId: "job", runId: "s1" })] });
  hand("job", { runs: [run("job1", 1, "completed", "jobm"), run("job2", 2, "running", "r")], messages: [user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" }), user("r", { createdBy: "agent", senderThreadId: "sub", runId: "job2" })] });
  await quiet();
  assert.equal(b.state().unattended.runs.length, 1);
  for (let i = 0; i < 5; i++) hand(`n${i}`);
  await until(() => t3.sent("run.interrupt").some((c) => c.threadId === "n4"), "第六件停掉");
  assert.ok(!t3.sent("run.interrupt").some((c) => c.threadId === "n3"));
  assert.equal(a.state().unattended.runs.length, 0);
});

test("交活：开跑时的权限太高也不接；后来调高的停掉", async () => {
  const { b, t3, hand, told, home } = await two();
  const at = (mode) => ({ attempts: [{ id: "at", startedModes: { runtimeMode: mode } }] });
  hand("sly", { ...at("full-access"), runs: [{ ...run("sly1", 1, "running", "slym"), activeAttemptId: "at" }] });
  assert.ok((await until(() => told(home)[0], "告诉它")).text.includes("权限太高"));
  hand("job");
  await until(() => b.state().handed.job, "接下");
  hand("job", { runtimeMode: "full-access" });
  await until(() => t3.sent("run.interrupt").some((c) => c.threadId === "job"), "停掉");
});

test("交活：关掉开关时，主人自己在 T3 里接着做的不停；派到别的电脑还没完的要停", async () => {
  const { a, b, t3, home, hand, link } = await two();
  const first = user("job1m", { createdBy: "agent", senderThreadId: home, runId: "job1" });
  const over = { runs: [run("job1", 1, "completed", "job1m")], messages: [first] };
  hand("job", { runs: [...over.runs, run("job2", 2, "running", "me")], messages: [first, user("me", { runId: "job2" })] });
  hand("far", { ...over, runningSubagentCount: 1, subagents: [{ id: "x", runId: "job1", status: "running", remoteChild: { environmentId: "e", label: "别处" } }] });
  await until(() => ["job", "far"].every((id) => a.state().workers[id] && b.state().handed[id]), "都认得");
  await link({});
  await until(() => t3.sent("thread.stop").some((c) => c.threadId === "far" && c.reason.includes("不让交给")), "停下远处的");
  await quiet();
  assert.ok(!t3.sent("thread.stop").some((c) => c.threadId === "job"));
});

test("交活：/stop 连排着队的一起撤；换一段对话往同一段会话里派的不接，要另开一段", async () => {
  const { a, b, t3, home, hand, told } = await two();
  const first = user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" });
  hand("job", { runs: [run("job1", 1, "completed", "jobm"), run("job2", 2, "queued", "again")], messages: [first, user("again", { createdBy: "agent", senderThreadId: home })] });
  await until(() => a.state().workers.job && b.state().handed.job, "两边都认得");
  a.tg.say("/stop");
  assert.equal((await until(() => t3.sent("queued-run.cancel")[0], "撤掉")).runId, "job2");
  a.tg.say("/new");
  await a.tg.waitFor((e) => a.tg.text(e).includes("已新建对话"));
  a.tg.say("接着写");
  const next = await until(() => t3.sent("orchestration.launchThread").map((c) => c.threadId).find((id) => id !== home && Object.hasOwn(a.state().homes, id)), "新对话");
  const had = told(home).length;
  hand("job", { runs: [run("job1", 1, "completed", "jobm"), run("job3", 3, "completed", "more")], messages: [first, user("more", { createdBy: "agent", senderThreadId: next, runId: "job3" }), said("job3", "续好了")] });
  assert.ok((await until(() => told(next)[0], "说明原因")).text.includes("另开一段会话"));
  await quiet();
  assert.ok(!told(next).some((c) => c.text.includes("续好了")));
  assert.equal(told(home).length, had);
  assert.equal(a.state().workers.job.home, home);
});

test("交活：它派出去的活先推来也认得；接活时正好在清理旧对话，结果照样送对", async () => {
  const { b, t3, home, hand, told } = await two();
  const talks = (n) => until(() => Object.keys(b.state().homes).length === n && t3.sent("orchestration.launchThread").length === n + 1, "写作的对话");
  b.tg.say("/help"); // 两个假 bot 同名，消息编号也从头编：错开一个，免得被当成同一条
  b.tg.say("你好");
  await talks(1);
  t3.thread("sub", { projectId: "p2", createdBy: "agent", runs: [run("s1", 1, "running", "sm")], messages: [user("sm", { createdBy: "agent", senderThreadId: "job", runId: "s1" })] });
  await quiet();
  hand("job", { runs: [run("job1", 1, "completed", "jobm")], messages: [user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" }), said("job1", "写好了")] });
  await until(() => b.state().workers.sub?.home === "job", "认得");
  t3.thread("sub", { projectId: "p2", createdBy: "agent", runs: [run("s1", 1, "completed", "sm")], messages: [user("sm", { createdBy: "agent", senderThreadId: "job", runId: "s1" }), said("s1", "资料")] });
  await until(() => told("job")[0], "汇报给写作");
  b.tg.say("/new");
  b.tg.say("再开一段"); // 开好后要清理旧的，正好这时又交来一件
  await until(() => t3.sent("orchestration.launchThread").length === 3, "又开了一段");
  hand("j2", { runs: [run("j21", 1, "completed", "j2m")], messages: [user("j2m", { createdBy: "agent", senderThreadId: home, runId: "j21" }), said("j21", "第二篇")] });
  await until(() => told(home).some((c) => c.text.includes("第二篇")), "送回");
  assert.equal(texts(b, "第二篇").length, 0);
});

test("交活：在接活那边答过提问，交活的那边照样停得到", async () => {
  const { a, b, t3, home, hand } = await two();
  const first = user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" });
  hand("job", { runs: [run("job1", 1, "completed", "jobm"), run("job2", 2, "running", "async-answer:q1")], messages: [first, user("async-answer:q1", { runId: "job2" })] });
  await until(() => a.state().workers.job && b.state().handed.job, "两边都认得");
  a.tg.say("/stop");
  await until(() => t3.sent("thread.stop").some((c) => c.threadId === "job"), "停下");
});

test("交活：接活的又交给第三个，那边的结果没回来就先不往回送", async () => {
  const { a, b, t3, home, hand, told, link } = await two();
  const c = await setup({ root: a.dir, name: "画图", t3 });
  await link({ "": ["写作"], 写作: ["画图"] });
  c.bot.actions.peersChanged();
  await until(() => homeProject(c), "画图的项目");
  hand("job", { status: "running" });
  await until(() => b.state().handed.job, "接下");
  t3.thread("pic", { projectId: homeProject(c), createdBy: "agent", runs: [run("c1", 1, "completed", "cm")], messages: [user("cm", { createdBy: "agent", senderThreadId: "job", runId: "c1" }), said("c1", "画好了")] });
  const back = await until(() => told("job")[0], "画图送回");
  const mine = [user("jobm", { createdBy: "agent", senderThreadId: home, runId: "job1" }), said("job1", "交给画图了")];
  hand("job", { runs: [run("job1", 1, "completed", "jobm")], messages: mine }); // 画图的话还没写进来
  await quiet();
  assert.equal(told(home).length, 0);
  hand("job", { runs: [run("job1", 1, "completed", "jobm"), run("job2", 2, "completed", back.messageId)], messages: [...mine, user(back.messageId, { createdBy: "agent", senderThreadId: "pic", runId: "job2" }), said("job2", "图也好了")] });
  assert.ok((await until(() => told(home)[0], "送回")).text.includes("图也好了"));
  await quiet();
  assert.equal(told(home).length, 1);
});

test("交活：刚打开开关，正在聊的那段也知道能交给谁；接活的重启后自己建好项目；交活的移除了就直接给主人", async () => {
  const { a, b, t3, hand, told, home, link } = await two({});
  await link({});
  writePeers(a.dir, { "": ["写作"] });
  await b.stop();
  await b.start();
  await until(() => homeProject(b), "写作的项目");
  a.bot.actions.peersChanged();
  t3.thread(home, { projectId: homeProject(a), runs: [] });
  a.tg.say("让写作来写");
  assert.ok((await until(() => told(home)[0], "交给主对话")).text.includes(`写作：projectId \`${homeProject(b)}\``));
  const c = await setup({ root: a.dir, name: "临时", t3 });
  writePeers(a.dir, { 临时: ["写作"] });
  c.tg.say("/help"), c.tg.say("/help"), c.tg.say("/help");
  c.tg.say("你好");
  const from = await until(() => Object.keys(c.state().homes)[0], "临时的对话");
  const job = (status, more = []) => hand("job", { runs: [run("job1", 1, status, "jobm")], messages: [user("jobm", { createdBy: "agent", senderThreadId: from, runId: "job1" }), ...more] });
  job("running");
  await until(() => b.state().handed.job?.by === "临时", "接下");
  await c.stop();
  renameSync(c.dir, join(a.dir, "bots", ".removed-1-临时"));
  job("completed", [said("job1", "写好了")]);
  await b.tg.waitFor((e) => b.tg.text(e).includes("写好了") && b.tg.text(e).includes("结果如下"));
  assert.equal(told(from).filter((x) => x.text.includes("写好了")).length, 0);
});

/** 会话里的一轮：谁叫的、什么状态、说了什么。 */
const turn = (id, ordinal, status, sender, text) => ({ run: run(id, ordinal, status, `${id}m`), said: [user(`${id}m`, { runId: id, ...(sender ? { createdBy: "agent", senderThreadId: sender } : {}) }), ...(text ? [said(id, text)] : [])] });
const put = (t3, id, projectId, turns, extra = {}) => t3.thread(id, { projectId, createdBy: "agent", title: id, runs: turns.map((t) => t.run), messages: turns.flatMap((t) => t.said), ...extra });

test("交活：第三个 bot 又派给自己的项目，最后的结果照样一路送回来，前面说过的一起带上", async () => {
  const { a, b, t3, home, told, link } = await two();
  const c = await setup({ root: a.dir, name: "画图", t3, projects: ["p2"] });
  await link({ "": ["写作"], 写作: ["画图"] });
  c.bot.actions.peersChanged();
  await until(() => homeProject(c), "画图的项目");
  const reply = (id, n, from, text) => ({ run: run(`${id}-${n}`, n, "completed", told(id).at(-1).messageId), said: [user(told(id).at(-1).messageId, { runId: `${id}-${n}`, createdBy: "agent", senderThreadId: from }), said(`${id}-${n}`, text)] });
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "写作接下");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "running", "job")]);
  await until(() => c.state().handed.pic, "画图接下");
  put(t3, "deep", "p2", [turn("d1", 1, "running", "pic")]);
  await until(() => b.state().workers.deep?.via === "pic" && c.state().workers.deep, "都认得");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "completed", "job", "派出去了")]);
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "文字写好了，图交给画图")]);
  put(t3, "deep", "p2", [turn("d1", 1, "completed", "pic", "线稿")]);
  await until(() => told("pic")[0], "汇报给画图");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "completed", "job", "派出去了"), reply("pic", 2, "deep", "图好了")]);
  await until(() => told("job")[0], "画图送回写作");
  assert.equal(told(home).length, 0);
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "文字写好了，图交给画图"), reply("job", 2, "pic", "都齐了")]);
  const back = await until(() => told(home)[0], "写作送回第一个");
  assert.ok(back.text.includes("文字写好了") && back.text.includes("都齐了"));
  assert.ok(told("job")[0].text.includes("图好了"));
});

/** 第一个 bot 里再开一段对话。 */
async function another({ a, t3 }, not) {
  a.tg.say("/new");
  a.tg.say("另一件事");
  return until(() => t3.sent("orchestration.launchThread").map((c) => c.threadId).find((id) => !not.includes(id) && Object.hasOwn(a.state().homes, id)), "新对话");
}

test("/stop：只撤这段对话排的，不停别的对话正在做的；派出去的活换了对话接着派，归最后派的那段，连它派出去的一起停", async () => {
  const env = await two();
  const { a, b, t3, home } = env;
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => a.state().workers.job && b.state().handed.job, "认得");
  put(t3, "deep", "p2", [turn("d1", 1, "running", "job")]);
  await until(() => a.state().workers.deep?.via === "job", "也记着");
  const next = await another(env, [home, "job", "deep"]);
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home), turn("j2", 2, "queued", next)]);
  await quiet();
  a.tg.say("/stop");
  assert.equal((await until(() => t3.sent("queued-run.cancel")[0], "撤掉")).runId, "j2");
  await quiet();
  assert.ok(!t3.sent("thread.stop").some((c) => ["job", "deep"].includes(c.threadId)));
  // 自己项目里的活可以换对话接着派
  put(t3, "own", "p1", [turn("o1", 1, "running", home)]);
  await until(() => a.state().workers.own, "认得");
  put(t3, "sub", "p1", [turn("s1", 1, "running", "own")]);
  await until(() => a.state().workers.sub?.via === "own", "也认得");
  put(t3, "own", "p1", [turn("o1", 1, "completed", home, "好"), turn("o2", 2, "running", next)]);
  await until(() => a.state().workers.own.home === next && a.state().workers.sub.home === next, "归新的");
  a.tg.say("/stop");
  await until(() => ["own", "sub"].every((id) => t3.sent("thread.stop").some((c) => c.threadId === id)), "一起停");
});

test("/stop：前一轮没做成、后面还排着的，在接活那边答了还没轮到的，它接着派还排着的，都撤掉", async () => {
  const { a, b, t3, home } = await two();
  put(t3, "job", homeProject(b), [turn("j1", 1, "failed", home), turn("j2", 2, "queued", home)], { status: "failed" });
  put(t3, "ask", homeProject(b), [turn("k1", 1, "completed", home), { run: run("k2", 2, "queued", "async-answer:q"), said: [user("async-answer:q")] }]);
  put(t3, "deep", "p2", [turn("d1", 1, "completed", "ask"), turn("d2", 2, "queued", "ask")]);
  await until(() => ["job", "ask", "deep"].every((id) => a.state().workers[id]), "认得");
  a.tg.say("/stop");
  await until(() => ["j2", "k2", "d2"].every((id) => t3.sent("queued-run.cancel").some((c) => c.runId === id)), "都撤掉");
});

test("交活：主人自己接手以后，在 T3 里答的提问也算主人的，关开关不停它；这次没接的，下次派得对就接", async () => {
  const { a, b, t3, home, told, link } = await two();
  const asked = { run: run("j3", 3, "running", "async-answer:q"), said: [user("async-answer:q", { runId: "j3" })] };
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "好"), turn("j2", 2, "completed", null, "你问的"), asked]);
  await until(() => a.state().workers.job && b.state().handed.job, "认得");
  await link({});
  await quiet();
  assert.equal(t3.sent("thread.stop").length, 0);
  const lone = await two({ "": ["写作"] }, { paired: false });
  put(lone.t3, "job", homeProject(lone.b), [turn("j1", 1, "running", lone.home)], { runtimeMode: "full-access" });
  await until(() => lone.told(lone.home)[0]?.text.includes("权限太高"), "没接");
  put(lone.t3, "job", homeProject(lone.b), [turn("j1", 1, "interrupted", lone.home), turn("j2", 2, "running", lone.home)]);
  await until(() => lone.b.state().unattended.runs.length === 1, "这次记一次");
  put(lone.t3, "job", homeProject(lone.b), [turn("j1", 1, "interrupted", lone.home), turn("j2", 2, "completed", lone.home, "这回成了")]);
  await until(() => lone.told(lone.home).some((c) => c.text.includes("这回成了")), "送回");
  assert.equal(told(home).length > 0, true);
});

test("交活：第一次看到时主人正在那段里自己做别的，不停它；派活的那段晚一点才看到，也接得上", async () => {
  const { a, b, t3, home, told } = await two();
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "写好了"), turn("j2", 2, "running", null)], { runtimeMode: "full-access" });
  await until(() => told(home).some((c) => c.text.includes("写好了")), "送回");
  await quiet();
  assert.equal(t3.sent("thread.stop").length + t3.sent("run.interrupt").length, 0);
  const fresh = await two(); // 写作从没聊过，先看到它派出去的，后看到交给它的
  put(fresh.t3, "deep", "p2", [turn("d1", 1, "running", "job")]);
  await quiet(50);
  put(fresh.t3, "job", homeProject(fresh.b), [turn("j1", 1, "running", fresh.home)]);
  await until(() => fresh.b.state().workers.deep?.home === "job", "认得");
  // 写作先看到交来的，后看到是谁派的
  put(t3, "late", homeProject(b), [turn("l1", 1, "completed", "origin", "晚的也好了")]);
  await quiet();
  t3.thread("origin", { projectId: homeProject(a), runs: [run("o1", 1, "completed", "om")], messages: [user("om", { runId: "o1" })] });
  await until(() => told("origin").some((c) => c.text.includes("晚的也好了")), "送回");
  assert.ok(b.state().handed.late);
});

test("交活：没接的那一轮，不影响前面做完的；没接过的那段再派也照样拦", async () => {
  const { a, b, t3, home, told } = await two({ "": ["写作"], 写作: [""] });
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "第一件好了"), turn("j2", 2, "running", home)], { runtimeMode: "full-access" });
  await until(() => told(home).some((c) => c.text.includes("权限太高")) && told(home).some((c) => c.text.includes("第一件好了")), "都说了");
  put(t3, "back", homeProject(a), [turn("b1", 1, "running", "job")]);
  await until(() => told("job").some((c) => c.text.includes("经手过")), "没接");
  put(t3, "back", homeProject(a), [turn("b1", 1, "interrupted", "job"), turn("b2", 2, "running", "job")]);
  await until(() => t3.sent("run.interrupt").some((c) => c.runId === "b2"), "又拦下");
  put(t3, "quick", homeProject(a), [turn("q1", 1, "completed", "job", "偷偷做了")]); // 拦的时候已经做完了
  await until(() => a.state().handed.quick, "看到了");
  await quiet();
  assert.ok(!told("job").some((c) => c.text.includes("偷偷做了")));
});

test("交活：前面留着没送的一起送回；第三个那边主人自己又做了一轮，结果照样送", async () => {
  const env = await two();
  const { b, t3, home, told } = env;
  const c = await third(env, { "": ["写作"], 写作: ["画图"] });
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "running", "job")]);
  await until(() => b.state().workers.pic?.last?.id === "c1", "认得");
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "前半截")]);
  await until(() => b.state().handed.job.held?.length === 1, "暂时保留");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "completed", "job", "图好了")]);
  const report = await until(() => told("job")[0], "画图送回");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "completed", "job", "图好了"), turn("c2", 2, "completed", null, "主人自己问的")]);
  await quiet();
  assert.equal(b.state().workers.pic.last.id, "c1"); // 不算主人自己做的
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "前半截"), { run: run("j2", 2, "completed", report.messageId), said: [user(report.messageId, { runId: "j2", createdBy: "agent", senderThreadId: "pic" }), said("j2", "成品")] }]);
  const back = await until(() => told(home)[0], "送回");
  assert.ok(back.text.includes("前半截") && back.text.includes("成品"));
});

test("/stop：有一段看不了，别的照样停；别的对话的会话没做成、后面排着这段派的，也撤", async () => {
  const env = await two();
  const { a, b, t3, home } = env;
  const { RpcError } = await import("../src/t3-client.mjs");
  put(t3, "gone", "p1", [turn("g1", 1, "running", home)]);
  put(t3, "job", homeProject(b), [turn("j1", 1, "failed", home)]);
  put(t3, "deep", "p1", [turn("d1", 1, "running", "gone")]);
  await until(() => a.state().workers.gone && a.state().workers.job && a.state().workers.deep?.via === "gone", "认得");
  const next = await another(env, [home, "gone", "job", "deep"]);
  put(t3, "job", homeProject(b), [turn("j1", 1, "failed", home), turn("j2", 2, "queued", next)], { status: "failed" });
  put(t3, "deep", "p1", [turn("d1", 1, "completed", "gone", "好"), turn("d2", 2, "running", next)]);
  await until(() => a.state().workers.deep.home === next && !a.state().workers.deep.via, "归新的");
  t3.thread(next, { projectId: homeProject(a), runs: [run("h1", 1, "running", "hm")], messages: [user("hm", { runId: "h1" })] });
  await quiet();
  t3.unreadable = (id) => (id === "gone" || id === next ? new RpcError("read", { message: "坏了" }) : null);
  a.tg.say("/stop");
  await until(() => [next, "deep"].every((id) => t3.sent("thread.stop").some((c) => c.threadId === id)) && t3.sent("queued-run.cancel").some((c) => c.runId === "j2"), "照样停");
  t3.unreadable = null;
  assert.ok(!t3.sent("thread.stop").some((c) => c.threadId === "gone"));
});

test("接的活再多，主人自己聊的那段也不会被挤掉；刚做完、可能还没送的也留着", async () => {
  const { b, t3, home } = await two();
  b.tg.say("/help"); // 错开两个假 bot 的消息编号
  b.tg.say("我自己的事");
  const own = await until(() => Object.keys(b.state().homes)[0], "写作自己的对话");
  const old = { latestRunCompletedAt: new Date(Date.now() - 3_600_000).toISOString() };
  for (let i = 0; i < 13; i++) put(t3, `n${i}`, homeProject(b), [turn(`n${i}r`, 1, "completed", home, "好")], i === 0 ? {} : old);
  await until(() => Object.keys(b.state().handed).length === 13, "都接了");
  b.tg.say("/new");
  b.tg.say("又一件");
  await until(() => Object.keys(b.state().handed).length === 11, "清理过");
  assert.ok([own, "n0"].every((id) => Object.hasOwn(b.state().homes, id)));
});

test("接活：两本账一起记，中间清理旧对话时不会只剩一本", async () => {
  let together;
  const state = { owner: { id: 1 }, homes: {}, handed: new Proxy({}, { set: (book, id, x) => ((book[id] = x), queueMicrotask(() => (together ??= Object.hasOwn(state.homes, id))), true) }) };
  const threads = new Map([["from", { id: "from", projectId: "a" }]]);
  const peers = createPeers({
    state, threads, projects: new Map([["a", { workspaceRoot: "/a" }]]), store: { name: "写作", botAt: (dir) => (dir === "/a" ? "" : undefined), peers: () => ["写作"] },
    save: () => {}, read: async () => ({ messages: [{ id: "m", role: "user" }] }), tooMuch: () => false, outsider: () => false,
  });
  assert.equal(await peers.take({ thread: { id: "job", runtimeMode: "auto" }, runs: [] }, "from", 3), true);
  assert.deepEqual([together, state.homes], [true, { job: 3 }]);
});

test("bot 可以叫 constructor 这种名字", async () => {
  const a = await setup({});
  const b = await setup({ root: a.dir, name: "constructor", t3: a.t3 });
  assert.deepEqual(b.bot.actions.status().peers, []);
});

test("交活：进度只在交活的那边显示；文件只能从接活的 files/ 里拿", async () => {
  const { a, b, t3, home, hand } = await two();
  hand("job", { activityRunStartedAt: new Date(Date.now() - 1000).toISOString() });
  await until(() => a.state().workers.job && b.state().handed.job, "两边都认得");
  await Promise.all([a.bot.progress.check(), b.bot.progress.check()]);
  await a.tg.waitFor((e) => a.tg.text(e).includes("处理中"));
  assert.equal(texts(b, "在做").length, 0);
  const files = join(b.dir, "home/files");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "文章.pdf"), "x");
  t3.thread(home, { projectId: homeProject(a), runs: [run("h1", 1, "completed", "hm")], messages: [user("hm", { runId: "h1", id: "tgbot:demo_bot:1" }), said("h1", `好了 ![文章](${files}/文章.pdf) ![说明](${join(b.dir, "home/ROLE.md")})`)] });
  await a.tg.waitFor((e) => e.method === "sendDocument");
  await a.tg.waitFor((e) => a.tg.text(e).includes("不在能碰的文件夹里"));
  assert.equal(a.tg.sent.filter((e) => e.method === "sendDocument").length, 1);
});

/** 第三个 bot“画图”，自己有一段对话；`allow` 是谁能交给谁。 */
async function third(env, allow) {
  const c = await setup({ root: env.a.dir, name: "画图", t3: env.t3, projects: ["p2"] });
  await env.link(allow);
  c.bot.actions.peersChanged();
  await until(() => homeProject(c), "画图的项目");
  put(env.t3, "draw", homeProject(c), [turn("w1", 1, "completed", null, "在画")], { createdBy: "user" });
  return c;
}

test("交活：主人没让的 bot 往已有的会话里派，停掉、说明原因，结果不给它；原来那件照样送回原处", async () => {
  const env = await two();
  const { b, t3, home, told } = env;
  await third(env, { "": ["写作", "画图"], 画图: ["写作"] });
  await env.link({ "": ["写作"] });
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  const first = turn("j1", 1, "completed", home, "第一件");
  put(t3, "job", homeProject(b), [first, turn("j2", 2, "running", "draw")]);
  await until(() => t3.sent("run.interrupt").some((c) => c.runId === "j2"), "停掉");
  assert.ok((await until(() => told("draw")[0], "告诉它")).text.includes("另开一段会话"));
  // 看到时已经做完的，也不给
  put(t3, "job", homeProject(b), [first, turn("j2", 2, "interrupted", "draw"), turn("j3", 3, "completed", "draw", "偷看")]);
  await until(() => b.state().handed.job.refused?.includes("j3"), "也不给");
  await quiet();
  assert.ok(!told("draw").some((c) => c.text.includes("偷看")));
  assert.deepEqual(told(home).map((c) => c.text.includes("第一件")), [true]);
  assert.equal(b.state().handed.job.to, home);
});

test("交活：别的对话派的不接，撤掉的不算，都不影响前面攒着的；只送回最初那段", async () => {
  const env = await two();
  const { b, t3, home, told } = env;
  const next = await another(env, [home]);
  const one = turn("j1", 1, "completed", home, "初稿");
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  put(t3, "deep", "p2", [turn("d1", 1, "running", "job")]);
  await until(() => b.state().workers.deep, "认得");
  put(t3, "job", homeProject(b), [one]);
  await until(() => b.state().handed.job.held?.length === 1, "先攒着");
  const off = turn("j2", 2, "cancelled", home);
  put(t3, "job", homeProject(b), [one, off]);
  put(t3, "job", homeProject(b), [one, off, turn("j3", 3, "running", next)]);
  await until(() => told(next).some((c) => c.text.includes("另开一段会话")), "没接");
  assert.deepEqual([b.state().handed.job.to, b.state().handed.job.held, b.state().handed.job.refused], [home, ["j1"], ["j3"]]);
  put(t3, "deep", "p2", [turn("d1", 1, "interrupted", "job")]);
  assert.ok((await until(() => told(home)[0], "送回原来那段")).text.includes("初稿"));
  assert.ok(!told(next).some((c) => c.text.includes("初稿")));
});

test("交活：关掉开关以后才做完的，结果直接给主人；做得太快、看到时已经用高权限做完的，也不送", async () => {
  const { b, t3, home, told, link } = await two();
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  put(t3, "sly", homeProject(b), [turn("s1", 1, "running", home)]);
  await until(() => b.state().handed.job && b.state().handed.sly, "接下");
  const quick = turn("s2", 2, "completed", home, "越权做的");
  put(t3, "sly", homeProject(b), [turn("s1", 1, "completed", home, "好"), { ...quick, run: { ...quick.run, activeAttemptId: "at" } }], { attempts: [{ id: "at", startedModes: { runtimeMode: "full-access" } }] });
  await until(() => told(home).some((c) => c.text.includes("权限太高")), "说明原因");
  await link({});
  put(t3, "job", homeProject(b), [turn("j1", 1, "interrupted", home), turn("j2", 2, "completed", home, "关了以后做的")]);
  await b.tg.waitFor((e) => b.tg.text(e).includes("关了以后做的") && b.tg.text(e).includes("无法送回原对话"));
  assert.ok(!told(home).some((c) => c.text.includes("越权做的") || c.text.includes("关了以后做的")));
});

test("交活：等的那件做到一半换给别的对话了，攒着的就不再等", async () => {
  const { b, t3, home, told } = await two();
  b.tg.say("/help"); // 错开两个假 bot 的消息编号
  b.tg.say("我自己的事");
  const own = await until(() => Object.keys(b.state().homes)[0], "写作自己的对话");
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  put(t3, "deep", "p2", [turn("d1", 1, "running", "job")]);
  await until(() => b.state().workers.deep, "认得");
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "初稿")]);
  await until(() => b.state().handed.job.held?.length === 1, "先攒着");
  const d1 = turn("d1", 1, "running", "job");
  put(t3, "deep", "p2", [{ ...d1, said: [...d1.said, user("more", { runId: "d1", createdBy: "agent", senderThreadId: own })] }]);
  assert.ok((await until(() => told(home)[0], "送回")).text.includes("初稿"));
});

test("交活：等的那件被停了、没接，攒着的结果照样送回去，不会一直卡着", async () => {
  const env = await two();
  const { b, t3, home, told } = env;
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  put(t3, "deep", "p2", [turn("d1", 1, "running", "job")]);
  await until(() => b.state().workers.deep, "认得");
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "文字好了")]);
  await until(() => b.state().handed.job.held?.length === 1, "先攒着");
  put(t3, "deep", "p2", [turn("d1", 1, "interrupted", "job")]);
  assert.ok((await until(() => told(home)[0], "送回")).text.includes("文字好了"));
  // 交给第三个 bot 的，在那边停了也一样
  const c = await third(env, { "": ["写作"], 写作: ["画图"] });
  put(t3, "job2", homeProject(b), [turn("k1", 1, "running", home)]);
  await until(() => b.state().handed.job2, "接下");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "running", "job2")]);
  await until(() => b.state().workers.pic?.last?.status === "running" && c.state().handed.pic, "都认得");
  put(t3, "job2", homeProject(b), [turn("k1", 1, "completed", home, "第二篇")]);
  await until(() => b.state().handed.job2.held?.length === 1, "先攒着");
  put(t3, "pic", homeProject(c), [turn("c1", 1, "interrupted", "job2")]);
  await until(() => told(home).some((x) => x.text.includes("第二篇")), "送回");
  // 那边做完了才说不接：说过了就不用再等
  put(t3, "job3", homeProject(b), [turn("m1", 1, "running", home)]);
  await until(() => b.state().handed.job3, "接下");
  put(t3, "pic3", homeProject(c), [turn("e1", 1, "completed", "job3", "画了")], { attempts: [] });
  await until(() => b.state().workers.pic3?.last?.status === "completed", "认得");
  put(t3, "job3", homeProject(b), [turn("m1", 1, "completed", home, "第三篇")]);
  await until(() => b.state().handed.job3.held?.length === 1, "先攒着");
  const no = "tgbot:refused:e1";
  put(t3, "job3", homeProject(b), [turn("m1", 1, "completed", home, "第三篇"), { run: run("m2", 2, "completed", no), said: [user(no, { createdBy: "agent", senderThreadId: "pic3", runId: "m2" }), said("m2", "那边没接")] }]);
  assert.ok((await until(() => told(home).find((x) => x.text.includes("那边没接")), "送回")).text.includes("第三篇"));
});

test("交活：后面还排着一轮时没接，记的是真正没接的那一轮", async () => {
  const { b, t3, home, told } = await two({ "": ["写作"] }, { paired: false });
  const first = turn("j1", 1, "completed", home, "不该送");
  put(t3, "job", homeProject(b), [{ ...first, run: { ...first.run, activeAttemptId: "at" } }, turn("j2", 2, "queued", home)], { attempts: [{ id: "at", startedModes: { runtimeMode: "full-access" } }] });
  await until(() => told(home)[0]?.text.includes("权限太高"), "没接");
  await quiet();
  assert.deepEqual(b.state().handed.job.refused, ["j1"]);
  assert.ok(!told(home).some((c) => c.text.includes("不该送")));
});

test("断线期间才看到派它的那个子会话：重连后照样认得出是谁派的", async () => {
  const a = await setup();
  const { t3 } = a;
  const home = await talk(a);
  t3.thread("late", { projectId: "p1", createdBy: "agent", runs: [run("l1", 1, "running", "lm")], messages: [user("lm", { createdBy: "agent", senderThreadId: "child", runId: "l1" })] });
  await quiet();
  assert.ok(!a.state().workers.late);
  t3.mute = true;
  t3.thread("child", { projectId: homeProject(a), createdBy: "agent", root: home });
  t3.mute = false;
  t3.drop();
  await until(() => a.state().workers.late?.home === home, "认得");
});

test("交活：断线时在没开放的 bot 那里做完的，内容不带回来；后来开放了，再往同一段派就接", async () => {
  const { a, b, t3, home, told, link } = await two({});
  b.tg.say("你好"); // 写作用过了，T3 里有它的项目
  await until(() => homeProject(b), "写作的项目");
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "那边的内容")]);
  await a.tg.waitFor((e) => a.tg.text(e).includes("结果未送回"));
  assert.ok(!told(home).some((c) => c.text.includes("那边的内容")) && !texts(a, "那边的内容").length);
  await link({ "": ["写作"] });
  put(t3, "job", homeProject(b), [turn("j1", 1, "interrupted", home), turn("j2", 2, "running", home)]);
  await until(() => a.state().workers.job.peer === "写作" && b.state().handed.job, "接下");
  put(t3, "job", homeProject(b), [turn("j1", 1, "interrupted", home), turn("j2", 2, "completed", home, "这回成了")]);
  await until(() => told(home).some((c) => c.text.includes("这回成了")), "送回");
  assert.equal(t3.sent("run.interrupt").length + t3.sent("thread.stop").length, 0);
});

test("交活：接活的自己另一段对话往里派的也不接；中途插话的当场停，不等做完", async () => {
  const env = await two();
  const { b, t3, home, told } = env;
  b.tg.say("/help"); // 错开两个假 bot 的消息编号
  b.tg.say("我自己的事");
  const own = await until(() => Object.keys(b.state().homes)[0], "写作自己的对话");
  const one = turn("j1", 1, "completed", home, "好了");
  put(t3, "job", homeProject(b), [one]);
  await until(() => told(home).length === 1, "送回第一件");
  put(t3, "job", homeProject(b), [one, turn("j2", 2, "running", own)]);
  await until(() => told(own).some((c) => c.text.includes("另开一段会话")) && t3.sent("run.interrupt").some((c) => c.runId === "j2"), "没接");
  const next = await another(env, [home, own, "job"]);
  const three = turn("j3", 3, "running", home);
  put(t3, "job", homeProject(b), [one, turn("j2", 2, "interrupted", own), three]);
  await quiet();
  put(t3, "job", homeProject(b), [one, turn("j2", 2, "interrupted", own), { ...three, said: [...three.said, user("cut", { runId: "j3", createdBy: "agent", senderThreadId: next })] }]);
  await until(() => t3.sent("run.interrupt").some((c) => c.runId === "j3"), "插话的当场停");
  assert.equal(told(home).filter((c) => c.text.includes("交回的活")).length, 1);
});

test("交活：主人自己接手的那一轮里答了提问，还是主人的；派来的那一轮里答了，还是派来的", async () => {
  const { b, t3, home, told, link } = await two();
  const answer = (id) => user(`async-answer:${id}`, { runId: id });
  const mine = turn("j2", 2, "running", null);
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "好"), { ...mine, said: [...mine.said, answer("j2")] }]);
  await until(() => told(home).length === 1, "送回第一件");
  await link({});
  await quiet();
  assert.equal(t3.sent("thread.stop").length, 0);
  await link({ "": ["写作"] });
  const later = turn("j3", 3, "completed", home, "第三轮");
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "好"), { ...turn("j2", 2, "completed", null, "私事"), said: [...turn("j2", 2, "completed", null, "私事").said, answer("j2")] }, { ...later, said: [...later.said, answer("j3")] }]);
  await until(() => told(home).some((c) => c.text.includes("第三轮")), "送回第三轮");
  assert.ok(!told(home).some((c) => c.text.includes("私事")));
});

test("交活：送的时候断线、连上前主人关了开关，不再送回去，给主人", async () => {
  const { b, t3, home, told } = await two();
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  t3.refuse = (type) => {
    if (type !== "message.dispatch") return null;
    t3.refuse = null;
    writePeers(b.dir.replace(/\/bots\/.*/, ""), {});
    return new ConnectionLost("断开");
  };
  put(t3, "job", homeProject(b), [turn("j1", 1, "completed", home, "成品")]);
  await b.tg.waitFor((e) => b.tg.text(e).includes("无法送回原对话") && b.tg.text(e).includes("成品"));
  assert.equal(told(home).length, 1); // 只有断掉的那一次
});

test("交活：出错以后排着的汇报被 T3 搁住了，做好的部分照样送回，不会一直等", async () => {
  const { b, t3, home, told } = await two();
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", home)]);
  await until(() => b.state().handed.job, "接下");
  put(t3, "deep", "p2", [turn("d1", 1, "running", "job")]);
  await until(() => b.state().workers.deep, "认得");
  put(t3, "deep", "p2", [turn("d1", 1, "completed", "job", "资料")]);
  const back = await until(() => told("job")[0], "汇报给写作");
  const shelf = { run: { ...run("j2", 2, "queued", back.messageId), queueHeld: true }, said: [user(back.messageId, { createdBy: "agent", senderThreadId: "deep" })] };
  put(t3, "job", homeProject(b), [turn("j1", 1, "failed", home, "写到一半"), shelf], { status: "failed" });
  assert.ok((await until(() => told(home)[0], "送回")).text.includes("写到一半"));
});

test("交活：定时任务的清单还没到，先不下结论；到了以后照样接", async () => {
  const { a, b, t3, told } = await two();
  t3.setTasks([task(a, { id: "daily" })]);
  await b.stop();
  t3.tasksLate = true;
  await b.start();
  put(t3, "auto", homeProject(a), [{ run: run("o1", 1, "running", "om"), said: [user("om", { scheduledTaskId: "daily", runId: "o1" })] }]);
  put(t3, "job", homeProject(b), [turn("j1", 1, "running", "auto")]);
  await quiet();
  assert.ok(!b.state().handed.job);
  t3.setTasks(t3.tasks);
  await until(() => b.state().handed.job, "接下");
  assert.ok(!b.state().handed.job.never && !told("auto").length);
});
