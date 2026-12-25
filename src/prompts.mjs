// 需要主人点头的事：把 T3 的批准请求、提问变成 Telegram 消息和按钮，再把按下的按钮变回 T3 的答复。
// 截断可能切开一个表情，半个字符 Telegram 不收。
export const escapeHtml = (s) => s.toWellFormed().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// 屏幕上看不出来、或看着像普通空格的字符写出名字：不然命令看着是一样，跑的是另一样。
const UNDRAWN = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Z}\u2800]/gu;
export const showHidden = (s) => s.replace(UNDRAWN, (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`);

export const short = (s, max = 60) => (s.length > max ? `${s.slice(0, max - 1).toWellFormed()}…` : s);
/** agent 写的说明压成一行：换行会让它看着像 bot 自己写的另一行，比如假的“已允许”。 */
export const line = (s, max = Infinity) => short(showHidden(s).replace(/[\n\t ]+/g, " ").trim(), max);

/** 放进 Markdown 通知里的标题：群名、PR 标题是外人写的，不能让它变成链接或改掉后面的格式。 */
export const inert = (s) => line(s ?? "").replace(/[[\]<*`~|\\]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

/** Claude 会把消息里的“@路径”直接换成那个文件的内容，不问批准，也不算用了工具。外人写的字里，除了邮箱，@ 都换成全角的。 */
export const tame = (s) => s.replace(/([a-z0-9][\w.+-]*@(?:[\w-]+\.)+[a-z]{2,}\b)|@/gi, (_, mail) => mail ?? "＠");

const HEAD = 1800; // 一条 Telegram 消息最多 4096 字
const TAIL = 600;

const KIND = { command: "运行命令", "file-read": "读取文件", "file-change": "修改文件", "mcp-elicitation": "使用工具", permission: "提升权限" };
// 按钮写的是按下去真正会发生的事，只看 T3 会收到的决定；agent 给的说明对不上时跟在后面，不能替换它。
const LABEL = { accept: "允许一次", acceptForSession: "本会话内允许", acceptAlways: "始终允许", decline: "拒绝", cancel: "取消" };
const DONE = { accept: "✅ 已允许一次", acceptForSession: "✅ 已允许（本会话内）", acceptAlways: "✅ 已始终允许", decline: "❌ 已拒绝", cancel: "❌ 已取消" };
const DECISIONS = Object.keys(LABEL);
const USUAL = { accept: ["Approve", "Approve once", "Allow once", "Allow"], acceptForSession: ["Always allow this session"], acceptAlways: ["Always allow"], decline: ["Decline", "Deny"], cancel: ["Cancel"] };
const DEFAULT_OPTIONS = ["accept", "acceptForSession", "decline"].map((decision) => ({ decision, label: LABEL[decision] }));
const labelOf = (o) => (o.label === LABEL[o.decision] || USUAL[o.decision].includes(o.label) ? LABEL[o.decision] : `${LABEL[o.decision]}：${line(o.label, 80)}`);

/** 按完以后写在最前面的结果；agent 起的名字照样跟着。 */
export const outcomeOf = ({ decision, label = "" }) => `${DONE[decision] ?? "✅ 已处理"}${label.startsWith(`${LABEL[decision]}：`) ? label.slice(LABEL[decision].length) : ""}`;

/** 返回要发的消息、处理完还留着的部分（body）、按钮对应的决定，太长时附上完整内容。`where` 是哪个项目的哪段会话。 */
export function renderApproval(item, where) {
  // “在此项目中始终允许”要改 T3 的设置，bot 的通行证没有这个权限。
  const project = (item.options ?? []).some((o) => o.scope === "project");
  const given = item.options?.length ? item.options : DEFAULT_OPTIONS;
  // “取消”有时会把整轮停掉、有时和“拒绝”一样，分不清就别摆：有“拒绝”时不给，要停下用 /stop。
  const options = given
    .filter((o) => LABEL[o.decision] && o.scope !== "project" && !(o.decision === "cancel" && given.some((x) => x.decision === "decline")))
    .map((o) => ({ decision: o.decision, label: labelOf(o), warning: o.warning && line(o.warning) }))
    .sort((a, b) => DECISIONS.indexOf(a.decision) - DECISIONS.indexOf(b.decision));
  const hooks = item.pushHooks ? `\n分支 ${item.pushHooks.branch}\n${[...item.pushHooks.files, ...item.pushHooks.commands.map((c) => `${c.name}: ${c.command}`)].join("\n")}` : "";
  const full = showHidden(`${item.prompt ?? "（T3 未提供内容，请在 T3 中查看）"}${hooks}`);
  const cut = full.length > HEAD + TAIL;
  const pre = (s) => `<pre>${escapeHtml(s)}</pre>`;
  const what = KIND[item.requestKind] ?? "执行操作";
  const body = [
    whereLine(where),
    cut ? `${pre(full.slice(0, HEAD))}<i>中间省略 ${full.length - HEAD - TAIL} 字，完整内容见上方文件。结尾部分：</i>${pre(full.slice(-TAIL))}` : pre(full),
    item.reason && item.reason !== "This command requires approval" ? `原因：${escapeHtml(line(item.reason, 400))}` : null,
  ].filter(Boolean).join("\n");
  const notes = [
    ...options.filter((o) => o.warning).map((o) => `⚠️ ${escapeHtml(short(`${o.label}：${o.warning}`, 160))}`),
    // 在 Codex 里按一次，这个会话的所有命令都不再问；Claude 有时只放行相近的。按宽的说。
    options.some((o) => o.decision === "acceptForSession") ? `<i>“${LABEL.acceptForSession}”：该会话中的同类操作可能不再询问。</i>` : null,
    options.some((o) => o.decision === "acceptAlways") ? `<i>“${LABEL.acceptAlways}”：其他会话中也可能不再询问。</i>` : null,
    project ? "<i>“在此项目中始终允许”需在 T3 中选择。</i>" : null,
  ].filter(Boolean).join("\n");
  const app = item.appName ? `（${escapeHtml(line(item.appName, 60))}）` : "";
  const html = `🔐 <b>等待批准：${what}${app}</b>\n${body}${notes ? `\n\n${notes}` : ""}`;
  return { html, body, options, file: cut ? new File([full], "完整内容.txt", { type: "text/plain" }) : null };
}

export const whereLine = (where) => escapeHtml(line(where, 160));
export const stopButton = (stop, run, where) => ({ label: "停止", style: "danger", stop, run, done: `⏹ <b>已停止</b>\n${whereLine(where)}`.trim() });
export const grid = (buttons, perRow) => Array.from({ length: Math.ceil(buttons.length / perRow) }, (_, i) => buttons.slice(i * perRow, (i + 1) * perRow));

// 手机上半排大约放得下 8 个汉字，再长会被截掉：有一个放不下，就都一排一个。
const width = (s) => [...s].reduce((n, c) => n + (c > "\u25ff" ? 2 : 1), 0);
export const rows = (buttons) => grid(buttons, buttons.every((b) => width(b.text) <= 16) ? 2 : 1);

/** 最常用的“允许一次”和“拒绝”放第一排，管得更宽的各占一排，免得顺手按错。 */
export function approvalKeyboard(token, options) {
  const style = { accept: { style: "success" }, decline: { style: "danger" }, cancel: { style: "danger" } };
  const buttons = options.map((o, i) => ({ text: short(o.label), callback_data: `a:${token}:${i}`, ...style[o.decision] }));
  return { inline_keyboard: [...rows(buttons.filter((b) => b.style)), ...grid(buttons.filter((b) => !b.style), 1)] };
}

const visible = (html) => html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt);/g, "&").length;

