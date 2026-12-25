// 项目授权：只列已授权的，每行一个权限和移除；从弹窗里搜索、多选添加。

function AddProjects({ open, onOpenChange, state, busy, act }) {
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState([]);
  const [access, setAccess] = useState("run");
  const change = (next) => (setFind(""), setPicked([]), onOpenChange(next));
  const q = find.trim().toLowerCase();
  const rest = state.projects.filter((p) => !p.on);
  const rows = rest.filter((p) => !q || `${p.title} ${p.folder}`.toLowerCase().includes(q)).sort((a, b) => a.title.localeCompare(b.title));
  const toggle = (id) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const add = async () => {
    if (await act("addProjects", { ids: picked, access })) change(false);
  };
  return h(
    ui.Dialog,
    { open, onOpenChange: change },
    h(
      ui.DialogPopup,
      { className: "sm:max-w-md" },
      h(ui.DialogHeader, null, h(ui.DialogTitle, null, "添加项目"), h(ui.DialogDescription, null, "可多选。添加后仍可单独调整每个项目的权限。")),
      h(
        ui.DialogPanel,
        { className: "flex flex-col gap-3" },
        h(ui.InputGroup, null, h(ui.InputGroupAddon, null, h(Icon, { name: "search", size: 14 })), h(ui.InputGroupInput, { type: "search", autoFocus: true, "aria-label": "搜索项目", placeholder: "搜索项目名称或文件夹", value: find, onChange: (e) => setFind(e.target.value) })),
        h(
          "div",
          { className: "h-72 overflow-y-auto rounded-lg border p-1", role: "group", "aria-label": "可添加的项目" },
          rows.map((p) =>
            h(
              "label",
              { key: p.id, className: "flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent" },
              h(ui.Checkbox, { checked: picked.includes(p.id), onCheckedChange: () => toggle(p.id) }),
              h("span", { className: "min-w-0 flex-1" }, h("span", { className: "block truncate text-sm" }, p.title), h("span", { className: "block truncate text-xs text-muted-foreground", title: p.folder }, p.folder)),
            ),
          ),
          rows.length ? null : h("p", { className: "px-2 py-6 text-center text-xs text-muted-foreground" }, rest.length ? "没有匹配的项目" : state.projects.length ? "所有项目均已添加" : "T3 中还没有项目"),
        ),
        h("div", { className: "flex items-center justify-between gap-3 text-sm" }, "权限", h(Pick, { label: "新增项目的权限", className: "w-36", value: access, options: state.levels, onPick: setAccess })),
        h("p", { className: "text-xs text-muted-foreground" }, state.levels.find((x) => x.value === access)?.about),
      ),
      h(ui.DialogFooter, null, h(ui.Button, { variant: "outline", onClick: () => change(false) }, "取消"), h(ui.Button, { disabled: busy || !picked.length, onClick: add }, picked.length ? `添加 ${picked.length} 个` : "添加")),
    ),
  );
}

function Projects({ state, busy, act }) {
  const [adding, setAdding] = useState(false);
  const on = state.projects.filter((p) => p.on);
  return h(
    ui.Section,
    {
      title: `项目授权（${on.length}）`,
      description: "派出的任务只能在已授权项目中运行，且不超过所选权限，超出时立即停止。Bot 的对话和定时任务自身不受此限制，仅由说明约束。",
      headerAction: h(ui.Button, { ...small, disabled: busy, onClick: () => setAdding(true) }, h(Icon, { name: "plus", size: 14 }), "添加项目"),
    },
    on.map((p) =>
      h(ui.Row, {
        key: p.id,
        title: p.title,
        description: h("span", { className: "break-all" }, p.folder),
        control: h(
          "div",
          { className: "flex items-center gap-1" },
          h(Pick, { label: `${p.title} 的权限`, className: "w-36", disabled: busy, value: p.access, options: state.levels, onPick: (access) => act("setAccess", { id: p.id, access }) }),
          h(ui.Tooltip, { label: "移除授权", render: h(ui.Button, { size: "icon-sm", variant: "ghost", disabled: busy, "aria-label": `移除 ${p.title}`, onClick: () => act("removeProject", p.id) }, h(Icon, { name: "x", size: 14 })) }),
        ),
      }),
    ),
    on.length ? null : h(ui.Row, { title: "尚未授权项目", description: "未授权时，Bot 仅能对话，不能派出任务。" }),
    h(AddProjects, { open: adding, onOpenChange: setAdding, state, busy, act }),
  );
}
