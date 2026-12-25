// 批准和提问：T3 里等着的请求变成 Telegram 消息和按钮，主人按了再答复 T3。
import { randomBytes } from "node:crypto";
import { approvalKeyboard, escapeHtml, outcomeOf, pressQuestion, renderApproval, renderQuestion, short, showHidden, whereLine } from "./prompts.mjs";
import { RpcError } from "./t3-client.mjs";

export const MINE = "tgbot:"; // 这个 bot 发进 T3 的命令和消息，id 都以它开头
const FAILED = "⚠️ 提交失败，请求可能已过期，请在 T3 中查看";

/** `place(thread)` 写出是哪个项目的哪段会话；`denied(p, item)` 是不用问主人、直接拒绝的；`shut(threadId)` 停掉不许问主人的会话，返回停没停；`quiet(threadId)` 是主人在 T3 里处理、不往聊天软件发的。 */
export function createAsks({ state, save, log, read, command, telegram, recheck, place, currentId, denied, shut, quiet }) {
  const answering = new Set(); // 正在或已经由这里答复的请求：同步时别再发一遍，也别说成“在 T3 里处理的”
  const send = (html, extra = {}) => telegram().call("sendMessage", { chat_id: state.owner.id, text: html, parse_mode: "HTML", ...extra });

  async function sync(p) {
    const pending = p.runtimeRequests.filter((r) => r.status === "pending");
    for (const [key, x] of Object.entries(state.prompts)) {
      if (x.threadId !== p.thread.id || answering.has(x.requestId) || pending.some((r) => r.id === x.requestId)) continue;
      delete state.prompts[key];
      if (typeof x.last === "number") state.spent = x.last; // 打的字 T3 已经收下、还没记完账就退出过：Telegram 重发时不能当成新的话
      save();
      const r = p.runtimeRequests.find((r) => r.id === x.requestId);
      await retire(x, r?.status === "resolved" ? `${outcomeOf({ decision: r.decision })}（在 T3 中）` : "⌛ 已失效，无需处理");
    }
    const waiting = pending.filter((r) => !answering.has(r.id));
    if (!waiting.length) return;
    const { turnItems } = await read(p.thread.id, ["turnItems"]);
    for (const r of waiting) {
      const to = state.owner?.id;
      const item = turnItems.find((i) => i.requestId === r.id);
      const [open, shown] = Object.entries(state.prompts).find(([, x]) => x.requestId === r.id) ?? [];
      const live = item?.type === "approval_request" && r.responseCapability.type === "live";
      const no = live && denied(p, item);
      if (open && !no) continue; // 已经问过了；问过以后才调成只读的，要替主人拒绝
      if (no) {
        const decision = item.options?.length && !item.options.some((o) => o.decision === "decline") ? "cancel" : "decline";
        answering.add(r.id);
        const ok = await command("runtime-request.respond", `${MINE}deny:${r.id}`, { threadId: p.thread.id, requestId: r.id, decision }).then(() => true, (e) => {
          answering.delete(r.id);
          if (!(e instanceof RpcError)) throw e;
          log(`没能自动拒绝：${e.message}`);
        });
        if (ok && open) {
          delete state.prompts[open];
          save();
          await retire(shown, "❌ 已自动拒绝：该项目为只读");
        } else if (shown?.type === "approval") {
          shown.type = "elsewhere"; // “允许”按钮从这一刻起不算数
          save();
          await retire(shown, "🖥 需在 T3 中处理：该项目为只读，自动拒绝未成功");
        }
        if (ok || open) continue; // 没拒绝成就请主人到 T3 里处理，不给“允许”
      }
      if (await shut(p.thread.id)) return;
      if (quiet(p.thread.id)) continue;
      const key = randomBytes(8).toString("hex");
      const title = place(p.thread);
      const base = { threadId: p.thread.id, requestId: r.id, title };
      const approval = live && !no ? renderApproval(item, title) : null;
      const asked = item?.type === "user_input_request" ? { ...base, type: "question", questions: item.questions, step: 0, answers: {} } : null;
      const cards = asked?.questions.map((_, step) => renderQuestion({ ...asked, step }, key, title)) ?? [];
      // 密钥卡片、这里放不下的提问之类：请主人回 T3。
      let x = { ...base, type: "elsewhere" };
      let html = `🖥 <b>需在 T3 中处理</b>\n${whereLine(title)}`;
      let keyboard;
      if (approval?.options.length) {
        const { file, body, options } = approval;
        // 先发完整内容再给按钮：文件没送到就不能在这里批准。
        const whole = !file || (await telegram().call("sendDocument", { chat_id: to, document: file }).then(() => true, (e) => log(`完整内容没发出去：${e.message}`)));
        if (state.owner?.id !== to) return; // 换了绑定：T3 里还等着的会整个重新发给新主人
        if (whole) [x, html, keyboard] = [{ ...base, type: "approval", body, options }, approval.html, approvalKeyboard(key, options)];
        else html = `🖥 <b>需在 T3 中批准</b>\n${whereLine(title)}\n内容过长，完整文件发送失败。`;
      } else if (cards.length && cards.every(Boolean)) [x, { html, keyboard }] = [asked, cards[0]];
      const m = await send(html, keyboard && { reply_markup: keyboard });
      if (state.owner?.id !== to) return;
      state.prompts[key] = { ...x, messageId: m.message_id };
      save();
    }
  }

  /** 处理完的消息：第一行换成结果，去掉按钮，内容留着以后能查（0.2.0 发的存在 html 里）。 */
  const retire = (x, outcome, details) =>
    telegram()?.call("editMessageText", { chat_id: state.owner.id, message_id: x.messageId, parse_mode: "HTML", text: `<b>${escapeHtml(outcome)}</b>\n${x.body ?? x.html ?? whereLine(x.title)}${details ? `\n\n${escapeHtml(details)}` : ""}` })
      .catch((e) => log(`改不了旧消息：${e.message}`));

  async function press(query) {
    const answer = (text) => telegram().call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => {});
    if (query.from.id !== state.owner?.id || query.message?.chat.id !== state.owner.id) return answer("仅绑定的账号可操作");
    const [kind, key, a, b] = String(query.data).split(":");
    const x = state.prompts[key];
    if (!x) return answer("该请求已处理");
    if (kind === "a" && x.type === "approval" && x.options[a]) {
      const option = x.options[a];
      const no = ["decline", "cancel"].includes(option.decision) ? null : await blocked(x);
      if (no) return await answer(no), recheck(x.threadId);
      const ok = await respond(key, x, query.id, { decision: option.decision });
      await answer(); // 消息马上会换成结果，不用再说一遍
      return retire(x, ok ? outcomeOf(option) : FAILED);
    }
    if ((kind === "q" || kind === "d") && x.type === "question") {
      if (x.last === query.id) return answered(key, x, query.id); // 记下了答案、还没交给 T3 就退出过
      if (x.toggled === query.id) return await answer(), show(key, x); // 同一次点按重发了，别又反选回去
      if (x.behind) return await answer("内容刚刚更新，请确认后重试"), show(key, x);
      const result = pressQuestion(x, kind, Number(a), Number(b));
      if (result.note) return answer(result.note);
      if (result.stale) return await answer("该问题已回答"), show(key, x); // 上次可能没能换到下一题
      await answer();
      if ("answer" in result) return answered(key, x, query.id, result.answer);
      Object.assign(x, { picked: result.picked, toggled: query.id });
      save();
      return show(key, x);
    }
    return answer("按钮已失效");
  }

  /** 发卡以后主人可能把项目调成了只读，旧卡上的“允许”就不算数；看不清现在的情况也不能允许。返回不能的原因。 */
  async function blocked({ threadId, requestId }) {
    const p = await read(threadId, ["runs", "messages", "turnItems"]).catch((e) => {
      if (!(e instanceof RpcError)) throw e;
      log(`看不到要批准的是什么：${e.message}`);
    });
    const item = p?.turnItems.find((i) => i.requestId === requestId);
    if (!item) return "无法读取当前状态，请在 T3 中处理";
    return denied(p, item) ? "该项目为只读，无法允许" : null;
  }

  /** 答复 T3。T3 明确拒绝时返回 false；请求要是还等着，下一次同步会重新发出来。 */
  async function respond(key, x, id, fields) {
    const channel = telegram();
    answering.add(x.requestId);
    if (x.type === "question") {
      state.answered = [...state.answered, `async-answer:${x.requestId}`].slice(-200); // T3 给这条消息起的 id；先记，新的一轮可能马上就来
      save();
    }
    try {
      await command("runtime-request.respond", `${MINE}answer:${x.requestId}:${id}`, { threadId: x.threadId, requestId: x.requestId, ...fields });
    } catch (e) {
      answering.delete(x.requestId);
      if (!(e instanceof RpcError)) throw e;
      log(`答复没有被接受：${e.message}`);
      state.answered = state.answered.filter((m) => m !== `async-answer:${x.requestId}`); // 之后主人在 T3 里自己答的，不算这里答的
      x.refused = true;
    }
    delete state.prompts[key];
    if (typeof id === "number" && telegram() === channel) state.offset = id + 1; // 打字答的：和答题结果一起记下，Telegram 重发时不会被当成新的活
    save();
    if (x.refused) recheck(x.threadId);
    return !x.refused;
  }

  /** 让画面跟上。没成功就记下（behind）：主人看着的还是旧的，这时按的、打的都不能算数。 */
  const show = async (key, x) => {
    const { html, keyboard } = renderQuestion(x, key, x.title);
    const ok = await telegram().call("editMessageText", { chat_id: state.owner.id, message_id: x.messageId, parse_mode: "HTML", text: html, reply_markup: keyboard })
      .then(() => true, (e) => /not modified/.test(e.message) || log(`提问的画面没更新：${e.message}`));
    x.behind = !ok;
    save();
  };

  async function answered(key, x, id, value) {
    // 同一条消息 Telegram 可能重发（刚记下就退出了）：不能拿它再答下一题，只把画面补上。
    if (x.last !== id) {
      x.answers[x.questions[x.step].id] = value;
      x.picked = [];
      x.last = id;
      x.step = Math.min(x.step + 1, x.questions.length - 1);
      save();
    }
    if (!x.questions.every((q) => Object.hasOwn(x.answers, q.id))) return show(key, x);
    const ok = await respond(key, x, id, { answers: x.answers });
    const summary = x.questions.map((q) => `${q.question}\n→ ${[x.answers[q.id]].flat().join("、") || "未选择"}`).join("\n\n");
    return retire(x, ok ? "✅ 已回答" : FAILED, ok ? short(showHidden(summary), 3500) : null);
  }

  /** 回复了哪条提问就答哪条；主对话自己停下来问的，直接打字也算回答。 */
  function questionFor(m) {
    const open = Object.entries(state.prompts).filter(([, x]) => x.type === "question");
    return open.find(([, x]) => x.messageId === m.reply_to_message?.message_id) ?? (m.reply_to_message ? undefined : open.find(([, x]) => x.threadId === currentId()));
  }

  /** 直接打字回答一条提问。 */
  async function type([key, x], id, text) {
    if (x.last !== id && x.behind) return await show(key, x), send("提问内容刚刚更新，请确认当前问题后重新回答。");
    if (x.last !== id && x.questions[x.step].allowCustomAnswer === false) return send("该问题仅支持通过按钮回答。");
    return answered(key, x, id, text);
  }

  return { sync, press, questionFor, type };
}
