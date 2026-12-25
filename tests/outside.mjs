// 从 GitHub 留言叫它、派活到别的电脑、移除 bot。
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { edited, homeProject, labels, pr, quiet, run, said, setup, talk, texts, until, user, worker } from "./helpers.mjs";

// ---- GitHub 留言 ----

const comment = (id, body, extra = {}) => ({ id, body, user: { login: "me" }, created_at: new Date(Date.now() + 1000).toISOString(), updated_at: new Date(Date.now() + 1000 + id).toISOString(), issue_url: "https://api.github.com/repos/me/demo/issues/4", html_url: `https://github.com/me/demo/issues/4#issuecomment-${id}`, ...extra });
async function withComments(mode, options = {}) {
  const gh = { me: "me", list: [], posted: [], down: false, origin: "git@github.com:me/demo.git" };
  const api = async (args, input) => {
    if (gh.down) throw new Error("没登录");
    if (args[0] === "user") return gh.asking?.(), { login: gh.me };
    if (args.includes("POST")) return gh.during?.(), void gh.posted.push({ to: args[2], body: JSON.parse(input).body });
    return args[2].startsWith(`repos/${gh.origin.match(/me\/\w+/)[0]}/`) ? gh.list : [];
  };
  const env = await setup({ ...options, bot: { comments: { api, remote: async () => gh.origin, everyMs: 1e6 } } });
  env.tg.say("/github");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("GitHub 通知</b>")), "留言触发");
  env.tg.press(await edited(env, "留言触发"), mode);
  await until(() => env.state().github.comments !== "off", "打开");
  /** 留言叫一次，返回开的那段会话。 */
  const call = async (id, words = "查看摘要") => {
    const n = jobs(env).length;
    gh.list = [comment(id, `/t3 ${words}`)];
    await env.bot.comments.check();
    return until(() => jobs(env)[n], "派了");
  };
  return { env, gh, call };
}
const jobs = (env) => env.t3.sent("orchestration.launchThread").filter((c) => c.initialMessage.messageId.includes(":comment:"));
const finish = (env, job, text) => env.t3.thread(job.threadId, { projectId: homeProject(env), runs: [run("c1", 1, "completed", job.initialMessage.messageId)], messages: [user(job.initialMessage.messageId, { runId: "c1" }), said("c1", text)] });

test("GitHub 留言：只认自己账号写的、/t3 开头的、打开以后的，只做一次；做完问过才贴", async () => {
  const { env, gh } = await withComments("确认后回复");
  gh.list = [comment(1, "/t3 删库", { user: { login: "别人" } }), comment(2, "随便说说 /t3"), comment(3, "/t3 旧的", { created_at: "2020-01-01T00:00:00Z" }), comment(4, "/T3 看看 CI")];
  await env.bot.comments.check();
  await env.bot.comments.check();
  assert.equal(jobs(env).length, 1);
  assert.ok(jobs(env)[0].initialMessage.text.includes("看看 CI"));
  finish(env, jobs(env)[0], `是偶发的，见 [日志](${homedir()}/x.log)，找 someone@example.org，用 react@18.2.0，在 ${homedir()}/x`);
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("回复到 GitHub"));
  assert.equal(gh.posted.length, 0);
  env.tg.press(card, "发布回复");
  await until(() => gh.posted.length === 1, "发布回复");
  assert.equal(gh.posted[0].to, "repos/me/demo/issues/4/comments");
  assert.ok(gh.posted[0].body.startsWith("是偶发的，见 日志，找 （邮箱已隐去），用 react@18.2.0") && !gh.posted[0].body.includes(homedir()));
  env.tg.press(card, "发布回复");
  await quiet();
  assert.equal(gh.posted.length, 1);
});

