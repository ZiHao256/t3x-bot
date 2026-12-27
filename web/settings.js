// 一个 bot 的设置（在 bot 页面的“设置”里），和 设置 → 扩展 里的 bot 清单。数据都在 bot 进程里，经 host.server.call 取。

/** 对一个 bot 做操作。`act` 成功返回新的状态，没做成返回 null，原因在 error 里。 */
function useActions(bot, onDone) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = React.useRef(false); // 表单按回车不看按钮灰没灰，这里挡一下
  const act = async (name, data) => {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    try {
      const next = await host.server.call(name, { bot, data });
      setError(null);
      onDone?.(next);
      return next;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { act, busy, error };
}

function useBot(bot) {
  const [state, setState] = useState(null);
  const [offline, setOffline] = useState(null);
  const acted = React.useRef(0); // 操作前发出的查看，回来得晚就作废，不然会盖掉刚改的
  const actions = useActions(bot, (next) => (acted.current++, setState(next)));
  const act = (name, data) => (acted.current++, actions.act(name, data));
  useEffect(() => {
    // 项目、别的电脑、绑定码是在外面变的，开着设置时隔几秒看一次
    let timer;
    let gone = false;
    const look = async () => {
      const at = acted.current;
      try {
        const next = await host.server.call("status", { bot });
        if (!gone && at === acted.current) setState(next), setOffline(null);
      } catch (e) {
        if (!gone && at === acted.current) setOffline(e.message);
      }
      if (!gone) timer = setTimeout(look, 3000);
    };
    look();
    return () => ((gone = true), clearTimeout(timer));
  }, []);
  return { ...actions, act, state, error: actions.error ?? offline };
}

function TokenHelp() {
  const item = (title, ...steps) => h("div", { className: "flex flex-col gap-1" }, h("p", { className: "font-medium text-foreground" }, title), h("p", null, ...steps));
  return h(
    ui.Popover,
    null,
    h(ui.PopoverTrigger, { render: h(ui.Button, { size: "sm", variant: "ghost" }) }, "获取方式"),
    h(
      ui.PopoverPopup,
      { align: "end", className: "w-80" },
      h(
        "div",
        { className: "flex flex-col gap-3 text-xs text-muted-foreground" },
        item("Telegram", "向 ", link("https://t.me/BotFather", "@BotFather"), " 发送 /newbot，按提示命名后复制 Token。"),
        item("Discord", "在 ", link("https://discord.com/developers/applications", "开发者后台"), " 新建应用，进入 Bot 页点击 Reset Token 并复制，其余选项保持默认。"),
      ),
    ),
  );
}

function Channel({ state, busy, act }) {
  const [token, setToken] = useState("");
  if (!state.username)
    return h(
      ui.Section,
      { title: "渠道（可选）", description: "不连接也可在 T3 中对话。连接 Telegram 或 Discord 后，还可在手机上使用，并接收 PR、新邮件和会议提醒。" },
      h(ui.Row, {
        title: "Bot Token",
        description: "自动识别平台，仅保存在本机。",
        control: h(
          "form",
          { className: "flex w-full items-center gap-2 sm:w-auto", onSubmit: async (e) => (e.preventDefault(), (await act("setToken", token)) && setToken("")) },
          h(TokenHelp),
          h(ui.Input, { size: "sm", type: "password", autoComplete: "off", "aria-label": "Bot Token", placeholder: "粘贴 Token", className: field, value: token, onChange: (e) => setToken(e.target.value) }),
          h(ui.Button, { size: "sm", type: "submit", disabled: busy || !token.trim() }, "连接"),
        ),
      }),
    );
  const ok = !state.status.telegram;
  const leave = async () => (await host.confirm(`断开 ${state.app} Bot？\n将清除 Token 和账号绑定，${state.app} 中不再响应，仍可在 T3 中对话。角色说明、记忆和项目授权保留。`, { variant: "destructive" })) && act("removeToken");
  return h(
    ui.Section,
    { title: "渠道" },
    h(ui.Row, {
      title: h("span", { className: "flex items-center gap-2" }, `${state.app} · @${state.username}`, h(ui.Badge, { size: "sm", variant: ok ? "success" : "error" }, ok ? "已连接" : "连接异常")),
      description: state.status.telegram ?? undefined,
      control: h(ui.Button, { ...small, disabled: busy, onClick: leave }, "断开"),
    }),
    h(Owner, { state, busy, act }),
  );
}

function Owner({ state, busy, act }) {
  const { pairCode, owner, invite, username, app } = state;
  const renew = h(ui.Button, { ...small, disabled: busy, onClick: () => act("pair") }, pairCode ? "重新生成" : owner ? "更换账号" : "生成绑定码");
  const command = `/start ${pairCode}`;
  const steps = !pairCode ? null : h(
    "span",
    { className: "flex flex-col gap-1" },
    invite ? h("span", null, link(invite, "将 Bot 添加到你的服务器"), "，在成员列表中打开它的私信") : h("span", null, "打开 ", link(`https://t.me/${username}?start=${pairCode}`, `@${username}`), "，点击“开始”"),
    h("span", { className: "flex items-center gap-1" }, invite ? "然后发送" : "或在聊天中发送", code(command), h(Copy, { text: command, label: "复制绑定命令" })),
    h("span", null, `10 分钟内有效，仅可使用一次。${owner ? "更换后，现有对话、定时任务和 Google 账号归新账号使用。" : ""}`),
  );
  return h(ui.Row, {
    title: owner ? `已绑定：${owner}` : "绑定账号",
    description: steps ?? (owner ? "仅响应此账号；群聊成员需单独授权。" : `绑定后仅响应你的 ${app} 账号。`),
    control: renew,
  });
}

const FOLLOW = "auto";
function Chat({ state, busy, act }) {
  const [models, setModels] = useState([]);
  useEffect(() => {
    let gone = false;
    host.server.call("models", { bot: state.bot }).then((r) => gone || setModels(r.models), () => {}); // 没连上 T3 时上面已经有提示，连上了再取
    return () => void (gone = true);
  }, [state.status.t3]);
  const options = models.map((m) => ({ value: JSON.stringify([m.instanceId, m.model]), label: m.label }));
  const value = state.model ? JSON.stringify([state.model.instanceId, state.model.model]) : FOLLOW;
  const choose = (v) => {
    const [instanceId, model] = v === FOLLOW ? [] : JSON.parse(v);
    act("setModel", v === FOLLOW ? null : { instanceId, model });
  };
  return h(
    ui.Section,
    { title: "对话" },
    h(ui.Row, { title: "对话模型", description: "新对话生效。派出的任务可在对话中另行指定。", control: h(Pick, { label: "对话模型", disabled: busy, value, options: [{ value: FOLLOW, label: "跟随最近使用" }, ...options], onPick: choose, placeholder: state.model?.model }) }),
    h(ui.Row, { title: "角色说明与记忆", description: h("span", null, "ROLE.md 定义职责，MEMORY.md 保存记忆，均可直接编辑。位置：", code(state.home)), control: h(Copy, { text: state.home, label: "复制文件夹路径" }) }),
  );
}

/** 能把任务转交给哪些别的 bot。 */
function Peers({ state, busy, act }) {
  const all = useBots() ?? [];
  const others = state.bots.filter((x) => x !== state.bot);
  if (!others.length) return null;
  return h(
    ui.Section,
    { title: "协作", description: "将指定的任务，或明显属于对方职责的任务转交给其他 Bot，完成后结果自动送回。需要批准的操作在对方的对话中处理。" },
    others.map((x) => {
      const name = nameOf(all.find((b) => b.bot === x) ?? { bot: x });
      return h(ui.Row, { key: x, title: name, control: h(ui.Switch, { checked: state.peers.includes(x), disabled: busy, "aria-label": `允许转交给 ${name}`, onCheckedChange: (next) => act("setPeers", next ? [...state.peers, x] : state.peers.filter((y) => y !== x)) }) });
    }),
  );
}

function Machines({ state, busy, act }) {
  const on = state.machines.filter((m) => m.on).map((m) => m.id);
  return h(
    ui.Section,
    { title: "其他电脑", description: state.machines.length ? "开启后，可向该电脑上的所有项目派出任务，权限不超过链接时的设置。" : undefined },
    state.machines.length
      ? state.machines.map((m) => h(ui.Row, { key: m.id, title: m.label, control: h(ui.Switch, { checked: m.on, disabled: busy, "aria-label": m.label, onCheckedChange: (next) => act("setMachines", next ? [...on, m.id] : on.filter((id) => id !== m.id)) }) }))
      : h(ui.Row, { title: "未链接其他电脑", description: "在 T3 设置 → Environments → Linked environments 中链接后显示在此处。" }),
  );
}

const PER_DAY = [5, 20, 50, null];
const MINUTES = [15, 30, 60, 180];
/** 没人看着时的上限；在 /tasks 里改的是同一份。 */
function Limits({ state, busy, act }) {
  const { limits } = state;
  const pick = (key, label, list, text) => h(Pick, {
    label, disabled: busy, value: String(limits[key]), className: "w-36",
    options: [...new Set([...list, limits[key]])].map((n) => ({ value: String(n), label: text(n) })),
    onPick: (v) => act("setLimits", { [key]: v === "null" ? null : Number(v) }),
  });
  return h(
    ui.Section,
    { title: "自动运行", description: "适用于定时任务、自动触发和其他 Bot 转交的任务。" },
    h(ui.Row, { title: "每日次数上限", description: "达到后停止，并暂停触发它的定时任务。", control: pick("perDay", "每日次数上限", PER_DAY, (n) => (n ? `${n} 次` : "不限次数")) }),
    h(ui.Row, { title: "单次时长上限", description: "超时后停止本次运行。", control: pick("minutes", "单次时长上限", MINUTES, (n) => `${n} 分钟`) }),
  );
}

function Hooks({ state, busy, act }) {
  const [base, setBase] = useState(state.hookBase ?? "");
  const address = (label, url) => h("span", { className: "flex items-center gap-1" }, `${label}：`, code(url), h(Copy, { text: url, label: `复制${label}网址` }));
  return h(
    ui.Section,
    { title: "Webhook", description: state.hooks.length ? "网址等同于密码，请勿公开。" : undefined },
    state.hooks.map((x) => h(ui.Row, { key: x.id, title: `${x.title}${x.on ? "" : "（已暂停）"}`, description: h("span", { className: "flex flex-col" }, address("本机", `${state.origin ?? ""}${x.path}`), state.hookBase ? address("公网", `${state.hookBase}${x.path}`) : null) })),
    state.hooks.length ? null : h(ui.Row, { title: "暂无 Webhook", description: state.owner ? "在聊天中发送 /tasks，从模板添加“外部程序触发”。" : "在对话中提出要求即可创建，例如“部署脚本调用时，检查结果”。" }),
    state.hooks.length || state.hookBase
      ? h(ui.Row, {
          title: "公网地址",
          description: "仅本机调用时留空。供其他设备或网站调用时，填写转发到本机的地址。",
          control: h(
            "form",
            { className: "flex w-full gap-2 sm:w-80", onSubmit: (e) => (e.preventDefault(), act("setHookBase", base)) },
            h(ui.Input, { size: "sm", "aria-label": "公网地址", placeholder: "https://", value: base, onChange: (e) => setBase(e.target.value) }),
            h(ui.Button, { ...small, type: "submit", disabled: busy || base.trim() === (state.hookBase ?? "") }, "保存"),
          ),
        })
      : null,
  );
}

function Remove({ state, busy, act }) {
  if (!state.bot) return null; // 第一个不能移除
  const remove = async () => (await host.confirm(`移除“${state.bot}”？\n将停止其任务并暂停定时任务。角色说明、记忆和会话保留，但该名称不可再用。`, { variant: "destructive" })) && (await act("removeBot")) && openBot("");
  return h(ui.Section, { title: "移除" }, h(ui.Row, { title: "移除此 Bot", description: "停止其任务并暂停定时任务，角色说明和记忆保留在本机。", control: h(ui.Button, { size: "sm", variant: "destructive-outline", disabled: busy, onClick: remove }, "移除") }));
}

function BotSettings({ name, bot }) {
  const { state, error, busy, act } = useBot(name);
  if (!state) return error ? h(ui.Alert, { variant: "error" }, h(ui.AlertDescription, null, error)) : h(ui.Section, { title: "渠道" }, h(ui.Row, { title: "正在读取…" }));
  const props = { state, busy, act };
  return h(
    React.Fragment,
    null,
    error ? h(ui.Alert, { variant: "error" }, h(ui.AlertDescription, null, error)) : null,
    h(ui.Section, { title: "外观" }, h(ui.Row, { title: "头像", description: "可使用 emoji、图片，或已连接的 Telegram、Discord Bot 的头像。仅在 T3 中显示。", control: h(AvatarPicker, { bot, trigger: h(ui.Button, small, "更换") }) })),
    h(Chat, props),
    h(Projects, props),
    h(Channel, props),
    h(Peers, props),
    h(Google, { ...props, error }),
    h(Muse, { ...props, error }),
    h(Machines, props),
    h(Limits, props),
    h(Hooks, props),
    h(Remove, props),
  );
}

/** 设置 → 扩展 里的那一页：bot 清单，每个 bot 的设置在它自己的页面里。 */
function Settings() {
  const list = useBots();
  const [adding, setAdding] = useState(false);
  const show = host.storage.use(SHOW_THREADS, false);
  return h(
    ui.Section,
    { title: "Bot", headerAction: h(ui.Button, { ...small, onClick: () => setAdding(true) }, h(Icon, { name: "plus", size: 14 }), "新建") },
    (list ?? []).map((bot) => h(ui.Row, { key: bot.bot, title: h("span", { className: "flex items-center gap-2" }, h(Avatar, { bot }), nameOf(bot)), description: lineOf(bot).text, control: h(ui.Button, { ...small, onClick: () => openBot(bot.bot, "settings") }, "设置") })),
    list ? null : h(ui.Row, { title: "正在启动…" }),
    h(ui.Row, { title: "在会话列表中显示 Bot 的对话", description: "关闭时，仅在 Bot 页面和搜索结果中显示。", control: h(ui.Switch, { checked: show, "aria-label": "在会话列表中显示 Bot 的对话", onCheckedChange: (next) => host.storage.set(SHOW_THREADS, next) }) }),
    h(NewBot, { open: adding, onOpenChange: setAdding }),
  );
}

host.settings(Settings);
