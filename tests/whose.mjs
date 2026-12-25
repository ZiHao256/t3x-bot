// 派出去的会话里，这一轮算 bot 的还是主人自己的、替哪段对话做的；认领、换绑时也不能弄错。
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { edited, homeProject, quiet, run, said, setup, talk, texts, until, user } from "./helpers.mjs";

const told = (env, id) => env.t3.sent("message.dispatch").filter((c) => c.threadId === id);
const open = async (env) => (await env.bot.actions.newChat()).chat;
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const halted = (env, id) => ["run.interrupt", "thread.stop"].flatMap((x) => env.t3.sent(x)).filter((c) => c.threadId === id);
const asking = (id, runId) => ({ id: `i${id}`, type: "user_input_request", requestId: id, runId, questions: [] });

/** 一段会话跑过的几轮：每轮写是谁说的（会话 id 是 agent 派的，null 是主人自己），`with` 是中途插进来的话。 */
function rounds(id, list) {
  const runs = [];
  const messages = [];
  for (const [i, { by = null, answer, text, status = "completed", with: more = [], id: mid = answer ? `async-answer:${answer}` : `${id}m${i + 1}`, ...extra }] of list.entries()) {
    const runId = `${id}${i + 1}`;
    const say = (m, from) => user(m, from ? { createdBy: "agent", senderThreadId: from, runId } : { runId });
    runs.push({ ...run(runId, i + 1, status, mid), ...extra });
    messages.push(say(mid, by), ...more.map((x) => (x.answer ? say(`async-answer:${x.answer}`) : say(x.id ?? `${runId}x`, x.by))), ...(text ? [said(runId, text)] : []));
  }
  return { runs, messages };
}
const chat = (env, id) => env.t3.thread(id, { projectId: homeProject(env), title: "对话", ...rounds(id, [{ text: "好" }]) });
const job = (env, id, list, extra) => env.t3.thread(id, { createdBy: "agent", title: id, ...rounds(id, list), ...extra });
/** 正等着批准一条命令；`from` 是问 `q-会话id` 那句的是哪一轮。 */
const pending = (id, from) => ({ runtimeMode: "approval-required", requests: [{ id: `a-${id}`, status: "pending", kind: "command" }], turnItems: [asking(`q-${id}`, from), { requestId: `a-${id}`, type: "approval_request", requestKind: "command", prompt: "rm x" }] });

test("一轮里混着几种话：只要有一句是替 bot 做的，只读照样拒绝、没授权照样停；整轮都是主人自己的不碰", async () => {
  const env = await setup({ channel: false });
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  const home = await open(env);
  chat(env, home);
  const mixed = (id) => [{ by: home }, {}, { answer: `q-${id}`, status: "running", with: [{ by: home }] }]; // 答的是自己那轮问的，中途又派来一句
  const slipped = [{ by: home }, { status: "running", with: [{ answer: "q-slipped" }] }]; // 自己那轮里，答了派来那轮问的
  const own = [{ by: home }, {}, { by: home }, { answer: "q-own", status: "running" }]; // 答的是自己那轮问的
  const refused = (id) => env.t3.sent("runtime-request.respond").filter((c) => c.threadId === id).map((c) => c.decision);
  job(env, "own", own, pending("own", "own2"));
  job(env, "mixed", mixed("mixed"), pending("mixed", "mixed2"));
  await until(() => refused("mixed").length, "混着的");
  job(env, "slipped", slipped, pending("slipped", "slipped1"));
  await until(() => refused("slipped").length, "插进来的");
  job(env, "far", mixed("far"), { projectId: "p2", turnItems: [asking("q-far", "far2")] });
  await until(() => halted(env, "far").length, "没授权的停掉");
  await quiet();
  assert.deepEqual([refused("mixed"), refused("slipped"), refused("own"), halted(env, "own")], [["decline"], ["decline"], [], []]);
});

test("/stop 和进度也看是哪一轮问的：主人自己那轮的不停、不发进度；bot 那轮的照停", async () => {
  const env = await setup();
  const home = await talk(env);
  chat(env, home);
  job(env, "mine", [{ by: home }, {}, { by: home }, { answer: "q1", status: "running" }], { turnItems: [asking("q1", "mine2")], latestRunStartedAt: ago(1) });
  job(env, "bots", [{ by: home }, {}, { answer: "q2", status: "running" }], { turnItems: [asking("q2", "bots1")], latestRunStartedAt: ago(1) });
  await until(() => env.state().workers.mine && env.state().workers.bots, "认得");
  await quiet(100);
  await env.bot.progress.check();
  assert.ok(texts(env, "处理中").some((e) => env.tg.text(e).includes("bots")));
  env.tg.say("/stop");
  await until(() => halted(env, "bots").length, "停掉 bot 的");
  await quiet();
  assert.equal(halted(env, "mine").length + texts(env, "处理中").filter((e) => env.tg.text(e).includes("mine")).length, 0);
});