test("GitHub 留言：选了直接贴就贴一次；没贴上给按钮；gh 用不了就打不开；到上限不做", async () => {
  const { env, gh } = await withComments("直接回复");
  gh.list = [comment(1, "/t3 一")];
  await env.bot.comments.check();
  finish(env, await until(() => jobs(env)[0], "派了"), "好了一");
  await until(() => gh.posted.length === 1, "发布回复");
  assert.equal(texts(env, "回复到 GitHub").length, 0);
  gh.list = [comment(2, "/t3 二")];
  await env.bot.comments.check();
  gh.down = true;
  finish(env, await until(() => jobs(env)[1], "派了"), "好了二");
  assert.ok(labels(await env.tg.waitFor((e) => env.tg.text(e).includes("GitHub 回复失败"))).includes("重试"));
  assert.match(await env.bot.comments.set("off").then(() => env.bot.comments.set("ask")), /gh/);
  assert.equal(env.state().github.comments, "off");
  gh.down = false;
  await env.bot.comments.set("ask");
  for (let i = 0; i < 20; i++) env.bot.routines.count(`x${i}`);
  gh.list = [comment(3, "/t3 三")];
  await env.bot.comments.check();
  await env.tg.waitFor((e) => env.tg.text(e).includes("次数已达上限"));
  assert.equal(jobs(env).length, 2);
});

test("GitHub 留言：派出以后取消授权、关掉功能、换主人、换 gh 账号，都不再公开贴", async () => {
  const { env, gh, call } = await withComments("直接回复");
  finish(env, await call(1), "好了一");
  await until(() => gh.posted.length === 1, "发布回复");

  const second = await call(2);
  env.bot.actions.setProjects([]);
  finish(env, second, "好了二");
  await env.tg.waitFor((e) => env.tg.text(e).includes("好了二"));
  env.bot.actions.setProjects(["p1"]);

  const third = await call(3);
  await env.bot.comments.set("off");
  await env.bot.comments.set("reply");
  finish(env, third, "好了三");
  await env.tg.waitFor((e) => env.tg.text(e).includes("好了三"));

  const fourth = await call(4);
  gh.me = "另一个";
  finish(env, fourth, "好了四");
  await env.tg.waitFor((e) => env.tg.text(e).includes("gh 的登录账号已更换"));
  await env.bot.comments.check();
  await env.tg.waitFor((e) => env.tg.text(e).includes("留言触发已关闭"));
  assert.equal(env.state().github.comments, "off");
  gh.me = "me";
  await env.bot.comments.set("reply");

  const fifth = await call(5);
  env.bot.actions.pair();
  env.tg.say(`/start ${env.state().pair.code}`, { from: 8 });
  await until(() => env.state().owner.id === 8, "换绑");
  finish(env, fifth, "好了五");
  await env.tg.waitFor((e) => env.tg.text(e).includes("好了五"));
  await quiet();
  assert.equal(gh.posted.length, 1);
  assert.equal(texts(env, "回复到 GitHub").length, 0);
});

test("GitHub 留言：先前说好问过再贴的，中途改成直接贴也照样问；关掉以后旧卡不算数", async () => {
  const { env, gh, call } = await withComments("确认后回复");
  const job = await call(1);
  await env.bot.comments.set("reply");
  finish(env, job, "好了");
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("回复到 GitHub"));
  await env.bot.comments.set("off");
  await env.bot.comments.set("reply"); // 再打开也不算数
  env.tg.press(card, "发布回复");
  await env.tg.waitFor((e) => e.method === "answerCallbackQuery" && e.text?.includes("已处理"));
  assert.equal(gh.posted.length, 0);
});

test("GitHub 留言：正要贴的那一刻取消授权、关掉、改成先问，都不直接贴", async () => {
  const { env, gh, call } = await withComments("直接回复");
  const changes = [["一", () => env.bot.actions.setProjects([])], ["二", () => env.bot.comments.set("off")], ["三", () => env.bot.comments.set("ask")]];
  for (const [name, change] of changes) {
    env.bot.actions.setProjects(["p1"]);
    await env.bot.comments.set("reply");
    const job = await call(changes.findIndex(([x]) => x === name) + 1);
    gh.asking = () => (delete gh.asking, change());
    finish(env, job, `好了${name}`);
    await env.tg.waitFor((e) => env.tg.text(e).includes(`好了${name}`) && e.method === "sendRichMessage");
    await until(() => !gh.asking && !Object.keys(env.state().github.replies).length, "处理完");
  }
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("回复到 GitHub"));
  assert.equal(gh.posted.length, 0);
  assert.equal(texts(env, "回复到 GitHub").length, 1);
  assert.ok(card.text.includes("好了三"));
  assert.equal(card.reply_parameters.message_id, env.tg.sent.find((e) => e.method === "sendRichMessage" && env.tg.text(e).includes("好了三")).message_id);
});

