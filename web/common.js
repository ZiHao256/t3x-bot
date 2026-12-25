// 三处界面（侧栏、bot 页面、设置）共用的：概况、名字和状态的写法、小组件。概况由后台推来，见 src/overview.mjs。
const { React, h, ui } = host;
const { Icon } = ui;
const { useState, useEffect } = React;

// ---- 概况：每个 bot 一份，后台变了就重新取 ----

let bots = null; // 还没取到时是 null
const watchers = new Set();
function putBots(next) {
  bots = next;
  for (const f of [...watchers]) f();
}
host.server.watch("overview", "overview", putBots);
const useBots = () => React.useSyncExternalStore((f) => (watchers.add(f), () => watchers.delete(f)), () => bots);

// ---- 名字、状态、时间 ----

const nameOf = (b) => b.bot || (b.username ? `@${b.username}` : "默认 Bot");
const STATE = {
  setup: { text: "待绑定账号" },
  error: { text: "连接异常", dot: "bg-destructive" },
  needs: { text: "等待处理", dot: "bg-warning" },
  working: { text: "处理中", dot: "bg-info" },
  idle: { text: "空闲" },
};
const stateOf = (b) => STATE[b.state] ?? { text: "正在启动" };
const NEED = { approval: "等待批准", question: "等待回答", elsewhere: "需在 T3 中处理" };

function ago(iso) {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return min < 1 ? "刚刚" : min < 60 ? `${min} 分钟前` : min < 1440 ? `${Math.floor(min / 60)} 小时前` : `${Math.floor(min / 1440)} 天前`;
}
/** 今天的写几点，更早的写日期。 */
function when(iso) {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }) : date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}
const clock = (iso) => new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** 一个 bot 眼下值得看的那一句：`side` 是右边的时间，`count` 是有几件等着处理。空闲的写最近的对话。 */
function lineOf(b) {
  const [need, work, chat] = [b.needs?.[0], b.working?.[0], b.chats?.[0]];
  if (b.state === "needs") return { text: `${NEED[need.type]}：${need.title}`, tone: "text-warning-foreground", count: b.needs.length };
  if (b.state === "working") return { text: `处理中：${work.title}${b.working.length > 1 ? ` 等 ${b.working.length} 项` : ""}`, tone: "text-info-foreground", side: work.since && ago(work.since).replace("前", "") };
  if (b.state === "error") return { text: b.error, tone: "text-destructive-foreground" };
  if (b.state === "idle") return chat ? { text: chat.title, side: when(chat.at) } : { text: "暂无对话" };
  return { text: stateOf(b).text };
}

const SHOWN = 4;
const URGENT = ["needs", "error"];
const rank = (b) => [...URGENT, "working"].indexOf(b.state) + 1 || 9;
/** 要处理的、连接异常的、进行中的在前，其余按最近的对话排；`rest` 收成一行，要处理的和异常的不收。 */
function arrange(list) {
  const lately = (b) => (rank(b) === 9 ? (b.chats?.[0]?.at ?? "") : ""); // 忙着的不按时间排：时间一直在变，几行会来回跳
  const sorted = [...list].sort((a, b) => rank(a) - rank(b) || lately(b).localeCompare(lately(a)));
  const n = Math.max(SHOWN, sorted.filter((b) => URGENT.includes(b.state)).length);
  return sorted.length <= n + 1 ? { top: sorted, rest: [] } : { top: sorted.slice(0, n), rest: sorted.slice(n) }; // 只多一个时，收起来也要占一行
}

// ---- 小组件 ----

// T3 的样式里没有的写在这里
host.style(`
.t3x-bot-avatar { position: relative; display: inline-flex; flex: none; align-items: center; justify-content: center; width: var(--size); height: var(--size); border-radius: 28%; font-size: calc(var(--size) * .46); font-weight: 600; line-height: 1; background: color-mix(in srgb, var(--tint) 20%, transparent); color: color-mix(in oklab, var(--tint) 72%, var(--foreground)); }
.t3x-bot-avatar[data-emoji] { font-size: calc(var(--size) * .6); }
.t3x-bot-avatar > img { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; }
.t3x-bot-avatar > i { position: absolute; right: -2px; bottom: -2px; width: max(7px, calc(var(--size) * .28)); height: max(7px, calc(var(--size) * .28)); border-radius: 50%; }
.t3x-bot-edit { position: relative; display: inline-flex; border-radius: 28%; cursor: pointer; }
.t3x-bot-edit .t3x-bot-avatar > i { display: none; }
.t3x-bot-edit > svg { position: absolute; right: -6px; bottom: -6px; width: 20px; height: 20px; padding: 2.5px; border-radius: 50%; border: 2px solid var(--background); background: var(--foreground); color: var(--background); box-sizing: border-box; }
.t3x-bot-edit:is(:hover, :focus-visible, [data-popup-open]) > svg { background: var(--primary); color: var(--primary-foreground); }
.t3x-bot-tools { position: absolute; top: 5px; right: 6px; display: flex; opacity: 0; pointer-events: none; }
.t3x-bot-row:is(:hover, :has(:focus-visible)) > .t3x-bot-tools { opacity: 1; pointer-events: auto; }
.t3x-bot-row:is(:hover, :has(:focus-visible)) .t3x-bot-side { visibility: hidden; }
`);

