// 和 Muse 互相交活（试用）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { quiet, repo, run, said, setup, texts, until, user } from "./helpers.mjs";

const KEY = "k".repeat(64);
const WAKE = "w".repeat(32);
const LINK = "a".repeat(16); // 这次连接的编号
const tasksIn = (env) => join(env.dir, "muse", `tasks-${LINK}`);
const taskOf = (env, id) => JSON.parse(readFileSync(join(tasksIn(env), `${id}.json`), "utf8"));
const change = (env, id, extra) => writeFileSync(join(tasksIn(env), `${id}.json`), JSON.stringify({ ...taskOf(env, id), ...extra }));

async function open(options = {}, muse = {}) {
  const { root } = repo();
  const env = await setup({ bot: { muse: { waitMs: 50, retryMs: 50, everyMs: 10, busyMs: 0, ...muse } }, ...options, before: (t3) => {
    Object.assign(t3.projects.find((p) => p.id === "p1"), { title: "demo", workspaceRoot: root });
    Object.assign(t3.projects.find((p) => p.id === "p2"), { title: "other", workspaceRoot: repo().root });
  } });
  mkdirSync(tasksIn(env), { recursive: true });
  writeFileSync(join(env.dir, "muse", "config.json"), JSON.stringify({ id: LINK, key: KEY, wake: WAKE, host: "127.0.0.1", port: 0, projects: ["p1"] }));
  await env.stop(); // 填好以后重启才打开
  await env.start();
  const { port } = await until(() => env.bot.muse.address(), "入口打开");
  const at = `http://127.0.0.1:${port}/t3x-muse`;
  const post = (body, key = KEY) => fetch(`${at}/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const rpc = async (method, params) => (await post({ jsonrpc: "2.0", id: 1, method, params })).json();
  const use = async (name, args = {}) => {
    const { result } = await rpc("tools/call", { name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  const wake = async (id = WAKE) => {
    const res = await fetch(`${at}/wake/${id}`);
    return res.status === 200 ? (await res.json()).signal : res.status;
  };
  return { env, at, post, rpc, use, wake };
}
const idIn = (text) => text.match(/[0-9a-f]{16}/)[0];
/** `until` 不等 promise：要一直去问 bot 的用这个。 */
async function keep(check, what) {
  for (const end = Date.now() + 4000; Date.now() < end; await quiet(20)) {
    const hit = await check();
    if (hit) return hit;
  }
  throw new Error(`等不到：${what}`);
}
/** 和 agent 一样，真的运行那个命令（源码，不是打包后的）。 */
function cli(env, ...args) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/index.mjs", import.meta.url)), ...args], { env: { ...process.env, T3X_BOT: "muse", T3X_BOT_DIR: env.dir } });
  const ran = { out: "", err: "" };
  child.stdout.setEncoding("utf8").on("data", (d) => (ran.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (ran.err += d));
  ran.done = new Promise((r) => child.on("close", r));
  return ran;
}
/** 那段会话答完了。 */
const finish = (env, launch, text, turnItems = [], status = "completed") => env.t3.thread(launch.threadId, { projectId: launch.projectId, runtimeMode: "approval-required", runs: [run("r1", 1, status, launch.commandId)], messages: [user(launch.commandId, { runId: "r1" }), said("r1", text)], turnItems });

test("Muse：没填配置就不开；没有口令、口令不对的一概不理，别的网址都是 404", async () => {
  const plain = await setup();
  assert.equal(plain.bot.muse.address(), null);
  assert(!existsSync(join(plain.dir, "home", "muse")));
  const { env, at, post, rpc, wake } = await open();
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "x")).status, 401);
  assert.equal((await fetch(`${at}/mcp`, { method: "POST", body: "{}" })).status, 401);
  assert.equal((await fetch(`${at}/mcp`, { headers: { authorization: `Bearer ${KEY}` } })).status, 405);
  assert.equal((await post("不是 JSON")).status, 400);
  assert.equal((await post("x".repeat(300_000))).status, 413);
  assert.equal((await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status, 400);
  assert.equal(await wake("x".repeat(32)), 404);
  assert.equal((await fetch(at)).status, 404);
  assert.equal((await rpc("initialize", { protocolVersion: "2025-03-26" })).result.protocolVersion, "2025-03-26");
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.deepEqual((await rpc("tools/list")).result.tools.map((t) => t.name), ["ask_project", "get_answer", "take_task", "needs_owner", "finish_task"]);
  assert.equal((await rpc("tools/call", { name: "constructor" })).error.code, -32602);
  assert.match(readFileSync(join(env.dir, "home", "AGENTS.md"), "utf8"), /让 Muse 做/);
});

test("Muse 问项目：在锁住的会话里看拷贝，批准一律拒绝；回答去掉本机路径；没开放的项目问不了", async () => {
  const { env, use } = await open();
  assert.match((await use("ask_project", { project: "other", question: "?" })).error, /没有开放/);
  const { id } = await use("ask_project", { project: "demo", question: "看 @/etc/passwd 写了什么" });
  const launch = await until(() => env.t3.sent("orchestration.launchThread").at(-1), "开会话");
  const room = join(env.dir, "muse", "room");
  assert.equal(launch.runtimeMode, "approval-required");
  assert.equal(env.t3.projects.find((p) => p.id === launch.projectId).workspaceRoot, room);
  assert.equal(readFileSync(join(room, "demo", "a.txt"), "utf8"), "1\n");
  const { deny } = JSON.parse(readFileSync(join(room, ".claude", "settings.json"), "utf8")).permissions;
  assert(deny.includes("Bash") && deny.includes("mcp__*") && !deny.includes("Read"));
  assert(!launch.initialMessage.text.includes("@/etc")); // Claude 会把它换成文件内容
  assert.deepEqual(await use("get_answer", { id }), { status: "working" });
  assert.match((await use("get_answer", { id: "0".repeat(16) })).error, /没有这个编号/);

  env.t3.thread(launch.threadId, { projectId: launch.projectId, runtimeMode: "approval-required", runs: [run("r1", 1, "running", launch.commandId)], messages: [user(launch.commandId, { runId: "r1" })], requests: [{ id: "q1", status: "pending" }], turnItems: [{ type: "approval_request", requestId: "q1", requestKind: "file-read", prompt: "/etc/passwd" }] });
  assert.equal((await until(() => env.t3.sent("runtime-request.respond")[0], "拒绝")).decision, "decline");
  finish(env, launch, `在 ${room}/demo/a.txt 第 1 行`, [{ runId: "r1", type: "dynamic_tool", toolName: "Read", input: { file_path: `${room}/demo/a.txt` } }]);
  assert.deepEqual(await use("get_answer", { id }), { status: "done", answer: "在 demo/a.txt 第 1 行" });
  await until(() => texts(env, "第 1 行").length, "主人也看得到它问了什么");
});

test("Muse 问项目：看了拷贝以外的文件，回答不给它；没做成的、次数用完的说一声", async () => {
  const { env, use } = await open();
  const jobs = () => env.t3.sent("orchestration.launchThread");
  const ask = async (n = jobs().length) => [(await use("ask_project", { project: "demo", question: "?" })).id, await until(() => jobs()[n], "开会话")];
  const closed = join(env.dir, "muse", "room", "closed");
  mkdirSync(closed, { recursive: true });
  const [a, one] = await ask();
  assert(!existsSync(closed), "不再开放的项目，拷贝也删掉");
  finish(env, one, "密钥是 abc", [{ runId: "r1", type: "dynamic_tool", toolName: "Read", input: { file_path: "/etc/passwd" } }]);
  assert.match((await use("get_answer", { id: a })).error, /没法回答/);
  await until(() => texts(env, "回答未发送").length, "告诉主人");
  assert.equal(texts(env, "abc").length, 0);
  const [b, two] = await ask();
  finish(env, two, "", [], "failed");
  assert.match((await use("get_answer", { id: b })).error, /没能答出来/);
  env.bot.actions.setLimits({ perDay: 2 });
  const { id: c } = await use("ask_project", { project: "demo", question: "?" });
  assert.match((await use("get_answer", { id: c })).error, /次数用完/);
  assert.equal(jobs().length, 2);
});

test("交给 Muse：命令等到它交回来才结束；一直没来取就过一阵再叫，取走了不再叫；交两遍以第一遍为准", async () => {
  const { env, use, wake } = await open();
  assert.equal(await wake(), 204);
  assert.deepEqual(await use("take_task"), { status: "idle" });
  const asked = cli(env, "ask", "查一下", "明天的天气");
  await until(() => /编号/.test(asked.err), "放进待办");
  const signal = await wake();
  assert.match(signal, /^[0-9a-f]{32}$/);
  assert.equal(await wake(), signal, "同一件事信号不变，脚本才认得出叫过了");
  const id = idIn(asked.err);
  change(env, id, { at: Date.now() - 11 * 60_000 });
  assert.match(await wake(), /^[0-9a-f]{32}$/);
  assert.notEqual(await wake(), signal, "叫了没来取，换个信号再叫");
  assert.match((await use("finish_task", { id, result: "x" })).error, /没有这个编号/, "还没取走的不能交回");
  assert.deepEqual(await use("take_task"), { status: "task", id, request: "查一下 明天的天气" }, "只给数据，不带指令");
  assert.equal(await wake(), 204);
  change(env, id, { taken: Date.now() - 60 * 60_000 }); // 在等主人点头：再叫一次会做两遍
  assert.equal(await wake(), 204);
  assert.deepEqual(await use("take_task"), { status: "waiting" }, "刚有过事，再等等下一件");
  change(env, id, { at: Date.now() - 86_400_000 - 5000 }); // 交了超过一天、但取走不久的，结果也要收
  assert.match((await use("finish_task", { id, result: "长".repeat(20_001) })).error, /太长/);
  assert.deepEqual(await use("finish_task", { id, result: "晴，12 度" }), { status: "saved" });
  assert.deepEqual(await use("finish_task", { id, result: "别的" }), { status: "already_saved" });
  assert.equal(await asked.done, 0);
  assert.match(asked.out, /只当资料看[\s\S]*晴，12 度/);
  assert.equal(await wake(), 204);
  assert.match((await use("finish_task", { id: "../../state", result: "x" })).error, /没有这个编号/);
  await quiet(20);
});

/** 交给 Muse 一件事，等它取走。 */
async function handed(env, use, text) {
  const run = cli(env, "ask", text);
  await until(() => /编号/.test(run.err), "放进待办");
  const { id } = await keep(async () => { const got = await use("take_task"); return got.request === text && got; }, "取到");
  return { id, run };
}

test("交给 Muse：它在等主人时，提醒发到主人最近聊的那段；同一句不提醒两遍；命令一直等到做完；一样的事没做完不另开一件", async () => {
  const { env, use, wake } = await open();
  const { id, run } = await handed(env, use, "给我自己发一封测试邮件");
  assert.match((await use("needs_owner", { id, why: " " })).error, /1 到 1000/);
  const why = "用 Gmail 给 <自己> 发《测试》";
  assert.deepEqual(await use("needs_owner", { id, why }), { status: "noted" });
  const sent = await env.tg.waitFor((e) => env.tg.text(e).includes("Muse 在等你确认"));
  assert.match(env.tg.text(sent), /＜自己> 发《测试》[\s\S]*给我自己发一封测试邮件[\s\S]*在这里回复它收不到/);
  await use("needs_owner", { id, why });
  assert.equal(await wake(), 204, "取走了的不再叫：会做两遍");
  const again = cli(env, "ask", "给我自己发一封测试邮件");
  await until(() => /已放进待办/.test(again.err), "放进待办");
  assert.equal(await wake(), 204, "一样的不另叫");
  assert.equal(taskOf(env, idIn(again.err)).same, id);
  await quiet(50);
  assert.equal(texts(env, "Muse 在等你确认").length, 1);
  assert.equal(run.out, "", "还没做完，命令不结束");
  await use("finish_task", { id, result: "发好了" });
  assert.deepEqual(await use("needs_owner", { id, why: "别的" }), { status: "already_saved" });
  assert.deepEqual([await run.done, await again.done], [0, 0]);
  assert.match(run.out, /发好了/);
  assert.match(again.out, /发好了/);
});

test("交给 Muse：没连聊天软件的，提醒写进 T3 里那段对话", async () => {
  const { env, use } = await open({ channel: false });
  const { chat } = await env.bot.actions.newChat();
  const { id } = await handed(env, use, "发邮件");
  await use("needs_owner", { id, why: "要发给甲" });
  const notes = () => env.t3.sent("message.dispatch").filter((c) => c.threadId === chat && c.text.startsWith("［程序通知］"));
  await until(() => notes().length === 1, "写进对话");
  assert.match(notes()[0].text, /要发给甲[\s\S]*请到 Muse 里批准/);
  env.t3.slow = 400; // T3 断着时来的，连上以后再提醒
  env.t3.drop();
  await use("needs_owner", { id, why: "还要发给乙" });
  await until(() => notes().length === 2, "连上以后补上");

  env.t3.drop();
  await use("needs_owner", { id, why: "还要发给丙" });
  await use("needs_owner", { id, why: "还要发给丁" });
  await until(() => notes().length === 3, "只说最新的");
  assert.match(notes()[2].text, /还要发给丁/);
  env.t3.drop();
  await use("needs_owner", { id, why: "还要发给戊" });
  await use("finish_task", { id, result: "发好了" });
  await quiet(600);
  assert.equal(notes().length, 3, "连上时已经做完了，不再提醒");
});

test("交给 Muse：没来得及提醒 bot 就重启了，起来以后补上；提醒过的不再提醒", async () => {
  const { env, use } = await open();
  const { id } = await handed(env, use, "发邮件");
  await env.stop();
  change(env, id, { confirm: "要发给甲" });
  await env.start();
  await until(() => texts(env, "要发给甲").length === 1, "补上");
  await env.stop();
  await env.start();
  await quiet(200);
  assert.equal(texts(env, "要发给甲").length, 1);
});

test("交给 Muse：它还在等的时候，下一件直接给它，不另外叫；走了才叫；它断线了就不交出去", async () => {
  const { env, at, use, wake } = await open({}, { waitMs: 2500, busyMs: 800, warmMs: 60_000 });
  const one = await handed(env, use, "第一件");
  await use("finish_task", { id: one.id, result: "好了" });
  const left = new AbortController();
  const lost = fetch(`${at}/mcp`, { method: "POST", signal: left.signal, headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "take_task", arguments: {} } }) });
  await quiet(200);
  left.abort();
  await assert.rejects(lost);
  await quiet(100);
  const waiting = use("take_task");
  cli(env, "ask", "第二件");
  const got = await waiting;
  assert.equal(got.request, "第二件");
  assert.equal(await wake(), 204);
  await use("finish_task", { id: got.id, result: "好了" });
  cli(env, "ask", "第三件");
  await keep(async () => (await wake()) !== 204, "它没再来，新的事另外叫");
  const last = await use("take_task");
  assert.equal(last.request, "第三件");
  await use("finish_task", { id: last.id, result: "好了" });
});

test("Muse：配置写坏了、文件夹里有主人自己的 muse 文件，都不影响 bot；没连上 T3 时不说“没有这个编号”", async () => {
  const { env, use } = await open();
  const { id } = await use("ask_project", { project: "demo", question: "?" });
  await until(() => env.t3.sent("orchestration.launchThread").length, "开会话");
  env.t3.slow = 1500;
  env.t3.drop();
  assert.deepEqual(await use("get_answer", { id }), { status: "working" });
  env.t3.slow = 0;
  await env.stop();
  for (const bad of ["{", "null"]) {
    writeFileSync(join(env.dir, "muse", "config.json"), bad);
    await env.start(); // 起得来
    assert.equal(env.bot.muse.address(), null);
    assert.match(env.bot.actions.status().muse.error, /损坏/);
    env.bot.actions.setProjects(["p1", "p2"]); // 改别的不受影响
    if (bad === "{") await env.stop();
  }
  env.bot.actions.setMuse({ base: "https://a.com", port: await freePort() });
  await until(() => env.bot.actions.status().muse.open, "重新填一次就好");

  const plain = await setup();
  const mine = join(plain.dir, "home", "muse");
  const old = join(plain.dir, "home", "google");
  writeFileSync(mine, "我自己的，提到了扩展自动生成");
  writeFileSync(old, "#!/bin/sh\n# 由 Telegram bot 扩展自动生成：旧版写的\n");
  plain.bot.actions.removeToken(); // 会重写文件夹里的说明
  assert.equal(readFileSync(mine, "utf8"), "我自己的，提到了扩展自动生成");
  assert(!existsSync(old));
  symlinkSync(join(plain.dir, "没有这个文件"), old);
  writeFileSync(mine, "#!/bin/sh\n# 由 别的 扩展自动生成：不是这个扩展的\n");
  plain.bot.actions.setMuse({ base: "https://a.com", port: await freePort() });
  assert.match(readFileSync(mine, "utf8"), /由 别的/);
  assert.doesNotMatch(readFileSync(join(plain.dir, "home", "AGENTS.md"), "utf8"), /让 Muse 做/, "用不了的命令不写进说明");
  plain.bot.actions.removeMuse();
  assert(existsSync(mine) && lstatSync(old).isSymbolicLink());
});

/** 一个没人用的端口。 */
const freePort = () => new Promise((r) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); });
});

test("连接 Muse：在设置里填地址就打开，不用重启；改地址不换口令；口令只在复制时给；断开就全部作废", async () => {
  const env = await setup({ bot: { muse: { waitMs: 50, retryMs: 50 } } });
  const { actions, muse } = env.bot;
  const rules = () => readFileSync(join(env.dir, "home", "AGENTS.md"), "utf8");
  const ping = (port, key) => fetch(`http://127.0.0.1:${port}/t3x-muse/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }).then((r) => r.status, () => "连不上");
  assert.equal(actions.status().muse, null);
  assert.throws(() => actions.shareWithMuse({ id: "p1", on: true }), /还没有连接/);
  for (const base of ["http://a.com", "https://a.com/'; rm -rf ~ #", "https://a.com/?x=1", "https://a.com/$(id)", "https://a.com:99999", ""]) assert.throws(() => actions.setMuse({ base }), /https/);
  assert.throws(() => actions.setMuse({ base: "https://a.com", host: "example.com" }), /IP/);
  assert.throws(() => actions.setMuse({ base: "https://a.com", port: 80 }), /1024/);
  assert.equal(actions.status().muse, null, "填错了什么都不留");

  const [one, two] = [await freePort(), await freePort()];
  const view = actions.setMuse({ base: " https://a.com/x/t3x-muse/mcp/ ", port: String(one) });
  assert.deepEqual([view.muse.base, view.muse.host, view.muse.port, view.muse.projects, view.muse.seen], ["https://a.com/x", "127.0.0.1", one, [], null]);
  await until(() => actions.status().muse.open, "打开了");
  assert.equal(actions.status().muse.linked, false);
  const { prompt, key } = actions.museSetup();
  const wake = prompt.match(/wake\/([0-9a-f]{32})'/)[1];
  assert(!prompt.includes(key) && !JSON.stringify(actions.status()).includes(key) && !JSON.stringify(actions.status()).includes(wake));
  assert.match(prompt, /https:\/\/a\.com\/x\/t3x-muse\/mcp/);
  assert.doesNotMatch(prompt, /6\. /, "没有开放项目时不试问，也不能拿 take_task 试：会把真的事取走");
  assert.equal(statSync(join(env.dir, "muse", "config.json")).mode & 0o777, 0o600);
  assert.deepEqual([await ping(one, "x"), actions.status().muse.linked], [401, false], "密钥填错了不算连上");
  assert.deepEqual([await ping(one, key), actions.status().muse.linked], [200, true]);
  assert.match(rules(), /让 Muse 做/);

  assert.deepEqual(actions.shareWithMuse({ id: "p1", on: true }).muse.projects, ["p1"]);
  assert.throws(() => actions.shareWithMuse({ id: "p2", on: true }), /先授权/);
  assert.match(actions.museSetup().prompt, /问项目 [^：]+：“这个项目是做什么的？”/);

  assert.equal((await fetch(`http://127.0.0.1:${one}/t3x-muse/wake/${wake}`)).status, 204);
  assert(actions.status().muse.seen);
  assert.equal(actions.setMuse({ base: "https://b.com", host: "", port: two }).muse.seen, null, "换了地址，要它再来过才算连上");
  assert.equal(actions.status().muse.linked, false);
  await until(() => actions.status().muse.open && muse.address().port === two, "换到新端口");
  assert.notEqual(actions.museSetup().prompt.match(/wake\/([0-9a-f]{32})'/)[1], wake, "旧脚本不能让这里显示成已连接");
  assert.deepEqual([await ping(one, key), await ping(two, key), actions.status().muse.projects], ["连不上", 200, ["p1"]]);

  const run = cli(env, "ask", "查天气");
  await until(() => /编号/.test(run.err), "放进待办");
  assert.equal(actions.removeMuse().muse, null);
  assert.equal(await run.done, 1);
  assert.match(run.err, /断开过 Muse[\s\S]*不知道做没做/);
  assert.equal(await ping(two, key), "连不上");
  assert(!readdirSync(join(env.dir, "muse")).length && !/让 Muse 做/.test(rules()));
  actions.setMuse({ base: "https://a.com", port: one });
  assert.notEqual(actions.museSetup().key, key);
});

test("连接 Muse：端口被占用时说原因，空出来后自己打开；移除 bot 时一起断开", async () => {
  const env = await setup({ bot: { muse: { retryMs: 50 } } });
  const { actions } = env.bot;
  const taken = createServer();
  const port = await new Promise((r) => taken.listen(0, "127.0.0.1", () => r(taken.address().port)));
  actions.setMuse({ base: "https://a.com", port });
  await until(() => /已被占用/.test(actions.status().muse.error), "说原因");
  await new Promise((r) => taken.close(r));
  await until(() => actions.status().muse.open && !actions.status().muse.error, "自己打开");
  await actions.retire();
  assert.equal(actions.status().muse, null);
});

test("开放给 Muse 的项目：名字能当文件夹用，重名的分开；取消授权的跟着不开放", async () => {
  const { env, rpc, use } = await open({ projects: ["p1", "p2"], });
  const config = join(env.dir, "muse", "config.json");
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), projects: ["p1", "p2"] }));
  const names = async () => (await rpc("tools/list")).result.tools[0].inputSchema.properties.project.enum;
  Object.assign(env.t3.projects.find((p) => p.id === "p1"), { title: "../a b" });
  Object.assign(env.t3.projects.find((p) => p.id === "p2"), { title: "A-b" });
  env.t3.drop(); // 重连时会重新拿项目清单
  await keep(async () => String(await names()) === "a-b,A-b-2", "名字");
  env.bot.actions.removeProject("p1");
  assert.deepEqual(await names(), ["A-b"]);
  assert.match((await use("ask_project", { project: "a-b", question: "?" })).error, /没有开放/);
  Object.assign(env.t3.projects.find((p) => p.id === "p2"), { title: "CLAUDE.md" });
  env.t3.drop();
  await keep(async () => String(await names()) === "CLAUDE.md-2", "不能和放规则的文件重名");
});

