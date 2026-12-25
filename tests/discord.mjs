// Discord：格式、按钮、网关断线和续连，和真的 bot 接在一起。
import assert from "node:assert/strict";
import { test } from "node:test";
import { appOf, components, createDiscord, face, fromHtml, idAt, inviteOf, isDiscord, orderOf, pieces } from "../src/discord.mjs";
import { sleep } from "../src/telegram.mjs";
import { fakeDiscord } from "./fake-discord.mjs";
import { TOKEN, cleanups, quiet, repo, run, said, setup, until, user } from "./helpers.mjs";

const DTOKEN = `${Buffer.from("198622483471925248").toString("base64")}.abcdef.${"y".repeat(30)}`;

test("token：分得清是哪家的；邀请网址里有它的 id", () => {
  assert.ok(isDiscord(DTOKEN) && !isDiscord(TOKEN) && !isDiscord(null));
  assert.deepEqual([appOf(DTOKEN), appOf(TOKEN), appOf(null)], ["Discord", "Telegram", "Telegram"]);
  assert.match(inviteOf(DTOKEN), /client_id=198622483471925248&scope=bot&permissions=274878008384$/);
});

test("编号：换成数字以后照样越晚越大，不丢精度", () => {
  const ids = [idAt(1.8e12), idAt(1.8e12, 1), idAt(1.8e12 + 1), idAt(2.5e12, 4095)].map(orderOf);
  assert.ok(ids.every((n, i) => Number.isSafeInteger(n) && (!i || n > ids[i - 1])), ids.join());
});