test("回答的是哪段对话派活时问的，结果就给哪段；那段归档了也不发到手机上", async () => {
  const env = await setup();
  const phone = await talk(env);
  chat(env, phone);
  const desk = await open(env);
  chat(env, desk);
  const list = (q, text) => [{ by: desk }, { by: phone }, { answer: q, text }];
  job(env, "one", list("q1", "只给电脑那段"), { turnItems: [asking("q1", "one1")] });
  await until(() => told(env, desk).some((c) => c.text.includes("只给电脑那段")), "给电脑那段");
  env.t3.refuse = (type) => (type === "message.dispatch" ? new RpcError("x", { message: "归档了" }) : null);
  job(env, "two", list("q2", "谁也收不到"), { turnItems: [asking("q2", "two1")] });
  await until(() => env.state().workers.two?.done === 3, "收尾");
  await quiet();
  assert.equal(told(env, phone).filter((c) => /只给电脑那段|谁也收不到/.test(c.text)).length + texts(env, "只给电脑那段").length + texts(env, "谁也收不到").length, 0);
});

test("派它的那段对话读不了，没授权的照样停", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  chat(env, home);
  await quiet(100);
  env.t3.unreadable = (id) => (id === home ? new RpcError("x", { message: "坏了" }) : null);
  job(env, "w", [{ by: home, text: "头一轮" }, { by: home, status: "running" }], { projectId: "p2" });
  await until(() => halted(env, "w").length, "停掉");
});

test("读的时候 bot 那轮正好做完、主人自己开始了下一轮：不停主人的", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  chat(env, home);
  job(env, "w", [{ by: home, status: "running" }]);
  await until(() => env.state().workers.w, "认得");
  const away = (status) => [{ id: "s1", runId: "w3", status, remoteChild: { environmentId: "mac2", label: "书房" } }];
  const list = [{ by: home }, { answer: "q" }, { by: home, status: "running" }];
  env.t3.during = async (method, { threadId, fields }) => {
    if (method !== "orchestration.getThreadProjection" || threadId !== "w" || !fields.includes("turnItems")) return;
    env.t3.during = null;
    job(env, "w", [...list.slice(0, 2), { by: home }, { status: "running" }], { turnItems: [asking("q", "w1")], subagents: away("running") });
  };
  job(env, "w", list, { turnItems: [asking("q", "w1")], subagents: away("running") });
  await until(() => told(env, home).some((c) => c.text.includes("待停止")), "先等着");
  await quiet();
  assert.equal(halted(env, "w").length, 0);
});

/** 换一个 bot，由另一个账号绑定。 */
async function swap(env) {
  await env.bot.actions.setToken(`2:${"y".repeat(35)}`);
  env.tg.say(`/start ${env.state().pair.code}`, { from: 8 });
  await until(() => env.state().owner?.id === 8, "绑定新主人");
}

test("新对话其实开成了，回话前断了线，这时换了主人：那段照样管，结果只留在 T3", async () => {
  const env = await setup();
  let id;
  env.t3.during = async (method, p) => {
    if (method !== "orchestration.launchThread" || id) return;
    id = p.threadId;
    env.t3.thread(id, { projectId: p.projectId, ...rounds("n", [{ id: p.initialMessage.messageId, status: "running" }]) });
    await swap(env);
    throw new ConnectionLost("断了");
  };
  env.tg.say("旧主人的事");
  await until(() => env.state().inT3.includes(id), "留在 T3");
  env.t3.thread(id, { projectId: homeProject(env), ...rounds("n", [{ id: "tgbot:old", text: "旧主人的结果" }]) });
  await until(() => env.state().homes[id] === 1, "看过了");
  await quiet();
  assert.deepEqual([texts(env, "旧主人的结果").length, env.state().starting ?? null], [0, null]);
});

