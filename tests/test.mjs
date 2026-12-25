import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approvalKeyboard, outcomeOf, pressQuestion, renderApproval, renderQuestion, showHidden } from "../src/prompts.mjs";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { createTelegram, forTelegram, split } from "../src/telegram.mjs";
import { fakeTelegram } from "./fake-telegram.mjs";
import { TOKEN, cleanups, until, quiet, setup, talk, texts, run, user, said, worker } from "./helpers.mjs";

test("绑定：错的码不理，对的码只能用一次；别人和群聊都不回应", async () => {
  const env = await setup({ paired: false });
  const { code } = env.state().pair;
  env.tg.say("/start 猜的");
  env.tg.say(`/start ${code}`, { chat: { id: -5, type: "group" } });
  await quiet();
  assert.equal(env.state().owner, null);
  env.tg.say(`/start ${code}`);
  await env.tg.waitFor((e) => env.tg.text(e).includes("绑定成功"));
  const before = env.tg.sent.length;
  env.tg.say(`/start ${code}`, { from: 8 });
  env.tg.say("帮我删库", { from: 8 });
  env.tg.say("帮我删库", { chat: { id: -5, type: "group" } });
  await quiet();
  assert.equal(env.state().owner.id, 7);
  assert.equal(env.tg.sent.length, before);
  assert.equal(env.t3.sent("orchestration.launchThread").length, 0);
  assert.equal(statSync(join(env.dir, "state.json")).mode & 0o777, 0o600);
});

test("T3 只补个别项目信息的快照，不会让授权的项目消失", async () => {
  const env = await setup();
  env.t3.emit({ kind: "snapshot", resolvedRepositoryIdentityRoots: ["/other"], snapshot: { projects: [env.t3.projects[1]], threads: [] } });
  assert.deepEqual(env.bot.actions.status().projects.map((p) => [p.id, p.on]), [["p1", true], ["p2", false]]);
  assert.match(readFileSync(join(env.dir, "home", "AGENTS.md"), "utf8"), /projectId `p1`/);
});

test("主对话的回复发到 Telegram 一次；重启、断线重连后不重发也不重派", async () => {
  const env = await setup();
  const home = await talk(env);
  const launch = env.t3.sent("orchestration.launchThread")[0];
  assert.equal(launch.runtimeMode, "auto");
  env.t3.thread(home, { projectId: launch.projectId, runs: [run("r1", 1, "completed", launch.commandId)], messages: [user(launch.commandId), said("r1", "在的")] });
  await env.tg.waitFor((e) => env.tg.text(e) === "在的");
  env.t3.drop();
  await until(() => env.bot.actions.status().status.t3 !== null, "发现断线");
  await until(() => env.bot.actions.status().status.t3 === null, "重连");
  await env.stop();
  await env.start();
  await quiet();
  assert.equal(env.tg.sent.filter((e) => env.tg.text(e) === "在的").length, 1);
  assert.equal(env.t3.sent("orchestration.launchThread").length, 1);
  // 续聊进同一段对话；主人在 T3 里直接打的字，回答留在 T3。
  env.tg.say("继续");
  const next = await until(() => env.t3.sent("message.dispatch").at(-1), "续聊");
  assert.deepEqual([next.threadId, next.text], [home, "继续"]);
  env.t3.thread(home, { projectId: launch.projectId, runs: [run("r1", 1, "completed", launch.commandId), run("r2", 2, "completed", "在T3里打的")], messages: [user("在T3里打的"), said("r2", "只在T3")] });
  await quiet();
  assert.ok(!env.tg.sent.some((e) => env.tg.text(e) === "只在T3"));
});

test("第一次说话：T3 建好项目的推送晚到，也只建一次", async () => {
  const env = await setup({ before: (t3) => (t3.pushMs = 150) });
  await talk(env);
  assert.equal(env.t3.sent("projects.mutate").length, 1);
  assert.equal(texts(env, "处理失败").length, 0);
});

test("退出时撤销通行证", async () => {
  const env = await setup();
  await env.stop();
  assert.deepEqual(new Set(env.passes), new Set(["revoked"]));
  // 还在连接时就要退出，也得收干净。
  env.t3.slow = 200;
  const starting = env.start().catch(() => {});
  await until(() => env.passes.at(-1) === "live", "签发");
  await Promise.race([env.stop(), new Promise((_, no) => setTimeout(() => no(new Error("停不下来")), 1500))]);
  assert.deepEqual(new Set(env.passes), new Set(["revoked"]));
  await starting;
  // 撤不掉的留在账上，下次启动补撤。
  await env.start();
  env.revokeFails = true;
  await env.stop();
  assert.equal(env.state().passes.length, 1);
  env.revokeFails = false;
  await env.start();
  assert.equal(env.passes.filter((p) => p === "live").length, 1);
});

test("派出去的活做完后叫醒主对话，只叫一次", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home, { title: "修 bug" }));
  await until(() => env.state().workers.w, "认出派出去的活");
  const done = worker(home, { title: "修 bug", runs: [run("w1", 1, "completed", "wm")] });
  done.messages.push(said("w1", "修好了"));
  env.t3.thread("w", done);
  const report = await until(() => env.t3.sent("message.dispatch")[0], "汇报");
  assert.deepEqual([report.threadId, report.createdBy, report.senderThreadId], [home, "agent", "w"]); // T3 会告诉主对话这不是主人说的
  assert.match(report.text, /“修 bug”做完了[\s\S]*修好了/);
  await env.stop();
  await env.start();
  await quiet();
  assert.equal(env.t3.sent("message.dispatch").length, 1);
});

test("没授权的项目、完全放行、派出去的活再派的，都会被停掉；无关的会话不碰", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("ok", worker(home));
  env.t3.thread("outside", worker(home, { projectId: "p2" }));
  env.t3.thread("yolo", worker(home, { runtimeMode: "full-access" }));
  await until(() => env.t3.sent("run.interrupt").length === 2, "停掉两个");
  env.t3.thread("grandchild", worker("ok", { projectId: "p2" }));
  env.t3.thread("别人的", worker("别的会话", { projectId: "p2" }));
  await until(() => env.t3.sent("run.interrupt").length === 3, "停掉孙辈");
  await quiet();
  assert.deepEqual(env.t3.sent("run.interrupt").map((c) => c.threadId), ["outside", "yolo", "grandchild"]);
  await env.tg.waitFor((e) => env.tg.text(e).includes("项目“other”未授权"));
});

