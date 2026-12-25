// 界面里算出来的东西：侧栏怎么排、每行写什么、头像的颜色。组件本身不在这里测。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const host = { React: {}, ui: {}, h: () => null, style() {}, server: { watch() {} } };
const { arrange, lineOf, hueOf, when } = new Function("host", `${readFileSync(new URL("../web/common.js", import.meta.url), "utf8")}\nreturn { arrange, lineOf, hueOf, when };`)(host);

const idle = (bot, at) => ({ bot, state: "idle", needs: [], working: [], chats: at ? [{ title: `${bot} 的对话`, at }] : [] });
const names = (list) => list.map((b) => b.bot).join(" ");
const shape = (list) => (({ top, rest }) => [names(top), names(rest)])(arrange(list));

test("侧栏排序：待处理、异常、进行中、最近聊过的；多出来的收起，待处理和异常的不收", () => {
  const old = idle("旧", "2026-12-01T00:00:00Z");
  const recent = idle("新", "2026-12-20T00:00:00Z");
  const busy = { bot: "忙", state: "working", chats: [] };
  const needs = { bot: "等", state: "needs", chats: [] };
  const broken = { bot: "坏", state: "error", chats: [] };
  const starting = { bot: "刚起" }; // 进程还没报过概况
  assert.deepEqual(shape([starting, old, recent, busy, broken, needs]), ["等 坏 忙 新", "旧 刚起"]);
  assert.deepEqual(shape([old, recent, busy, needs, starting]), ["等 忙 新 旧 刚起", ""]); // 只多一个，不值得收
  const many = [1, 2, 3, 4, 5, 6].map((n) => ({ ...needs, bot: `等${n}` }));
  assert.deepEqual(shape([old, recent, ...many]), ["等1 等2 等3 等4 等5 等6", "新 旧"]);
});

test("侧栏第二行：待处理的写哪件、几件；进行中的写多久；空闲的写最近的对话", () => {
  assert.deepEqual(lineOf({ state: "needs", needs: [{ type: "approval", title: "demo · 修 bug" }, {}] }), { text: "等待批准：demo · 修 bug", tone: "text-warning-foreground", count: 2 });
  const since = new Date(Date.now() - 3 * 60_000).toISOString();
  assert.deepEqual(lineOf({ state: "working", working: [{ title: "甲", since }, { title: "乙" }] }), { text: "处理中：甲 等 2 项", tone: "text-info-foreground", side: "3 分钟" });
  const today = new Date();
  assert.equal(lineOf(idle("a", today.toISOString())).side, when(today.toISOString()));
  assert.match(when(today.toISOString()), /^\d\d:\d\d$/);
  today.setFullYear(today.getFullYear() - 4); // 同月同日，不是今天
  assert.equal(when(today.toISOString()), `${today.getMonth() + 1}/${today.getDate()}`);
  assert.deepEqual([lineOf(idle("a")).text, lineOf({ bot: "b" }).text, lineOf({ state: "setup" }).text], ["暂无对话", "正在启动", "待绑定账号"]);
});

test("头像颜色：同一个名字总是同一个，常见的名字分得开", () => {
  const list = ["", "test", "代码审查", "写作", "数据分析", "运维", "论文", "日程"];
  assert.deepEqual(list.map(hueOf), list.map(hueOf));
  assert.ok(new Set(list.map(hueOf)).size >= 5);
});
