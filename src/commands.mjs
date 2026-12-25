// 聊天命令：除了 /compact（交给 T3 压缩），都由程序直接回答，不经过 agent。
// 回复的写法：第一行加粗写是什么，下面一行一项“名称：内容”；按钮用动词，不超过六个字。
import { MINE } from "./asks.mjs";
import { isDiscord } from "./discord.mjs";
import { CLOSE } from "./menus.mjs";
import { titleOf } from "./overview.mjs";
import { escapeHtml, short, whereLine } from "./prompts.mjs";
import { LIVE, busy, liveRun, skipped } from "./reports.mjs";
import { ACCESS } from "./store.mjs";
import { ConnectionLost, RpcError } from "./t3-client.mjs";

/** 输入框旁的命令菜单；/help 照这个分组写。 */
const GROUPS = {
  对话: [["new", "新建对话"], ["resume", "切换对话"], ["topics", "话题模式"], ["model", "对话模型"], ["compact", "压缩上下文"]],
  任务: [["status", "运行状态"], ["pending", "待处理事项"], ["stop", "停止任务"], ["tasks", "定时任务"]],
  设置: [["projects", "项目与权限"], ["github", "GitHub 通知"], ["groups", "群聊授权"], ["help", "使用说明"]],
};
export const COMMANDS = Object.values(GROUPS).flat();
const PER_PAGE = 40; // Telegram 一条消息最多 100 个按钮
const MODES = { needs: "等待处理", working: "处理中", idle: "空闲", error: "连接异常", setup: "未完成设置" };

function span(iso) {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return min < 1 ? "不到 1 分钟" : min < 60 ? `${min} 分钟` : min < 1440 ? `${Math.floor(min / 60)} 小时${min % 60 ? ` ${min % 60} 分钟` : ""}` : `${Math.floor(min / 1440)} 天`;
}