test("格式：别人写的字变不成格式，也冲不出代码块", () => {
  assert.equal(fromHtml("<b>标题</b>\na_b *c* &lt;@1&gt; # [x](y)"), "**标题**\na\\_b \\*c\\* \\<@1\\> \\# \\[x\\](y)");
  assert.equal(fromHtml("看 https://a.b/c_d，好"), "看 <https://a.b/c_d>，好");
  assert.equal(fromHtml('https://a.b/"[点我](https://evil.example)'), '<https://a.b/>"\\[点我\\](<https://evil.example)>'); // 变不成假链接
  const spoof = fromHtml("<pre>x\n```\n**✅ 已允许**\n````</pre>");
  assert.equal(spoof.match(/```/g).length, 2); // 只有自己加的开头和结尾
  assert.equal(fromHtml("标题\n\n<pre>ls</pre>\n\n<i>说明</i>\n\n末尾"), "标题\n\n```\nls\n```\n*说明*\n\n末尾");
  assert.equal(fromHtml("a\n<blockquote expandable>一\n二</blockquote>"), "a\n> 一\n> 二");
});

test("太长的：代码块切开后每段都完整；放不下的卡片整段照原文显示，不丢字", () => {
  const parts = pieces(`前\n\`\`\`js\n${"  let a = 1;\n".repeat(400)}\`\`\`\n后`, 2000);
  assert.ok(parts.length > 2 && parts.every((p) => p.length <= 2000 && p.match(/```/g).length % 2 === 0));
  assert.ok(parts[1].startsWith("```js\n  let"));
  const long = "`*".repeat(1900);
  const { content, embeds } = face(`<b>题目</b>\n${long}`);
  assert.ok(content.length <= 2000 && embeds.every((e) => e.description.length <= 4096) && embeds.reduce((s, e) => s + e.description.length, 0) <= 6000);
  assert.equal([content, ...embeds.map((e) => e.description)].join("").match(/\*/g).length, 1900);
  assert.deepEqual(face("已关闭"), { content: "已关闭", embeds: [] });
});

test("按钮：最多 5 排；超过 25 个换成下拉框，一个不少", () => {
  const rows = (n) => ({ inline_keyboard: Array.from({ length: n }, (_, i) => [{ text: `第${i}个`, callback_data: `m:${i}`, ...(i ? {} : { style: "danger" }) }]) });
  assert.deepEqual(components(rows(2)).map((r) => r.components.length), [1, 1]);
  assert.equal(components(rows(2))[0].components[0].style, 4);
  assert.deepEqual(components(rows(12)).map((r) => r.components.length), [5, 5, 2]);
  const lists = components(rows(60)).map((r) => r.components[0]);
  assert.deepEqual(lists.map((l) => [l.type, l.options.length]), [[3, 25], [3, 25], [3, 10]]);
  assert.equal(lists[2].options.at(-1).value, "m:59");
  assert.deepEqual(components(undefined), []);
});

/** 只起收消息的那一层。 */
async function listening(change = {}, offset = 0) {
  const dc = Object.assign(await fakeDiscord(), change);
  const got = [];
  const status = [];
  const stop = new AbortController();
  const d = createDiscord(DTOKEN, { base: dc.base, retryMs: [10], Socket: dc.Socket, gapMs: 20 });
  let at = offset;
  const done = d.poll({ offset: { get: () => at, set: (n) => (at = n) }, handle: async (u) => (await dc.handle?.(u), got.push(u)), onStatus: (s) => status.push(s), signal: stop.signal, owner: () => "7" });
  cleanups.push(async () => (stop.abort(), await done, await dc.close()));
  await until(() => dc.sockets.length || status.length, "连上");
  return { dc, d, got, status, stop, done, at: () => at };
}
const op = (socket, n) => socket.said.filter((m) => m.op === n);

test("网关：只要私信和频道消息两种；断了接着上次的地方；说不能接着的就重新登录", async () => {
  const { dc, got, status } = await listening();
  await until(() => status.includes(null), "就绪");
  assert.equal(op(dc.sockets[0], 2)[0].d.intents, 4608); // 没有要“读所有消息”的特权
  dc.say("一");
  await until(() => got.length === 1, "收到");
  dc.last().push({ op: 7 }); // Discord 让换一条连接
  await until(() => dc.sockets.length === 2 && op(dc.sockets[1], 6).length, "续上");
  assert.ok(dc.sockets[1].url.startsWith("wss://again/?v=10"));
  assert.deepEqual([op(dc.sockets[1], 6)[0].d.session_id, op(dc.sockets[1], 6)[0].d.seq], ["S", 5]);
  assert.equal(dc.sockets[0].closed, 4000);
  dc.last().push({ op: 9, d: false });
  await until(() => dc.sockets.length === 3 && op(dc.sockets[2], 2).length, "重新登录");
  dc.last().onclose({ code: 1006 });
  await until(() => dc.sockets.length === 4 && op(dc.sockets[3], 6).length, "断网也续上");
});

test("网关：心跳没回音就当断了；token 不对就停下不再试；退出时干净地关", async () => {
  const a = await listening({ beat: 30, acks: false });
  await until(() => a.dc.sockets.length > 1, "换一条连接");
  const b = await listening();
  b.dc.last().onclose({ code: 4004 });
  await quiet(150);
  assert.equal(b.dc.sockets.length, 1);
  assert.match(b.status.at(-1), /不认这个 token/);
  const c = await listening({ fail: (_, path) => path === "/gateway/bot" && { status: 401, message: "401" } });
  await quiet(150);
  assert.deepEqual([c.dc.sockets.length, c.status.length], [0, 1]);
  const e = await listening();
  e.stop.abort();
  await e.done;
  assert.equal(e.dc.sockets[0].closed, 1000);
});

test("收消息：断线太久漏掉的私信补上，不重复；没处理成的那条再来一次", async () => {
  const dc = await fakeDiscord();
  const old = dc.message("旧的");
  const missed = [dc.message("漏掉一"), dc.message("漏掉二")];
  const ages = { ...dc.message("太久"), timestamp: "2020-01-01T00:00:00Z" };
  await dc.close();
  let broken = true;
  const { dc: live, got, at } = await listening({ missed: [old, ...missed, ages], handle: async () => { if (broken) throw ((broken = false), new Error("断网")); } }, orderOf(old.id) + 1);
  await until(() => got.length === 2, "补上", 6000);
  live.last().push({ op: 0, s: 9, t: "MESSAGE_CREATE", d: missed[1] }); // 又推来一次
  await quiet();
  assert.deepEqual(got.map((u) => u.message.text), ["漏掉一", "漏掉二"]);
  assert.equal(at(), orderOf(missed[1].id) + 1);
});

/** 真的 bot 接上假的 Discord，已经绑定主人 7。 */
async function withDiscord(options = {}) {
  const dc = await fakeDiscord();
  cleanups.push(() => dc.close());
  const env = await setup({ paired: false, ...options, bot: { telegram: (token) => createDiscord(token, { base: dc.base, retryMs: [20], Socket: dc.Socket, gapMs: 20 }) } });
  const view = await env.bot.actions.setToken(DTOKEN);
  assert.deepEqual([view.app, view.username], ["Discord", "写作_助手"]);
  await until(() => dc.last()?.said.some((m) => m.op === 2 && m.d.token === DTOKEN), "连上");
  dc.say(`/start ${env.state().pair.code}`, { from: "8", channel_id: "dm8" });
  await dc.waitFor((e) => dc.text(e).includes("绑定成功"));
  assert.equal(env.state().owner.id, "8");
  await env.bot.actions.pair();
  dc.say(`/start ${env.state().pair.code}`);
  await until(() => env.state().owner.id === "7", "换绑");
  return { env, dc };
}

test("接上 bot：说话、派活、回答、点按钮批准都能用；别人和别的 bot 不理", async () => {
  const { env, dc } = await withDiscord();
  dc.say("我也要用", { from: "9", channel_id: "dm9" });
  dc.say("我是 bot", { author: { id: "7", username: "x", bot: true } });
  const asked = dc.say("看看项目");
  const { threadId, initialMessage } = await until(() => env.t3.sent("orchestration.launchThread")[0], "开主对话");
  assert.ok(initialMessage.text.includes("看看项目"));
  await dc.waitFor((e) => e.http === "PUT" && e.path === `/channels/dm7/messages/${asked.id}/reactions/👀/@me`);
  assert.equal(env.t3.sent("orchestration.launchThread").length, 1);
  assert.ok(!dc.sent.some((e) => e.path.includes("dm9")));
  const home = { projectId: env.state().homeProjectId, messages: [user(initialMessage.messageId, { runId: "r1" }), said("r1", "有 [报告](/x/y.md) 和 @everyone")] };
  env.t3.thread(threadId, { ...home, runs: [run("r1", 1, "running", initialMessage.messageId)], requests: [{ id: "q1", status: "pending" }], turnItems: [{ type: "approval_request", requestId: "q1", requestKind: "command", prompt: "rm -rf ./x" }] });
  const card = await dc.waitFor((e) => dc.text(e).includes("等待批准"));
  assert.ok(card.body.content.startsWith("🔐") && card.body.embeds[0].description.includes("```\nrm -rf ./x\n```"));
  const pressed = dc.press(card, "允许一次");
  await dc.waitFor((e) => e.path === `/interactions/${pressed}/tok/callback` && e.body.type === 6);
  assert.equal((await until(() => env.t3.sent("runtime-request.respond")[0], "答复")).decision, "accept");
  const edited = await dc.waitFor((e) => e.http === "PATCH" && e.path.endsWith(card.id));
  assert.ok(dc.text(edited).includes("已允许一次") && edited.body.components.length === 0);
  dc.slow = (path) => (path.endsWith("/callback") ? 150 : 0);
  const again = dc.press(card, "拒绝"); // 旧按钮：只有点的人看得见的一句话；先应的那声到了才能说
  const late = await dc.waitFor((e) => e.path === "/webhooks/1/tok" && e.body.flags === 64 && e.body.content.includes("已处理"));
  const heard = dc.sent.findIndex((e) => e.path.includes(`/${again}/`));
  assert.ok(heard >= 0 && heard < dc.sent.indexOf(late));
  env.t3.thread(threadId, { ...home, runs: [run("r1", 1, "completed", initialMessage.messageId)] });
  const answer = await dc.waitFor((e) => e.path === "/channels/dm7/messages" && e.body.content.startsWith("有 报告"));
  assert.deepEqual(answer.body.allowed_mentions.parse, []);
  dc.say("接着说", { type: 19, referenced_message: { id: answer.id, author: { id: "1", username: "写作 助手", bot: true }, content: "" } });
  assert.equal((await until(() => env.t3.sent("message.dispatch")[0], "接着和那段说")).threadId, threadId);
});

test("接上 bot：没有话题；菜单里也不列；说明里写的是 Discord", async () => {
  const { env, dc } = await withDiscord();
  dc.say("/help");
  assert.ok(!dc.text(await dc.waitFor((e) => dc.text(e).includes("/status"))).includes("/topics"));
  dc.say("/topics");
  await dc.waitFor((e) => dc.text(e).includes("不支持话题"));
  const { readFileSync } = await import("node:fs");
  assert.ok(readFileSync(`${env.dir}/home/AGENTS.md`, "utf8").includes("主人多半在手机上的 Discord 里和你说话"));
});

test("收附件、发文件：只从 Discord 自己的网址下载；超过 10 MB 的说一声", async () => {
  const { env, dc } = await withDiscord();
  dc.say("看图", { attachments: [{ id: "1", url: "https://evil.example/a.png", filename: "a.png", size: 3 }] });
  await dc.waitFor((e) => dc.text(e).includes("不是 Discord 的网址"));
  assert.equal(env.t3.sent("orchestration.launchThread").length, 0);
  const d = createDiscord(DTOKEN, { base: dc.base, retryMs: [], Socket: dc.Socket });
  await assert.rejects(d.call("sendDocument", { chat_id: "7", document: new File([new Uint8Array(11 << 20)], "大.bin") }), /10 MB/);
  await d.call("sendDocument", { chat_id: "7", document: new File(["x"], "小.txt"), caption: "给你" });
  const sent = await dc.waitFor((e) => e.file);
  assert.deepEqual([sent.file.name, sent.body.content], ["小.txt", "给你"]);
});

test("频道里：只理 @ 它的；主人放行后答在同一个子区里，不通知所有人", async () => {
  const { root } = repo();
  const { env, dc } = await withDiscord({ before: (t3) => (t3.projects[0].workspaceRoot = root) });
  Object.assign(dc.places, { "/channels/200": { name: "讨论", type: 0 }, "/channels/300": { name: "子区", type: 11, parent_id: "200" }, "/guilds/500": { name: "小组" } });
  const guild = { guild_id: "500", channel_id: "300", member: {} };
  const called = { ...guild, mentions: [{ id: "1", username: "写作 助手" }] };
  dc.say("随便说说", guild);
  dc.say("<@1> 在吗", called);
  const card = await dc.waitFor((e) => dc.text(e).includes("开放群聊"));
  assert.ok(dc.text(card).includes("小组 / \\#讨论") && card.path === "/channels/dm7/messages");
  dc.press(card, "demo");
  await dc.waitFor((e) => e.path === "/channels/200/messages");
  const ask = dc.say("<@1> 这是什么", called);
  const job = await until(() => env.t3.sent("orchestration.launchThread").find((c) => c.commandId.includes(":group:")), "开会话");
  assert.ok(job.commandId.endsWith(`-200:300/${ask.id}`) && job.initialMessage.text.endsWith("问：这是什么") && job.runtimeMode === "approval-required");
  await until(() => Object.values(env.state().groups["-200"].questions)[0]?.sent, "交给 T3 了");
  env.t3.thread(job.threadId, { projectId: job.projectId, runtimeMode: "approval-required", runs: [run("g1", 1, "completed", job.commandId)], messages: [user(job.commandId, { runId: "g1" }), said("g1", "是个 demo @everyone")] });
  const reply = await dc.waitFor((e) => dc.text(e).startsWith("是个 demo"));
  assert.deepEqual([reply.path, reply.body.message_reference.message_id, reply.body.allowed_mentions.parse], ["/channels/300/messages", ask.id, []]);
  assert.equal(dc.sent.filter((e) => e.path === "/channels/300/messages").length, 1);
  // 开放以后，没叫它的话也不理；回复它的话算叫它
  dc.say("别人之间随便说说", guild);
  dc.say("那它怎么跑", { ...guild, referenced_message: { id: "9", author: { id: "1", username: "写作 助手", bot: true }, content: "是个 demo" } });
  await until(() => env.t3.sent("orchestration.dispatchCommand").some((c) => c.type === "message.dispatch" && c.text?.includes("那它怎么跑")), "回复它的那句交给 T3 了");
  assert.ok(!JSON.stringify([env.t3.calls, dc.sent, env.state().groups]).includes("随便说说"));
});

test("收消息：漏掉的没补完，先不处理新来的；补的时候限流就等一下再补", async () => {
  const dc = await fakeDiscord();
  const old = dc.message("旧的");
  const missed = [dc.message("/new"), dc.message("漏掉的")];
  await dc.close();
  await quiet(20); // 假的编号按时间编，别和后面的撞上
  let asked = 0;
  const { dc: live, got, status } = await listening({ missed: [old, ...missed], fail: (http, path) => (http === "GET" && path.includes("/messages") && asked++ < 1 ? { status: 429, message: "慢点", retry_after: 0.2 } : null) }, orderOf(old.id) + 1);
  await until(() => asked, "在补了");
  live.say("新来的");
  await quiet(80);
  assert.equal(got.length, 0);
  await until(() => got.length === 3, "都到了");
  assert.deepEqual(got.map((u) => u.message.text), ["/new", "漏掉的", "新来的"]);
  assert.equal(status.at(-1), null);
});

test("网关：Discord 说多久再来就等多久；退出时不用等到重连", async () => {
  const times = [];
  const { stop, done } = await listening({ fail: (_, path) => path === "/gateway/bot" && (times.push(Date.now()), { status: 429, message: "慢点", retry_after: 0.5 }) });
  await quiet(300);
  assert.equal(times.length, 1);
  await until(() => times.length === 2, "再来");
  stop.abort();
  const since = Date.now();
  await done;
  assert.ok(Date.now() - since < 150);
  await sleep(5000, stop.signal); // 已经要退出了就不等
  assert.ok(Date.now() - since < 400);
});

test("上限：卡片总长、下拉框个数都不超过 Discord 收的", () => {
  const { content, embeds } = face(`<b>题目</b>\n${"很长的_名字\n".repeat(1200)}`);
  assert.ok(content.length + embeds.reduce((n, e) => n + e.description.length, 0) <= 6000);
  assert.equal(components({ inline_keyboard: Array.from({ length: 130 }, (_, i) => [{ text: `${i}`, callback_data: `m:${i}` }]) }).length, 5);
});

test("收消息：一直补不上的，最多挡一会儿，新来的照样处理；后来补上了也不办，只告诉主人哪几条", async () => {
  const dc = await fakeDiscord();
  const old = dc.message("旧的");
  const missed = [dc.message("/stop"), dc.message("漏掉的")];
  await dc.close();
  await quiet(20);
  let broken = true;
  const { dc: live, got, at } = await listening({ missed: [old, ...missed], fail: (http, path) => (broken && http === "GET" && path.includes("/messages") ? { status: 503, message: "坏了" } : null) }, orderOf(old.id) + 1);
  await until(() => live.last()?.said.length, "连上");
  await quiet(50);
  live.say("新来的");
  await quiet(200);
  assert.equal(got.length, 0);
  await until(() => got.length === 1, "不再等");
  broken = false;
  const note = await live.waitFor((e) => live.text(e).includes("未处理的消息（2）"));
  assert.ok(note.path === "/channels/dm7/messages" && /\/stop\n[\s\S]*漏掉的/.test(live.text(note)));
  assert.deepEqual(got.map((u) => u.message.text), ["新来的"]);
  live.last().push({ op: 9, d: false }); // 重新登录，也不再补一遍
  await until(() => live.sockets.length === 2 && op(live.sockets[1], 2).length, "重新登录");
  await quiet();
  assert.equal(got.length, 1);
  assert.ok(at() > orderOf(missed[1].id));
  // 这期间没说新的话，也一样：告诉过主人了，重新登录不会又补来办
  let down = true;
  const quietly = await listening({ missed: [old, ...missed], fail: (http, path) => (down && http === "GET" && path.includes("/messages") ? { status: 503, message: "坏了" } : null) }, orderOf(old.id) + 1);
  await quiet(1300);
  down = false;
  await quietly.dc.waitFor((e) => quietly.dc.text(e).includes("未处理的消息（2）"));
  quietly.dc.last().push({ op: 9, d: false });
  await until(() => quietly.dc.sockets.length === 2 && op(quietly.dc.sockets[1], 2).length, "重新登录");
  await quiet();
  assert.equal(quietly.got.length, 0);
});

test("收消息：告诉主人哪几条没办时没发出去，会再发一次，不会就这么漏了", async () => {
  const dc = await fakeDiscord();
  const [old, late] = [dc.message("旧的"), dc.message("漏掉的")];
  await dc.close();
  let down = true;
  let refused = 0;
  const turnedAway = () => refused++ === 0 || refused < 3; // 里面自己会马上再试一次
  const { dc: live, at } = await listening({ missed: [old, late], fail: (http, path) => {
    if (down && http === "GET" && path.includes("/messages")) return { status: 503, message: "坏了" };
    return http === "POST" && path === "/channels/dm7/messages" && turnedAway() ? { status: 503, message: "也坏了" } : null;
  } }, orderOf(old.id) + 1);
  await quiet(1210); // 过了等的时间才读得到
  down = false;
  await live.waitFor((e) => live.text(e).includes("未处理的消息（1）"));
  assert.ok(refused > 1);
  await until(() => at() > orderOf(late.id), "说过了才往后挪");
});

test("收消息：说不了的（主人关了私信）也不会在重连后把过时的命令拿来办；能说了再补一次", async () => {
  const dc = await fakeDiscord();
  const [old, late] = [dc.message("旧的"), dc.message("/stop")];
  await dc.close();
  let down = true;
  let shut = true;
  const { dc: live, got } = await listening({ missed: [old, late], fail: (http, path) => {
    if (down && http === "GET" && path.includes("/messages")) return { status: 503, message: "坏了" };
    return shut && http === "POST" && path === "/channels/dm7/messages" ? { status: 403, message: "不收私信" } : null;
  } }, orderOf(old.id) + 1);
  await quiet(1210);
  down = false;
  await quiet(1500); // 补到了，但说不了
  shut = false;
  live.last().push({ op: 9, d: false });
  await live.waitFor((e) => live.text(e).includes("未处理的消息（1）"));
  await quiet();
  assert.equal(got.length, 0);
});

test("收消息：等过一分钟还没补上，这时又重连：漏掉的命令也不再办，只告诉主人", async () => {
  const dc = await fakeDiscord();
  const [old, late] = [dc.message("旧的"), dc.message("/stop")];
  await dc.close();
  let down = true;
  const { dc: live, got, at } = await listening({ missed: [old, late], fail: (http, path) => (down && http === "GET" && path.includes("/messages") ? { status: 503, message: "坏了" } : null) }, orderOf(old.id) + 1);
  await quiet(1210);
  live.last().push({ op: 9, d: false });
  await until(() => live.sockets.length === 2 && op(live.sockets[1], 2).length, "重新登录");
  down = false;
  await live.waitFor((e) => live.text(e).includes("未处理的消息（1）"));
  await quiet();
  assert.equal(got.length, 0);
  assert.ok(at() > orderOf(late.id)); // 重启以后也不会再拿来办
});

test("用 Discord bot 的头像：从它的图片服务器取；没设置过是 null；取不到就报错", async (t) => {
  const dc = await fakeDiscord();
  cleanups.push(dc.close);
  const { avatar } = createDiscord(DTOKEN, { base: dc.base, retryMs: [], Socket: dc.Socket });
  assert.equal(await avatar(), null);
  dc.avatar = "a1b2";
  const real = globalThis.fetch;
  let status = 200;
  const asked = [];
  t.mock.method(globalThis, "fetch", (url, options) => (String(url).startsWith("https://cdn.") ? (asked.push([url, options.headers]), Promise.resolve(new Response("图片", { status }))) : real(url, options)));
  assert.equal((await avatar()).toString(), "图片");
  assert.deepEqual(asked, [["https://cdn.discordapp.com/avatars/1/a1b2.png?size=128", undefined]]); // 不把 token 带给图片服务器
  status = 404;
  await assert.rejects(avatar(), /404/);
});
