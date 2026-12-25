// 侧栏会话列表上方的“Bot”分区：一个 bot 一行，点开是它的页面；bot 自己的会话不再混在会话列表里。

const SHOW_THREADS = "showThreads"; // 主人要不要在会话列表里也看到 bot 的会话

const FOLDED = "botsFolded"; // 整个分区收成一行

function BotRow({ bot }) {
  const open = useOpener(bot.env);
  const active = host.pages.useIsOpen("bot", { bot: bot.bot });
  const chat = bot.latest && open(bot.latest);
  const { text, tone = "text-muted-foreground", side, count } = lineOf(bot);
  const menu = async (e) => {
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const at = e.type === "click" ? { x: box.left, y: box.bottom } : { x: e.clientX, y: e.clientY }; // 键盘按的没有鼠标位置
    const picked = await host.contextMenu([{ id: "new", label: "新对话", disabled: !bot.env }, { id: "chat", label: "打开最近的对话", disabled: !chat }, { id: "overview", label: "概览" }, { id: "settings", label: "设置" }, { id: "avatar", label: "更换头像" }], at);
    if (picked === "new") startChat(bot);
    else if (picked === "chat") chat();
    else if (picked === "avatar") changeAvatar(bot);
    else if (picked) openBot(bot.bot, picked);
  };
  const tool = (label, icon, props) => h(ui.Tooltip, { label, render: h(ui.Button, { size: "icon-xs", variant: "ghost", "aria-label": `${nameOf(bot)}：${label}`, ...props }, h(Icon, { name: icon, size: 14 })) });
  return h(
    ui.SidebarMenuItem,
    { className: "t3x-bot-row" },
    h(
      ui.SidebarMenuButton,
      { size: "lg", isActive: active, onClick: () => openBot(bot.bot), onContextMenu: menu, title: bot.error ?? undefined },
      h(Avatar, { bot, size: 28 }),
      h(
        "span",
        { className: "flex min-w-0 flex-1 flex-col gap-0.5" },
        h(
          "span",
          { className: "flex items-center gap-2" },
          h("span", { className: "min-w-0 flex-1 truncate text-sidebar-foreground" }, nameOf(bot)),
          count ? h("span", { className: "t3x-bot-side" }, h(ui.Badge, { variant: "warning", size: "sm" }, count)) : side ? h("span", { className: "t3x-bot-side shrink-0 text-2xs font-normal text-muted-foreground tabular-nums" }, side) : null,
        ),
        h("span", { className: `truncate text-xs font-normal ${tone}` }, text),
      ),
    ),
    h("span", { className: "t3x-bot-tools" }, tool("新对话", "plus", { disabled: !bot.env, onClick: () => startChat(bot) }), tool("更多操作", "more", { onClick: menu })),
  );
}

/** 收起时的一排头像，点哪个进哪个。 */
const Faces = ({ list }) =>
  list.map((bot) => h(ui.Tooltip, { key: bot.bot, label: `${nameOf(bot)} · ${lineOf(bot).text}`, render: h("button", { type: "button", className: "inline-flex cursor-pointer rounded-md", "aria-label": `${nameOf(bot)}：${stateOf(bot).text}`, onClick: () => openBot(bot.bot) }, h(Avatar, { bot, size: 20 })) }));

function BotSection() {
  const list = useBots();
  const folded = host.storage.use(FOLDED, false);
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000); // “2 分钟”这样的字要自己走
    return () => clearInterval(timer);
  }, []);
  if (!list) return null;
  const { top, rest } = arrange(list);
  const faces = [...top, ...rest];
  const some = faces.length > SHOWN ? SHOWN - 1 : SHOWN; // “+N”也占一个头像的位置，侧栏拉到最窄时才放得下
  const fold = (next) => host.storage.set(FOLDED, next);
  return h(
    ui.SidebarGroup,
    null,
    h(
      "div",
      { className: "flex h-8 items-center gap-2 px-2.5 text-xs font-medium text-sidebar-muted-foreground" },
      h("button", { type: "button", className: "inline-flex cursor-pointer items-center gap-1 rounded-md hover:text-sidebar-foreground", "aria-expanded": !folded, onClick: () => fold(!folded) }, "Bot", h(Icon, { name: folded ? "chevronRight" : "chevron", size: 12 })),
      folded ? h(Faces, { list: faces.slice(0, some) }) : null,
      folded && faces.length > some ? h("button", { type: "button", className: "cursor-pointer rounded-md hover:text-sidebar-foreground", "aria-label": `展开，另有 ${faces.length - some} 个`, onClick: () => fold(false) }, `+${faces.length - some}`) : null,
      h("span", { className: "ml-auto" }, h(ui.Tooltip, { label: "新建 Bot", render: h(ui.Button, { size: "icon-xs", variant: "ghost", "aria-label": "新建 Bot", onClick: () => setAdding(true) }, h(Icon, { name: "plus", size: 14 })) })),
    ),
    folded
      ? null
      : h(
          ui.SidebarMenu,
          null,
          (all ? faces : top).map((bot) => h(BotRow, { key: bot.bot, bot })),
          rest.length
            ? h(
                ui.SidebarMenuItem,
                null,
                h(ui.SidebarMenuButton, { size: "sm", "aria-expanded": all, onClick: () => setAll(!all) }, all ? null : rest.slice(0, 3).map((bot) => h(Avatar, { key: bot.bot, bot, size: 18 })), h("span", { className: "font-normal" }, all ? "收起" : `另外 ${rest.length} 个`)),
              )
            : null,
        ),
    h(NewBot, { open: adding, onOpenChange: setAdding }),
  );
}

host.register("sidebar.section", BotSection);

// bot 的对话从上面这个分区进，不列在会话列表里；设置里打开了开关就照常列出。派到用户项目里的任务不受影响。
let hiddenKey = "";
let unhide = null;
function hideOwnThreads() {
  const own = host.storage.get(SHOW_THREADS, false) ? [] : (bots ?? []).flatMap((b) => (b.own ?? []).map((id) => `${b.env}:${id}`));
  if (own.join() === hiddenKey) return;
  hiddenKey = own.join();
  unhide?.();
  const hidden = new Set(own);
  unhide = own.length ? host.sidebar.hideThreads((t) => hidden.has(`${t.environmentId}:${t.threadId}`)) : null;
}
watchers.add(hideOwnThreads);
host.storage.subscribe(SHOW_THREADS, hideOwnThreads);