/** `current()` 是正在用的主对话，没有或已归档时是 undefined；`overview()` 是现在的概况；`setModel` 改以后新对话用的。 */
export function createCommands({ state, save, log, threads, projects, allowed, current, usable, overview, setModel, link, menus, routines, topics, groups, comments, telegram, setAccess, compact, byHand, recheck }) {
  const { menu, send } = menus;
  const bold = (s) => `<b>${escapeHtml(short(s))}</b>`;

  function help() {
    const discord = isDiscord(state.token);
    const list = Object.entries(GROUPS).map(([group, items]) => `<b>${group}</b>\n${items.filter(([name]) => name !== "topics" || !discord).map(([name, about]) => `/${name} ${about}`).join("\n")}`);
    return send(`<b>使用说明</b>\n直接发送要做的事。查询类当场回答；改文件或耗时较长的，会派给独立会话，完成后通知你。处理过程中可以随时补充要求。\n\n${list.join("\n\n")}`);
  }

  /** 派出去的一行：标题 · 项目 · 多久了。 */
  const workLine = (x) => `• ${bold(x.title)}\n   ${escapeHtml([x.project, x.waiting ? "等待处理" : x.queued ? "排队中" : null, x.since && span(x.since)].filter(Boolean).join(" · "))}`;

  function statusView() {
    const x = overview();
    const others = x.working.filter((w) => w.id !== x.home?.id);
    const mine = x.working.find((w) => w.id === x.home?.id);
    const lines = [
      `<b>${escapeHtml(x.username ? `@${x.username}` : "Bot")} · ${MODES[x.state]}</b>`,
      x.error ? `⚠️ ${escapeHtml(x.error)}\n以下为断开前的状态。` : null,
      "",
      `当前对话：${x.home ? escapeHtml(short(x.home.title)) : "无"}`,
      x.home ? `对话状态：${mine ? `${mine.waiting ? "等待处理" : mine.queued ? "排队中" : "处理中"}${mine.since ? `（${span(mine.since)}）` : ""}` : "空闲"}` : null,
      x.home ? `模型：${escapeHtml(x.home.model)}` : null,
      `待处理：${x.needs.length} 项`,
      `进行中的任务：${others.length} 项`,
      `今日自动运行：${x.today.runs}${x.today.limit ? `/${x.today.limit}` : ""} 次`,
      others.length ? `\n<b>进行中的任务</b>\n${others.slice(0, 10).map(workLine).join("\n")}${others.length > 10 ? `\n另有 ${others.length - 10} 项` : ""}` : null,
    ].filter((l) => l !== null);
    const again = { label: "刷新", offline: true, run: (show) => show(...statusView()) };
    const needs = x.needs.length ? [{ label: "查看待处理", offline: true, run: async (show) => (await show(...statusView()), await pending()) }] : [];
    return [lines.join("\n"), menu([...needs, again], [CLOSE])];
  }
  const status = () => send(...statusView());

  const WHERE = "在电脑上打开 T3 的 Bot 页面，进入“设置”增减项目。";
  /** 已授权的项目；点一个可以改权限。增减要到电脑上。 */
  function projectMenu() {
    const list = allowed();
    if (!list.length) return [link.error ? `<b>项目与权限</b>\n未连接 T3，无法读取项目：${escapeHtml(link.error)}` : `<b>项目与权限</b>\n尚未授权任何项目。\n\n${WHERE}`];
    const names = list.slice(0, PER_PAGE).map((p) => `• ${escapeHtml(p.title)}：${ACCESS[p.access].label}`);
    const more = list.length > PER_PAGE ? `\n另有 ${list.length - PER_PAGE} 个` : "";
    const levels = (p) => (show) => show(
      `<b>${escapeHtml(p.title)}</b>\n派出的任务在该项目中的权限：\n\n${Object.values(ACCESS).map((x) => `<b>${x.label}</b>：${x.about}`).join("\n")}`,
      menu(Object.entries(ACCESS).map(([access, { label }]) => ({ label, on: access === p.access, run: (again) => (setAccess({ id: p.id, access }), again(...projectMenu())) })), [{ label: "‹ 返回", run: (again) => again(...projectMenu()) }]),
    );
    return [`<b>项目与权限</b>（${list.length}）\n${names.join("\n")}${more}\n\n选择项目可调整权限。${WHERE}`, menu(list.slice(0, PER_PAGE).map((p) => ({ label: p.title, run: levels(p) })), [CLOSE])];
  }
  const listProjects = () => send(...projectMenu());

  async function providers() {
    const config = await link.call("server.getConfig", {});
    return config.providers.filter((p) => p.enabled && p.installed && p.models.length);
  }

  const nameOf = (list, s) => {
    const p = list.find((x) => x.instanceId === s.instanceId);
    return `${p?.displayName ?? s.instanceId} · ${p?.models.find((m) => m.slug === s.model)?.name ?? s.model}`;
  };

  const offline = () => send(`未连接 T3，请稍后重试：${escapeHtml(link.error)}`);

  const FOLLOW = "跟随最近使用";
  async function modelMenu() {
    const list = await providers();
    const home = current();
    const using = home?.modelSelection ?? state.model;
    const now = [home ? `当前对话：${escapeHtml(nameOf(list, home.modelSelection))}` : null, `新对话：${state.model ? escapeHtml(nameOf(list, state.model)) : FOLLOW}`].filter(Boolean).join("\n");
    const items = list.map((p) => ({ label: p.displayName ?? p.instanceId, on: p.instanceId === using?.instanceId, run: (show) => show(...modelsOf(p)) }));
    const auto = (show) => (setModel(null), show(`<b>对话模型已更新</b>\n新对话：跟随 T3 中最近使用的模型\n当前对话：不变`));
    return [`<b>对话模型</b>\n${now}\n\n选择提供方：`, menu(items, [{ label: FOLLOW, on: !using, run: auto }], [CLOSE])];
  }

  function modelsOf({ instanceId, displayName, models }) {
    const using = current()?.modelSelection ?? state.model;
    const fresh = models.filter((m) => !m.isLegacy || (instanceId === using?.instanceId && m.slug === using.model)); // 正用着的旧模型也列出来
    const choose = (m) => async (show, id) => {
      const selection = { instanceId, model: m.slug };
      const home = current();
      if (home) await link.command("thread.model-selection.set", `${MINE}model:${id}`, { threadId: home.id, modelSelection: selection });
      setModel(selection);
      return show(`<b>对话模型已更新</b>\n${home ? "当前对话和新对话" : "新对话"}：${escapeHtml(m.name)}`);
    };
    const items = (fresh.length ? fresh : models).slice(0, PER_PAGE).map((m) => ({ label: m.name, on: instanceId === using?.instanceId && m.slug === using.model, run: choose(m) }));
    return [`<b>对话模型</b>\n${escapeHtml(displayName ?? instanceId)}`, menu(items, [{ label: "‹ 返回", run: async (show) => show(...(await modelMenu())) }, CLOSE])];
  }

  const chooseModel = async () => (link.error ? offline() : send(...(await modelMenu())));

  function resume() {
    const items = Object.keys(state.homes).filter((id) => id !== current()?.id && !state.handed[id] && usable(threads.get(id))).map((id) => threads.get(id)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 10);
    if (!items.length) return send("<b>切换对话</b>\n没有其他可切换的对话。");
    const back = (id) => (show) => {
      if (!Object.hasOwn(state.homes, id) || !usable(threads.get(id))) return show("该对话已不存在。");
      topics.setCurrent(id);
      const { [id]: done, ...others } = state.homes;
      // 挪到最后算最近用过，清理旧对话时留着它；它知道的项目清单可能旧了，下一句话重新告诉它。
      state.homes = { ...others, [id]: done };
      delete state.told[id];
      save();
      recheck(id); // 刚才还在 T3 里聊的：等着批准的也发过来
      return show(`<b>已切换对话</b>\n${escapeHtml(short(titleOf(threads.get(id))))}`);
    };
    return send(`<b>切换对话</b>\n当前：${current() ? escapeHtml(short(titleOf(current()))) : "无"}`, menu(items.map((t) => ({ label: `${titleOf(t)} · ${span(t.updatedAt)}前`, run: back(t.id) })), [CLOSE]));
  }

  /** 每件等着的事回复到它原来那条消息上，点一下就跳过去。 */
  async function pending() {
    const open = Object.values(state.prompts);
    const inT3 = overview().needs.filter((x) => x.inT3);
    if (inT3.length) await send(`<b>在 T3 中处理</b>（${inT3.length}）\n${inT3.slice(0, 10).map((x) => `• ${escapeHtml(short(x.title))}`).join("\n")}`);
    if (!open.length) return inT3.length ? undefined : send("<b>待处理事项</b>\n没有待处理的事项。");
    await send(`<b>待处理事项</b>（${open.length}）\n${open.length > 10 ? "以下为前 10 项，" : ""}点击引用可跳转到原消息。`);
    const WHAT = { approval: "🔐 等待批准", question: "❓ 等待回答", elsewhere: "🖥 需在 T3 中处理" };
    for (const x of open.slice(0, 10)) await send(`${WHAT[x.type]}\n${whereLine(x.title)}`, null, { reply_parameters: { message_id: x.messageId, allow_sending_without_reply: true } });
  }

  const COMMENTS = { off: "关闭", ask: "确认后回复", reply: "直接回复" };
  function commentMenu() {
    const pick = (mode) => async (show) => {
      const problem = await comments.set(mode);
      const how = `在已授权项目的 issue 或 PR 中，以 <code>/t3</code> 开头留言即可触发，例如 <code>/t3 检查 CI 失败原因</code>。\n\n• 仅响应你本人的 GitHub 账号，约 1 分钟内开始\n• 计入每日自动运行次数\n• 结果发送到这里，${mode === "reply" ? "并以你的账号公开回复到原处" : "确认后再回复到原处"}`;
      const risk = `\n\n⚠️ 任务会读取该 issue 中他人的内容，其中可能包含诱导性指令。${mode === "reply" ? "公开仓库建议使用“确认后回复”。" : ""}`;
      return show(problem ? `<b>GitHub 留言触发</b>\n${escapeHtml(problem)}` : mode === "off" ? "<b>GitHub 留言触发：已关闭</b>" : `<b>GitHub 留言触发：${COMMENTS[mode]}</b>\n${how}${risk}`);
    };
    return [`<b>GitHub 留言触发</b>\n当前：${COMMENTS[state.github.comments]}`, menu(Object.entries(COMMENTS).map(([mode, label]) => ({ label, on: state.github.comments === mode, offline: true, run: pick(mode) })), [CLOSE])];
  }

  const GITHUB = { off: "关闭", notify: "仅通知", auto: "通知并检查" };
  function github() {
    const pick = (mode) => (show) => {
      state.github.mode = mode;
      if (mode === "off") state.github.queue = [];
      save();
      return show(mode === "off" ? "<b>PR 通知：已关闭</b>" : `<b>PR 通知：${GITHUB[mode]}</b>\n每 5 分钟检查一次已授权项目，以下变化会通知你：\n• 请求你审查\n• CI 失败或通过\n• 出现冲突、已合并\n\n${mode === "auto" ? "需审查、失败和冲突的 PR 会自动检查原因（只读），计入每日自动运行次数。" : "是否检查原因由你在通知中选择。"}`);
    };
    return send(`<b>GitHub 通知</b>\nPR 通知：${GITHUB[state.github.mode]}\n留言触发：${COMMENTS[state.github.comments]}\n\n仅限已授权项目。检查 PR 不消耗 token，分析原因时消耗。`, menu(Object.entries(GITHUB).map(([mode, label]) => ({ label, on: state.github.mode === mode, offline: true, run: pick(mode) })), [{ label: "留言触发…", offline: true, run: (show) => show(...commentMenu()) }], [CLOSE]));
  }

  /** 话题是 Telegram 的功能：打开后，这个聊天里可以开几个话题，每个话题一段对话。 */
  async function chooseTopics() {
    if (isDiscord(state.token)) return send("<b>话题模式</b>\nDiscord 私信不支持话题。可用 /new 新建对话，用 /resume 切换。");
    const me = await telegram().once("getMe");
    const on = Boolean(me.has_topics_enabled && me.allows_users_to_create_topics); // 只开了前一个，主人自己新建不了
    const turn = async (show) => {
      await telegram().call("setMySettings", { has_topics_enabled: !on, allows_users_to_create_topics: !on });
      if (on) topics.reset();
      save();
      return show(on ? "<b>话题模式：已关闭</b>\n所有消息回到同一个对话。" : "<b>话题模式：已开启</b>\n• 直接发送消息会新建一个话题\n• 在话题内发送消息，继续该话题的对话\n• 结果、批准和进度发送到各自的话题\n\n定时任务和 PR 通知仍发送在话题之外。");
    };
    return send(`<b>话题模式</b>\n当前：${on ? "已开启" : "已关闭"}\n\n每个话题对应一段独立对话，可同时进行。`, menu([{ label: on ? "关闭话题" : "开启话题", offline: true, run: turn }], [CLOSE]));
  }

  async function startCompact(updateId, id) {
    if (link.error) return offline();
    const home = id ? [threads.get(id)].find(usable) : current();
    if (!home) return send("<b>压缩上下文</b>\n当前没有对话。");
    const provider = (await providers()).find((p) => p.instanceId === home.modelSelection.instanceId);
    if (!provider?.slashCommands?.some((c) => c.name === "compact")) return send("<b>压缩上下文</b>\n当前 agent 不支持压缩，可用 /new 新建对话。");
    await compact(home.id, updateId);
    return send(`<b>压缩上下文</b>\n${LIVE.has(home.status) ? "将在当前任务完成后开始。" : "正在压缩，完成后通知你。"}`);
  }

  /** 停下一段主对话和它派的活，`home` 默认是正在用的那段；派出去的活里，主人自己在 T3 里开始的那轮不停。主人还在排队的话也撤掉，不然下次说话时又会做起来；派出去的活的汇报留着。 */
  async function stop(updateId, home = topics.current()) {
    if (link.error) return offline();
    const attempt = async (id, type, commandId, fields) => {
      try {
        await link.command(type, commandId, { threadId: id, ...fields }, { retry: false }); // 断线就算了：晚到会停错
        return true;
      } catch (e) {
        if (!(e instanceof RpcError || e instanceof ConnectionLost)) throw e;
        log(`停不掉 ${id}：${e.message}`); // 多半是刚好做完了；别耽误停其余的
        return false;
      }
    };
    const within = (id) => id === home || state.workers[id]?.home === home; // 这段对话和它派出去的
    // 别的对话在用的会话里，也可能排着这段对话派的；自己的先停
    const active = [home, ...Object.keys(state.workers).filter(within), ...Object.keys(state.workers).filter((id) => !within(id) && !["completed", "idle"].includes(threads.get(id)?.status))].filter((id) => threads.has(id)).map((id) => [id, threads.get(id).activeRunId]);
    const cancelled = [];
    const theirs = [];
    const missed = [];
    const done = [];
    let lost = false;
    const halt = async (id) => void (await attempt(id, "thread.stop", `${MINE}stop:${updateId}:${id}`, { reason: "主人发送了 /stop" }) ? done : missed).push(id);
    const one = async ([id, runId]) => {
      const p = await link.read(id, ["runs", "messages", "subagents"], { retry: false }).catch((e) => {
        if (!(e instanceof RpcError || e instanceof ConnectionLost)) throw e;
        lost ||= e instanceof ConnectionLost;
        log(`看不了 ${id}：${e.message}`); // 一个看不了，别的照样停
      });
      if (!p) {
        if (id === home && runId) await halt(id);
        else if (within(id) && busy(threads.get(id))) missed.push(id);
        return;
      }
      for (const r of p.runs) {
        const m = r.status === "queued" && p.messages.find((m) => m.id === r.userMessageId);
        if (!m) continue;
        const said = within(id) && m.createdBy === "user" && !m.scheduledTaskId && !byHand(p, r.id); // 主人自己在 T3 里排的不动
        const sent = id !== home && m.senderThreadId && within(threads.get(m.senderThreadId)?.lineage?.rootThreadId ?? m.senderThreadId);
        if (said || sent) cancelled.push(await attempt(id, "queued-run.cancel", `${MINE}cancel:${updateId}:${r.id}`, { runId: r.id }));
      }
      if (!within(id)) return;
      // 它自己说完了，还没做完的那些是哪几轮的：子代理（派到别的电脑的也算）、后台任务
      const left = (p.subagents ?? []).filter((s) => ["pending", "running", "waiting"].includes(s.status)).map((s) => s.runId);
      if (threads.get(id)?.pendingBackgroundTasks?.length) left.push(p.runs.findLast((r) => r.status !== "queued" && !skipped(r))?.id);
      const stop = (hand) => (id !== home && hand ? void theirs.push(id) : halt(id)); // 正在聊的这段，谁开始的都停
      const live = runId ?? liveRun(p)?.id; // 发 /stop 时还排着、这会儿开始做的也算
      if (!live && left.length) await stop(left.every((run) => byHand(p, run)));
      if (!live) return;
      if (!p.runs.some((r) => r.id === live && LIVE.has(r.status))) missed.push(id); // 刚做完，现在跑的是别的
      else await stop(byHand(p, live));
    };
    const [first, ...rest] = active;
    if (first) await one(first); // 正在聊的先停，免得又派出新的
    await Promise.all(rest.map(one)); // 做完的也要看有没有排着的，一个个看会耽误停
    const names = (list) => list.map((id) => `• ${escapeHtml(threads.get(id)?.title ?? "")}`).join("\n");
    const undone = cancelled.filter((ok) => !ok).length;
    return send(`<b>停止任务</b>\n${[
      done.length ? `已停止：\n${names(done)}` : "",
      cancelled.length > undone ? `已撤回排队中的消息：${cancelled.length - undone} 条` : "",
      theirs.length ? `未停止（由你在 T3 中直接发起）：\n${names(theirs)}` : "",
      missed.length ? `停止失败（可能已完成，或与 T3 的连接中断，可重发 /stop）：\n${names(missed)}` : "",
      lost ? "与 T3 的连接中断，部分任务未检查，可重发 /stop" : "",
      undone ? `未能撤回：${undone} 条（可能已开始处理，可重发 /stop）` : "",
    ].filter(Boolean).join("\n") || "当前没有进行中的任务。"}`);
  }

  return { stop, help, status, pending, tasks: routines.open, github, groups: groups.open, projects: listProjects, model: chooseModel, resume, topics: chooseTopics, compact: startCompact };
}