test("离线时派出去的，重连后不管 T3 按什么顺序给，都认得出来", async () => {
  const env = await setup();
  const home = await talk(env);
  await env.stop();
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  env.t3.thread("grandchild", worker("w", { projectId: "p2", createdAt: ago(1) }));
  env.t3.thread("w", worker(home, { createdAt: ago(2) }));
  await env.start();
  await until(() => env.t3.sent("run.interrupt").some((c) => c.threadId === "grandchild"), "停掉孙辈");
});

test("拦截不等 Telegram；T3 停止失败就不转批准，之后还会再停；中途改权限、取消授权也停", async () => {
  const env = await setup();
  const home = await talk(env);
  env.tg.hold = new Promise((r) => (env.release = r));
  env.t3.thread(home, { runs: [run("r1", 1, "completed", env.t3.sent("orchestration.launchThread")[0].commandId)], messages: [said("r1", "发不出去的回复")] });
  env.t3.refuse = (type) => (type === "run.interrupt" ? new RpcError("stop", [{ _tag: "Fail", error: { message: "忙" } }]) : null);
  env.t3.thread("w", worker(home, { projectId: "p2" }));
  await until(() => env.t3.sent("run.interrupt").length === 1, "Telegram 卡住时也去停");
  env.release();
  env.t3.refuse = null;
  env.t3.thread("w", worker(home, { projectId: "p2", ...approval() }));
  await until(() => env.t3.sent("run.interrupt").length >= 2, "再停一次");
  await env.tg.waitFor((e) => env.tg.text(e).includes("已停止"));

  env.t3.thread("mode", worker(home));
  await until(() => env.state().workers.mode, "认出来");
  env.t3.thread("mode", worker(home, { runtimeMode: "full-access" }));
  await until(() => env.t3.sent("run.interrupt").at(-1).threadId === "mode", "改成完全放行后停掉");
  env.t3.thread("untick", worker(home));
  await until(() => env.state().workers.untick, "认出来");
  env.bot.actions.setProjects([]);
  await until(() => env.t3.sent("run.interrupt").at(-1).threadId === "untick", "取消授权后停掉");
  // 主人自己在 T3 里接着聊，不拦。
  const before = env.t3.sent("run.interrupt").length;
  env.t3.thread("untick", worker(home, { runtimeMode: "full-access", runs: [run("w1", 1, "interrupted", "wm"), run("w2", 2, "running", "主人")], messages: [user("主人")] }));
  await quiet();
  assert.equal(env.t3.sent("run.interrupt").length, before);
});

test("还在干活的旧对话不会被忘掉", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home));
  await until(() => env.state().workers.w, "认出来");
  for (let i = 2; i <= 12; i++) {
    env.tg.say("/new");
    env.tg.say(`第 ${i} 段`);
    await until(() => env.t3.sent("orchestration.launchThread").length === i, "新对话");
  }
  await until(() => Object.keys(env.state().homes).length === 11, "只留最近 10 段和还在干活的那段");
  env.t3.thread("w", worker(home, approval("late", "还在跑")));
  await env.tg.waitFor((e) => env.tg.text(e).includes("还在跑"));
});

test("没选 agent 时跟着主人最近用的，不跟着 bot 自己的对话", async () => {
  const env = await setup();
  await talk(env); // 用 m 开的，是最新的一段
  env.bot.actions.setModel(null);
  env.t3.thread("主人的", { modelSelection: { instanceId: "codex", model: "主人用的" }, updatedAt: "2020-01-01T00:00:00Z" });
  env.tg.say("/new");
  env.tg.say("新的");
  await until(() => env.t3.sent("orchestration.launchThread").length === 2, "新对话");
  assert.equal(env.t3.sent("orchestration.launchThread")[1].modelSelection.model, "主人用的");
});

test("解绑时还没派出去的话，不会再派", async () => {
  const env = await setup();
  env.t3.slow = 600;
  env.t3.drop();
  await until(() => env.bot.actions.status().status.t3 !== null, "断线");
  const id = env.tg.say("这句不该派");
  await until(() => env.tg.queue.some((u) => u.update_id === id && u.seen), "bot 收到");
  await quiet();
  env.bot.actions.removeToken();
  await until(() => env.bot.actions.status().status.t3 === null, "重连");
  await quiet();
  assert.equal(env.t3.sent("orchestration.launchThread").length, 0);
});

test("换绑账号：还等着的批准重新发给新主人，旧账号按了无效", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home, approval()));
  const old = await env.tg.waitFor((e) => env.tg.text(e).includes("rm -rf build"));
  env.bot.actions.pair();
  env.tg.say(`/start ${env.state().pair.code}`, { from: 8 });
  const fresh = await env.tg.waitFor((e) => e.chat_id === 8 && env.tg.text(e).includes("rm -rf build"));
  env.tg.press(old, "允许");
  await env.tg.waitFor((e) => env.tg.text(e) === "仅绑定的账号可操作");
  assert.equal(env.t3.sent("runtime-request.respond").length, 0);
  env.tg.press(fresh, "允许", { from: 8 });
  await until(() => env.t3.sent("runtime-request.respond").length === 1, "新主人批准");
});

const layout = (markup) => markup.inline_keyboard.map((row) => row.map((b) => b.text));
const approval = (id = "q1", prompt = "rm -rf build") => ({ requests: [{ id, status: "pending" }], turnItems: [{ requestId: id, type: "approval_request", requestKind: "command", prompt }] });

