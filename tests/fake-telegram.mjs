// 假的 Telegram：记下 bot 发的每条消息，测试里扮主人发消息、按按钮。
import { createServer } from "node:http";

export async function fakeTelegram({ onSend = () => {}, firstUpdateId = 100 } = {}) {
  const queue = [];
  const files = new Map(); // file_id -> 内容
  const sent = []; // { method, ...参数, message_id }
  let updateId = firstUpdateId;
  let messageId = 0;
  let wake = () => {};
  const server = createServer(async (req, res) => {
    const method = req.url.split("/").pop();
    const parts = [];
    for await (const c of req) parts.push(c);
    const raw = Buffer.concat(parts);
    const params = req.headers["content-type"]?.startsWith("multipart")
      ? Object.fromEntries(await new Response(raw, { headers: { "content-type": req.headers["content-type"] } }).formData())
      : JSON.parse(raw.toString() || "{}");
    const ok = (result) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
    if (method === "getUpdates") {
      const from = params.offset ?? 0;
      const due = () => queue.filter((u) => u.update_id >= from);
      if (!due().length) await Promise.race([new Promise((r) => (wake = r)), new Promise((r) => setTimeout(r, 2000))]);
      for (const u of due()) u.seen = true;
      return ok(due());
    }
    if (api.down && req.url.includes("/file/")) return req.socket.destroy();
    if (method === "getMe") return ok({ id: 1, is_bot: true, username: "demo_bot", has_topics_enabled: Boolean(api.topics), allows_users_to_create_topics: api.topics === true });
    if (method === "getUserProfilePhotos") return ok({ photos: api.photo ? [[{ file_id: api.photo }]] : [] });
    if (method === "getFile") return ok({ file_path: `docs/${params.file_id}` });
    if (req.url.startsWith("/file/")) return files.has(method) ? res.writeHead(200).end(files.get(method)) : res.writeHead(404).end();
    if (api.down) return req.socket.destroy(); // 发不出去，也下载不了
    await (typeof api.hold === "function" ? api.hold(method) : api.hold);
    const fail = api.failNext?.(method, params);
    if (fail) return res.writeHead(fail.error_code, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, ...fail }));
    if (method === "sendChatAction") return ok(true);
    const entry = { method, ...params, message_id: /^(edit|delete)/.test(method) ? params.message_id : ++messageId };
    if (method === "setMySettings") api.topics = params.has_topics_enabled;
    sent.push(entry);
    onSend(entry);
    ok({ message_id: entry.message_id });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const push = (update) => {
    const id = updateId++;
    queue.push({ update_id: id, ...update });
    wake();
    return id;
  };
  const api = {
    base: `http://127.0.0.1:${server.address().port}`,
    sent,
    queue,
    files,
    photo: null, // bot 自己的头像的 file_id
    topics: false, // 私聊话题开没开
    /** 主人发文件：每个 { photo | document, name, data }，几个就是一个相册。 */
    sendFiles(list, { caption, topic } = {}) {
      const album = list.length > 1 ? { media_group_id: `g${updateId}` } : {};
      return list.map(({ name, data, about }, i) => {
        const id = `f${updateId}`;
        files.set(id, data);
        const what = name ? { document: { file_id: id, file_name: name, file_size: data.length } } : { photo: [{ file_id: "small", file_size: 1 }, { file_id: id, file_size: data.length }] };
        return push({ message: { message_id: 10_000 + updateId, date: 1_700_000_000, from: { id: 7, is_bot: false, first_name: "用户7" }, chat: { id: 7, type: "private" }, ...what, ...album, caption: about ?? (i ? undefined : caption), ...(topic ? { message_thread_id: topic } : {}) } });
      });
    },
    push,
    say: (text, { from = 7, chat, reply, quoted, topic } = {}) =>
      push({ message: { message_id: 10_000 + updateId, date: 1_700_000_000, from: { id: from, is_bot: false, first_name: `用户${from}` }, chat: chat ?? { id: from, type: "private" }, text, ...(topic ? { message_thread_id: topic } : {}), ...(reply ? { reply_to_message: { message_id: reply, ...(quoted === undefined ? {} : { from: { id: 1, is_bot: true }, text: quoted || undefined }) } } : {}) } }),
    press: (message, label, { from = 7 } = {}) => {
      const markup = typeof message.reply_markup === "string" ? JSON.parse(message.reply_markup) : message.reply_markup;
      const button = markup.inline_keyboard.flat().find((b) => b.text.includes(label));
      if (!button) throw new Error(`没有“${label}”按钮，只有：${markup.inline_keyboard.flat().map((b) => b.text)}`);
      return push({ callback_query: { id: `cb${updateId}`, from: { id: from }, message: { message_id: message.message_id, chat: { id: from }, ...(message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}) }, data: button.callback_data } });
    },
    text: (e) => e.rich_message?.markdown ?? e.text ?? "",
    async waitFor(test, ms = Number(process.env.T3X_TEST_WAIT || 5000), what = "消息") {
      const end = Date.now() + ms;
      for (;;) {
        const hit = sent.find(test);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`等不到${what}。已收到：\n${sent.map((e) => `- ${e.method}: ${api.text(e).slice(0, 160)}`).join("\n")}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))),
  };
  return api;
}
