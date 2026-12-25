// bot 页面：概览（待处理、进行中、对话、定时任务）和设置。设置在 settings.js 里。

const KIND = { auto: "自动运行", peer: "其他 Bot 转交", group: "群聊" };
const RECENT = 5;

function Overview({ bot, act, busy }) {
  const open = useOpener(bot.env);
  const [all, setAll] = useState(false);
  const working = bot.working.filter((x) => !bot.needs.some((n) => n.id === x.id)); // 已经列在上面的不重复
  const chats = all ? bot.chats : bot.chats.slice(0, RECENT);
  const go = (id, label) => {
    const run = open(id);
    return h(ui.Button, { ...small, disabled: !run, onClick: run ?? undefined }, label);
  };
  const line = (...parts) => parts.filter(Boolean).join(" · ");
  return h(
    React.Fragment,
    null,
    bot.needs.length ? h(ui.Section, { title: `待处理（${bot.needs.length}）` }, bot.needs.map((x, i) => h(ui.Row, { key: i, title: x.title, description: NEED[x.type], control: go(x.id, "前往处理") }))) : null,
    h(
      ui.Section,
      { title: `进行中（${working.length}）` },
      working.length
        ? working.map((x) => h(ui.Row, { key: x.id, title: x.title, description: line(x.project ?? "对话", x.waiting ? "等待处理" : x.queued && "排队中", x.since && `${ago(x.since)}开始`), control: go(x.id, "打开") }))
        : h(ui.Row, { title: "没有进行中的任务", description: `点击“新对话”开始${bot.owner ? `，或在 ${bot.app} 中向 @${bot.username} 发送消息` : ""}。` }),
    ),
    h(
      ui.Section,
      { title: "对话", headerAction: bot.chats.length > RECENT ? h(ui.Button, { size: "sm", variant: "ghost", onClick: () => setAll(!all) }, all ? "收起" : `显示全部（${bot.chats.length}）`) : undefined },
      chats.length
        ? chats.map((x) => h(ui.Row, { key: x.id, title: x.current ? h("span", { className: "flex items-center gap-2" }, h("span", { className: "truncate" }, x.title), h(ui.Badge, { variant: "outline", size: "sm" }, "当前")) : x.title, description: line(KIND[x.kind], ago(x.at)), control: go(x.id, "打开") }))
        : h(ui.Row, { title: "暂无对话" }),
    ),
    h(
      ui.Section,
      { title: "定时任务", description: `今日自动运行 ${bot.today.runs}${bot.today.limit ? ` / ${bot.today.limit}` : ""} 次` },
      bot.tasks.length
        ? bot.tasks.map((x) =>
            h(ui.Row, {
              key: x.id,
              title: x.title,
              description: line(x.when, x.next && `下次 ${clock(x.next)}`, x.failed && "上次运行失败"),
              control: h(ui.Switch, { checked: x.on, disabled: busy, "aria-label": `启用 ${x.title}`, onCheckedChange: (enabled) => act("setTask", { id: x.id, enabled }) }),
            }),
          )
        : h(ui.Row, { title: "暂无定时任务", description: `在对话中直接提出要求，例如“每天 9 点检查依赖”${bot.owner ? `；也可在 ${bot.app} 中发送 /tasks 从模板添加` : ""}。` }),
    ),
  );
}

function BotPage({ params }) {
  const list = useBots();
  const name = String(params.bot ?? "");
  const bot = list?.find((x) => x.bot === name);
  if (!list) return h(ui.Section, { title: "Bot" }, h(ui.Row, { title: "正在读取…" }));
  if (!bot) return h(ui.Empty, null, h(ui.EmptyHeader, null, h(ui.EmptyTitle, null, "找不到该 Bot"), h(ui.EmptyDescription, null, "可能已被移除。")));
  return h(BotView, { key: name, name, bot, tab: params.tab });
}

function BotView({ name, bot, tab: chosen }) {
  const open = useOpener(bot.env);
  const [first] = useState(bot.state === "setup" || !bot.state ? "settings" : "overview"); // 只看打开时：设置到一半不能自己跳走
  const tab = chosen ?? first;
  const chat = bot.latest && open(bot.latest);
  const [starting, setStarting] = useState(false);
  const start = async () => (setStarting(true), await startChat(bot), setStarting(false));
  const about = [bot.app, bot.bot && bot.username && `@${bot.username}`, stateOf(bot).text, bot.needs && `已授权 ${bot.allowed} 个项目`].filter(Boolean).join(" · ");
  const tabButton = (id, text) => h(ui.Toggle, { size: "sm", pressed: tab === id, onPressedChange: () => openBot(name, id) }, text);
  return h(
    React.Fragment,
    null,
    h(
      "div",
      { className: "flex flex-wrap items-center gap-3 px-3 sm:px-4" },
      h(EditableAvatar, { bot }),
      h("div", { className: "min-w-0 flex-1" }, h("h2", { className: "truncate text-base font-semibold" }, nameOf(bot)), h("p", { className: "truncate text-xs text-muted-foreground" }, about)),
      h("div", { className: "flex items-center gap-1" }, tabButton("overview", "概览"), tabButton("settings", "设置")),
      chat ? h(ui.Button, { ...small, onClick: chat }, "打开对话") : null,
      h(ui.Button, { size: "sm", disabled: starting || !bot.env, onClick: start }, "新对话"),
    ),
    bot.error ? h(ui.Alert, { variant: "error" }, h(ui.AlertDescription, null, bot.error)) : null,
    tab === "settings" ? h(BotSettings, { name, bot }) : bot.needs ? h(BotOverview, { bot }) : null,
  );
}

function BotOverview({ bot }) {
  const { act, busy, error } = useActions(bot.bot);
  return h(React.Fragment, null, error ? h(ui.Alert, { variant: "error" }, h(ui.AlertDescription, null, error)) : null, h(Overview, { bot, act, busy }));
}

host.pages.register({ id: "bot", title: "Bot", icon: ({ className }) => h(Icon, { name: "bot", className }), Component: BotPage });
host.commands.register({ id: "open", title: "打开 Bot", keywords: ["bot", "telegram", "discord"], icon: ({ className }) => h(Icon, { name: "bot", className }), run: () => openBot(bots?.[0]?.bot ?? "") });
