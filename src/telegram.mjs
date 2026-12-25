// Telegram Bot API：调用、发消息、长轮询收消息。
import { homedir } from "node:os";

export const sleep = (ms, signal) => new Promise((r) => { if (signal?.aborted) return r(); const t = setTimeout(r, ms); signal?.addEventListener("abort", () => (clearTimeout(t), r()), { once: true }); });

export class TelegramError extends Error {
  constructor(method, body, app = "Telegram") {
    super(`${[app, method].filter(Boolean).join(" ")}：${body.description ?? body.error_code}`);
    this.code = body.error_code;
  }
}

/** 等一下再试有用的：断网、限流、Telegram 自己出错。 */
export const passing = (e) => !(e instanceof TelegramError) || e.code === 429 || e.code >= 500;
export const RETRY_MS = [1000, 3000, 10_000, 30_000];

/** `once` 没成、等一下再试有用的，就再试。`still()` 每次发之前再问一次还要不要发。断网时重试：结果没收到但其实已经发出去的那条可能会重复一次，总比通知丢了好。 */
export const retrying = (once, retryMs) => async (method, params = {}, options) => {
  for (let i = 0; ; i++) {
    if (options?.still && !options.still()) throw new Error("现在不能发了");
    try {
      return await once(method, params, options);
    } catch (e) {
      if (!passing(e) || i >= retryMs.length) throw e;
      await sleep(e.retryAfter ? e.retryAfter * 1000 : retryMs[i]);
    }
  }
};

export function createTelegram(token, { base = process.env.T3X_TELEGRAM_API || "https://api.telegram.org", retryMs = RETRY_MS } = {}) {
  const hide = (text) => String(text).replaceAll(token, "<token>");

  async function once(method, params, { timeoutMs = 20_000, signal } = {}) {
    const form = Object.values(params).some((v) => v instanceof Blob);
    const init = form ? { body: new FormData() } : { headers: { "content-type": "application/json" }, body: JSON.stringify(params) };
    if (form) for (const [k, v] of Object.entries(params)) v instanceof Blob ? init.body.set(k, v, v.name) : init.body.set(k, typeof v === "string" ? v : JSON.stringify(v));
    let body;
    try {
      const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
      body = await (await fetch(`${base}/bot${token}/${method}`, { method: "POST", ...init, signal: AbortSignal.any(signals) })).json();
    } catch (e) {
      throw new Error(`连不上 Telegram：${hide(e.cause?.code ?? e.cause?.message ?? e.message)}`);
    }
    if (!body.ok) throw Object.assign(new TelegramError(method, body), { retryAfter: body.parameters?.retry_after });
    return body.result;
  }

  const call = retrying(once, retryMs);

  /** 下载主人发来的文件。网址里有 token，出错时不能带出去。 */
  async function download(fileId) {
    const { file_path: path } = await call("getFile", { file_id: fileId });
    try {
      const res = await fetch(`${base}/file/bot${token}/${path}`, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Telegram 返回 ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw new Error(`文件没下载下来：${hide(e.cause?.code ?? e.message)}`);
    }
  }

  return {
    once,
    call,
    download,
    /** 它在 Telegram 里的头像（160 像素那张）；没设置过是 null。 */
    async avatar() {
      const { photos } = await once("getUserProfilePhotos", { user_id: Number(token.split(":")[0]), limit: 1 });
      return photos.length ? download(photos[0][0].file_id) : null;
    },
    /** agent 写的 Markdown 原样交给 Telegram；它不接受时退回纯文字，内容不能丢。 */
    async say(chatId, markdown, send = call) {
      const ids = []; // 发出去的每条消息，主人回复它时要知道是哪段对话说的
      const sent = (m) => ids.push(m.message_id);
      for (const part of split(forTelegram(markdown), 30_000)) {
        try {
          sent(await send("sendRichMessage", { chat_id: chatId, rich_message: { markdown: part } }));
        } catch (e) {
          if (!(e instanceof TelegramError) || e.code !== 400) throw e;
          for (const plain of split(part, 4000)) sent(await send("sendMessage", { chat_id: chatId, text: plain, link_preview_options: { is_disabled: true } }));
        }
      }
      return ids;
    },
    /** 一次取一批，处理完一条才往后挪；`handle` 抛错时这条会再来一次。 */
    async poll({ offset, handle, onStatus, signal }) {
      let wait = 1000;
      while (!signal.aborted) {
        try {
          const get = (timeout) => once("getUpdates", { offset: offset.get(), timeout, allowed_updates: ["message", "callback_query"] }, { timeoutMs: 65_000, signal });
          let updates = await get(50);
          // 相册是一张一条消息，前几张先到了：等到不再有新的，一起处理
          // shortcut: 断网积压超过 100 条时，相册可能拆成两次交给 agent；真遇到了再跨批合并
          for (let n = 0; updates.at(-1)?.message?.media_group_id && updates.length > n; ) {
            n = updates.length;
            await sleep(800, signal);
            updates = await get(0);
          }
          onStatus(null);
          wait = 1000;
          for (const update of albums(updates)) {
            await handle(update);
            offset.set(update.update_id + 1);
            if (signal.aborted) return;
          }
        } catch (e) {
          if (signal.aborted) return;
          onStatus(e.code === 409 ? "另一个程序也在用这个 Telegram bot 收消息，停掉它才能继续" : e.code === 401 ? "Telegram 不认这个 token，请重新填" : e.message);
          await sleep(e.code === 401 || e.code === 409 ? 30_000 : wait, signal);
          wait = Math.min(wait * 2, 60_000);
        }
      }
    },
  };
}

/** 同一个相册的几条合成一条，`album` 里是全部；处理完一起往后挪。 */
function albums(updates) {
  const out = [];
  for (const u of updates) {
    const last = out.at(-1)?.message;
    const m = u.message;
    if (m?.media_group_id && last?.media_group_id === m.media_group_id) out[out.length - 1] = { update_id: u.update_id, message: { ...last, caption: [last.caption, m.caption].filter(Boolean).join("\n"), album: [...last.album, m] } };
    else out.push(m?.media_group_id ? { ...u, message: { ...m, album: [m] } } : u);
  }
  return out;
}

/** 手机上打不开的链接（会话、本机文件）只留文字；图片改成普通链接，不让 Telegram 自动去抓；不许 agent 的文字里带出按钮。 */
export function forTelegram(markdown) {
  return markdown
    .replace(/!?\[([^\]\n]*)\]\((?!https?:|mailto:)[^)\n]*\)/g, "$1")
    .replace(/!\[/g, "[")
    .replace(/<(?=\/?(tg-|img|video|audio))/gi, "&lt;");
}

/** 给别人看的（群里、GitHub 上）：再抹掉这台电脑的主文件夹和邮箱。 */
export const forPublic = (markdown) => forTelegram(markdown).replaceAll(homedir(), "~").replace(/[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}\b/gi, "（邮箱已隐去）");

/** 按长度切开，尽量在换行处断。 */
export function split(text, max) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > max) {
    const nl = rest.lastIndexOf("\n", max);
    let at = nl > max / 2 ? nl : max;
    if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at -= 1; // 别把一个表情切成两半
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\s*\n/, ""); // 下一行开头的缩进要留着
  }
  if (rest) parts.push(rest);
  return parts;
}
