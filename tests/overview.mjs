// 给 T3 界面看的概况，和界面上的几个操作。
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { test } from "node:test";
import { inert } from "../src/prompts.mjs";
import { ConnectionLost, RpcError } from "../src/t3-client.mjs";
import { edited, homeProject, quiet, routine, run, setup, talk, task, until, worker } from "./helpers.mjs";

test("概况：没绑定、空闲、进行中、待处理、断线，各是什么；bot 自己开的会话列出来", async () => {
  const env = await setup();
  const look = () => env.bot.overview();
  assert.deepEqual([look().state, look().home, look().allowed, look().today], ["idle", null, 1, { runs: 0, limit: 20 }]);
  const home = await talk(env, "整理一下");
  env.t3.thread(home, { title: "整理", projectId: homeProject(env), runs: [run("r1", 1, "running", "x")], latestRunStartedAt: new Date().toISOString() });
  env.t3.thread("w", worker(home, { title: "修 bug" }));
  await until(() => look().working.length === 2, "两件在做");
  assert.deepEqual([look().state, look().home.id, look().own], ["working", home, [home]]);
  assert.deepEqual(look().working.map((x) => [x.title, x.project]), [["整理", null], ["修 bug", "demo"]]);
  assert.deepEqual(look().chats.map((x) => [x.id, x.kind, x.current]), [[home, "chat", true]]);
  env.t3.thread("w", worker(home, { title: "修 bug", requests: [{ id: "q", status: "pending" }], turnItems: [{ requestId: "q", type: "approval_request", requestKind: "command", prompt: "ls" }] }));
  await until(() => look().state === "needs", "待处理");
  assert.deepEqual(look().needs, [{ id: "w", type: "approval", title: "demo · 修 bug" }]);
  // 主人自己在 bot 的项目里新建的不算它的：T3 的会话列表里照样看得到
  env.t3.thread("hand", { projectId: homeProject(env), title: "随手开的" });
  // 主对话说完了，派出去的子任务还在跑：仍算处理中
  env.t3.thread("w", worker(home, { title: "修 bug", runs: [run("w1", 1, "completed", "wm")] }));
  env.t3.thread(home, { title: "整理", projectId: homeProject(env), runs: [run("r1", 1, "completed", "x")], runningSubagentCount: 1 });
  await until(() => look().needs.length === 0 && look().working.length === 1, "只剩子任务");
  assert.deepEqual([look().state, look().home.working, look().own], ["working", true, [home]]);
  env.t3.slow = 600;
  env.t3.drop();
  await until(() => look().state === "error", "断线");
  assert.match(look().error, /^未连接 T3/);
  const fresh = await setup({ paired: false });
  assert.equal(fresh.bot.overview().state, "setup");
});

test("概况里的定时任务能开关：别的项目的、没授权项目的不行；定时任务的会话写明是自动运行的", async () => {
  const env = await setup();
  await talk(env);
  env.t3.thread("s", routine(env, { id: "s1" }));
  await until(() => env.state().routines.s, "认出来");
  assert.deepEqual([env.bot.overview().chats.find((x) => x.id === "s").kind, env.bot.overview().own.includes("s")], ["auto", true]);
  env.t3.setTasks([task(env), task(env, { id: "tgbot:task:x~p2", title: "看 other", enabled: false }), task(env, { id: "z", projectId: "p1" })]);
  await until(() => env.bot.overview().tasks.length === 2, "两个");
  assert.deepEqual(env.bot.overview().tasks[0], { id: "t1", title: "晨间汇报", when: "每天 09:00", on: true, next: null, failed: false });
  await env.bot.actions.setTask({ id: "t1", enabled: false });
  assert.equal(env.bot.overview().tasks[0].on, false);
  await assert.rejects(env.bot.actions.setTask({ id: "z", enabled: true }), /没有/);
  await assert.rejects(env.bot.actions.setTask({ id: "tgbot:task:x~p2", enabled: true }), /未授权/);
});