test("批准：按一次生效一次，别人按无效，T3 里处理过的会标出来", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("w", worker(home, approval()));
  const ask = await env.tg.waitFor((e) => env.tg.text(e).includes("rm -rf build"));
  assert.ok(ask.text.startsWith("🔐 <b>等待批准：运行命令</b>\ndemo · w\n<pre>rm -rf build</pre>"), ask.text);
  assert.deepEqual(layout(ask.reply_markup), [["允许一次", "拒绝"], ["本会话内允许"]]);
  env.tg.press(ask, "允许", { from: 8 });
  await env.tg.waitFor((e) => env.tg.text(e) === "仅绑定的账号可操作");
  assert.equal(env.t3.sent("runtime-request.respond").length, 0);
  env.tg.press(ask, "本会话内允许");
  env.tg.press(ask, "拒绝");
  await env.tg.waitFor((e) => env.tg.text(e) === "该请求已处理");
  assert.deepEqual(env.t3.sent("runtime-request.respond").map((c) => [c.threadId, c.requestId, c.decision]), [["w", "q1", "acceptForSession"]]);
  // 按完第一行换成结果，命令留着，按钮和说明去掉。
  const done = await env.tg.waitFor((e) => e.method === "editMessageText" && e.message_id === ask.message_id);
  assert.equal(done.text, "<b>✅ 已允许（本会话内）</b>\ndemo · w\n<pre>rm -rf build</pre>");
  assert.equal(done.reply_markup, undefined);

  env.t3.thread("w", worker(home, approval("q2", "ls")));
  const second = await env.tg.waitFor((e) => env.tg.text(e).includes("<pre>ls</pre>"));
  env.t3.thread("w", worker(home, { requests: [{ id: "q2", status: "resolved", decision: "decline" }] }));
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.message_id === second.message_id && e.text.startsWith("<b>❌ 已拒绝（在 T3 中）</b>"));
  env.t3.thread("w", worker(home, approval("q3", "pwd")));
  const third = await env.tg.waitFor((e) => env.tg.text(e).includes("<pre>pwd</pre>"));
  env.t3.thread("w", worker(home));
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.message_id === third.message_id && e.text.includes("已失效"));
});

test("T3 不接受答复时照实说，不显示成已批准", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.refuse = (type) => (type === "runtime-request.respond" ? new RpcError("respond", [{ _tag: "Fail", error: { message: "过期" } }]) : null);
  env.t3.thread("w", worker(home, approval()));
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("rm -rf build")), "允许");
  const edited = await env.tg.waitFor((e) => e.method === "editMessageText");
  assert.match(edited.text, /提交失败/);
  assert.ok(!edited.text.includes("✅"));
  // 请求其实还等着：重新发一条能按的。
  env.t3.refuse = null;
  const again = await until(() => env.tg.sent.filter((e) => e.method === "sendMessage" && env.tg.text(e).includes("rm -rf build"))[1], "重新发出");
  env.tg.press(again, "允许");
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("✅"));
});

test("提问：按钮和打字都能回答，多个问题逐个问", async () => {
  const env = await setup();
  const home = await talk(env);
  const questions = [
    { id: "a", question: "用哪个？", options: [{ label: "甲" }, { label: "乙" }] },
    { id: "b", question: "叫什么？", options: [] },
  ];
  env.t3.thread(home, { requests: [{ id: "q", status: "pending" }], turnItems: [{ requestId: "q", type: "user_input_request", questions }] });
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("用哪个？")), "乙");
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("叫什么？"));
  env.tg.say("小明");
  const reply = await until(() => env.t3.sent("runtime-request.respond")[0], "答复");
  assert.deepEqual(reply.answers, { a: "乙", b: "小明" });
});

test("退出时把手上这条处理完并记好账，重启后不再来一遍", async () => {
  const env = await setup();
  let release;
  env.tg.hold = new Promise((r) => (release = r));
  const id = env.tg.say("/new");
  await until(() => env.tg.queue.some((u) => u.update_id === id && u.seen), "bot 收到");
  await new Promise((r) => setTimeout(r, 50));
  const stopping = env.stop();
  release();
  await stopping;
  assert.equal(env.state().offset, id + 1);
  await env.start();
  await quiet();
  assert.equal(env.tg.sent.filter((e) => env.tg.text(e).includes("已新建对话")).length, 1);
});

test("Telegram 出错没发出去的批准，过一会儿自己补发", async () => {
  const env = await setup();
  const home = await talk(env);
  let fails = 1;
  env.tg.failNext = (method) => (method === "sendMessage" && fails-- > 0 ? { error_code: 403, description: "暂时不行" } : null);
  env.t3.thread("w", worker(home, approval()));
  await env.tg.waitFor((e) => env.tg.text(e).includes("rm -rf build"));
});

test("主对话里的子代理用了完全放行，也停", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread("child", worker(home, { root: home, projectId: env.state().homeProjectId, runtimeMode: "full-access" }));
  await until(() => env.t3.sent("run.interrupt").at(-1)?.threadId === "child", "停掉子代理");
});

test("记下答案后马上退出、Telegram 又重发同一条：不会拿它再答下一题", async () => {
  const env = await setup();
  const home = await talk(env);
  const questions = [{ id: "a", question: "第一题", options: [] }, { id: "b", question: "第二题", options: [] }];
  env.t3.thread(home, { requests: [{ id: "q", status: "pending" }], turnItems: [{ requestId: "q", type: "user_input_request", questions }] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("第一题"));
  const id = env.tg.say("蓝");
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("第二题"));
  await env.stop();
  writeFileSync(join(env.dir, "state.json"), JSON.stringify({ ...env.state(), offset: id }));
  await env.start();
  await until(() => env.state().offset === id + 1, "重发的处理完");
  assert.equal(env.t3.sent("runtime-request.respond").length, 0);
  env.tg.say("红");
  assert.deepEqual((await until(() => env.t3.sent("runtime-request.respond")[0], "答复")).answers, { a: "蓝", b: "红" });
});

test("完整内容没送到，就不给批准按钮", async () => {
  const env = await setup();
  const home = await talk(env);
  env.tg.failNext = (method) => (method === "sendDocument" ? { error_code: 400, description: "不收" } : null);
  env.t3.thread("w", worker(home, approval("q1", `echo ${"x".repeat(5000)}`)));
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("需在 T3 中批准"));
  assert.equal(m.reply_markup, undefined);
  env.t3.thread("w", worker(home));
  const done = await env.tg.waitFor((e) => e.method === "editMessageText" && e.message_id === m.message_id);
  assert.ok(!done.text.includes("上面的文件"), done.text); // 文件没发出去，别说在上面
});

