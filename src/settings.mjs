// 设置页的操作：填 token、绑定、授权项目和权限、选模型、webhook 网址。
import { randomInt } from "node:crypto";
import { BEFORE, MAIL } from "./alerts.mjs";
import { appOf, inviteOf, isDiscord } from "./discord.mjs";
import { ACCESS, NOBODY } from "./store.mjs";

const PAIR_MS = 10 * 60_000;
const IMAGE = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_MAX = 64 << 10; // 每次概况有变化都带着它，不能大
const isEmoji = (text) => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(text) && [...new Intl.Segmenter().segment(text)].length === 1;
const NO_GOOGLE = () => ({ google: null, watch: { mail: "off", filter: "", before: null, seen: null, told: [] } });

/** `telegramError()` 是现在连不上 Telegram 的原因，连着时是 null。 */
export function createSettings({ store, telegram, projects, link, routines, muse, machines, checkGoogle, refreshHome, recheckAll, stopAll, closeGroups, dropReplies, startPolling, lookNow, peersChanged, newChat, telegramError }) {
  const { state, save } = store;
  // 8 位、10 分钟有效：短到能在手机上照着打，又猜不中。去掉了容易看混的 0 O 1 I。
  const newPair = () => {
    state.pair = { code: Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join(""), expires: Date.now() + PAIR_MS };
    save();
  };
  const view = () => ({
    status: { t3: link.error, telegram: telegramError() },
    username: state.username,
    app: state.token ? appOf(state.token) : null,
    invite: isDiscord(state.token) ? inviteOf(state.token) : null,
    peers: store.peers(),
    owner: state.owner?.name ?? null,
    pairCode: state.pair && Date.now() < state.pair.expires ? state.pair.code : null,
    projects: [...projects.values()].filter((p) => !store.ours(p) && (!p.archivedAt || state.projects.includes(p.id))).map((p) => ({ id: p.id, title: p.title, folder: p.workspaceRoot, on: state.projects.includes(p.id), access: state.access[p.id] ?? "run" })),
    mailModes: Object.entries(MAIL).map(([value, label]) => ({ value, label })),
    before: BEFORE,
    levels: Object.entries(ACCESS).map(([value, { label, about }]) => ({ value, label, about })),
    model: state.model,
    limits: state.limits,
    home: store.home,
    origin: link.origin,
    hookBase: state.hookBase,
    hooks: routines.hooks(),
    google: state.google && { email: state.google.email, calendar: Boolean(state.google.calendar), mail: state.watch.mail, filter: state.watch.filter, before: state.watch.before }, // 口令和日历网址不给出去
    muse: muse.status(),
    machines: machines().map((m) => ({ id: m.environmentId, label: m.label, on: state.machines.includes(m.environmentId) })),
  });
  return {
    status: view,
    async setToken(token) {
      const clean = String(token ?? "").trim();
      if (!/^(\d+:[\w-]{30,}|[\w-]{20,}\.[\w-]{5,}\.[\w-]{25,})$/.test(clean)) throw new Error("这不像 bot 的 token：Telegram 的是“数字:一长串字母”，Discord 的是用点分开的三段");
      const me = await telegram(clean).once("getMe", {});
      const same = state.token?.split(/[:.]/)[0] === clean.split(/[:.]/)[0];
      if (!same) closeGroups(), Object.assign(state, NOBODY(), { owner: null, offset: 0 });
      Object.assign(state, { token: clean, username: me.username });
      if (!state.owner) newPair();
      save();
      refreshHome(); // 说明里写着主人在哪里说话
      startPolling();
      return view();
    },
    removeToken() {
      closeGroups();
      Object.assign(state, NOBODY(), { token: null, username: null, owner: null, pair: null, offset: 0 });
      save();
      refreshHome();
      startPolling();
      return view();
    },
    /** `avatar` 是一个 emoji、界面压小的图片，或者 null（用名字的第一个字）。 */
    setAvatar(avatar) {
      const next = avatar === null ? null : String(avatar).trim();
      if (next !== null && !(IMAGE.test(next) ? next.length <= IMAGE_MAX : isEmoji(next))) throw new Error("请使用一个 emoji，或不超过 64 KB 的 PNG、JPEG、WebP 图片");
      const before = state.avatar;
      state.avatar = next;
      try {
        save();
      } catch (e) {
        state.avatar = before; // 界面照内存里的显示：没存上就不能先换了样子
        throw e;
      }
      return view();
    },
    /** 绑着的那个 Telegram / Discord bot 的头像，原样给界面去裁。 */
    // shortcut: 存的是选的那一刻的样子，在那边换了头像要再点一次；真有人嫌麻烦再定时去看
    async appAvatar() {
      if (!state.token) throw new Error("尚未连接 Telegram 或 Discord");
      const bytes = await telegram(state.token).avatar();
      if (!bytes) throw new Error(`@${state.username} 在 ${appOf(state.token)} 中未设置头像`);
      return { image: bytes.toString("base64") };
    },
    pair() {
      if (!state.token) throw new Error("先填 token");
      newPair();
      return view();
    },
    setProjects(ids) {
      state.projects = [...new Set(ids)].filter((id) => projects.has(id) && !store.ours(projects.get(id)));
      save();
      const seen = muse.status()?.projects;
      if (seen?.some((id) => !state.projects.includes(id))) muse.share(seen.filter((id) => state.projects.includes(id))); // 以后再授权给 bot，不自动又给 Muse 看
      dropReplies();
      routines.sweep();
      refreshHome();
      recheckAll(); // 刚取消授权的，正在跑的也停，连同它们自己再开的会话
      return view();
    },
    /** 按现在的清单去掉一个：界面上那份可能是旧的，整个交回来会把刚撤的又加上。 */
    removeProject(id) {
      return this.setProjects(state.projects.filter((x) => x !== id));
    },
    /** 授权几个项目，权限和授权一起生效：中间没有权限更高的空当。 */
    addProjects({ ids, access }) {
      if (!Object.hasOwn(ACCESS, access)) throw new Error("没有这个权限");
      for (const id of ids) if (!state.projects.includes(id)) access === "run" ? delete state.access[id] : (state.access[id] = access);
      return this.setProjects([...state.projects, ...ids]);
    },
    setAccess({ id, access }) {
      if (!Object.hasOwn(ACCESS, access) || !projects.has(id)) throw new Error("没有这个项目或权限");
      if (access === "run") delete state.access[id];
      else state.access[id] = access;
      save();
      refreshHome();
      recheckAll(); // 调低了，正在跑的也停
      return view();
    },
    async setGoogle(account) {
      const next = await checkGoogle(account ?? {});
      if (next.email !== state.google?.email) state.watch.seen = null;
      state.google = next;
      save();
      refreshHome();
      lookNow(); // 换了邮箱的，马上记下从哪算起
      return view();
    },
    /** 新邮件和开会前的提醒。 */
    setWatch({ mail, filter, before }) {
      if (!Object.hasOwn(MAIL, mail) || !(before === null || BEFORE.includes(before))) throw new Error("没有这个选项");
      // 刚打开的从现在算起；一直开着的接着上次看到的地方
      const { watch } = state;
      Object.assign(watch, { mail, before, filter: String(filter ?? "").replace(/\s+/g, " ").trim().slice(0, 300), ...(watch.mail === "off" ? { seen: null, opened: (watch.opened ?? 0) + 1 } : {}) });
      save();
      lookNow();
      return view();
    },
    removeGoogle() {
      Object.assign(state, NO_GOOGLE());
      save();
      refreshHome();
      return view();
    },
    /** 连接 Muse，或改它的地址。 */
    setMuse(address) {
      muse.connect(address);
      refreshHome(); // 说明里写着能不能找它
      return view();
    },
    removeMuse() {
      muse.disconnect();
      refreshHome();
      return view();
    },
    /** 一次开或关一个：界面上的清单可能是旧的。 */
    shareWithMuse({ id, on }) {
      if (on && !state.projects.includes(id)) throw new Error("请先授权这个项目");
      const now = muse.status()?.projects;
      if (!now) throw new Error("还没有连接 Muse");
      muse.share([...now.filter((x) => x !== id), ...(on ? [id] : [])]);
      return view();
    },
    /** 要复制给 Muse 的说明和口令；点了复制才给，不跟着状态一直发。 */
    museSetup: () => muse.setup(store.name),
    setMachines(ids) {
      state.machines = machines().map((m) => m.environmentId).filter((id) => ids.includes(id));
      state.machinesAt = Date.now();
      save();
      refreshHome();
      recheckAll(); // 刚关掉的，正在那边跑的也停
      return view();
    },
    /** 这个 bot 要移除了：定时任务和手上的活先都停掉，不然没人管了还在跑。 */
    async retire() {
      const undo = await stopAll();
      const kept = { ...state };
      try {
        closeGroups();
        Object.assign(state, NOBODY(), NO_GOOGLE(), { token: null, username: null, owner: null, pair: null, offset: 0 }); // 说明和记忆留着，口令不留
        save();
      } catch (e) {
        Object.assign(state, kept);
        await undo();
        throw new Error(`Token 清除失败，未移除：${e.message}`, { cause: e });
      }
      muse.disconnect();
      startPolling();
      return view();
    },
    /** 哪个 bot 能交给哪个，主人刚改过。 */
    peersChanged() {
      peersChanged();
      return view();
    },
    setHookBase(url) {
      const clean = String(url ?? "").trim().replace(/\/+$/, "");
      if (clean && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(clean)) throw new Error("网址要以 http:// 或 https:// 开头");
      state.hookBase = clean || null;
      save();
      return view();
    },
    async setTask(change) {
      await routines.setEnabled(change);
      return view();
    },
    /** 这台电脑上能选的模型。 */
    async models() {
      const { providers } = await link.call("server.getConfig", {}, { retry: false });
      return { models: providers.filter((p) => p.enabled && p.installed).flatMap((p) => p.models.map((m) => ({ instanceId: p.instanceId, model: m.slug, label: `${p.displayName ?? p.instanceId} · ${m.name}` }))) };
    },
    /** 在 T3 里开一段对话；`chat` 是它的会话 id。 */
    newChat: async () => ({ chat: await newChat(), ...view() }),
    /** 没人看着时的上限；次数为 null 是不限。只交改了的那个：界面上的可能是旧的，手机上刚改过。 */
    setLimits(change) {
      const { perDay, minutes } = { ...state.limits, ...change };
      if (!(perDay === null || (Number.isInteger(perDay) && perDay > 0)) || !(Number.isInteger(minutes) && minutes > 0)) throw new Error("没有这个上限");
      Object.assign(state.limits, { perDay, minutes });
      save();
      return view();
    },
    setModel(selection) {
      state.model = selection ? { instanceId: String(selection.instanceId), model: String(selection.model) } : null;
      save();
      return view();
    },
  };
}
