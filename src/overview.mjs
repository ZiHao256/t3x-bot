// bot 现在的概况：T3 侧栏里的一行、bot 主页和 /status 都照这一份写。只读内存里的账，不问 T3。
import { join, sep } from "node:path";
import { MINE } from "./asks.mjs";
import { appOf } from "./discord.mjs";
import { busy } from "./reports.mjs";

const CHATS = 30;
export const BLANK = "New thread"; // T3 给空对话的标题，说了第一句话才换掉
export const titleOf = (t) => (t.title === BLANK ? "新对话" : t.title);

/** `current()` 是正在用的主对话；`usable(t)` 是还能接着聊的；`quiet(id)` 是主人在 T3 里处理的；`chatError()` 是连不上 Telegram / Discord 的原因。 */
export function createOverview({ store, threads, projects, link, routines, groups, current, usable, quiet, chatError }) {
  const { state } = store;
  const since = (t) => t.activityRunStartedAt ?? t.latestRunStartedAt ?? t.latestRunRequestedAt ?? null;
  const work = (t) => ({
    id: t.id, title: titleOf(t), since: since(t), queued: t.status === "queued", waiting: Boolean(t.pendingRuntimeRequest),
    project: t.projectId === state.homeProjectId ? null : (projects.get(t.projectId)?.title ?? "未知项目"),
  });

  /** 这个 bot 自己的项目：对话、群聊、看邮件的。后加的 bot 的文件夹在第一个的里面，不算。 */
  const inOwn = (t) => {
    const folder = projects.get(t.projectId)?.workspaceRoot ?? "";
    return folder.startsWith(store.dir + sep) && !folder.startsWith(join(store.dir, "bots") + sep);
  };
  const kindOf = (id) => (state.routines[id] ? "auto" : state.handed[id] ? "peer" : groups.owns(id) ? "group" : "chat");
  /** bot 开的会话，连同它们再开的。主人自己在那个项目里新建的不算。 */
  const ours = () => {
    const known = new Set([...Object.keys(state.homes), ...groups.threads()]);
    return [...threads.values()].filter((t) => {
      const root = t.lineage?.rootThreadId ?? t.id;
      return !t.archivedAt && !t.deletedAt && inOwn(t) && (root.startsWith(MINE) || known.has(root));
    });
  };

  return () => {
    const home = state.owner ? current() : undefined; // 断开以后，聊天软件那边没有正在聊的了
    const error = link.error ? `未连接 T3：${link.error}` : chatError();
    const known = new Set([...Object.keys(state.homes), ...Object.keys(state.workers), ...groups.threads()]);
    // 发到聊天软件里的有账；在 T3 里处理的，看会话自己等着什么。交给别的 bot 的，由那边列
    const waits = [...threads.values()].filter((t) => {
      const root = t.lineage?.rootThreadId ?? t.id;
      return t.pendingRuntimeRequest && known.has(root) && state.workers[root]?.peer === undefined && quiet(t.id);
    });
    const needs = [
      ...Object.values(state.prompts).map((x) => ({ id: x.threadId, type: x.type, title: x.title })),
      ...waits.map((t) => ({ id: t.id, type: t.pendingRuntimeRequest.kind === "user_input" ? "question" : "approval", title: [work(t).project, titleOf(t)].filter(Boolean).join(" · "), inT3: true })),
    ];
    const working = [...known].map((id) => threads.get(id)).filter(busy).map(work);
    const own = ours();
    const chats = new Set([...own.filter((t) => !t.lineage?.parentThreadId), ...Object.keys(state.homes).map((id) => threads.get(id)).filter(usable)]);
    const recent = [...chats].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return {
      env: link.environmentId, app: state.token ? appOf(state.token) : null, username: state.username, avatar: state.avatar, owner: state.owner?.name ?? null, error,
      state: error ? "error" : needs.length ? "needs" : working.length ? "working" : state.token && !state.owner ? "setup" : "idle",
      home: home ? { id: home.id, title: titleOf(home), model: home.modelSelection.model, working: busy(home), waiting: Boolean(home.pendingRuntimeRequest) } : null,
      needs, working,
      latest: recent.find((t) => kindOf(t.id) === "chat")?.id ?? null, // “打开对话”打开的那段
      chats: recent.slice(0, CHATS).map((t) => ({ id: t.id, title: titleOf(t), at: t.updatedAt, kind: kindOf(t.id), current: t.id === home?.id })),
      tasks: routines.list(),
      today: routines.today(),
      allowed: state.projects.filter((id) => projects.has(id)).length,
      own: own.map((t) => t.id), // 侧栏的会话列表里不重复显示
    };
  };
}
