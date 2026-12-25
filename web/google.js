// Gmail 与日历：连接账号，新邮件和会议提醒。

const EMPTY_ACCOUNT = { email: "", password: "", calendar: "" };

function ConnectGoogle({ open, onOpenChange, busy, act, error }) {
  const [form, setForm] = useState(EMPTY_ACCOUNT);
  const [tried, setTried] = useState(false);
  const change = (next) => (setForm(EMPTY_ACCOUNT), setTried(false), onOpenChange(next));
  const save = async (e) => {
    e.preventDefault();
    setTried(true);
    if (await act("setGoogle", form)) change(false);
  };
  const input = (key, label, hint, props) =>
    h(
      "div",
      { className: "flex flex-col gap-1.5" },
      h(ui.Label, { htmlFor: `t3x-google-${key}` }, label),
      h(ui.Input, { id: `t3x-google-${key}`, autoComplete: "off", value: form[key], onChange: (e) => setForm({ ...form, [key]: e.target.value }), ...props }),
      hint && h("p", { className: "text-xs text-muted-foreground" }, hint),
    );
  return h(
    ui.Dialog,
    { open, onOpenChange: change },
    h(
      ui.DialogPopup,
      { className: "sm:max-w-md" },
      h(
        "form",
        { className: "contents", onSubmit: save },
        h(ui.DialogHeader, null, h(ui.DialogTitle, null, "连接 Gmail 与日历"), h(ui.DialogDescription, null, "仅只读访问。凭据只保存在本机，可随时在 Google 账号中撤销。")),
        h(
          ui.DialogPanel,
          { className: "flex flex-col gap-4" },
          input("email", "Gmail 邮箱", null, { type: "email", autoFocus: true, placeholder: "name@gmail.com" }),
          input("password", "应用专用密码", h(React.Fragment, null, "在 ", link("https://myaccount.google.com/apppasswords", "Google 账号"), " 中生成，需先开启两步验证。"), { type: "password" }),
          input("calendar", "日历私人网址（可选）", "Google 日历网页版 → 日历设置 →“iCal 格式的私人网址”。", { type: "password" }),
          tried && error ? h("p", { className: "text-xs text-destructive-foreground", role: "alert" }, error) : null,
        ),
        h(ui.DialogFooter, null, h(ui.Button, { type: "button", variant: "outline", onClick: () => change(false) }, "取消"), h(ui.Button, { type: "submit", disabled: busy || !form.email.trim() || !form.password.trim() }, busy ? "正在测试…" : "测试并连接")),
      ),
    ),
  );
}

function Watch({ state, busy, act }) {
  const { mail, filter, before, calendar } = state.google;
  const [text, setText] = useState(filter);
  const set = (change) => act("setWatch", { mail, filter, before, ...change });
  return h(
    React.Fragment,
    null,
    h(ui.Row, {
      title: "新邮件通知",
      description: "每 2 分钟检查收件箱。“先读再通知”由 Claude 筛选，消耗 token 并计入每日次数。",
      control: h(Pick, { label: "新邮件通知", disabled: busy, value: mail, options: state.mailModes, onPick: (v) => set({ mail: v }) }),
    }),
    mail === "off"
      ? null
      : h(ui.Row, {
          title: "邮件筛选",
          description: "使用 Gmail 搜索语法，例如 from:name@example.com；留空为全部。",
          control: h(
            "form",
            { className: "flex w-full gap-2 sm:w-80", onSubmit: (e) => (e.preventDefault(), set({ filter: text })) },
            h(ui.Input, { size: "sm", "aria-label": "邮件筛选", placeholder: "全部邮件", maxLength: 300, value: text, onChange: (e) => setText(e.target.value) }),
            h(ui.Button, { ...small, type: "submit", disabled: busy || text.trim() === filter }, "保存"),
          ),
        }),
    calendar
      ? h(ui.Row, {
          title: "会议提醒",
          description: "日历每 15 分钟同步一次；不含全天日程和已拒绝的邀请。",
          control: h(Pick, { label: "会议提醒", disabled: busy, value: String(before ?? 0), options: [0, ...state.before].map((n) => ({ value: String(n), label: n ? `提前 ${n} 分钟` : "不提醒" })), onPick: (v) => set({ before: Number(v) || null }) }),
        })
      : null,
  );
}

function Google({ state, busy, act, error }) {
  const [adding, setAdding] = useState(false);
  const { google } = state;
  return h(
    ui.Section,
    { title: "Gmail 与日历" },
    google
      ? h(ui.Row, {
          title: google.email,
          description: google.calendar ? "已连接邮件和日历（只读）" : "已连接邮件（只读），未填写日历网址",
          control: h(ui.Button, { ...small, disabled: busy, onClick: async () => (await host.confirm("断开 Gmail 与日历？\n将删除本机保存的凭据，并关闭相关提醒。", { variant: "destructive" })) && act("removeGoogle") }, "断开"),
        })
      : h(ui.Row, { title: "未连接", description: "连接后可只读查询邮件和日程。", control: h(ui.Button, { ...small, disabled: busy, onClick: () => setAdding(true) }, "连接…") }),
    google ? (state.owner ? h(Watch, { key: google.filter, state, busy, act }) : h(ui.Row, { title: "新邮件与会议提醒", description: "连接 Telegram 或 Discord 并绑定账号后可用。" })) : null,
    h(ConnectGoogle, { open: adding, onOpenChange: setAdding, busy, act, error }),
  );
}