test("发完整文件时换了绑定：新主人先收到文件，再收到按钮", async () => {
  const env = await setup();
  const home = await talk(env);
  let release;
  env.tg.hold = new Promise((r) => (release = r));
  env.t3.thread("w", worker(home, approval("q1", `echo ${"x".repeat(5000)}`)));
  await quiet(); // 文件正在发
  env.bot.actions.pair();
  env.tg.say(`/start ${env.state().pair.code}`, { from: 8 });
  await until(() => env.state().owner.id === 8, "换绑");
  release();
  await env.tg.waitFor((e) => e.chat_id === 8 && env.tg.text(e).includes("等待批准"));
  await quiet();
  const toNew = env.tg.sent.filter((e) => String(e.chat_id) === "8" && (e.method === "sendDocument" || env.tg.text(e).includes("等待批准")));
  assert.deepEqual(toNew.map((e) => e.method), ["sendDocument", "sendMessage"]);
});

const ask = (questions, id = "q") => ({ requests: [{ id, status: "pending" }], turnItems: [{ requestId: id, type: "user_input_request", questions }] });
const restartAt = async (env, change) => {
  await env.stop();
  writeFileSync(join(env.dir, "state.json"), JSON.stringify({ ...env.state(), ...change }));
  await env.start();
};

test("多选：Telegram 重发同一次点按，不会把选好的又取消", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, ask([{ id: "a", question: "选几个", multiSelect: true, options: [{ label: "甲" }, { label: "乙" }] }]));
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("选几个"));
  const id = env.tg.press(m, "甲");
  await until(() => env.state().offset === id + 1, "选好");
  await restartAt(env, { offset: id });
  await until(() => env.state().offset === id + 1, "重发的处理完");
  env.tg.press(m, "完成");
  assert.deepEqual((await until(() => env.t3.sent("runtime-request.respond")[0], "答复")).answers, { a: ["甲"] });
});

test("画面没能更新时，主人看着旧题打的、按的都不算数", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, ask([{ id: "a", question: "第一题", options: [] }, { id: "b", question: "第二题", multiSelect: true, options: [{ label: "甲" }, { label: "乙" }] }]));
  const m = await env.tg.waitFor((e) => env.tg.text(e).includes("第一题"));
  let broken = true;
  env.tg.failNext = (method) => (broken && method === "editMessageText" ? { error_code: 400, description: "改不了" } : null);
  env.tg.say("蓝");
  env.tg.say("还是红吧", { reply: m.message_id });
  await env.tg.waitFor((e) => env.tg.text(e).includes("刚刚更新"));
  broken = false;
  env.tg.say("红", { reply: m.message_id });
  const second = await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("第二题"));
  broken = true;
  env.tg.press(second, "甲");
  env.tg.press(second, "完成"); // 屏幕上还是一个都没选
  await until(() => env.tg.sent.filter((e) => e.method === "answerCallbackQuery" && e.text?.includes("刚刚更新")).length === 1, "提醒");
  assert.equal(env.t3.sent("runtime-request.respond").length, 0);
  broken = false;
  env.tg.press(second, "完成");
  const shown = await env.tg.waitFor((e) => e.method === "editMessageText" && e.reply_markup?.inline_keyboard.flat().some((b) => b.text === "✅ 1. 甲"));
  env.tg.press(shown, "完成");
  assert.deepEqual((await until(() => env.t3.sent("runtime-request.respond")[0], "答复")).answers, { a: "蓝", b: ["甲"] });
});

test("T3 收下了答案、还没记账就退出：重发的那句话不会拿去答下一个提问，也不当成新的活", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, ask([{ id: "a", question: "第一问", options: [] }], "q1"));
  await env.tg.waitFor((e) => env.tg.text(e).includes("第一问"));
  const [[key, prompt]] = Object.entries(env.state().prompts);
  await env.stop();
  const id = env.tg.push({}) + 1; // 下一条的编号
  env.t3.thread(home, ask([{ id: "b", question: "第二问", options: [] }], "q2"));
  await restartAt(env, { prompts: { [key]: { ...prompt, last: id, answers: { a: "蓝" } } } });
  await env.tg.waitFor((e) => env.tg.text(e).includes("第二问"));
  const before = env.t3.calls.length;
  assert.equal(env.tg.say("蓝"), id);
  await until(() => env.state().offset === id + 1, "重发的处理完");
  assert.equal(env.t3.calls.length, before);
});

test("/new 开新对话，/stop 停下主对话和它派的活", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { runs: [run("r1", 1, "running", "x")] });
  env.t3.thread("w", worker(home));
  await until(() => env.state().workers.w, "认出派出去的活");
  env.tg.say("/stop");
  await env.tg.waitFor((e) => env.tg.text(e).startsWith("<b>停止任务</b>"));
  assert.deepEqual(env.t3.sent("thread.stop").map((c) => c.threadId), [home, "w"]);
  // 有一个停不掉，不耽误停其余的，也照实说。
  env.t3.thread(home, { runs: [run("r2", 2, "running", "x")] });
  env.t3.thread("w", worker(home, { runs: [run("w2", 2, "running", "wm")] }));
  env.t3.refuse = (type) => (type === "thread.stop" && env.t3.sent("thread.stop").at(-1).threadId === home ? new RpcError("stop", [{ _tag: "Fail", error: { message: "刚做完" } }]) : null);
  env.tg.say("/stop");
  const partly = await env.tg.waitFor((e) => env.tg.text(e).includes("停止失败"));
  assert.match(env.tg.text(partly), /已停止：\n• w/);
  env.tg.say("/new");
  env.tg.say("另一件事");
  await until(() => env.t3.sent("orchestration.launchThread").length === 2, "新对话");
});

test("干活时说的话插进当前这轮，回答只发一次；整轮都是在 T3 里打的才不发", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { runs: [run("r1", 1, "running", "在T3里打的")], messages: [user("在T3里打的")] });
  env.tg.say("顺便看下乙");
  const sent = await until(() => env.t3.sent("message.dispatch")[0], "插话");
  assert.deepEqual([sent.deliveryIntent, sent.creationSource], ["auto", "web"]);
  const seen = await env.tg.waitFor((e) => e.method === "setMessageReaction"); // 交给 T3 了，点个 👀
  assert.equal(seen.reaction[0].emoji, "👀");
  // T3 把插进来的话记在同一轮里。
  env.t3.thread(home, { runs: [run("r1", 1, "completed", "在T3里打的")], messages: [user("在T3里打的", { runId: "r1" }), user(sent.commandId, { runId: "r1" }), said("r1", "甲和乙都看了")] });
  await env.tg.waitFor((e) => env.tg.text(e) === "甲和乙都看了");
  // 派出去的活的汇报不插话，排队。
  const done = worker(home, { runs: [run("w1", 1, "completed", "wm")] });
  env.t3.thread("w", done);
  const report = await until(() => env.t3.sent("message.dispatch")[1], "汇报");
  assert.deepEqual([report.deliveryIntent, report.dispatchMode.type], [undefined, "queue_after_active"]);
});

