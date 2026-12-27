// Muse（试验）：连接、连着没有、要发给它的说明，和它能问哪些项目。

function ConnectMuse({ onClose, muse, busy, act, error }) {
  const [form, setForm] = useState({ base: muse?.base ?? "", host: muse?.host || "127.0.0.1", port: String(muse?.port ?? 8794) });
  const [tried, setTried] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setTried(true);
    if (await act("setMuse", form)) onClose();
  };
  const input = (key, label, hint, props) =>
    h(
      "div",
      { className: "flex flex-col gap-1.5" },
      h(ui.Label, { htmlFor: `t3x-muse-${key}` }, label),
      h(ui.Input, { id: `t3x-muse-${key}`, autoComplete: "off", value: form[key], onChange: (e) => setForm({ ...form, [key]: e.target.value }), ...props }),
      hint && h("p", { className: "text-xs text-muted-foreground" }, hint),
    );
  return h(
    ui.Dialog,
    { open: true, onOpenChange: (next) => next || onClose() },
    h(
      ui.DialogPopup,
      { className: "sm:max-w-md" },
      h(
        "form",
        { className: "contents", onSubmit: save },
        h(ui.DialogHeader, null, h(ui.DialogTitle, null, muse ? "修改 Muse 的地址" : "连接 Muse"), h(ui.DialogDescription, null, "Muse 在云端运行，需要一个能从外网访问、并转发到这台电脑的 https 地址。")),
        h(
          ui.DialogPanel,
          { className: "flex flex-col gap-4" },
          input("base", "公网地址", h(React.Fragment, null, "请将该地址下的 ", code("/t3x-muse/"), " 转发到下面的监听地址和端口。", muse ? "修改后需重新复制说明发给 Muse，密钥不变。" : null), { autoFocus: true, placeholder: "https://example.com" }),
          h(
            "div",
            { className: "flex flex-col gap-1.5" },
            h("div", { className: "grid grid-cols-2 gap-3" }, input("host", "监听地址"), input("port", "端口", null, { inputMode: "numeric" })),
            h("p", { className: "text-xs text-muted-foreground" }, "转发程序在本机时保持 127.0.0.1；经 Tailscale 从其他机器转发时，填写本机的 Tailscale IP。"),
          ),
          tried && error ? h("p", { className: "text-xs text-destructive-foreground", role: "alert" }, error) : null,
        ),
        h(ui.DialogFooter, null, h(ui.Button, { type: "button", variant: "outline", onClick: onClose }, "取消"), h(ui.Button, { type: "submit", disabled: busy || !form.base.trim() }, muse ? "保存" : "连接")),
      ),
    ),
  );
}

/** 它的脚本每 5 秒来一次；`text` 是标签上写的，`about` 是怎么办。 */
function museState({ open, error, seen, linked }) {
  if (error) return { text: "未打开", variant: "error", about: `${error}。` };
  if (!open) return { text: "正在打开", variant: "outline" };
  if (!seen) return { text: "等待连接", variant: "outline", about: "将下面的说明发给 Muse，它完成设置后会显示已连接。" };
  if (!linked) return { text: "等待连接", variant: "outline", about: "Muse 的后台脚本已连上，连接器还没有。请让 Muse 重新列出工具；仍不行时，让它重新弹出安全输入框，再粘贴密钥。" };
  if (Date.now() - Date.parse(seen) > 180_000) return { text: "已断联", variant: "warning", about: `Muse 上次查看是 ${ago(seen)}。请检查公网地址，或让 Muse 检查后台脚本。` };
  return { text: "已连接", variant: "success" };
}

function Muse({ state, busy, act, error }) {
  const [editing, setEditing] = useState(false);
  const { muse } = state;
  const dialog = editing ? h(ConnectMuse, { onClose: () => setEditing(false), muse, busy, act, error }) : null;
  const open = h(ui.Button, { ...small, disabled: busy, onClick: () => setEditing(true) }, muse ? "修改地址…" : "连接…");
  if (!muse) return h(ui.Section, { title: "Muse（试验）" }, h(ui.Row, { title: "未连接", description: "Muse 是 Meta 的云端个人助手。连接后，可以在对话中让 Muse 代办，也可以在 Muse 中查询你选择的项目。", control: open }), dialog);

  const { text, variant, about } = museState(muse);
  const copy = (key) => async () => {
    try {
      await navigator.clipboard.writeText((await host.server.call("museSetup", { bot: state.bot }))[key]);
      host.toast({ type: "success", title: "已复制" });
    } catch (e) {
      host.toast({ type: "error", title: "复制失败，请重试", description: e.message });
    }
  };
  const leave = async () => (await host.confirm("断开 Muse？\n密钥将失效，Muse 还没取走的任务会取消；已经取走的可能仍会做完，但结果不再带回。Muse 中的连接器和后台脚本需自行删除。", { variant: "destructive" })) && act("removeMuse");
  const projects = state.projects.filter((p) => p.on);
  return h(
    React.Fragment,
    null,
    h(
      ui.Section,
      { title: "Muse（试验）" },
      h(ui.Row, {
        title: h("span", { className: "flex items-center gap-2" }, "Muse", h(ui.Badge, { size: "sm", variant }, text)),
        description: h("span", { className: "flex flex-col" }, h("span", { className: "break-all" }, muse.base || "尚未填写公网地址"), about ? h("span", null, about) : null),
        control: h("div", { className: "flex gap-2" }, open, h(ui.Button, { ...small, disabled: busy, onClick: leave }, "断开")),
      }),
      muse.base ? h(ui.Row, { title: "1. 将说明发给 Muse", description: "粘贴到 Muse 的聊天中。其中的规则以你的名义生效，发送前请过目；包含叫醒网址，请勿公开。", control: h(ui.Button, { ...small, onClick: copy("prompt") }, "复制说明") }) : null,
      muse.base ? h(ui.Row, { title: "2. 填写密钥", description: "Muse 弹出安全输入框时粘贴。不要发送到聊天中。", control: h(ui.Button, { ...small, onClick: copy("key") }, "复制密钥") }) : null,
    ),
    h(
      ui.Section,
      { title: "Muse 可查询的项目", description: projects.length ? "由只读的 Claude 会话查看项目副本并回答，计入每日次数。回答会发送给 Muse。使用 Git 的项目仅包含已提交的内容。" : undefined },
      projects.length
        ? projects.map((p) => h(ui.Row, { key: p.id, title: p.title, control: h(ui.Switch, { checked: muse.projects.includes(p.id), disabled: busy, "aria-label": `允许 Muse 查询 ${p.title}`, onCheckedChange: (on) => act("shareWithMuse", { id: p.id, on }) }) }))
        : h(ui.Row, { title: "尚未授权项目", description: "在上方“项目授权”中添加后，可在此处选择。" }),
    ),
    dialog,
  );
}
