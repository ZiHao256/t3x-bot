// Discord：对外和 telegram.mjs 是同一套接口，别处都照 Telegram 的写法调用，在这里换成 Discord 的。
// 收消息走 Discord 官方网关的长连接，不用公网地址。只收私信和 @ 它的，所以不用在开发者后台打开 Message Content Intent。
import { escapeHtml, line } from "./prompts.mjs";
import { RETRY_MS, TelegramError, forTelegram, passing, retrying, sleep, split } from "./telegram.mjs";

const INTENTS = (1 << 9) | (1 << 12); // 服务器里的消息、私信
const FILE_MAX = 10 * (1 << 20); // Discord 只收 bot 这么大的
const DAY = 86_400_000;
const NO_PREVIEW = 1 << 2;
const SILENT = 1 << 12;
const ONLY_YOU = 1 << 6;
/** 重连也没用、要主人处理的断开原因。 */
const FATAL = { 4004: "Discord 不认这个 token，请重新填", 4013: "Discord 不接受这个 bot 要收的消息种类", 4014: "Discord 不让这个 bot 收消息，请到开发者后台看它的设置" };
const PERMISSIONS = [6, 10, 11, 15, 16, 38].reduce((sum, bit) => sum + 2 ** bit, 0); // 加表情、看频道、发消息、发文件、看历史、在子区里发

/** Telegram 的 token 是“数字:字母”，Discord 的用点分成三段。 */
export const isDiscord = (token) => Boolean(token) && !token.includes(":");
export const appOf = (token) => (isDiscord(token) ? "Discord" : "Telegram");
/** 把它加进自己服务器的网址；token 的第一段就是它的 id。 */
export const inviteOf = (token) => `https://discord.com/oauth2/authorize?client_id=${Buffer.from(token.split(".")[0], "base64")}&scope=bot&permissions=${PERMISSIONS}`;

// Discord 的编号超过 JS 能记准的整数：换成“毫秒 × 4096 + 当毫秒第几个”，照样越晚越大，能当 Telegram 的 update_id 用
// shortcut: 去掉了是哪台机器编的号，两台机器同一毫秒、又编到同一个序号的两条会算成一样早，断线后可能漏补一条；真撞上了再改成按整个编号认
const EPOCH = 1_420_070_400_000n;
export const orderOf = (id) => Number((BigInt(id) >> 22n) * 4096n + (BigInt(id) & 4095n));
const justBefore = (order) => String((BigInt(Math.floor(order / 4096)) << 22n) - 1n);
export const idAt = (ms, n = 0) => String(((BigInt(ms) - EPOCH) << 22n) + BigInt(n)); // 测试用

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
/** @ 它时写的名字；只留文字、数字和下划线，别处要放进正则和编号里。 */
const handle = (name) => name.replace(/[^\p{L}\p{N}_]+/gu, "_");
const person = (u, nick) => ({ id: u.id, is_bot: Boolean(u.bot), first_name: nick || u.global_name || u.username, username: handle(u.username) });