test("授权几个项目：权限一起生效；已经授权的不改它的权限；不认识的项目、权限不收", async () => {
  const env = await setup();
  env.bot.actions.setAccess({ id: "p1", access: "read" });
  const { projects } = env.bot.actions.addProjects({ ids: ["p1", "p2", "没有的"], access: "edit" });
  assert.deepEqual(projects.filter((p) => p.on).map((p) => [p.id, p.access]), [["p1", "read"], ["p2", "edit"]]);
  assert.throws(() => env.bot.actions.addProjects({ ids: ["p2"], access: "root" }));
  assert.deepEqual(env.state().projects, ["p1", "p2"]);
});

test("撤一个项目：按现在的清单去掉，不会把刚撤的又加回来", async () => {
  const env = await setup({ projects: ["p1", "p2"] });
  env.bot.actions.removeProject("p1");
  env.bot.actions.removeProject("p2");
  assert.deepEqual(env.state().projects, []);
});

test("启用定时任务时断了线：重连前撤了授权就不再启用；移除 bot 时也启用不了", async () => {
  const env = await setup({ projects: ["p1", "p2"] });
  await talk(env);
  env.t3.setTasks([task(env, { enabled: true }), task(env, { id: "tgbot:task:x~p2", title: "看 other", enabled: false })]);
  await until(() => env.bot.overview().tasks.length === 2, "两个");
  const on = () => env.t3.sent("scheduledTasks.setEnabled").filter((c) => c.enabled);
  env.t3.slow = 300;
  env.t3.drop();
  await until(() => env.bot.overview().state === "error", "断线");
  const again = assert.rejects(env.bot.actions.setTask({ id: "tgbot:task:x~p2", enabled: true }));
  env.bot.actions.removeProject("p2");
  await again;
  await until(() => env.bot.overview().state !== "error" && env.bot.overview().tasks.length === 2, "连上了");
  assert.equal(on().length, 0);
  // 移除时停会话要等一会儿：这期间在别处点了启用
  env.tg.say("还在做的事");
  await quiet(100);
  const going = env.bot.actions.retire();
  await assert.rejects(env.bot.actions.setTask({ id: "t1", enabled: true }), /正在移除/);
  await going;
  assert.ok(env.t3.tasks.every((t) => !t.enabled));
});

test("改定时任务时断了线：不重发，请主人自己看；挪到别的项目的，旧菜单改不动它", async () => {
  const env = await setup();
  await talk(env);
  env.t3.setTasks([task(env)]);
  await until(() => env.bot.overview().tasks.length === 1, "一个");
  env.t3.refuse = (type) => (type === "scheduledTasks.setEnabled" ? new ConnectionLost("断了") : null);
  await assert.rejects(env.bot.actions.setTask({ id: "t1", enabled: false }), /断了/);
  await quiet(700);
  assert.equal(env.t3.sent("scheduledTasks.setEnabled").length, 1);
  const open = async () => {
    const from = env.tg.sent.length;
    env.tg.say("/tasks");
    env.tg.press(await env.tg.waitFor((e) => env.tg.sent.indexOf(e) >= from && env.tg.text(e).includes("定时任务") && e.reply_markup), "晨间汇报");
    return edited(env, "已运行", from);
  };
  env.tg.press(await open(), "暂停");
  await edited(env, "无法确认是否已生效");
  env.t3.refuse = null;
  const shown = await open();
  env.t3.setTasks([task(env, { projectId: "p1" })]);
  env.tg.press(shown, "暂停");
  await env.tg.waitFor((e) => env.tg.text(e).includes("没有这个定时任务"));
  assert.equal(env.t3.sent("scheduledTasks.setEnabled").length, 2);
});

