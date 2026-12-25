// T3 后台的连接：自己签一张只能查看和操作任务的临时通行证，走 T3 客户端用的那条 WebSocket（effect RPC 的 JSON 格式）。
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const PROTOCOL = 2;
const SCOPES = ["orchestration:read", "orchestration:operate"];

export function defaultT3Home() {
  return process.env.T3CODE_HOME || join(homedir(), ".t3");
}

/** `t3` 命令：签发、撤销通行证都在本机直接写 T3 的数据目录，不需要登录。 */
export function t3Cli(t3Home = defaultT3Home(), bin = join(t3Home, "bin", "t3")) {
  const json = async (args) => {
    const { stdout } = await run(bin, [...args, "--base-dir", t3Home], { timeout: 60_000, maxBuffer: 4 << 20 });
    return stdout;
  };
  return {
    async issue({ label, ttl }) {
      const out = await json(["auth", "session", "issue", ...SCOPES.flatMap((s) => ["--scope", s]), "--ttl", ttl, "--label", label, "--json"]);
      const { sessionId, token } = JSON.parse(out.slice(out.indexOf("{")));
      if (!sessionId || !token) throw new Error("t3 没有返回通行证");
      return { sessionId, token };
    },
    revoke: (sessionId) => json(["auth", "session", "revoke", sessionId]),
  };
}

export async function readOrigin(t3Home = defaultT3Home()) {
  const { origin } = JSON.parse(await readFile(join(t3Home, "userdata", "server-runtime.json"), "utf8"));
  if (!origin) throw new Error("T3 后台没有在运行");
  return origin;
}

/** 连接问题：重连后可以原样重试。T3 明确拒绝的是 RpcError。 */
export class ConnectionLost extends Error {}

export class RpcError extends Error {
  constructor(method, cause) {
    const failure = Array.isArray(cause) ? (cause.find((c) => c._tag === "Fail") ?? cause[0]) : cause;
    const error = failure?.error ?? failure?.defect ?? failure;
    super(`${method}: ${error?.message ?? error?._tag ?? JSON.stringify(error)?.slice(0, 300)}`);
    this.name = "RpcError";
    this.tag = error?._tag;
  }
}

/** 一条 WebSocket 连接。断开后不自己重连，由上层决定什么时候再开一条。 */
export async function connect({ origin, token, onClose = () => {}, signal: halt = new AbortController().signal }) {
  const signal = AbortSignal.any([halt, AbortSignal.timeout(15_000)]); // T3 卡住时别一直等
  const env = await (await fetch(new URL("/.well-known/t3/environment", origin), { signal })).json();
  if (env.orchestrationProtocolVersion !== PROTOCOL) {
    throw new Error(`T3 的协议版本是 ${env.orchestrationProtocolVersion}，bot 只认识 ${PROTOCOL}`);
  }
  const res = await fetch(new URL("/api/auth/websocket-ticket", origin), { method: "POST", headers: { authorization: `Bearer ${token}` }, signal });
  if (!res.ok) throw Object.assign(new Error(`T3 不接受通行证（${res.status}）`), { status: res.status });
  const url = new URL("/ws", origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("wsTicket", (await res.json()).ticket);
  url.searchParams.set("orchestrationProtocol", String(PROTOCOL));

  const socket = new WebSocket(url);
  await new Promise((ok, fail) => {
    const giveUp = () => (fail(new Error("连接 T3 超时")), socket.close());
    signal.addEventListener("abort", giveUp, { once: true });
    socket.addEventListener("open", () => (signal.removeEventListener("abort", giveUp), ok()), { once: true }); // 连上了就不再受超时管
    socket.addEventListener("error", () => fail(new Error("连不上 T3")), { once: true });
  });

  let nextId = 0;
  let lastPong = Date.now();
  const pending = new Map();
  const send = (msg) => socket.send(JSON.stringify(msg));

  let closed = false;
  const close = (reason) => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    socket.close();
    for (const p of pending.values()) p.fail(new ConnectionLost(reason));
    pending.clear();
    onClose(reason);
  };
  const ping = setInterval(() => {
    // Mac 休眠醒来后旧连接可能已经断了却不报错，靠没有回应发现。
    if (Date.now() - lastPong > 45_000) return close("T3 没有回应");
    send({ _tag: "Ping" });
  }, 15_000);
  socket.addEventListener("close", () => close("和 T3 的连接断开了"));

  const receive = (data) => {
    lastPong = Date.now();
    for (const msg of [JSON.parse(data)].flat()) {
      if (msg._tag === "Ping") send({ _tag: "Pong" });
      const p = pending.get(msg.requestId);
      if (msg._tag === "Defect") close(`T3 出错：${JSON.stringify(msg.defect)?.slice(0, 300)}`);
      if (!p) continue;
      if (msg._tag === "Chunk") {
        send({ _tag: "Ack", requestId: msg.requestId });
        for (const value of msg.values) p.item?.(value);
      } else if (msg._tag === "Exit") {
        pending.delete(msg.requestId);
        if (msg.exit._tag === "Success") p.done(msg.exit.value);
        else p.fail(new RpcError(p.method, msg.exit.cause));
      }
    }
  };
  socket.addEventListener("message", ({ data }) => {
    try {
      receive(data);
    } catch (e) {
      close(`处理 T3 的消息出错：${e.message}`); // 断开重连，不让整个 bot 崩掉
    }
  });

  const start = (method, payload, item) => {
    if (closed) return { id: "", result: Promise.reject(new ConnectionLost("和 T3 的连接断开了")) };
    const id = String(nextId++);
    const result = new Promise((done, fail) => pending.set(id, { method, item, done, fail }));
    send({ _tag: "Request", id, tag: method, payload, headers: [] });
    return { id, result };
  };
  return {
    environmentId: env.environmentId,
    label: env.label,
    call: (method, payload = {}) => start(method, payload).result,
    /** 订阅：每收到一项调一次 `onItem`，返回取消函数和结束时的 Promise。 */
    subscribe(method, payload, onItem) {
      const { id, result } = start(method, payload, onItem);
      result.catch(() => {});
      return { done: result, cancel: () => pending.delete(id) && !closed && send({ _tag: "Interrupt", requestId: id }) };
    },
    close: (reason = "已关闭") => close(reason),
  };
}