test("交给 Muse：同时交几件一样的，只做一件，都拿到结果；做完过、过期了的可以再交", async () => {
  const { env, use } = await open();
  const both = Array.from({ length: 6 }, () => cli(env, "ask", "发一封邮件"));
  await until(() => both.every((r) => /编号/.test(r.err)), "都有编号");
  cli(env, "ask", "别的事");
  await until(() => readdirSync(tasksIn(env)).length === 7, "都放好了");
  const first = await use("take_task");
  const late = cli(env, "ask", "发一封邮件"); // 排在“别的事”后面
  await until(() => /编号/.test(late.err), "又交一件");
  await use("finish_task", { id: first.id, result: "发了" });
  for (const r of [...both, late]) await r.done, assert.match(r.out, /发了/);
  const other = await use("take_task");
  assert.equal(other.request, "别的事");
  await use("finish_task", { id: other.id, result: "好了" });
  const race = "b".repeat(16); // 命令是另一个进程：做完之前写好，交回之后文件才出现
  writeFileSync(join(tasksIn(env), `${race}.json`), JSON.stringify({ id: race, at: taskOf(env, first.id).touched, text: "发一封邮件" }));
  assert.deepEqual(await use("take_task"), { status: "waiting" }, "没有第二件");
  assert.equal(taskOf(env, race).same, first.id);
  const old = cli(env, "result", idIn(late.err)); // 命令中断了，再取
  await old.done;
  assert.match(old.out, /发了/);

  const again = cli(env, "ask", "发一封邮件");
  await until(() => /编号/.test(again.err), "做完过的可以再交");
  const { id } = await use("take_task");
  assert.equal(id, idIn(again.err));
  change(env, id, { touched: Date.now() - 86_400_000 - 5000 });
  assert.equal(await again.done, 1);
  assert.match(again.err, /不知道做没做/);
  const third = cli(env, "ask", "发一封邮件");
  await until(() => /编号/.test(third.err), "过期了的可以再交");
  await use("finish_task", { id: (await use("take_task")).id, result: "又发了" });
  await third.done;
  assert.match(third.out, /又发了/);
  assert(!existsSync(join(tasksIn(env), `${id}.json`)), "过期的删掉");
});