const HUES = [25, 60, 95, 145, 180, 230, 265, 300, 340];
/** 没选头像的，按名字分一个颜色：同一个 bot 一直是同一个。 */
const hueOf = (name) => {
  const mixed = [...name].reduce((n, c) => Math.imul(n ^ c.codePointAt(0), 16777619), 2166136261);
  return HUES[((mixed ^ (mixed >>> 15)) >>> 0) % HUES.length];
};
const DOTS = ["needs", "working", "error"]; // 没事的不标

/** 头像：主人选的 emoji 或图片，没选是名字的第一个字；有事时右下角有状态点。 */
function Avatar({ bot, size = 20 }) {
  const { avatar } = bot;
  const image = avatar?.startsWith("data:");
  const letter = bot.bot || bot.username ? [...nameOf(bot).replace("@", "")][0].toUpperCase() : h(Icon, { name: "bot", size: size * 0.6 });
  return h(
    "span",
    { className: "t3x-bot-avatar", "data-emoji": avatar && !image ? "" : undefined, style: { "--size": `${size}px`, "--tint": `oklch(0.68 0.16 ${hueOf(bot.bot)})` }, "aria-hidden": true },
    image ? h("img", { src: avatar, alt: "", draggable: false }) : (avatar ?? letter),
    DOTS.includes(bot.state) ? h("i", { className: `ring-2 ring-background ${stateOf(bot).dot}` }) : null,
  );
}

const small = { size: "sm", variant: "outline" };
const field = "w-full sm:w-64";

/** 下拉选择；options 是 [{ value, label }]。 */
function Pick({ label, value, options, onPick, disabled, className = field, placeholder }) {
  return h(
    ui.Select,
    { value, disabled, onValueChange: (v) => v && v !== value && onPick(v) },
    h(ui.SelectTrigger, { size: "sm", className, "aria-label": label }, h(ui.SelectValue, null, options.find((o) => o.value === value)?.label ?? placeholder ?? value)),
    h(ui.SelectPopup, { align: "end", alignItemWithTrigger: false }, options.map((o) => h(ui.SelectItem, { key: o.value, value: o.value }, o.label))),
  );
}

const link = (href, text) => h("a", { href, target: "_blank", rel: "noreferrer", className: "underline underline-offset-2" }, text);
const code = (text) => h("code", { className: "select-all break-all font-mono" }, text);

function Copy({ text, label }) {
  const copy = () => navigator.clipboard.writeText(text).then(() => host.toast({ type: "success", title: "已复制" }), () => host.toast({ type: "error", title: "复制失败，请手动选择文字复制" }));
  return h(ui.Tooltip, { label, render: h(ui.Button, { size: "icon-sm", variant: "ghost", "aria-label": label, onClick: copy }, h(Icon, { name: "copy", size: 14 })) });
}

// ---- 打开会话、bot 页面、新建 ----

const openBot = (bot, tab) => host.pages.open("bot", { ...(bot ? { bot } : {}), ...(tab ? { tab } : {}) });

/** 返回 open(会话 id)；T3 里已经没有这个会话时返回 null。env 是 bot 所在的电脑：别的电脑上可能有同一个 id。 */
function useOpener(env) {
  const threads = host.agent.useThreads({ allEnvironments: true });
  return (id) => {
    const t = threads.find((x) => x.threadId === id && x.environmentId === env);
    return t ? () => host.openThread(t) : null;
  };
}

/** 在 T3 里开一段新对话并打开它；不需要连接聊天软件。 */
async function startChat(bot) {
  try {
    const { chat } = await host.server.call("newChat", { bot: bot.bot });
    host.openThread({ environmentId: bot.env, threadId: chat });
  } catch (e) {
    host.toast({ type: "error", title: "未能新建对话", description: e.message });
  }
}

function NewBot({ open, onOpenChange }) {
  const [name, setName] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const change = (next) => (setError(null), setName(""), onOpenChange(next));
  const create = async (e) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      const { bot } = await host.server.call("addBot", { data: name });
      change(false);
      openBot(bot, "settings");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return h(
    ui.Dialog,
    { open, onOpenChange: change },
    h(
      ui.DialogPopup,
      { className: "sm:max-w-md" },
      h(
        "form",
        { className: "contents", onSubmit: create },
        h(ui.DialogHeader, null, h(ui.DialogTitle, null, "新建 Bot"), h(ui.DialogDescription, null, "每个 Bot 有独立的角色说明、记忆、项目授权和运行上限。创建后即可在 T3 中对话，Telegram 和 Discord 可稍后连接。")),
        h(
          ui.DialogPanel,
          null,
          h("div", { className: "flex flex-col gap-2" },
            h(ui.Label, { htmlFor: "t3x-bot-name" }, "名称"),
            h(ui.Input, { id: "t3x-bot-name", autoFocus: true, maxLength: 30, placeholder: "例如：代码审查", value: name, onChange: (e) => setName(e.target.value) }),
            h("p", { className: `text-xs ${error ? "text-destructive-foreground" : "text-muted-foreground"}`, role: error ? "alert" : undefined }, error ?? "创建后不可修改。")),
        ),
        h(ui.DialogFooter, null, h(ui.Button, { type: "button", variant: "outline", onClick: () => change(false) }, "取消"), h(ui.Button, { type: "submit", disabled: busy || !name.trim() }, "创建")),
      ),
    ),
  );
}