test("旧主人的图片还在存，新主人已经开了一段：收回旧的，不碰新的", async () => {
  const env = await setup();
  const opening = Promise.withResolvers();
  let id;
  env.t3.during = async (method, p) => {
    if (method === "assets.persistChatAttachments") {
      await swap(env);
      env.tg.say("新主人的事", { from: 8 });
      await opening.promise;
    } else if (method === "orchestration.launchThread") {
      id = p.threadId;
      opening.resolve();
      await quiet(200);
    }
  };
  env.tg.sendFiles([{ data: Buffer.from("A") }], { caption: "旧的那句" });
  await until(() => env.t3.sent("orchestration.launchThread").length, "新主人的开好");
  await quiet();
  assert.deepEqual([Object.keys(env.state().homes), env.t3.sent("orchestration.launchThread").length, env.state().starting ?? null], [[id], 1, null]);
});

for (const [name, fresh] of [["还没选模型，正在问 T3 有哪些", true], ["正在把图片存进 T3", false]]) {
  test(`${name}的时候换了 bot 和主人：旧消息不派出去`, async () => {
    const env = await setup();
    const home = fresh ? null : await talk(env);
    if (home) chat(env, home), await quiet(100);
    else env.bot.actions.setModel(null);
    const from = env.t3.calls.length;
    let swapped;
    env.t3.during = (method) => {
      if (method !== (fresh ? "server.getConfig" : "assets.persistChatAttachments") || swapped) return;
      return (swapped = swap(env));
    };
    if (fresh) env.tg.say("旧的那句");
    else env.tg.sendFiles([{ data: Buffer.from("A") }], { caption: "旧的那句" });
    await until(() => swapped, "换");
    await swapped;
    await quiet();
    assert.ok(!env.t3.calls.slice(from).some((c) => (c.text ?? c.initialMessage?.text ?? "").includes("旧的那句")));
    assert.equal(env.state().starting ?? null, null);
  });
}

test("重新认回来的，已经分别汇报给两段对话的几轮都不再说一遍，也不留着等；同一段只查一次；查不了就过会儿再查，不当成没说过", async () => {
  const env = await setup();
  const phone = await talk(env);
  const report = (id, n) => ({ by: "w", id: `tgbot:report:${id}${n}`, text: "说过" });
  env.t3.thread(phone, { projectId: homeProject(env), ...rounds("a", [{ id: "tgbot:x:1" }, report("w", 1), report("w", 2)]) });
  const desk = await open(env);
  env.t3.thread(desk, { projectId: homeProject(env), ...rounds("c", [{}, report("w", 3)]) });
  await quiet(100);
  let broken = 1;
  const looked = [];
  env.t3.during = async (method, { threadId, fields }) => {
    if (method !== "orchestration.getThreadProjection" || fields.join() !== "messages") return;
    if (broken-- > 0) throw new RpcError("read", { message: "一时读不了" });
    looked.push(threadId);
  };
  job(env, "w", [{ by: phone, text: "查过一" }, { by: phone, text: "查过二" }, { by: desk, text: "查过三" }, { by: desk, text: "没说过的" }]);
  await until(() => told(env, desk).length, "没说过的照样说");
  const { report: id, ready } = env.state().workers.w;
  assert.deepEqual([told(env, phone).length, told(env, desk).length, id, ready, looked], [0, 1, "tgbot:report:w4", "tgbot:report:w4", [phone, desk]]);
  assert.equal(texts(env, "查过").length, 0);
});

test("手机和电脑两段对话轮着派同一个活：跟着派这一轮的那段；中途答了旧问题、撤了还排着的，都不改", async () => {
  const env = await setup();
  const phone = await talk(env);
  chat(env, phone);
  const desk = await open(env);
  chat(env, desk);
  const home = (id) => env.state().workers[id]?.home;
  const wait = (id) => pending(id, `${id}2`);
  job(env, "a", [{ by: phone }, {}, { by: desk, status: "running", with: [{ answer: "q-a" }] }], wait("a")); // 中途答的是自己那轮问的
  job(env, "b", [{ by: desk, status: "running" }, { by: phone, status: "cancelled" }], wait("b"));
  await until(() => home("a") && home("b"), "认得");
  await quiet();
  assert.deepEqual([home("a"), home("b"), texts(env, "rm x").length], [desk, desk, 0]);
  // 查以前汇报过没有的时候，手机那段又接着派了：这一轮的结果还是给电脑那段
  let once = true;
  env.t3.during = async (method, { threadId, fields }) => {
    if (method !== "orchestration.getThreadProjection" || threadId !== desk || fields.join() !== "messages" || !once) return;
    once = false;
    job(env, "c", [{ by: desk, text: "电脑要的" }, { by: phone, status: "running" }]);
    await until(() => home("c") === phone, "手机接着派");
  };
  job(env, "c", [{ by: desk, text: "电脑要的" }]);
  await until(() => told(env, desk).some((c) => c.text.includes("电脑要的")), "给电脑那段");
  assert.ok(!told(env, phone).some((c) => c.text.includes("电脑要的")));
});

