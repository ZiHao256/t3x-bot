// 和 T3 保持连着：签通行证、断了重连、退出时撤销。
import { ConnectionLost, connect } from "./t3-client.mjs";

export const ANSWER = "async-answer:"; // T3 给“回答提问”的那条消息起的 id，后面是请求编号

const waiter = () => {
  const w = Promise.withResolvers();
  w.promise.catch(() => {}); // 退出时会拒绝它，没人在等也不算出错
  return w;
};

/** 等着重试的时候，主人已经收回了：没有派出去。 */
export class Revoked extends Error {}

/** `onItem(item, ready)`：T3 推来的每一项；收到完整清单后调 `ready()`，等着 T3 的调用才放行。`onTasks` 收定时任务的清单。 */
export function createLink({ state, save, log, cli, origin, connectT3 = connect, onItem, onTasks }) {
  const halt = new AbortController();
  let open = null;
  let t3 = null; // 连着、而且已经拿到完整清单的
  let waiting = waiter();
  const nap = (ms) => new Promise((r) => {
    const timer = setTimeout(r, ms);
    halt.signal.addEventListener("abort", () => (clearTimeout(timer), r()), { once: true });
  });

  const connected = async () => t3 ?? waiting.promise;

  /** 连上 T3 再调用；断线就等重连后原样再来一次。写操作都带固定的 commandId，T3 不会做两遍；不带的、晚到会出错的要传 `retry: false`：没连着就马上报错，不等。`still()` 是每次真正发之前再问一次还要不要做。 */
  async function call(method, payload, { retry = true, still = () => true } = {}) {
    for (;;) {
      if (halt.signal.aborted) throw new ConnectionLost("bot 正在退出");
      const conn = retry ? await connected() : t3;
      if (!conn) throw new ConnectionLost("没连上 T3");
      if (!still()) throw new Revoked("中途收回了，没有派出去");
      try {
        return await conn.call(method, payload);
      } catch (e) {
        if (!retry || !(e instanceof ConnectionLost) || halt.signal.aborted) throw e;
        await nap(500);
      }
    }
  }

  const askers = new Map(); // 回答提问的那条消息 -> 是哪一轮问的，查不到是 null；问过就不会变
  /** 读一个会话。里面有没见过的、回答提问的消息时，连提问的记录一起整个重读：归属要靠它认，别的内容也得是同一刻的。 */
  async function read(threadId, fields = ["runs", "messages", "runtimeRequests"], options) {
    const get = (fields) => call("orchestration.getThreadProjection", { threadId, fields }, options);
    const fresh = (p) => (p.messages ?? []).filter((m) => m.id.startsWith(ANSWER) && !askers.has(m.id));
    let p = await get(fields);
    if (!fresh(p).length) return p;
    if (!fields.includes("turnItems")) p = await get([...fields, "turnItems"]);
    for (const { id } of fresh(p)) askers.set(id, p.turnItems.find((i) => `${ANSWER}${i.requestId}` === id)?.runId ?? null);
    return p;
  }

  /** 撤销签过的通行证；没撤成的留在账上，下次启动再撤。 */
  async function revokePasses() {
    for (const id of [...state.passes]) {
      try {
        await cli.revoke(id);
        state.passes = state.passes.filter((x) => x !== id);
        save();
      } catch (e) {
        log(`有一张通行证没撤掉，下次启动再试：${e.message}`);
      }
    }
  }

  async function run() {
    let pass = null;
    let wait = 1000;
    while (!halt.signal.aborted) {
      try {
        const at = await origin();
        if (!pass) {
          await revokePasses();
          pass = await cli.issue({ label: "Telegram bot", ttl: "30d" });
          state.passes.push(pass.sessionId);
          save();
        }
        const closed = Promise.withResolvers();
        const conn = (open = await connectT3({ origin: at, token: pass.token, onClose: closed.resolve, signal: halt.signal }));
        if (halt.signal.aborted) conn.close();
        const shell = conn.subscribe("orchestration.subscribeShell", {}, (item) =>
          onItem(item, () => {
            t3 = conn;
            link.error = null;
            wait = 1000;
            waiting.resolve(conn);
          }),
        );
        shell.done.catch((e) => conn.close(e.message));
        conn.subscribe("scheduledTasks.subscribe", {}, onTasks).done.catch((e) => halt.signal.aborted || log(`看不到定时任务：${e.message}`)); // 看不到也不影响别的
        link.origin = at;
        link.environmentId = conn.environmentId;
        throw new Error((await closed.promise) || "和 T3 的连接断开了");
      } catch (e) {
        if (halt.signal.aborted) break;
        if (e.status === 401) pass = null;
        if (t3) waiting = waiter();
        t3 = null;
        onTasks({ tasks: null }); // 断线期间的变化看不到，旧的不能再用
        link.error = e.message;
        log(`T3：${e.message}`);
        await nap(wait);
        wait = Math.min(wait * 2, 30_000);
      }
    }
    await revokePasses();
  }

  const link = {
    error: "正在连接 T3", // 连上后是 null
    origin: null,
    environmentId: null, // 这台电脑在 T3 里的编号：别的电脑上可能有同一个会话 id
    connected,
    call,
    read,
    /** 这条回答，答的是哪一轮问的。 */
    asker: (messageId) => askers.get(messageId) ?? null,
    command: (type, commandId, fields, options) => call("orchestration.dispatchCommand", { type, commandId, ...fields }, options),
    run,
    stop() {
      halt.abort();
      t3 = null;
      waiting.reject(new ConnectionLost("bot 正在退出"));
      open?.close();
    },
  };
  return link;
}