const plain = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** 别人写的字不能变成格式；网址用尖括号包着，不生成预览。引号、方括号、反引号不算网址里的：Discord 到那就断了，后面的能变成假链接。 */
const literal = (s) => s.split(/(https?:\/\/[\x21\x23-\x3b\x3d\x3f-\x5a\x5e\x5f\x61-\x7e]+)/).map((x, i) => (i % 2 ? `<${x}>` : x.replace(/[\\`*_~|<>#[\]]/g, "\\$&"))).join("");
/** 代码块里连着的反引号会让它提前结束，后面的字就能冒充 bot 说的：中间垫一个看不见的字符。 */
const inCode = (s) => s.replace(/`(?=`)/g, "`\u200b");

/** bot 自己的消息用的几个 HTML 标签换成 Discord 的写法。 */
export function fromHtml(html) {
  const marks = { b: "**", i: "*", code: "`" };
  let out = "";
  let code = false;
  let quoteAt = -1;
  for (const part of html.split(/(<\/?(?:b|i|code|pre|blockquote)\b[^>]*>)/)) {
    const [, close, tag] = part.match(/^<(\/?)(b|i|code|pre|blockquote)\b[^>]*>$/) ?? [];
    if (!tag) out += code ? inCode(plain(part)) : literal(plain(part)).replace(out.endsWith("\n```\n") ? /^\n+/ : "", ""); // 代码块自带间距，后面不再空行
    else if (tag === "pre") out += close ? "\n```\n" : `${out && !out.endsWith("\n") ? "\n" : ""}\`\`\`\n`;
    else if (tag === "blockquote" && close) out = `${out.slice(0, quoteAt)}${out.slice(quoteAt).replace(/^/gm, "> ")}\n`;
    else if (tag === "blockquote") quoteAt = out.length;
    else out += marks[tag];
    if (tag === "pre" || tag === "code") code = !close;
  }
  return out.trim();
}

/** 按长度切开；切在代码块中间时，前一段补上结尾，后一段重新开头。 */
export function pieces(text, max) {
  let fence = "";
  return split(text, max - 60).map((part) => {
    const body = fence ? `${fence}\n${part}` : part;
    fence = "";
    for (const row of body.split("\n")) {
      const mark = row.match(/^\s*(```[^`\s]{0,40})\s*$/)?.[1];
      if (mark) fence = fence ? "" : mark;
    }
    return fence ? `${body}\n\`\`\`` : body;
  });
}

/** 一条带格式的消息：第一行放正文里，手机通知上看得到；其余放进卡片，那里放得下 6000 字，正文只有 2000。 */
export function face(html) {
  const build = (text) => {
    const [head] = text.split("\n", 1);
    const alone = head.length <= 2000 && !head.includes("```");
    const embeds = pieces(alone ? text.slice(head.length).trim() : text, 4096).map((description) => ({ description }));
    return { content: alone ? head : "", embeds };
  };
  const nice = build(fromHtml(html));
  if (nice.embeds.reduce((n, e) => n + e.description.length, 0) <= 6000) return nice;
  const text = plain(html).replaceAll("`", "ˋ");
  return build(`\`\`\`\n${text.length > 5800 ? `${text.slice(0, 5800)}…` : text}\n\`\`\``); // 加了格式就放不下的，整段照原文显示
}

/** 按钮最多 5 排、每排 5 个；再多就换成下拉框，每个 25 项。 */
// shortcut: 最多 5 个下拉框，第 126 项起不显示；真有这么多时再翻页
export function components(markup) {
  const rows = markup?.inline_keyboard ?? [];
  const flat = rows.flat();
  const row = (list) => ({ type: 1, components: list });
  if (flat.length > 25) return chunks(flat, 25).slice(0, 5).map((list, i, all) => row([{ type: 3, custom_id: `list:${i}`, placeholder: all.length > 1 ? `点这里选（${i + 1}/${all.length}）` : "点这里选", options: list.map((b) => ({ label: b.text.slice(0, 100), value: b.callback_data })) }]));
  const button = (b) => ({ type: 2, label: b.text.slice(0, 80), ...(b.url ? { style: 5, url: b.url } : { style: { success: 3, danger: 4, primary: 1 }[b.style] ?? 2, custom_id: b.callback_data }) });
  return (rows.length > 5 ? chunks(flat, 5) : rows).map((list) => row(list.map(button)));
}

export function createDiscord(token, { base = process.env.T3X_DISCORD_API || "https://discord.com/api/v10", retryMs = RETRY_MS, Socket = WebSocket, gapMs = 1000 } = {}) {
  const hide = (text) => String(text).replaceAll(token, "<token>");
  const dms = new Map(); // 用户 id -> 私信频道
  const places = new Map(); // 频道 id -> { parent 子区在哪个频道下, title }
  const presses = new Map(); // 点按钮那一下的 id -> { path 回话用的网址, heard 先应的那一声 }
  let me = null;

  async function api(http, path, body, { timeoutMs = 20_000, signal, file } = {}) {
    const headers = { authorization: `Bot ${token}`, "user-agent": "DiscordBot (t3x-bot, 1.0)" };
    let send = body && JSON.stringify(body);
    if (file) {
      send = new FormData();
      send.set("payload_json", JSON.stringify(body));
      send.set("files[0]", file, file.name);
    } else if (body) headers["content-type"] = "application/json";
    let res;
    let data;
    try {
      res = await fetch(`${base}${path}`, { method: http, headers, body: send, signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]) });
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      throw new Error(`连不上 Discord：${hide(e.cause?.code ?? e.cause?.message ?? e.message)}`);
    }
    // 找不到消息、频道时 Telegram 回 400，别处照那个判断
    if (!res.ok) throw Object.assign(new TelegramError("", { error_code: res.status === 404 ? 400 : res.status, description: data?.message }, "Discord"), { retryAfter: data?.retry_after });
    return data;
  }

  /** 私信的 chat 是用户 id，频道的前面加“-”；子区里的消息编号写成“子区/消息”，回复时才知道发到哪。 */
  async function at(chat, message = "") {
    const [id, thread] = String(message).split("/").reverse();
    if (String(chat).startsWith("-")) return { channel: thread ?? String(chat).slice(1), id };
    if (!dms.has(chat)) dms.set(chat, (await api("POST", "/users/@me/channels", { recipient_id: chat })).id);
    return { channel: dms.get(chat), id };
  }

  async function post({ chat_id, reply_parameters: reply, disable_notification }, body, options) {
    const { channel, id } = await at(chat_id, reply?.message_id);
    const flags = (body.flags ?? 0) | (disable_notification ? SILENT : 0);
    const m = await api("POST", `/channels/${channel}/messages`, { ...body, flags, allowed_mentions: { parse: [], replied_user: true }, ...(id ? { message_reference: { message_id: id, fail_if_not_exists: false } } : {}) }, options);
    return { message_id: m.id };
  }

  const upload = (params, file, options) => {
    if (file.size > FILE_MAX) throw new TelegramError("", { error_code: 400, description: "超过 10 MB，发不了" }, "Discord");
    return post(params, { content: (params.caption ?? "").slice(0, 2000) }, { ...options, file });
  };

  const METHODS = {
    async getMe() {
      const { username } = await api("GET", "/users/@me");
      return { username: handle(username) };
    },
    setMyCommands: () => true, // 命令直接打字发，不用登记
    sendMessage: (p, options) => post(p, { ...face(p.text), components: components(p.reply_markup) }, options),
    sendRichMessage: (p, options) => post(p, { content: p.rich_message.markdown, flags: NO_PREVIEW }, options),
    sendDocument: (p, options) => upload(p, p.document, options),
    sendPhoto: (p, options) => upload(p, p.photo, options),
    async editMessageText(p, options) {
      const { channel, id } = await at(p.chat_id, p.message_id);
      await api("PATCH", `/channels/${channel}/messages/${id}`, { ...face(p.text), components: components(p.reply_markup), allowed_mentions: { parse: [] } }, options);
    },
    async deleteMessage(p, options) {
      const { channel, id } = await at(p.chat_id, p.message_id);
      await api("DELETE", `/channels/${channel}/messages/${id}`, undefined, options);
    },
    async sendChatAction(p, options) {
      await api("POST", `/channels/${(await at(p.chat_id)).channel}/typing`, undefined, options);
    },
    async setMessageReaction(p, options) {
      const { channel, id } = await at(p.chat_id, p.message_id);
      await api("PUT", `/channels/${channel}/messages/${id}/reactions/${encodeURIComponent(p.reaction[0].emoji)}/@me`, undefined, options);
    },
    /** 点按钮时已经先应了一声；有话要说才另发一条，只有点的人看得见。 */
    async answerCallbackQuery({ callback_query_id: id, text }) {
      const x = presses.get(id);
      presses.delete(id);
      if (!text || !x) return;
      await x.heard; // 没应之前，Discord 不认后面的话
      await api("POST", x.path, { content: text, flags: ONLY_YOU });
    },
  };

  async function once(method, params = {}, options) {
    if (!Object.hasOwn(METHODS, method)) throw new TelegramError(method, { error_code: 400, description: "没有这个功能" }, "Discord");
    return METHODS[method](params, options);
  }
  const call = retrying(once, retryMs);

  /** 主人发来的附件，编号就是网址。 */
  async function download(url) {
    if (!/^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//.test(url)) throw new Error("文件没下载下来：不是 Discord 的网址");
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Discord 返回 ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw new Error(`文件没下载下来：${e.cause?.code ?? e.message}`);
    }
  }

  /** 它在 Discord 里的头像；没设置过是 null。 */
  async function avatar() {
    const user = await api("GET", "/users/@me");
    return user.avatar ? download(`https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`) : null;
  }

  // ---- 收消息 ----

  /** 频道叫什么、是不是子区。看不到就当成普通频道，不耽误答话。 */
  // shortcut: 频道改了名，要等 bot 重启才跟着变
  async function placeOf(channel, guild) {
    if (places.has(channel)) return places.get(channel);
    const look = (path) => api("GET", path).catch((e) => {
      if (passing(e)) throw e;
    });
    const c = await look(`/channels/${channel}`);
    const parent = [10, 11, 12].includes(c?.type) ? c.parent_id : null;
    const [top, server] = await Promise.all([parent ? look(`/channels/${parent}`) : c, look(`/guilds/${guild}`)]);
    const place = { parent, title: [server?.name, `#${top?.name ?? "频道"}`].filter(Boolean).join(" / ") };
    places.set(channel, place);
    return place;
  }

  /** 换成 Telegram 的样子；不用理的返回 null。 */
  async function toUpdate({ press, message: m }) {
    if (press) {
      const from = press.user ?? press.member.user;
      return { callback_query: { id: press.id, from: person(from), data: press.data.values?.[0] ?? press.data.custom_id, message: { message_id: press.message.id, chat: press.guild_id ? { id: `-${press.channel_id}`, type: "supergroup" } : { id: from.id, type: "private" } } } };
    }
    if (m.author.bot || m.webhook_id || ![0, 19].includes(m.type)) return null; // 别的 bot、有人进群之类
    const ref = m.referenced_message;
    if (m.guild_id && !m.mentions.some((u) => u.id === me.id) && ref?.author.id !== me.id) return null;
    const text = m.mentions.reduce((s, u) => s.replaceAll(new RegExp(`<@!?${u.id}>`, "g"), u.id === me.id ? "" : `@${u.global_name || u.username}`), m.content).trim();
    const date = Math.floor(Date.parse(m.timestamp) / 1000);
    const files = m.attachments.map((f, i) => ({ message_id: `${m.id}.${i}`, date, document: { file_id: f.url, file_name: f.filename, file_size: f.size } }));
    const common = { date, from: person(m.author, m.member?.nick), ...(files.length ? { caption: text, album: files } : { text }), ...(ref ? { reply_to_message: { message_id: ref.id, from: person(ref.author), text: ref.content } } : {}) };
    if (!m.guild_id) {
      dms.set(m.author.id, m.channel_id);
      return { message: { ...common, message_id: m.id, chat: { id: m.author.id, type: "private" } } };
    }
    const { parent, title } = await placeOf(m.channel_id, m.guild_id);
    return { message: { ...common, message_id: parent ? `${m.channel_id}/${m.id}` : m.id, called: true, chat: { id: `-${parent ?? m.channel_id}`, type: "supergroup", title } } };
  }

  /** 和网关保持连着；断了接着上次的地方继续，接不上就重新来。只有重连也没用时才返回。 */
  async function listen({ take, catchUp, onStatus, signal }) {
    let session = null; // { id, url }
    let seq = null;
    let wait = gapMs;
    let after = 0; // Discord 说过多久再来

    const connection = (url) => new Promise((done) => {
      const ws = new Socket(`${url}/?v=10&encoding=json`);
      let up = false;
      let acked = true;
      let timer = setTimeout(() => end(4000), 20_000); // 一直没打招呼
      const send = (op, d) => ws.send(JSON.stringify({ op, d }));
      const quit = () => end(1000);
      const end = (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", quit);
        ws.onmessage = ws.onclose = null; // 网断了时它可能很久以后才说断了
        if (!up) session = null; // 接不上了，下次重新来
        ws.close(signal.aborted ? 1000 : 4000); // 1000 会让 Discord 把这次的位置忘掉
        done(code);
      };
      signal.addEventListener("abort", quit, { once: true });
      ws.onclose = (e) => end(e.code);
      ws.onmessage = ({ data }) => {
        const { op, d, s, t } = JSON.parse(data);
        if (s) seq = s;
        if (op === 10) {
          const beat = () => {
            if (!acked) return end(4000); // 上一次没回音：连接其实已经断了
            acked = false;
            send(1, seq);
            timer = setTimeout(beat, d.heartbeat_interval);
          };
          clearTimeout(timer);
          timer = setTimeout(beat, d.heartbeat_interval * Math.random());
          if (session) return send(6, { token, session_id: session.id, seq });
          seq = null;
          return send(2, { token, intents: INTENTS, properties: { os: process.platform, browser: "t3x-bot", device: "t3x-bot" } });
        }
        if (op === 11) acked = true;
        else if (op === 1) send(1, seq);
        else if (op === 7) end(4000);
        else if (op === 9) (up = d === true), end(4000); // 说了还能接着的，留着位置
        else if (op === 0) {
          if (t === "READY" || t === "RESUMED") (up = true), onStatus(null);
          if (t === "READY") (session = { id: d.session_id, url: d.resume_gateway_url }), (me = d.user), catchUp();
          else if (t === "MESSAGE_CREATE") take(d.id, { message: d });
          else if (t === "INTERACTION_CREATE" && d.type === 3) {
            const heard = api("POST", `/interactions/${d.id}/${d.token}/callback`, { type: 6 }).catch(() => {}); // 3 秒内要应一声，不能排队
            presses.set(d.id, { path: `/webhooks/${d.application_id}/${d.token}`, heard });
            if (presses.size > 100) presses.delete(presses.keys().next().value);
            take(d.id, { press: d });
          }
        }
      };
    });

    while (!signal.aborted) {
      const since = Date.now();
      after = 0;
      try {
        const code = await connection(session?.url ?? (await api("GET", "/gateway/bot", undefined, { signal })).url);
        if (FATAL[code]) return onStatus(FATAL[code]);
        if (!signal.aborted) onStatus("和 Discord 断开了，正在重连");
      } catch (e) {
        if (signal.aborted) return;
        if (e.code === 401) return onStatus(FATAL[4004]);
        after = (e.retryAfter ?? 0) * 1000;
        onStatus(e.message);
      }
      // Discord 一天只让重新登录 1000 次，超了会把 token 作废：一直连不稳时要慢下来
      wait = Date.now() - since > 60_000 ? gapMs : Math.min(wait * 2, 120_000);
      await sleep(Math.max(wait, after), signal);
    }
  }

  return {
    once,
    call,
    download,
    avatar,
    /** agent 写的 Markdown 直接能用，只是一条最多 2000 字。 */
    async say(chatId, markdown, send = call) {
      const ids = [];
      for (const part of pieces(forTelegram(markdown), 2000)) ids.push((await send("sendRichMessage", { chat_id: chatId, rich_message: { markdown: part } })).message_id);
      return ids;
    },
    /** 一条条处理；`handle` 抛错时这条会再来一次。`owner()` 是主人的 id：断线太久、位置丢了，就去私信里把漏掉的补上。 */
    async poll({ offset, handle: deal, onStatus, signal, owner = () => null }) {
      const queue = [];
      const known = new Set();
      let wake = () => {};
      const take = (id, item) => {
        if (known.has(id)) return;
        known.add(id);
        if (known.size > 500) known.delete(known.values().next().value);
        queue.push({ order: orderOf(id), ...item });
        wake();
      };
      // shortcut: 断线期间只补主人私信里最近一天、最多 100 条，频道里的不补；真漏了再翻页
      let behind = 0; // 正在补几次。补完才处理新来的：不然“/new”会跑到后面那句的后面。最多等一分钟，不能让新来的一直干等；过了就不补办了（晚到的话会答错提问、停错活），只告诉主人哪几条没办
      let overdue = false; // 等过一分钟还没补上：在补上之前，重连也不再等，漏掉的都只告诉主人
      const untold = []; // 过了时间不办、还没告诉主人的：发不出去就下次再说
      const tellLate = async () => {
        const list = untold.splice(0);
        const mine = list.filter((m) => m.author.id === owner());
        offset.set(Math.max(offset.get(), orderOf(list.at(-1).id) + 1)); // 先往后挪：没说成也好过下次启动把过时的命令拿来办
        if (mine.length) await call("sendMessage", { chat_id: owner(), text: `<b>未处理的消息（${mine.length}）</b>\n以下消息在与 Discord 断开期间发送，未处理：\n${mine.map((m) => `• ${escapeHtml(line(m.content || "（文件）", 100))}`).join("\n")}\n如仍需处理，请重新发送。` }).catch((e) => {
          untold.unshift(...list);
          throw e;
        });
      };
      const catchUp = async () => {
        const from = offset.get();
        if (!from) return;
        let holding = !overdue;
        if (holding) behind += 1;
        const release = () => {
          if (!holding) return;
          holding = false;
          behind -= 1;
          queue.sort((a, b) => a.order - b.order);
          wake();
        };
        const limit = setTimeout(() => ((overdue = true), release()), 60 * gapMs);
        for (let wait = gapMs; !signal.aborted && owner(); wait = Math.min(wait * 2, 60_000)) {
          try {
            const { channel } = await at(owner());
            const missed = await api("GET", `/channels/${channel}/messages?limit=100&after=${justBefore(from)}`, undefined, { signal });
            const late = [];
            for (const m of missed.reverse()) if (orderOf(m.id) >= from && Date.now() - Date.parse(m.timestamp) < DAY && !known.has(m.id)) late.push(m);
            if (holding) for (const m of late) take(m.id, { message: m });
            else for (const m of late) known.add(m.id), untold.push(m);
            overdue = false;
            if (untold.length) await tellLate();
            onStatus(null);
            break;
          } catch (e) {
            if (signal.aborted) break;
            onStatus(`断线期间的消息没补上：${e.message}`);
            if (!passing(e)) break;
            await sleep(Math.max(wait, (e.retryAfter ?? 0) * 1000), signal);
          }
        }
        clearTimeout(limit);
        release();
      };
      signal.addEventListener("abort", () => wake(), { once: true });
      const listening = listen({ take, catchUp, onStatus, signal });
      let wait = 1000;
      while (!signal.aborted) {
        const next = behind ? undefined : queue[0];
        if (!next) {
          await new Promise((r) => (wake = r));
          continue;
        }
        try {
          const update = await toUpdate(next);
          if (update) await deal({ update_id: next.order, ...update });
          queue.splice(queue.indexOf(next), 1); // 处理的时候，前面可能插进了补上的
          offset.set(Math.max(offset.get(), next.order + 1));
          if (wait > 1000) onStatus(null);
          wait = 1000;
        } catch (e) {
          if (signal.aborted) break;
          onStatus(e.message);
          await sleep(wait, signal);
          wait = Math.min(wait * 2, 60_000);
        }
      }
      await listening;
    },
  };
}