test("连上以后先认自己的对话：早就派出去的活改由电脑上新开的那段接着派，批准不发到手机", async () => {
  const env = await setup();
  const phone = await talk(env);
  chat(env, phone);
  job(env, "w", [{ by: phone, status: "running" }], { createdAt: ago(5) });
  await until(() => env.state().workers.w, "认得");
  env.t3.mute = true;
  env.t3.thread("desk", { projectId: homeProject(env), ...rounds("desk", [{ requestedAt: ago(0) }]) });
  job(env, "w", [{ by: phone }, { by: "desk", status: "running" }], { createdAt: ago(5), ...pending("w", "w2") });
  env.t3.mute = false;
  env.t3.drop();
  await until(() => env.state().workers.w.home === "desk", "跟着新的");
  await quiet();
  assert.equal(texts(env, "rm x").length, 0);
});

test("/stop：主人自己那轮不停，后面排着的、答 bot 提问的撤掉", async () => {
  const env = await setup();
  const home = await talk(env);
  chat(env, home);
  job(env, "w", [{ by: home }, { status: "running" }, { answer: "q", status: "queued" }, { status: "queued" }], { turnItems: [asking("q", "w1")] });
  await until(() => env.state().workers.w, "认得");
  env.tg.say("/stop");
  await until(() => env.t3.sent("queued-run.cancel").length, "撤掉");
  await quiet();
  assert.deepEqual([env.t3.sent("queued-run.cancel").map((c) => c.runId), halted(env, "w").length], [["w3"], 0]);
});

test("要停派到别的电脑的，命令没送到就断了，这时主人开始了自己的一轮：连上以后不停它", async () => {
  const env = await setup({ channel: false });
  const home = await open(env);
  chat(env, home);
  const subagents = [{ id: "s1", runId: "w1", status: "running", remoteChild: { environmentId: "mac2", label: "书房" } }];
  env.t3.during = async (method, { type }) => {
    if (type !== "thread.stop") return;
    env.t3.during = null;
    job(env, "w", [{ by: home }, { status: "running" }], { subagents });
    throw new ConnectionLost("断了");
  };
  job(env, "w", [{ by: home, status: "running" }], { subagents });
  await until(() => told(env, home).some((c) => c.text.includes("待停止")), "先等着");
  await quiet(700);
  assert.equal(halted(env, "w").length, 0);
});

test("bot 没连着时：主人新开的对话接着派了早先清理掉的活，那段里还插着别的话，连上以后都认得、照样停", async () => {
  const env = await setup({ channel: false });
  await open(env);
  env.t3.mute = true;
  const old = { projectId: "p2", createdAt: ago(48) };
  job(env, "kept", [{ by: "tgbot:gone", completedAt: ago(47) }, { by: "desk", status: "running" }], old); // 比派它的那段先看到
  env.t3.thread("desk", { projectId: homeProject(env), ...rounds("desk", [{ with: [{ by: "someone" }], requestedAt: ago(1) }, { by: "someone", requestedAt: ago(0) }]) });
  env.t3.mute = false;
  env.t3.drop();
  await until(() => env.state().inT3.includes("desk"), "认得那段对话");
  await until(() => halted(env, "kept").length, "停掉");
  assert.equal(env.state().workers.kept.home, "desk");
});

test("等 T3 说有哪些模型的时候撤了授权：不添加这个项目的定时任务", async () => {
  const env = await setup();
  env.bot.actions.setModel(null);
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("定时任务</b>")), "从模板添加");
  env.tg.press(await edited(env, "从模板添加</b>"), "晨间汇报");
  const where = await edited(env, "选择项目");
  env.t3.during = async (method) => method === "server.getConfig" && env.bot.actions.setProjects([]);
  env.tg.press(where, "demo");
  await quiet(400);
  assert.equal(env.t3.sent("scheduledTasks.upsert").length, 0);
});