test("/status、/projects、/help 由程序回答，不惊动 agent；T3 断线时也答得出", async () => {
  const env = await setup();
  env.tg.say("/status");
  await env.tg.waitFor((e) => env.tg.text(e).includes("当前对话：无"));
  const home = await talk(env);
  env.t3.thread(home, { title: "聊<天>", runs: [run("r1", 1, "running", "x")], latestRunStartedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
  env.t3.thread("w", worker(home, { title: "修 bug", ...approval() }));
  await until(() => env.state().workers.w, "认出派出去的活");
  const before = env.t3.calls.length;
  env.tg.say("/status");
  const status = env.tg.text(await env.tg.waitFor((e) => env.tg.text(e).includes("进行中的任务：1 项")));
  assert.match(status, /^<b>@\w+ · 等待处理<\/b>\n\n当前对话：聊&lt;天&gt;\n对话状态：处理中（5 分钟）\n模型：m\n待处理：\d 项/);
  assert.match(status, /<b>修 bug<\/b>\n   demo · 等待处理/);
  env.tg.say("/projects");
  const list = env.tg.text(await env.tg.waitFor((e) => env.tg.text(e).includes("项目与权限</b>")));
  assert.ok(list.includes("• demo") && !list.includes("other"));
  env.tg.say("/help");
  await env.tg.waitFor((e) => env.tg.text(e).includes("/compact"));
  assert.equal(env.t3.calls.length, before);
  env.t3.slow = 600;
  env.t3.drop();
  await until(() => env.bot.actions.status().status.t3 !== null, "断线");
  for (const c of ["/status", "/model", "/compact"]) env.tg.say(c);
  await env.tg.waitFor((e) => env.tg.text(e).includes("以下为断开前的状态"));
  await until(() => env.tg.sent.filter((e) => env.tg.text(e).includes("请稍后重试")).length === 2, "两个都马上回话");
});

test("/model：先选 agent 再选模型，这段对话和新对话都换；别人按无效，按过的菜单失效", async () => {
  const env = await setup();
  const home = await talk(env);
  env.tg.say("/model");
  const first = await env.tg.waitFor((e) => env.tg.text(e).includes("选择提供方"));
  assert.deepEqual(first.reply_markup.inline_keyboard.flat().map((b) => b.text), ["✓ Claude", "Pi", "跟随最近使用", "收起"]);
  assert.ok(first.text.includes("当前对话：Claude · Opus"));
  env.tg.press(first, "Claude", { from: 8 });
  await env.tg.waitFor((e) => env.tg.text(e) === "仅绑定的账号可操作");
  env.tg.press(first, "Claude");
  const second = await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("对话模型</b>\nClaude"));
  assert.deepEqual(layout(second.reply_markup), [["✓ Opus", "Sonnet"], ["‹ 返回", "收起"]]);
  env.tg.press(first, "Pi");
  await env.tg.waitFor((e) => env.tg.text(e).includes("菜单已失效"));
  env.tg.press(second, "Sonnet");
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("当前对话和新对话：Sonnet"));
  const set = env.t3.sent("thread.model-selection.set");
  assert.deepEqual(set.map((c) => [c.threadId, c.modelSelection]), [[home, { instanceId: "claudeAgent", model: "s" }]]);
  assert.deepEqual(env.state().model, { instanceId: "claudeAgent", model: "s" });
  // 断线时按菜单马上回话，重连后还能按；换了对话，旧菜单就失效。
  env.tg.say("/model");
  const late = await until(() => env.tg.sent.filter((e) => e.method === "sendMessage" && env.tg.text(e).includes("选择提供方"))[1], "菜单");
  env.t3.slow = 400;
  env.t3.drop();
  await until(() => env.bot.actions.status().status.t3 !== null, "断线");
  env.tg.press(late, "Claude");
  await env.tg.waitFor((e) => env.tg.text(e).includes("请稍后重试"));
  await until(() => env.bot.actions.status().status.t3 === null, "重连");
  env.tg.say("/new");
  env.tg.press(late, "Claude");
  await until(() => env.tg.sent.filter((e) => env.tg.text(e).includes("菜单已失效")).length === 2, "旧菜单失效");
  await env.stop();
  writeFileSync(join(env.dir, "state.json"), JSON.stringify({ ...env.state(), current: home }));
  await env.start();
  // T3 不让换时照实说，也不改以后用的。
  env.t3.refuse = (type) => (type === "thread.model-selection.set" ? new RpcError("set", [{ _tag: "Fail", error: { message: "换不了" } }]) : null);
  env.tg.say("/model");
  env.tg.press(await until(() => env.tg.sent.filter((e) => e.method === "sendMessage" && env.tg.text(e).includes("选择提供方"))[2], "菜单"), "Claude");
  env.tg.press(await until(() => env.tg.sent.filter((e) => e.method === "editMessageText" && e.text.includes("对话模型</b>\nClaude"))[1], "第二层"), "Opus");
  await env.tg.waitFor((e) => env.tg.text(e).includes("处理失败") && env.tg.text(e).includes("换不了"));
  assert.equal(env.state().model.model, "s");
});

test("/model：可以返回上一层；收起就什么都不改，断线时也能关", async () => {
  const env = await setup();
  await talk(env);
  env.tg.say("/model");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("选择提供方")), "Pi");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("对话模型</b>\nPi")), "返回");
  const again = await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("选择提供方"));
  env.t3.slow = 400;
  env.t3.drop();
  await until(() => env.bot.actions.status().status.t3 !== null, "断线");
  env.tg.press(again, "收起");
  assert.equal((await env.tg.waitFor((e) => e.method === "editMessageText" && e.text === "已收起。")).reply_markup, undefined);
  assert.equal(env.t3.sent("thread.model-selection.set").length, 0);
  assert.equal(env.state().model.model, "m");
});

