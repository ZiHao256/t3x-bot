// 带按钮的通知：按一下，等于主人说了那句话，或停下那个会话。记在账上，重启后还能按。
import { randomBytes } from "node:crypto";
import { escapeHtml, rows } from "./prompts.mjs";

const KEEP = 50;

/** `act(action, id)` 真正去做；做不成时返回要告诉主人的话。 */
export function createCards({ state, save, link, telegram, act }) {
  const edit = (id, html, keyboard) => telegram().call("editMessageText", { chat_id: state.owner.id, message_id: id, parse_mode: "HTML", text: html, link_preview_options: { is_disabled: true }, ...(keyboard ? { reply_markup: keyboard } : {}) });
  const button = (key) => (a, i) => (a.url ? { text: a.label, url: a.url } : { text: a.label, callback_data: `c:${key}:${i}`, ...(a.style ? { style: a.style } : {}) });
  const keyboard = (key, actions) => ({ inline_keyboard: rows(actions.map(button(key))) });

  /** 每个动作 { label, style, say 说的话, to 说给哪个会话, stop 停下哪个会话, done 停成以后整条换成这句, undo 撤销哪一次整理记忆, sure 先确认一次的话, url 直接打开, run 和 project 是只对哪一轮、哪个项目有效, group 开放哪个群、放行哪个群友, comment 发到哪条 GitHub 留言下面, mailbox 只对哪个邮箱有效 }；都没有的就只是收起来。 */
  async function card(html, actions, extra = {}) {
    const key = randomBytes(8).toString("hex");
    const m = await telegram().call("sendMessage", { chat_id: state.owner.id, parse_mode: "HTML", text: html, link_preview_options: { is_disabled: true }, reply_markup: keyboard(key, actions), ...extra });
    state.cards[key] = { html, actions, messageId: m.message_id };
    for (const old of Object.keys(state.cards).slice(0, -KEEP)) delete state.cards[old];
    save();
    return key;
  }

  /** 换掉内容，按钮不变；没变化就不动。 */
  async function update(key, html) {
    const x = state.cards[key];
    if (!x || x.html === html) return;
    x.html = html;
    save();
    await edit(x.messageId, html, keyboard(key, x.actions));
  }

  /** 收起一张不用再按的卡。 */
  async function remove(key) {
    const x = state.cards[key];
    if (!x) return;
    delete state.cards[key];
    save();
    await telegram().call("deleteMessage", { chat_id: state.owner.id, message_id: x.messageId });
  }

  async function press(query) {
    const answer = (text) => telegram().call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => {});
    const [, key, pick] = String(query.data).split(":");
    const x = state.cards[key];
    if (!x) return answer("该事项已处理");
    if (pick === "n") return await answer(), edit(x.messageId, x.html, keyboard(key, x.actions));
    const action = x.actions[pick.replace("y", "")];
    if (!action) return answer("按钮已失效");
    if (action.sure && !pick.startsWith("y")) {
      await answer();
      return edit(x.messageId, `${x.html}\n\n⚠️ ${escapeHtml(action.sure)}`, { inline_keyboard: [[{ text: `确认${action.label}`, callback_data: `c:${key}:y${pick}`, style: "danger" }, { text: "取消", callback_data: `c:${key}:n` }]] });
    }
    const real = action.say || action.stop || action.undo || action.group || action.comment;
    if (real && !action.undo && !action.comment && link.error) return answer("未连接 T3，请稍后重试");
    await answer();
    if (action.comment) delete state.cards[key], save(); // GitHub 分不出两次是不是同一条：先划掉，断在中间也不会贴两遍
    const problem = real ? await act(action, `${key}:${pick.replace("y", "")}`) : null; // 做到一半断了再按，还是同一个 id，T3 不会做两遍
    delete state.cards[key];
    save();
    return edit(x.messageId, (!problem && action.done) || `${x.html}\n\n<b>${escapeHtml(problem ? `⚠️ ${problem}` : `已选择：${action.label}`)}</b>`);
  }

  return { card, update, remove, press };
}