test("GitHub 留言：换了仓库就看新的；断线重连的时候取消授权了，不会再派", async () => {
  const { env, gh, call } = await withComments("确认后回复");
  gh.origin = "https://github.com/me/other.git";
  assert.ok((await call(1)).initialMessage.text.includes("查看摘要"));
  assert.equal(Object.values(env.state().github.replies)[0].repo, "me/other");
  env.t3.refuse = (type) => {
    if (type !== "orchestration.launchThread") return null;
    env.t3.refuse = null;
    env.bot.actions.setProjects([]);
    return new ConnectionLost("断了");
  };
  gh.list = [comment(2, "/t3 第二件")];
  await env.bot.comments.check();
  assert.equal(jobs(env).length, 2); // 第二次就是断了的那次
  assert.ok(![...env.t3.projects].some((p) => p.title === "第二件"));
  assert.deepEqual(Object.keys(env.state().github.replies), []);
});

for (const [name, privately, status] of [["做完", false, "completed"], ["没做成", false, "failed"], ["中间主人私下说过别的", true, "completed"]]) test(`GitHub 留言：派出去的活没回来就先不贴，等汇报完的那一轮（${name}）`, async () => {
  const { env, gh, call } = await withComments("直接回复");
  const { threadId, initialMessage: { messageId: id } } = await call(1);
  const rounds = (...more) => env.t3.thread(threadId, { projectId: homeProject(env), runs: [run("c1", 1, "completed", id), ...more.map(([, , r]) => r)], messages: [user(id, { runId: "c1" }), said("c1", "派出去了"), ...more.flatMap(([m, text, r]) => [{ ...m, runId: r.id }, said(r.id, text)])] });
  env.t3.thread(threadId, { projectId: homeProject(env), runs: [run("c1", 1, "running", id)], messages: [user(id, { runId: "c1" })] });
  await until(() => Object.hasOwn(env.state().homes, threadId), "认出这一段");
  env.t3.thread("w", { createdBy: "agent", runs: [run("w1", 1, "running", "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: threadId })] });
  await until(() => env.state().workers.w, "认出派出去的");
  const own = privately ? [[user("tgbot:own"), "私下的回答", run("c2", 2, "completed", "tgbot:own")]] : [];
  if (status === "completed") {
    rounds();
    await env.tg.waitFor((e) => env.tg.text(e).includes("派出去了"));
    rounds(...own);
    if (privately) await env.tg.waitFor((e) => env.tg.text(e).includes("私下的回答"));
  }
  assert.equal(gh.posted.length, 0);
  env.t3.thread("w", { createdBy: "agent", runs: [run("w1", 1, status, "wm")], messages: [user("wm", { createdBy: "agent", senderThreadId: threadId }), said("w1", "查完了")] });
  const report = await until(() => env.t3.sent("message.dispatch").find((c) => c.threadId === threadId), "汇报");
  rounds(...own); // 汇报已经在路上，“派出去了”这句还是不贴
  await env.tg.waitFor((e) => env.tg.text(e).includes("派出去了"));
  await quiet();
  assert.equal(gh.posted.length, 0);
  rounds(...own, [user(report.messageId, { createdBy: "agent", senderThreadId: "w" }), "最后的结论", run("c3", 3, "completed", report.messageId)]);
  if (privately) return assert.ok((await env.tg.waitFor((e) => env.tg.text(e).includes("回复到 GitHub"))).text.includes("最后的结论")), assert.equal(gh.posted.length, 0); // 可能带着私下说的，先给主人看
  await until(() => gh.posted.length === 1, "发布回复");
  assert.ok(gh.posted[0].body.startsWith("最后的结论"));
});

test("GitHub 留言：第一轮派出去时没说话，做完汇报照样认得", async () => {
  const { env, gh, call } = await withComments("直接回复");
  const { threadId, initialMessage: { messageId: id } } = await call(1);
  const first = [run("c1", 1, "completed", id)];
  env.t3.thread(threadId, { projectId: homeProject(env), runs: first, messages: [user(id, { runId: "c1" })], subagents: remote() });
  await until(() => env.state().github.replies[id]?.thread, "认得");
  env.t3.thread(threadId, { projectId: homeProject(env), runs: [...first, run("c2", 2, "completed", "wake")], messages: [user(id, { runId: "c1" }), user("wake", { createdBy: "agent", runId: "c2" }), said("c2", "查完了")] });
  await until(() => gh.posted.length === 1, "发布回复");
});

test("GitHub 留言：派到别的电脑的没做完，也先不贴", async () => {
  const { env, gh, call } = await withComments("直接回复", { before: (t3) => (t3.machines = [{ environmentId: "e1", label: "VPS" }]) });
  env.bot.actions.setMachines(["e1"]);
  const { threadId, initialMessage: { messageId: id } } = await call(1);
  const first = [run("c1", 1, "completed", id)];
  env.t3.thread(threadId, { projectId: homeProject(env), runs: first, messages: [user(id, { runId: "c1" }), said("c1", "派到 VPS 了")], subagents: remote() });
  await env.tg.waitFor((e) => env.tg.text(e).includes("派到 VPS 了"));
  await quiet();
  assert.equal(gh.posted.length, 0);
  env.t3.thread(threadId, { projectId: homeProject(env), runs: [...first, run("c2", 2, "completed", "wake")], messages: [user(id, { runId: "c1" }), said("c1", "派到 VPS 了"), user("wake", { createdBy: "agent", runId: "c2" }), said("c2", "VPS 上查完了")], subagents: remote("completed") });
  await until(() => gh.posted.length === 1, "发布回复");
  assert.ok(gh.posted[0].body.startsWith("VPS 上查完了"));
});

test("GitHub 留言：自己代发的不会又叫一次；卡片没发成会补上，正文不发两遍；贴到一半断了，再按不会贴两遍", async () => {
  const { env, gh, call } = await withComments("确认后回复");
  const job = await call(1);
  let fails = 1;
  env.tg.failNext = (method, params) => (params.text?.includes("回复到 GitHub") && fails-- > 0 ? { error_code: 400, description: "Bad Request" } : null);
  finish(env, job, "/t3 可以这样叫我");
  const card = await env.tg.waitFor((e) => env.tg.text(e).includes("回复到 GitHub"));
  assert.equal(texts(env, "可以这样叫我").filter((e) => e.method === "sendRichMessage").length, 1);
  let during;
  gh.during = () => (during = env.state()); // 断在这时的话，账上剩下的
  env.tg.press(card, "发布回复");
  await until(() => gh.posted.length === 1, "发布回复");
  await edited(env, "已选择：发布回复");
  gh.list = [comment(9, gh.posted[0].body)];
  await env.bot.comments.check();
  assert.equal(jobs(env).length, 1);
  assert.ok(!Object.values(during.cards).some((c) => c.actions.some((a) => a.comment)));
});

test("刚装好，GitHub 留言和主人的第一句话同时来：只建一个项目，两件都做", async () => {
  const { env, gh } = await withComments("确认后回复", { before: (t3) => (t3.pushMs = 300) });
  gh.list = [comment(1, "/t3 看看")];
  const checking = env.bot.comments.check();
  env.tg.say("你好");
  await checking;
  await until(() => env.t3.sent("orchestration.launchThread").length === 2, "两件都做");
  assert.equal(env.t3.sent("projects.mutate").length, 1);
  assert.equal(texts(env, "处理失败").length, 0);
});

test("两个 bot 盯着同一个 PR：各开各的会话，不会被 T3 当成同一件", async () => {
  const ids = [];
  for (const name of ["a", "b"]) {
    const env = await setup();
    env.bot.github.stop();
    const file = join(env.dir, "state.json");
    await env.stop();
    writeFileSync(file, JSON.stringify({ ...env.state(), username: name, github: { ...env.state().github, mode: "auto", known: ["p1"] } }));
    await env.start();
    env.t3.prs.entries = [pr({ viewerReviewRequested: true })];
    await env.bot.github.check();
    ids.push(env.t3.sent("orchestration.launchThread")[0].threadId);
  }
  assert.notEqual(ids[0], ids[1]);
});

// ---- 别的电脑 ----

const remote = (status = "running", environmentId = "e1") => [{ id: "s1", status, remoteChild: { environmentId, threadId: "x", label: "VPS" } }];

test("别的电脑：默认不开放，派过去就停；打开后写进说明、告诉正在聊的对话，不再拦；关掉又停", async () => {
  const env = await setup({ before: (t3) => (t3.machines = [{ environmentId: "e1", label: "VPS" }]) });
  const home = await talk(env);
  const agents = () => readFileSync(join(env.dir, "home/AGENTS.md"), "utf8");
  assert.deepEqual(env.bot.actions.status().machines, [{ id: "e1", label: "VPS", on: false }]);
  assert.ok(!agents().includes("派到别的电脑"));
  const busy = (n) => env.t3.thread(home, { projectId: homeProject(env), runs: [run(`h${n}`, n, "running", "tgbot:m")], messages: [user("tgbot:m")], subagents: remote(), runningSubagentCount: n });
  busy(1);
  await env.tg.waitFor((e) => env.tg.text(e).includes("已停止派往“VPS”的任务"));
  assert.equal(env.t3.sent("thread.stop").filter((c) => c.threadId === home).length, 1);

  env.bot.actions.setMachines(["e1", "没链接的"]);
  assert.deepEqual(env.state().machines, ["e1"]);
  assert.ok(agents().includes("environmentId `e1`"));
  env.t3.thread(home, { projectId: homeProject(env) });
  env.tg.say("派到 VPS 上");
  assert.ok((await until(() => env.t3.sent("message.dispatch").at(-1), "说一句")).text.includes("environmentId `e1`"));
  const before = env.t3.sent("thread.stop").length;
  busy(2);
  await quiet();
  assert.equal(env.t3.sent("thread.stop").length, before);
  env.bot.actions.setMachines([]);
  await until(() => env.t3.sent("thread.stop").length === before + 1, "关掉就停");
});

test("别的电脑：派出去的会话再往没开放的电脑派，也停；开放时它自己做完了，/stop 停得到；主人自己派的不管", async () => {
  const env = await setup({ before: (t3) => (t3.machines = [{ environmentId: "e1", label: "VPS" }]) });
  const home = await talk(env);
  const w = (id, status = "completed", extra = {}) => env.t3.thread(id, { ...worker(home, { title: id, runs: [run("w1", 1, status, "wm")] }), subagents: remote(), runningSubagentCount: 1, ...extra });
  const stops = () => env.t3.sent("thread.stop").map((c) => c.threadId);
  w("w1", "completed", { subagents: [...remote(), { ...remote()[0], id: "s2" }] });
  await until(() => stops().filter((x) => x === "w1").length === 2, "两件都停下");
  env.bot.actions.setMachines(["e1"]);
  w("w2");
  await until(() => env.state().workers.w2, "认出来");
  await quiet();
  assert.ok(!stops().includes("w2"));
  env.tg.say("/stop");
  await until(() => stops().includes("w2"), "/stop");
  env.bot.actions.setMachines([]);
  w("w3", "completed", { runs: [run("w1", 1, "completed", "wm"), run("w9", 2, "completed", "own")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("own", { runId: "w9" })], subagents: [{ ...remote()[0], id: "s3", runId: "w9" }] });
  await until(() => env.state().workers.w3, "认出来");
  await quiet();
  assert.ok(!stops().includes("w3"));
});

test("别的电脑：主人正在同一段对话里自己做，先不停，等他那一轮完了再停；移除 bot 会说明原因", async () => {
  const env = await setup({ before: (t3) => (t3.machines = [{ environmentId: "e1", label: "VPS" }]) });
  const home = await talk(env);
  const both = (status) => env.t3.thread(home, { projectId: homeProject(env), title: "聊天", runs: [run("h1", 1, "completed", "tgbot:m"), run("h2", 2, status, "own")], messages: [user("tgbot:m", { runId: "h1" }), said("h1", "派出去了"), user("own", { runId: "h2" })], subagents: [{ ...remote()[0], runId: "h1" }], runningSubagentCount: 1 });
  both("running");
  await env.tg.waitFor((e) => env.tg.text(e).includes("本轮结束后停止"));
  await assert.rejects(env.bot.actions.retire(), /聊天.*再移除/);
  assert.ok(env.state().token);
  assert.equal(env.t3.sent("thread.stop").length, 0);
  env.tg.say("/status"); // 没移除成，还能接着用
  await env.tg.waitFor((e) => env.tg.text(e).includes("还没有对话") || env.tg.text(e).includes("聊天"));
  both("completed");
  await until(() => env.t3.sent("thread.stop").some((c) => c.threadId === home), "停下");
});

test("移除 bot：正在开的会话也停；T3 不让停就不移除", async () => {
  const slow = await setup({ before: (t3) => (t3.launchMs = 500) });
  slow.tg.say("你好");
  const opening = await until(() => slow.t3.sent("orchestration.launchThread")[0], "在开了");
  await slow.bot.actions.retire();
  assert.deepEqual(slow.t3.sent("thread.stop").map((c) => c.threadId), [opening.threadId]);

  const { env: other, gh } = await withComments("确认后回复", { before: (t3) => (t3.launchMs = 500) }); // GitHub 留言叫来的，不是跟着 Telegram 消息开的
  gh.list = [comment(1, "/t3 看看")];
  const checking = other.bot.comments.check();
  const job = await until(() => jobs(other)[0], "在开了");
  await other.bot.actions.retire();
  await checking;
  assert.deepEqual(other.t3.sent("thread.stop").map((c) => c.threadId), [job.threadId]);

  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { projectId: homeProject(env), title: "聊天", runs: [run("h1", 1, "running", "tgbot:m")], messages: [user("tgbot:m")] });
  env.t3.refuse = (type) => (type === "thread.stop" ? new RpcError("x", { message: "不让停" }) : null);
  await assert.rejects(env.bot.actions.retire(), /停止失败/);
  assert.ok(env.state().token);
  env.t3.refuse = null;
  await env.bot.actions.retire();
  assert.equal(env.state().token, null);
});

test("旧对话：派到别的电脑的还没完，就不会被清理忘掉", async () => {
  const env = await setup({ before: (t3) => (t3.machines = [{ environmentId: "e1", label: "VPS" }]) });
  env.bot.actions.setMachines(["e1"]);
  const home = await talk(env);
  env.t3.thread(home, { projectId: homeProject(env), runs: [run("h1", 1, "completed", "tgbot:m")], messages: [user("tgbot:m"), said("h1", "派出去了")], subagents: remote(), runningSubagentCount: 1 });
  for (let i = 0; i < 11; i++) {
    env.tg.say("/new");
    env.tg.say(`第 ${i} 段`);
    await until(() => env.t3.sent("orchestration.launchThread").length === i + 2, "开一段");
  }
  await quiet();
  assert.ok(Object.hasOwn(env.state().homes, home));
  env.bot.actions.setMachines([]);
  await until(() => env.t3.sent("thread.stop").some((c) => c.threadId === home), "停下");
});

test("T3 过了很久才推来刚建的项目：不会再建一次，第一句话照样做", async () => {
  const env = await setup({ before: (t3) => (t3.pushMs = 5600) });
  env.tg.say("你好");
  await until(() => env.t3.sent("orchestration.launchThread")[0], "做了", 12_000);
  assert.equal(env.t3.sent("projects.mutate").length, 1);
});

test("/stop：对话自己说完了，派到别的电脑的还在做，也停", async () => {
  const env = await setup({ before: (t3) => (t3.machines = [{ environmentId: "e1", label: "VPS" }]) });
  const home = await talk(env);
  env.bot.actions.setMachines(["e1"]);
  env.t3.thread(home, { projectId: homeProject(env), title: "聊天", runs: [run("h1", 1, "completed", "tgbot:m")], messages: [user("tgbot:m"), said("h1", "派出去了")], subagents: remote() });
  await env.tg.waitFor((e) => env.tg.text(e).includes("派出去了"));
  env.tg.say("/stop");
  await env.tg.waitFor((e) => env.tg.text(e).includes("已停止：\n• 聊天"));
  assert.equal(env.t3.sent("thread.stop").at(-1).threadId, home);
});