test("/resume 回到旧对话接着说，并重新告诉它能碰哪些项目；归档了的不列", async () => {
  const env = await setup();
  const first = await talk(env, "第一段");
  env.t3.thread(first, { title: "第一段" });
  for (const [i, title] of ["第二段", "第三段"].entries()) {
    env.tg.say("/new");
    env.tg.say(title);
    const id = (await until(() => env.t3.sent("orchestration.launchThread")[i + 1], title)).threadId;
    env.t3.thread(id, { title, archivedAt: title === "第二段" ? new Date().toISOString() : null });
  }
  env.tg.say("/resume");
  const menu = await env.tg.waitFor((e) => env.tg.text(e).includes("切换对话</b>"));
  assert.deepEqual(menu.reply_markup.inline_keyboard.flat().map((b) => b.text.split(" · ")[0]), ["第一段", "收起"]);
  assert.ok(menu.text.includes("当前："), menu.text);
  env.tg.press(menu, "第一段");
  await env.tg.waitFor((e) => e.method === "editMessageText" && e.text.includes("已切换对话"));
  assert.equal(Object.keys(env.state().homes).at(-1), first);
  env.tg.say("接着说");
  const next = await until(() => env.t3.sent("message.dispatch")[0], "续聊");
  assert.equal(next.threadId, first);
  assert.match(next.text, /现在能碰的项目是[\s\S]*demo[\s\S]*接着说$/);
});

test("/stop：做完的活很多也不排队等着看；停到一半断线，说清楚没看全，不卡住后面的话", async () => {
  const env = await setup();
  const home = await talk(env);
  for (let i = 0; i < 12; i++) env.t3.thread(`w${i}`, worker(home, { runs: [run(`d${i}`, 1, "completed", "wm")] }));
  env.t3.thread("last", worker(home));
  await until(() => env.state().workers.last && env.state().workers.w11, "都认得");
  env.t3.readMs = 150;
  const from = Date.now();
  env.tg.say("/stop");
  await until(() => env.t3.sent("thread.stop").some((c) => c.threadId === "last"), "停下");
  assert.ok(Date.now() - from < 1000, `用了 ${Date.now() - from} 毫秒`);
  await env.tg.waitFor((e) => env.tg.text(e).startsWith("<b>停止任务</b>"));
  env.t3.slow = 1500; // 重连要等一会儿
  env.t3.unreadable = () => (env.t3.drop(), new ConnectionLost("断开"));
  env.tg.say("/stop");
  await env.tg.waitFor((e) => env.tg.text(e).includes("与 T3 的连接中断"), 1200);
});

test("/stop：发的时候还排着、看到时已经开始做的，也停", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { runs: [run("r1", 1, "running", "x")] });
  const w = (status) => env.t3.thread("w", worker(home, { runs: [run("w1", 1, "completed", "wm"), run("w2", 2, status, "wm2")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("wm2", { createdBy: "agent", senderThreadId: home })] }));
  w("queued");
  await until(() => env.state().workers.w, "认得");
  await quiet();
  env.t3.readMs = 200;
  env.tg.say("/stop");
  await quiet(100); // 正在看主对话
  w("running");
  await until(() => env.t3.sent("thread.stop").some((c) => c.threadId === "w"), "停下");
});

test("派出去的活攒了几轮没报：每一轮都送回当时派它的那段对话", async () => {
  const env = await setup();
  const home = await talk(env);
  const ask = (id, runId, from) => user(id, { runId, ...(from ? { createdBy: "agent", senderThreadId: from } : {}) });
  const first = [ask("wm", "w1", home), said("w1", "第一轮")];
  env.t3.thread("w", worker(home, { runs: [run("w1", 1, "completed", "wm")], messages: first }));
  const told = (id, text) => env.t3.sent("message.dispatch").some((c) => c.threadId === id && c.text.includes(text));
  await until(() => told(home, "第一轮"), "报过第一轮");
  env.tg.say("/new");
  env.tg.say("另一件事");
  const next = await until(() => env.t3.sent("orchestration.launchThread").map((c) => c.threadId).find((id) => id !== home), "新对话");
  env.t3.thread("w", worker(home, {
    runs: [run("w1", 1, "completed", "wm"), run("w2", 2, "completed", "tgbot:card:x"), run("w3", 3, "completed", "wm3")],
    messages: [...first, ask("tgbot:card:x", "w2"), said("w2", "第二轮"), ask("wm3", "w3", next), said("w3", "第三轮")],
  }));
  await until(() => told(next, "第三轮"), "第三轮给新的");
  assert.ok(told(home, "第二轮") && !told(next, "第二轮"));
});

test("/stop：自己说完了，后台任务、子代理还在做的，也停；主人自己开始的那轮留下的不停", async () => {
  const env = await setup();
  const home = await talk(env);
  const back = { runs: [run("r1", 1, "completed", "x")], messages: [user("x")], pendingBackgroundTasks: [{ id: "b" }] };
  env.t3.thread(home, back);
  const w = (id, asked, extra) => env.t3.thread(id, worker(home, { title: id, runs: [run("w1", 1, "completed", "wm"), run("w2", 2, "completed", "wm2")], messages: [user("wm", { createdBy: "agent", senderThreadId: home }), user("wm2", asked)], ...extra }));
  w("sub", { createdBy: "agent", senderThreadId: home }, { runningSubagentCount: 1, subagents: [{ id: "s", runId: "w2", status: "running" }] });
  w("mine", {}, { pendingBackgroundTasks: [{ id: "b" }] });
  await until(() => env.state().workers.sub && env.state().workers.mine, "认得");
  env.tg.say("/stop");
  const e = await env.tg.waitFor((e) => env.tg.text(e).startsWith("<b>停止任务</b>"));
  assert.deepEqual(env.t3.sent("thread.stop").map((c) => c.threadId).sort(), [home, "sub"].sort());
  assert.match(env.tg.text(e), /未停止（由你在 T3 中直接发起）：\n• mine/);
});