/** 题目、选项和实际回答都要看得全，太长时只缩短说明；还放不下就返回 null，请主人到 T3 里答。 */
export function renderQuestion(prompt, token, where) {
  const q = prompt.questions[prompt.step];
  const many = prompt.questions.length > 1 ? `（${prompt.step + 1}/${prompt.questions.length}）` : "";
  if (q.options.length > 99) return null; // Telegram 一条消息最多 100 个按钮
  const custom = q.allowCustomAnswer === false ? "" : q.options.length ? "也可以直接回复本消息作答。" : "请直接回复本消息作答。";
  const compose = (room) => {
    const lines = q.options.map((o, i) => {
      const about = room && o.description && o.description !== o.label ? `：${escapeHtml(line(o.description, room))}` : "";
      // agent 设的实际回答和选项上的字不一样时，要让主人看见。
      const real = valueOf(o) === o.label.trim() ? "" : `（实际提交：${escapeHtml(line(String(valueOf(o))))}）`;
      return `${i + 1}. <b>${escapeHtml(line(o.label))}</b>${about}${real}`;
    });
    return [`❓ <b>等待回答${many}</b>\n${whereLine(where)}`, escapeHtml(showHidden(q.question)), lines.join("\n"), q.multiSelect ? "可多选，选择后点击“完成”。" : "", custom ? `<i>${custom}</i>` : ""].filter(Boolean).join("\n\n");
  };
  const html = [300, 120, 40, 0].map(compose).find((h) => visible(h) <= 4096);
  if (!html) return null;
  const picked = prompt.picked ?? [];
  // 按钮带上和正文一样的编号：手机上按钮被截断了，也对得上是哪一个。
  const keys = rows(q.options.map((o, i) => ({ text: `${q.multiSelect ? (picked.includes(i) ? "✅ " : "⬜ ") : ""}${i + 1}. ${line(o.label, 60)}`, callback_data: `q:${token}:${prompt.step}:${i}` })));
  if (q.multiSelect) keys.push([{ text: "完成", callback_data: `d:${token}:${prompt.step}`, style: "primary" }]);
  return { html, keyboard: { inline_keyboard: keys } };
}

const valueOf = (o) => o.value ?? o.label.trim();

/** 在提问上按了按钮。返回新的状态；`answer` 有值表示这一题答完了。 */
export function pressQuestion(prompt, kind, step, index) {
  if (step !== prompt.step) return { stale: true };
  const q = prompt.questions[step];
  if (kind === "d") {
    const picked = [...(prompt.picked ?? [])].sort((a, b) => a - b);
    if (picked.length < (q.minSelections ?? (q.required ? 1 : 0))) return { note: `至少选择 ${q.minSelections ?? 1} 项` };
    return { answer: picked.map((i) => valueOf(q.options[i])) };
  }
  const option = q.options[index];
  if (!option) return { stale: true };
  if (!q.multiSelect) return { answer: valueOf(option) };
  const picked = prompt.picked ?? [];
  return { picked: picked.includes(index) ? picked.filter((i) => i !== index) : [...picked, index] };
}
