// bot 的对话有哪些：在 T3 里开一段，旧的什么时候清理。
import { randomUUID } from "node:crypto";
import { MINE } from "./asks.mjs";
import { BLANK } from "./overview.mjs";
import { busy } from "./reports.mjs";

/** `launching` 是正在开的会话；`appear(map, id)` 等 T3 推来；`tidyLater()` 等手上的都处理完再清理。 */
export function createChats({ state, save, threads, launching, topics, link, model, homeProject, appear, usable, leaving, tidyLater }) {
  let opening = null; // 正在开的那次：连点两下只开一段
  /** 在 T3 里开一段空对话，主人直接在那里说；返回会话 id。上次开了还没说过话的，接着用。 */
  const newChat = () => (opening ??= openChat().finally(() => (opening = null)));
  async function openChat() {
    if (link.error) throw new Error(`未连接 T3：${link.error}`);
    const modelSelection = await model();
    const projectId = await homeProject();
    if (leaving()) throw new Error("该 Bot 正在移除，不能新建对话");
    const blank = state.inT3.map((id) => threads.get(id)).find((t) => usable(t) && t.projectId === projectId && !t.latestRunId && !busy(t));
    const threadId = blank?.id ?? `${MINE}${randomUUID()}`;
    if (blank) {
      const { instanceId, model: name } = blank.modelSelection;
      if (instanceId !== modelSelection.instanceId || name !== modelSelection.model) await link.command("thread.model-selection.set", `${MINE}model:${randomUUID()}`, { threadId, modelSelection }, { retry: false });
      return threadId;
    }
    // 先记账再开：T3 推来时要认得
    state.inT3.push(threadId);
    state.homes[threadId] = 0;
    save();
    try {
      // 标题照 T3 自己的写法：说了第一句话，T3 会替它起名
      await link.command("thread.create", `${MINE}create:${threadId}`, { threadId, projectId, title: BLANK, modelSelection, runtimeMode: "auto", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
    } catch (e) {
      state.inT3 = state.inT3.filter((id) => id !== threadId);
      delete state.homes[threadId];
      save();
      throw e;
    }
    await appear(threads, threadId);
    tidyLater();
    return threadId;
  }

  /** 旧对话只留最近 10 段、还在干活的、还没汇报完的，不让账一直变长。 */
  function prune() {
    // 刚做完的，结果可能还排在后面没送
    const active = (id) => busy(threads.get(id)) || state.handed[id]?.held?.length > 0 || Date.now() - Date.parse(threads.get(id)?.latestRunCompletedAt) < 600_000;
    const needed = Object.entries(state.workers).filter(([id, w]) => w.report || w.ready || w.offer || active(id)).map(([, w]) => w.home);
    const mine = state.inT3.slice(-50); // 更早的，主人翻出来接着说时 admit 会重新认
    const own = Object.keys(state.homes).filter((id) => !Object.hasOwn(state.routines, id) && !state.inT3.includes(id));
    const last = (list) => list.slice(-10); // 别的 bot 交来的分开数，不能把主人自己聊的挤掉
    const keep = new Set([...mine, ...last(own.filter((id) => !state.handed[id])), ...last(own.filter((id) => state.handed[id])), ...topics.all().map(([, id]) => id), ...Object.keys(state.routines), ...Object.keys(state.homes).filter(active), ...needed]);
    for (const book of [state.homes, state.told, state.topicOf, state.handed]) for (const id of Object.keys(book)) if (!keep.has(id)) delete book[id];
    for (const [id, w] of Object.entries(state.workers)) if (!keep.has(w.home)) delete state.workers[id];
    state.inT3 = state.inT3.filter((id) => keep.has(id));
    save();
  }

  /** 定时任务、自动查 PR 的会话一直记着，会话没了才忘。 */
  function forgetGone() {
    for (const id of Object.keys(state.routines).filter((id) => !threads.has(id) && !launching.has(id))) { // 正在开的，T3 还没推来
      delete state.routines[id];
      delete state.homes[id];
    }
    save();
  }

  return { newChat, prune, forgetGone };
}