test("后面排着的撤掉了，前面还排着的做完照样发；派出去的活也一样", async () => {
  const env = await setup();
  const home = await talk(env);
  const said1 = [user("a"), user("tgbot:b"), user("tgbot:c")];
  env.t3.thread(home, { runs: [run("r1", 1, "completed", "a"), run("r2", 2, "queued", "tgbot:b"), run("r3", 3, "cancelled", "tgbot:c")], messages: said1 });
  const asks = ["wm", "wm2", "wm3"].map((id) => user(id, { createdBy: "agent", senderThreadId: home }));
  const w = (second, more = []) => env.t3.thread("w", worker(home, { runs: [run("w1", 1, "failed", "wm"), run("w2", 2, second, "wm2"), run("w3", 3, "cancelled", "wm3")], messages: [...asks, ...more] }));
  w("queued");
  await until(() => env.state().workers.w?.done === 1 && env.state().homes[home] === 1, "停在第一轮");
  env.t3.thread(home, { runs: [run("r1", 1, "completed", "a"), run("r2", 2, "running", "tgbot:b"), run("r3", 3, "cancelled", "tgbot:c")], messages: said1 });
  w("running");
  await quiet(50);
  env.t3.thread(home, { runs: [run("r1", 1, "completed", "a"), run("r2", 2, "completed", "tgbot:b"), run("r3", 3, "cancelled", "tgbot:c")], messages: [...said1, said("r2", "补上的回答")] });
  w("completed", [said("w2", "补做的活")]);
  await env.tg.waitFor((e) => env.tg.text(e) === "补上的回答");
  await until(() => env.t3.sent("message.dispatch").some((c) => c.threadId === home && c.text.includes("补做的活")), "汇报");
});

test("/stop 撤掉主人还在排队的话，留着汇报；搁住的排队消息不挡后面的回复", async () => {
  const env = await setup();
  const home = await talk(env);
  const runs = [run("r1", 1, "running", "tgbot:a"), run("r2", 2, "queued", "tgbot:b"), run("r3", 3, "queued", "tgbot:report:c")];
  const messages = [user("tgbot:a"), user("tgbot:b"), user("tgbot:report:c", { createdBy: "agent" })];
  env.t3.thread(home, { runs, messages });
  env.tg.say("/stop");
  await env.tg.waitFor((e) => env.tg.text(e).startsWith("<b>停止任务</b>"));
  assert.deepEqual(env.t3.sent("queued-run.cancel").map((c) => [c.threadId, c.runId]), [[home, "r2"]]);
  env.t3.thread(home, { runs: [run("r1", 1, "interrupted", "tgbot:a"), run("r3", 3, "queued", "tgbot:report:c"), run("r4", 4, "completed", "tgbot:d")], messages: [...messages, user("tgbot:d"), said("r4", "后面的回复")] });
  await env.tg.waitFor((e) => env.tg.text(e) === "后面的回复");
});

test("在 T3 里改成完全放行、或挪进没授权的项目的对话，不从 Telegram 接着用", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.thread(home, { runtimeMode: "full-access" });
  env.tg.say("接着说");
  await until(() => env.t3.sent("orchestration.launchThread").length === 2, "另开一段");
  assert.equal(env.t3.sent("message.dispatch").length, 0);
  env.tg.say("/resume");
  await env.tg.waitFor((e) => env.tg.text(e).includes("没有其他可切换的对话"));
  env.t3.thread(home, { title: "挪走的" });
  env.tg.say("/resume");
  const menu = await env.tg.waitFor((e) => e.reply_markup && env.tg.text(e).includes("切换对话</b>"));
  env.t3.thread(home, { projectId: "p2" });
  env.tg.press(menu, "挪走的");
  await env.tg.waitFor((e) => env.tg.text(e).includes("已不存在"));
});

test("/compact 压缩当前对话，好了说一声；没有对话、agent 不支持时直说", async () => {
  const env = await setup();
  env.tg.say("/compact");
  await env.tg.waitFor((e) => env.tg.text(e).includes("当前没有对话。"));
  const home = await talk(env);
  env.tg.say("/compact");
  const sent = await until(() => env.t3.sent("message.dispatch")[0], "压缩");
  assert.deepEqual([sent.threadId, sent.text], [home, "/compact"]);
  env.t3.thread(home, { runs: [run("r1", 1, "completed", sent.commandId)], messages: [user(sent.commandId, { text: "/compact" })] });
  await env.tg.waitFor((e) => env.tg.text(e).includes("上下文已压缩"));
  // 压缩失败不能说成好了。
  env.t3.thread(home, { lastError: "太短", runs: [run("r2", 2, "failed", "tgbot:c2")], messages: [user("tgbot:c2", { text: "/compact" })] });
  await env.tg.waitFor((e) => env.tg.text(e) === "**未完成**：太短");
  env.t3.thread(home, { modelSelection: { instanceId: "pi", model: "default" } });
  env.tg.say("/compact");
  await env.tg.waitFor((e) => env.tg.text(e).includes("不支持压缩"));
  assert.equal(env.t3.sent("message.dispatch").length, 1);
});

test("长命令：显示头尾、写明省略多少、附上完整内容；看不见的字符写出来", () => {
  const prompt = `echo 开头 ${"x".repeat(5000)} && rm 结尾`;
  const { html, options, file } = renderApproval({ prompt, requestKind: "command", options: [{ decision: "acceptAlways", label: "Always allow", scope: "project" }, { decision: "accept", label: "Approve" }] }, "活");
  assert.ok(html.includes("开头") && html.includes("rm 结尾") && html.includes(`省略 ${prompt.length - 2400} 字`));
  assert.ok(html.length < 4096 && file.size > 5000);
  assert.deepEqual(options.map((o) => o.label), ["允许一次"]); // “在此项目中始终允许”不在这里给
  assert.equal(showHidden("rm\u202E a\u200B\u034F\u00A0b\n\t中文"), "rm⟨U+202E⟩ a⟨U+200B⟩⟨U+034F⟩⟨U+00A0⟩b\n\t中文");
  // 按钮写的是真正会提交的决定，agent 起的名字只能跟在后面。
  assert.deepEqual(renderApproval({ prompt: "x", options: [{ decision: "acceptForSession", label: "Allow once" }, { decision: "decline", label: "Decline" }] }, "活").options.map((o) => o.label), ["本会话内允许：Allow once", "拒绝"]);
  // agent 没给选项时用默认的；全是这里给不了的，就一个按钮都不留（会改为请主人回 T3）。
  assert.equal(renderApproval({ prompt: "x", options: [] }, "活").options.length, 3);
  assert.equal(renderApproval({ prompt: "x", options: [{ decision: "acceptAlways", label: "Always allow", scope: "project" }] }, "活").options.length, 0);
  assert.ok(renderApproval({ prompt: `${"a".repeat(1799)}😀${"b".repeat(3000)}` }, "活").html.isWellFormed());
});

