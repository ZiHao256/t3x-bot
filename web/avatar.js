// 选头像：emoji、本机的图片，或连着的 Telegram / Discord bot 的头像。图片在这里裁好压小，后台只存小的那份。

const EMOJIS = "🤖 🦊 🐱 🐼 🦉 🐙 🐝 🦄 🧠 💡 🔍 🛠️ 📝 📚 📊 🧪 🚀 ⚡ 🔥 🌱 🌙 ⭐ 🎯 🛡️".split(" ");
const SIDE = 96; // 最大显示成 40 像素，高分屏要两倍多

/** 裁出正中间的正方形，压到 SIDE 像素。 */
async function squared(blob) {
  const image = await createImageBitmap(blob).catch(() => {
    throw new Error("无法读取该图片，请使用 PNG、JPEG、WebP 或 GIF");
  });
  const side = Math.min(image.width, image.height);
  const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
  const draw = canvas.getContext("2d");
  draw.imageSmoothingQuality = "high";
  draw.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
  return canvas.toDataURL("image/webp", 0.9);
}

const turns = {}; // bot -> 选过几次头像：取图慢的那次回来时，已经另选了就作废。页面上有两处能选，共用这一份

let wanted = null; // 在侧栏菜单里点了“更换头像”的 bot：它的页面打开后，选择框跟着弹出
const pickers = new Set();
function changeAvatar(bot) {
  wanted = bot.bot;
  openBot(bot.bot);
  for (const look of pickers) look(); // 页面本来就开着
}

/** bot 页面左上角的头像，角上一直有支铅笔，看得出能换。 */
const EditableAvatar = ({ bot }) =>
  h(AvatarPicker, {
    bot,
    trigger: h(
      "button",
      { type: "button", className: "t3x-bot-edit", title: "更换头像", "aria-label": "更换头像" },
      h(Avatar, { bot, size: 40 }),
      h("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" })),
    ),
  });

/** `trigger` 是点开它的按钮。选好就保存并关上。 */
function AvatarPicker({ bot, trigger }) {
  const [open, setOpen] = useState(false);
  const [emoji, setEmoji] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const file = React.useRef(null);
  const toggle = (next) => (setError(null), setEmoji(""), setOpen(next));
  useEffect(() => {
    const look = () => wanted === bot.bot && ((wanted = null), toggle(true));
    look();
    pickers.add(look);
    return () => void pickers.delete(look);
  }, []);
  /** `get()` 给出新的头像。 */
  const save = async (get) => {
    if (busy) return;
    const turn = (turns[bot.bot] = (turns[bot.bot] ?? 0) + 1);
    setBusy(true);
    setError(null);
    try {
      const data = await get();
      if (turns[bot.bot] !== turn) return;
      await host.server.call("setAvatar", { bot: bot.bot, data });
      toggle(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const fromApp = async () => {
    const { image } = await host.server.call("appAvatar", { bot: bot.bot });
    return squared(new Blob([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))]));
  };
  const chosen = (e) => {
    const [picked] = e.target.files;
    e.target.value = ""; // 再选同一张也要有反应
    if (picked) save(() => squared(picked));
  };
  return h(
    ui.Popover,
    { open, onOpenChange: toggle },
    h(ui.PopoverTrigger, { render: trigger }),
    h(
      ui.PopoverPopup,
      { align: "start", className: "w-72" },
      h(
        "div",
        { className: "flex flex-col gap-3" },
        h(
          "div",
          { style: { display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 2 } },
          EMOJIS.map((x) => h(ui.Button, { key: x, size: "icon-sm", variant: bot.avatar === x ? "secondary" : "ghost", className: "text-lg", disabled: busy, "aria-label": x, "aria-pressed": bot.avatar === x, onClick: () => save(() => x) }, x)),
        ),
        h(
          "form",
          { className: "flex gap-2", onSubmit: (e) => (e.preventDefault(), save(() => emoji)) },
          // 最长的 emoji 是 15 个字符；图片网址放不进来，图片都要经过上面的裁剪
          h(ui.Input, { size: "sm", "aria-label": "其他 emoji", placeholder: "其他 emoji", maxLength: 20, value: emoji, onChange: (e) => setEmoji(e.target.value) }),
          h(ui.Button, { ...small, type: "submit", disabled: busy || !emoji.trim() }, "使用"),
        ),
        h(
          "div",
          { className: "flex flex-wrap gap-2" },
          h(ui.Button, { ...small, disabled: busy, onClick: () => file.current.click() }, "选择图片"),
          bot.app ? h(ui.Button, { ...small, disabled: busy, onClick: () => save(fromApp) }, `使用 ${bot.app} 头像`) : null,
          bot.avatar ? h(ui.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => save(() => null) }, "恢复默认") : null,
        ),
        h("input", { ref: file, type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", hidden: true, onChange: chosen }),
        h("p", { className: `text-xs ${error ? "text-destructive-foreground" : "text-muted-foreground"}`, role: error ? "alert" : undefined }, error ?? `图片自动裁剪为正方形，保存在本机。${bot.app ? "" : "连接 Telegram 或 Discord 后，还可使用其 Bot 的头像。"}`),
      ),
    ),
  );
}