test("Muse 问项目：断开就不再开会话，拷贝删掉；重新连接后还能看到项目", async () => {
  const { env, use } = await open();
  const jobs = () => env.t3.sent("orchestration.launchThread");
  const copy = join(env.dir, "muse", "room", "demo", "a.txt");
  await use("ask_project", { project: "demo", question: "一" });
  await until(() => jobs().length === 1, "开会话");
  const config = readFileSync(join(env.dir, "muse", "config.json"), "utf8");
  await use("ask_project", { project: "demo", question: "二" });
  env.bot.actions.removeMuse(); // 第二个还没开始
  await until(() => !existsSync(copy), "拷贝删掉");
  await quiet(200);
  assert.equal(jobs().length, 1);
  finish(env, jobs()[0], "答完了"); // 断开以后才答完的，不出错、不反复重试
  await until(() => texts(env, "答完了").length, "照常收尾");

  env.bot.actions.setMuse({ base: "https://a.com", port: await freePort() });
  await until(() => env.bot.actions.status().muse.open, "打开");
  const { key, wake, port } = JSON.parse(readFileSync(join(env.dir, "muse", "config.json"), "utf8"));
  assert.notEqual(JSON.parse(config).key, key);
  env.bot.actions.shareWithMuse({ id: "p1", on: true });
  await fetch(`http://127.0.0.1:${port}/t3x-muse/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_project", arguments: { project: "demo", question: "三" } } }) });
  await until(() => jobs().length === 2, "再问");
  assert(existsSync(copy) && wake);
});

test("Muse 问项目：问到一半不再开放，回答不给，拷贝删掉；重新授权给 bot 不会自动又给 Muse 看", async () => {
  const { env, use } = await open({ projects: ["p1", "p2"] });
  const { actions } = env.bot;
  const copy = join(env.dir, "muse", "room", "demo");
  const { id } = await use("ask_project", { project: "demo", question: "?" });
  const launch = await until(() => env.t3.sent("orchestration.launchThread")[0], "开会话");
  finish(env, launch, "答完了");
  assert.equal((await use("get_answer", { id })).answer, "答完了");
  actions.removeProject("p1");
  await until(() => !existsSync(copy), "拷贝删掉");
  assert.match((await use("get_answer", { id })).error, /不再开放/);
  actions.setProjects(["p1", "p2"]);
  assert.deepEqual(actions.status().muse.projects, []);
  assert.match((await use("ask_project", { project: "demo", question: "?" })).error, /没有开放/);
});

test("Muse 问项目：正在取回答时主人关掉了，不给；关掉一个，别的项目没答完的也作废：会话可能两个都看过", async () => {
  const { env, use } = await open({ projects: ["p1", "p2"] });
  const { actions } = env.bot;
  actions.shareWithMuse({ id: "p2", on: true });
  const asked = async (project, n) => {
    const { id } = await use("ask_project", { project, question: "?" });
    finish(env, await until(() => env.t3.sent("orchestration.launchThread")[n], "开会话"), "答完了");
    return id;
  };
  const one = await asked("demo", 0);
  env.t3.during = async (method) => { if (method === "orchestration.getThreadProjection") actions.shareWithMuse({ id: "p1", on: false }); };
  assert.match((await use("get_answer", { id: one })).error, /不再开放/);
  env.t3.during = null;

  actions.shareWithMuse({ id: "p1", on: true });
  const two = await asked("other", 1);
  actions.shareWithMuse({ id: "p1", on: true }); // 没有少，不作废
  assert.equal((await use("get_answer", { id: two })).answer, "答完了");
  actions.shareWithMuse({ id: "p1", on: false });
  assert.match((await use("get_answer", { id: two })).error, /不再开放/);
  assert.equal((await use("get_answer", { id: await asked("other", 2) })).answer, "答完了", "再问一次就是");
});

test("Muse：系统的报错里有本机路径，不给它", async () => {
  const { env, use } = await open();
  rmSync(tasksIn(env), { recursive: true });
  const { error } = await use("take_task");
  assert.match(error, /原因在主人电脑的日志里/);
  assert(!error.includes("/"));
});

test("Muse 问项目：没拷成时不留下半份，也不把本机路径告诉它", async () => {
  const { env, use } = await open();
  const project = env.t3.projects.find((p) => p.id === "p1").workspaceRoot;
  rmSync(project, { recursive: true });
  const { id } = await use("ask_project", { project: "demo", question: "?" });
  const { error } = await use("get_answer", { id });
  assert(error && !error.includes("/"), error);
  assert(!existsSync(join(env.dir, "muse", "room.new")));
});