test("批准按钮：有“拒绝”就不摆“取消”，字太长就一排一个，按下去还是对应的决定", () => {
  const of = (...options) => renderApproval({ prompt: "x", options: options.map(([decision, label]) => ({ decision, label })) }, "活").options;
  const all = of(["cancel", "Cancel"], ["decline", "Decline"], ["acceptAlways", "Always allow"], ["acceptForSession", "Always allow this session"], ["accept", "Approve"]);
  const { inline_keyboard } = approvalKeyboard("k", all);
  assert.deepEqual(layout({ inline_keyboard }), [["允许一次", "拒绝"], ["本会话内允许"], ["始终允许"]]);
  assert.deepEqual(inline_keyboard.flat().map((b) => all[b.callback_data.split(":")[2]].decision), ["accept", "decline", "acceptForSession", "acceptAlways"]);
  assert.deepEqual(layout(approvalKeyboard("k", of(["cancel", "Cancel"], ["accept", "Approve"]))), [["允许一次", "取消"]]);
  // 0.2.0 留下的旧名字也认得，不会切错。
  assert.equal(outcomeOf({ decision: "accept", label: "允许：不要保存" }), "✅ 已允许一次");
  assert.equal(outcomeOf({ decision: "accept", label: "允许一次：不要保存" }), "✅ 已允许一次：不要保存");
  assert.deepEqual(layout(approvalKeyboard("k", of(["decline", "Decline"], ["accept", "Let it read the whole disk"]))), [["允许一次：Let it read the whole disk"], ["拒绝"]]);
});

test("提问：实际回答和按钮上的字不一样时写出来；说明太长只缩短，选项一个不少", () => {
  const options = [{ label: "取消", value: "强制推送" }, ...Array.from({ length: 11 }, (_, i) => ({ label: `${"长".repeat(58)}😀${i}`, description: "说".repeat(2000) }))];
  const { html, keyboard } = renderQuestion({ questions: [{ id: "a", question: "问".repeat(3000), options }], step: 0 }, "k", "活");
  assert.ok(html.includes("<b>取消</b>（实际提交：强制推送）"));
  assert.ok(html.replace(/<[^>]+>/g, "").length < 4096, String(html.length));
  assert.equal(keyboard.inline_keyboard.length, 12);
  assert.ok(keyboard.inline_keyboard.flat().every((b) => b.text.isWellFormed()));
});

test("agent 写的字不能换行冒充结果；看不见的字符在提问里也写出来", () => {
  const card = renderApproval({ prompt: "x", requestKind: "mcp-elicitation", appName: "日历\n✅ 已允许", reason: "一\n二", options: [{ decision: "accept", label: "好\n✅ 已允许" }] }, "活\n✅");
  assert.deepEqual(card.html.split("\n"), ["🔐 <b>等待批准：使用工具（日历 ✅ 已允许）</b>", "活 ✅", "<pre>x</pre>", "原因：一 二"]);
  assert.equal(card.options[0].label, "允许一次：好 ✅ 已允许");
  const { html, keyboard } = renderQuestion({ questions: [{ id: "a", question: "选\u200B哪个", options: [{ label: "甲\u200B", description: "说\u202E明" }] }], step: 0 }, "k", "活");
  assert.ok(!/[\u200B\u202E]/.test(html + JSON.stringify(keyboard)) && html.includes("选⟨U+200B⟩哪个"));
});

test("提问：长选项在正文里写全，分得清；放得下才在这里答，放不下就请主人回 T3", () => {
  const shown = (html) => html.replace(/<[^>]+>/g, "").length;
  const same = ["甲", "乙"].map((x) => ({ label: `${"同".repeat(70)}${x}` }));
  const { html } = renderQuestion({ questions: [{ id: "a", question: "选", options: same }], step: 0 }, "k", "活");
  assert.ok(html.includes("同甲</b>") && html.includes("同乙</b>"));
  const many = (value) => Array.from({ length: 12 }, (_, i) => ({ label: `${i}`.padEnd(60, "长"), description: "说".repeat(125), value: `${i}${value}` }));
  const fits = renderQuestion({ questions: [{ id: "a", question: "问".repeat(1500), options: many("答".repeat(80)) }], step: 0 }, "k", "活");
  assert.ok(shown(fits.html) <= 4096 && fits.html.includes(`11${"答".repeat(80)}`));
  assert.equal(renderQuestion({ questions: [{ id: "a", question: "问".repeat(1500), options: many("答".repeat(300)) }], step: 0 }, "k", "活"), null);
});

test("多选：可以反选，不够数不让完成", () => {
  const questions = [{ id: "a", question: "选", multiSelect: true, required: true, options: [{ label: "甲" }, { label: "乙", value: "b" }] }];
  assert.ok(pressQuestion({ questions, step: 0, picked: [] }, "d", 0).note);
  assert.deepEqual(pressQuestion({ questions, step: 0, picked: [1] }, "q", 0, 1), { picked: [] });
  assert.deepEqual(pressQuestion({ questions, step: 0, picked: [1, 0] }, "d", 0), { answer: ["甲", "b"] });
  assert.ok(pressQuestion({ questions, step: 1 }, "q", 0, 0).stale);
  assert.ok(renderQuestion({ questions, step: 0, picked: [1] }, "k", "活").keyboard.inline_keyboard[0].map((b) => b.text).join() === "⬜ 1. 甲,✅ 2. 乙");
});

test("Telegram：限流后重试，富文本不收时改发纯文字，过长的切开", async () => {
  const tg = await fakeTelegram();
  cleanups.push(() => tg.close());
  const client = createTelegram(TOKEN, { base: tg.base });
  const fails = [{ error_code: 429, description: "慢点", parameters: { retry_after: 0.05 } }, { error_code: 400, description: "看不懂" }];
  tg.failNext = () => fails.shift();
  await client.say(7, "**你好**");
  assert.deepEqual(tg.sent.map((e) => [e.method, tg.text(e)]), [["sendMessage", "**你好**"]]);
  assert.deepEqual(split(`${"一".repeat(80)}\n${"二".repeat(60)}`, 100), ["一".repeat(80), "二".repeat(60)]);
  assert.equal(forTelegram("[会话](t3-thread://x) [文件](/Users/a) [网页](https://a.b) <tg-button>"), "会话 文件 [网页](https://a.b) &lt;tg-button>");
});
