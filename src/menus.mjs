// 命令发出来的按钮菜单：只记在内存里，按一次就作废。
// shortcut: bot 重启后旧菜单失效，重新发一次命令就行；要留得久的按钮用 cards.mjs
import { randomBytes } from "node:crypto";
import { rows, short } from "./prompts.mjs";

export const CLOSE = { label: "收起", offline: true, run: (show) => show("已收起。") };

export function createMenus({ state, link, telegram, current }) {
  const menus = new Map(); // 按钮里的 token -> { items, home }
  const send = (html, keyboard, extra = {}) => telegram().call("sendMessage", { chat_id: state.owner.id, parse_mode: "HTML", text: html, ...(keyboard ? { reply_markup: keyboard } : {}), ...extra });

  /** 每组按钮自己排版。每项 { label, run(show, id), on 是现在用着的, offline 是断线也能按 }。 */
  function menu(...groups) {
    const token = randomBytes(8).toString("hex");
    menus.set(token, { items: groups.flat(), home: current()?.id });
    if (menus.size > 20) menus.delete(menus.keys().next().value);
    let i = 0;
    return { inline_keyboard: groups.flatMap((g) => rows(g.map((x) => ({ text: `${x.on ? "✓ " : ""}${short(x.label)}`, callback_data: `m:${token}:${i++}` })))) };
  }

  async function press(query) {
    const answer = (text) => telegram().call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => {});
    const [, token, index] = String(query.data).split(":");
    const open = menus.get(token);
    const picked = open?.items[index];
    if (!picked || open.home !== current()?.id) return answer("菜单已失效，请重新发送命令"); // 换了对话，旧菜单不能改到新的上
    if (link.error && !picked.offline) return answer("未连接 T3，请稍后重试");
    menus.delete(token);
    await answer();
    const show = (html, keyboard) => telegram().call("editMessageText", { chat_id: state.owner.id, message_id: query.message.message_id, parse_mode: "HTML", text: html, ...(keyboard ? { reply_markup: keyboard } : {}) });
    return picked.run(show, query.id);
  }

  return { menu, press, send };
}
