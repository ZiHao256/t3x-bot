// 假的 Discord：HTTP 接口用本机的服务器，网关的长连接用一个假的 WebSocket。
import { createServer } from "node:http";
import { idAt } from "../src/discord.mjs";

export async function fakeDiscord() {
  const sent = []; // { http, path, body, file, id }
  const sockets = [];
  let n = 0;
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const c of req) parts.push(c);
    const raw = Buffer.concat(parts);
    const form = req.headers["content-type"]?.startsWith("multipart") ? await new Response(raw, { headers: { "content-type": req.headers["content-type"] } }).formData() : null;
    const body = form ? JSON.parse(form.get("payload_json")) : JSON.parse(raw.toString() || "null");
    const path = decodeURIComponent(req.url);
    const reply = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(data === undefined ? "" : JSON.stringify(data));
    if (api.slow) await new Promise((r) => setTimeout(r, api.slow(path)));
    const fail = api.fail?.(req.method, path, body);
    if (fail) return reply(fail.status, fail);
    if (path === "/users/@me") return reply(200, { id: "1", username: "写作 助手", bot: true, avatar: api.avatar });
    if (path === "/gateway/bot") return reply(200, { url: "wss://first" });
    if (path === "/users/@me/channels") return reply(200, { id: `dm${body.recipient_id}` });
    if (req.method === "GET" && path.includes("/messages")) return reply(200, api.missed.filter((m) => BigInt(m.id) > BigInt(path.match(/after=(\d+)/)[1])).reverse());
    if (req.method === "GET") return api.places[path] ? reply(200, api.places[path]) : reply(404, { message: "Unknown" });
    const entry = { http: req.method, path, body, file: form?.get("files[0]") ?? null, auth: req.headers.authorization, id: `9${String(++n).padStart(17, "0")}` };
    sent.push(entry);
    return req.method === "POST" && path.endsWith("/messages") ? reply(200, { id: entry.id }) : reply(204);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  class Socket {
    constructor(url) {
      Object.assign(this, { url, said: [] });
      sockets.push(this);
      if (api.hello) queueMicrotask(() => this.push({ op: 10, d: { heartbeat_interval: api.beat } }));
    }
    send(text) {
      const m = JSON.parse(text);
      this.said.push(m);
      if (m.op === 1 && api.acks) queueMicrotask(() => this.push({ op: 11 }));
      if (m.op === 2 && api.ready) queueMicrotask(() => this.push({ op: 0, s: 1, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://again", user: { id: "1", username: "写作 助手" } } }));
      if (m.op === 6 && api.ready) queueMicrotask(() => this.push({ op: 0, s: m.d.seq + 1, t: "RESUMED", d: {} }));
    }
    push(m) {
      this.onmessage?.({ data: JSON.stringify(m) });
    }
    close(code) {
      this.closed = code;
    }
  }
  const user = (id, extra) => ({ id, username: `用户${id}`, ...extra });
  const last = () => sockets.at(-1);
  let ms = Date.now();
  const api = {
    base: `http://127.0.0.1:${server.address().port}`, Socket, sent, sockets, last,
    hello: true, ready: true, acks: true, beat: 1e6, missed: [], places: {}, fail: null, avatar: null,
    message: (content, { from = "7", ...extra } = {}) => ({ id: idAt(++ms), type: 0, channel_id: `dm${from}`, author: user(from), content, timestamp: new Date(ms).toISOString(), mentions: [], attachments: [], ...extra }),
    say: (content, extra) => {
      const d = api.message(content, extra);
      last().push({ op: 0, s: 5, t: "MESSAGE_CREATE", d });
      return d;
    },
    /** 点一条消息上的按钮；`value` 是下拉框里选的那项。 */
    press(entry, label, { from = "7" } = {}) {
      const all = entry.body.components.flatMap((r) => r.components);
      const button = all.find((c) => c.label?.includes(label));
      const option = all.flatMap((c) => c.options ?? []).find((o) => o.label.includes(label));
      if (!button && !option) throw new Error(`没有“${label}”`);
      const id = idAt(++ms);
      last().push({ op: 0, s: 6, t: "INTERACTION_CREATE", d: { id, type: 3, token: "tok", application_id: "1", user: user(from), channel_id: `dm${from}`, message: { id: entry.id }, data: button ? { custom_id: button.custom_id } : { custom_id: "list:0", values: [option.value] } } });
      return id;
    },
    text: (e) => [e.body?.content, ...(e.body?.embeds ?? []).map((x) => x.description)].filter(Boolean).join("\n"),
    async waitFor(test, ms = Number(process.env.T3X_TEST_WAIT || 5000)) {
      for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 20))) {
        const hit = sent.find(test);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`等不到。已收到：\n${sent.map((e) => `- ${e.http} ${e.path} ${api.text(e).slice(0, 120)}`).join("\n")}`);
      }
    },
    close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))),
  };
  return api;
}
