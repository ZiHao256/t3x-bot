// 假的 T3：记下 bot 调了什么，测试里摆出会话、批准请求和结果。
import { RpcError } from "../src/t3-client.mjs";

export function fakeT3() {
  const calls = [];
  const times = new Map(); // 主人那边每条消息是什么时候说的：每条都不一样
  const saidAt = (id) => (id ? (times.get(id) ?? times.set(id, new Date(Date.now() - 60_000 + times.size).toISOString()).get(id)) : null);
  const projects = [
    { id: "p1", title: "demo", workspaceRoot: "/demo" },
    { id: "p2", title: "other", workspaceRoot: "/other" },
  ];
  const receipts = new Map(); // commandId -> 会话
  const threads = new Map(); // id -> { shell, projection }
  const shells = new Set(); // 几个 bot 可以连同一个 T3
  const taskLists = new Set();
  const emit = (item) => api.mute || shells.forEach((f) => f(item));
  const emitTasks = (item) => taskLists.forEach((f) => f(item));
  let drop = () => {};
  const stop = ({ shell, projection }) => {
    for (const r of projection.runs) if (r.status === "running") r.status = "interrupted";
    Object.assign(shell, { status: "interrupted", activeRunId: null, pendingRuntimeRequest: null });
    projection.runtimeRequests = [];
    emit({ kind: "thread.updated", sequence: 1, location: "active", thread: structuredClone(shell) });
  };
  const api = {
    calls,
    projects,
    slow: 0, // 连接要多久
    mute: false, // 不推送变化
    readMs: 0, // 读一个会话要多久
    launchMs: 0, // 开会话要多久
    pushMs: 0, // 建好项目以后，隔多久才推送
    runNow: {}, // “立即运行”返回的任务状态
    unreadable: null, // 读会话时 T3 报的错
    refuse: null, // (type) => Error：T3 拒绝这个命令
    during: null, // async (method, payload)：每次调用先等它
    providers: [
      { instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude", enabled: true, installed: true, slashCommands: [{ name: "compact" }], models: [{ slug: "m", name: "Opus" }, { slug: "s", name: "Sonnet" }, { slug: "old", name: "旧的", isLegacy: true }] },
      { instanceId: "pi", displayName: "Pi", enabled: true, installed: true, slashCommands: [], models: [{ slug: "default", name: "Pi default" }] },
      { instanceId: "cursor", displayName: "没启用的", enabled: false, installed: false, slashCommands: [], models: [] },
    ],
    tasks: [], // 定时任务
    machines: [], // 链接好的别的电脑
    prs: { entries: [], viewers: { "github.com": "me" }, errors: [] },
    setTasks: (tasks) => ((api.tasks = tasks), emitTasks({ tasks })),
    sent: (type) => calls.filter((c) => c.type === type || c.method === type),
    emit: (item) => emit(item),
    drop: () => drop("断开"),
    /** 摆出或更新一个会话，并像 T3 那样推送变化。 */
    thread(id, { projectId = "p1", root = id, title = id, createdBy = "user", runtimeMode = "auto", runs = [], messages = [], requests = [], turnItems = [], plans = [], attempts = [], subagents = [], ...shell }) {
      threads.set(id, {
        shell: {
          id, projectId, title, createdBy, runtimeMode, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), modelSelection: { instanceId: "claudeAgent", model: "m" },
          lineage: { rootThreadId: root, parentThreadId: root === id ? null : root }, pendingRuntimeRequest: requests.find((r) => r.status === "pending") ?? null,
          latestRunId: runs.at(-1)?.id ?? null, latestRunCompletedAt: ["completed", "failed"].includes(runs.at(-1)?.status) ? new Date().toISOString() : null, status: runs.at(-1)?.status ?? "idle", activeRunId: runs.find((r) => r.status === "running")?.id ?? null, latestUserMessageAt: saidAt(messages.findLast((m) => m.role === "user")?.id), ...shell,
        },
        projection: { thread: { id, projectId, title, runtimeMode }, runs, messages, runtimeRequests: requests.map((r) => ({ responseCapability: { type: "live" }, ...r })), turnItems, plans, attempts, subagents },
      });
      emit({ kind: "thread.updated", sequence: calls.length + 1, location: "active", thread: threads.get(id).shell });
    },
    connect: async ({ onClose }) => {
      await new Promise((r) => setTimeout(r, api.slow));
      const mine = [];
      const close = (why) => (mine.forEach((f) => (shells.delete(f), taskLists.delete(f))), onClose(why));
      drop = close;
      return {
        subscribe(method, _payload, onItem) {
          if (method === "scheduledTasks.subscribe") {
            taskLists.add(onItem), mine.push(onItem);
            if (!api.tasksLate) queueMicrotask(() => onItem({ tasks: api.tasks })); // tasksLate：清单一直没到
            return { done: new Promise(() => {}), cancel() {} };
          }
          shells.add(onItem), mine.push(onItem);
          queueMicrotask(() => onItem({ kind: "snapshot", snapshot: { snapshotSequence: 1, projects: [...projects], threads: [...threads.values()].map((t) => t.shell) } }));
          return { done: new Promise(() => {}), cancel() {} };
        },
        async call(method, payload) {
          await api.during?.(method, payload); // 等 T3 回话的时候发生了别的
          const broken = method === "orchestration.getThreadProjection" && (typeof api.unreadable === "function" ? api.unreadable(payload.threadId) : api.unreadable);
          if (broken) throw broken;
          if (method === "orchestration.getThreadProjection" && api.readMs) await new Promise((r) => setTimeout(r, api.readMs));
          if (method === "orchestration.getThreadProjection") {
            const { projection } = threads.get(payload.threadId);
            return structuredClone(Object.fromEntries(["thread", ...payload.fields].map((k) => [k, projection[k]]))); // 和 T3 一样：没要的不给
          }
          if (method === "server.getConfig") return { providers: api.providers };
          if (method === "peerLinks.names") return { links: api.machines };
          if (method === "pullRequests.list") {
            const { during, ...result } = api.prs;
            await during?.(); // 查的时候主人做了别的
            return structuredClone(result);
          }
          // 和 T3 一样：同一个 commandId 再来一次不会做两遍，换了会话就拒绝
          const before = payload.commandId && receipts.get(payload.commandId);
          if (before && before !== payload.threadId) throw new RpcError(method, { message: "commandId 用在了另一个会话上" });
          if (before) return {};
          calls.push({ method, ...payload });
          const error = api.refuse?.(payload.type ?? method);
          if (error) throw error;
          if (payload.commandId && payload.threadId) receipts.set(payload.commandId, payload.threadId);
          if (method === "scheduledTasks.upsert") {
            const task = { runCount: 0, nextRunAt: null, lastRunStatus: "never", ...(payload.schedule.type === "webhook" ? { webhook: { path: `/api/hooks/${payload.id}/secret`, url: null } } : {}), ...payload };
            api.setTasks([...api.tasks, task]);
            return { task };
          }
          if (method === "scheduledTasks.setEnabled") api.setTasks(api.tasks.map((t) => (t.id === payload.id ? { ...t, enabled: payload.enabled } : t)));
          if (method === "scheduledTasks.delete") api.setTasks(api.tasks.filter((t) => t.id !== payload.id));
          if (method === "projects.mutate") {
            if (projects.some((p) => p.workspaceRoot === payload.workspaceRoot)) throw new RpcError(method, { message: "这个文件夹已经有项目了" });
            const project = { id: payload.projectId, title: payload.title, workspaceRoot: payload.workspaceRoot };
            projects.push(project);
            setTimeout(() => emit({ kind: "project.updated", sequence: 2, project }), api.pushMs).unref(); // 真的 T3 有时回答在前、推送在后
          }
          if (method === "orchestration.launchThread") {
            if (api.launchMs) await new Promise((r) => setTimeout(r, api.launchMs));
            api.thread(payload.threadId, { projectId: payload.projectId, title: payload.title, runtimeMode: payload.runtimeMode });
          }
          if (payload.type === "thread.create") api.thread(payload.threadId, { projectId: payload.projectId, title: payload.title, runtimeMode: payload.runtimeMode, modelSelection: payload.modelSelection });
          if (payload.type === "thread.stop") stop(threads.get(payload.threadId));
          if (payload.type === "queued-run.cancel") threads.get(payload.threadId).projection.runs.find((r) => r.id === payload.runId).status = "cancelled";
          if (payload.type === "run.interrupt") {
            if (threads.get(payload.threadId).shell.activeRunId !== payload.runId) throw new RpcError(method, { message: "这一轮已经结束" });
            stop(threads.get(payload.threadId));
          }
          if (method === "assets.persistChatAttachments") return { attachments: payload.attachments.map(({ dataUrl, ...a }, i) => ({ ...a, id: `att${i}` })) };
          if (method === "scheduledTasks.runNow") return { task: { ...api.tasks.find((t) => t.id === payload.id), lastRunStatus: "succeeded", ...api.runNow } };
          if (payload.type === "thread.model-selection.set") emit({ kind: "thread.updated", sequence: 3, location: "active", thread: Object.assign(threads.get(payload.threadId).shell, { modelSelection: payload.modelSelection }) });
          return {};
        },
        close: () => close("已关闭"),
      };
    },
  };
  return api;
}