test("从模板添加：等 T3 建主项目时撤了授权，就不添加", async () => {
  const env = await setup({ before: (t3) => (t3.pushMs = 400) });
  env.tg.say("/tasks");
  env.tg.press(await env.tg.waitFor((e) => env.tg.text(e).includes("从模板添加") || e.reply_markup?.inline_keyboard.flat().some((b) => b.text === "从模板添加")), "从模板添加");
  const list = await edited(env, "从模板添加");
  env.tg.press(list, list.reply_markup.inline_keyboard.flat().find((b) => b.text.startsWith("依赖检查")).text);
  env.tg.press(await edited(env, "选择项目"), "demo");
  await until(() => env.t3.sent("projects.mutate").length, "在建主项目");
  env.bot.actions.removeProject("p1");
  await quiet(700);
  assert.equal(env.t3.sent("scheduledTasks.upsert").length, 0);
});

test("没移除成：暂停过的定时任务恢复，token 还在，接着能用", async () => {
  const env = await setup();
  const home = await talk(env);
  env.t3.setTasks([task(env), task(env, { id: "t2", title: "本来就停着", enabled: false })]);
  await until(() => env.bot.overview().tasks.length === 2, "两个");
  env.t3.thread(home, { projectId: homeProject(env), title: "聊天", runs: [run("h1", 1, "running", "tgbot:m")] });
  await until(() => env.bot.overview().state === "working", "在做");
  env.t3.refuse = (type) => (type === "thread.stop" ? new RpcError("x", { message: "不让停" }) : null);
  await assert.rejects(env.bot.actions.retire(), /停止失败/);
  assert.deepEqual(env.t3.tasks.map((t) => t.enabled), [true, false]);
  env.t3.refuse = null;
  chmodSync(env.dir, 0o500); // 停好了，但写不了盘
  await assert.rejects(env.bot.actions.retire(), /Token 清除失败/);
  chmodSync(env.dir, 0o700);
  assert.deepEqual([env.t3.tasks.map((t) => t.enabled), Boolean(env.state().token), env.bot.overview().owner !== null], [[true, false], true, true]);
  env.tg.say("/status");
  await env.tg.waitFor((e) => env.tg.text(e).includes("今日自动运行"));
});

test("外人写的标题放进通知：不会变成链接、加粗；普通名字不变", () => {
  assert.equal(inert("[点我](https://x)"), "［点我］(https://x)");
  assert.equal(inert("__公告__ \\ fix_bug_2"), "＿＿公告＿＿ ＼ fix_bug_2");
});

test("头像：emoji 和压小的图片能存，别的不收；断开渠道以后还在", async () => {
  const env = await setup();
  const { actions, overview } = env.bot;
  const image = "data:image/webp;base64,UklGRg==";
  for (const good of ["🦉", " 👩‍💻 ", "🇨🇳", image]) {
    actions.setAvatar(good);
    assert.equal(overview().avatar, good.trim());
  }
  for (const bad of ["", "a", "🦉🦉", "https://x/y.png", "data:image/svg+xml;base64,PHN2Zz4=", 'data:image/webp;base64,"onerror=', `data:image/png;base64,${"A".repeat(70_000)}`, undefined]) assert.throws(() => actions.setAvatar(bad), /emoji/);
  chmodSync(env.dir, 0o500); // 写不了盘
  assert.throws(() => actions.setAvatar("🦊"));
  chmodSync(env.dir, 0o700);
  assert.equal(overview().avatar, image); // 没存上，显示的还是原来的
  actions.removeToken();
  assert.equal(env.state().avatar, image);
  actions.setAvatar(null);
  assert.equal(env.state().avatar, null);
});

test("用 Telegram bot 的头像：原样取来；没设置过、没连渠道、断了网，都说清楚", async () => {
  const env = await setup();
  await assert.rejects(env.bot.actions.appAvatar(), /@demo_bot 在 Telegram 中未设置头像/);
  env.tg.photo = "face";
  env.tg.files.set("face", Buffer.from("图片"));
  assert.equal(Buffer.from((await env.bot.actions.appAvatar()).image, "base64").toString(), "图片");
  env.tg.down = true;
  await assert.rejects(env.bot.actions.appAvatar(), (e) => /没下载下来/.test(e.message) && !e.message.includes("xxxx")); // 网址里有 token
  env.tg.down = false;
  env.bot.actions.removeToken();
  await assert.rejects(env.bot.actions.appAvatar(), /尚未连接/);
});
