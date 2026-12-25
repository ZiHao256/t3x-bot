// 收发图片和文件：主人发来的存进 bot 的文件夹，路径告诉 agent；agent 要发给主人的，只能从它能碰的文件夹里拿。
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MB = 1 << 20;
const GET_MAX = 20 * MB; // Telegram 只让 bot 下载这么大的
const SEND_MAX = 50 * MB;
const PHOTO_MAX = 10 * MB; // T3 收图片、Telegram 发照片都是这个上限
const IMAGE = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const AT_ONCE = 10; // 一条回答最多带几个
// 路径就看得出是密钥、数据库的不发：Telegram 的服务器看得到内容
export const SECRET = /(^|[\\/])(\.env(\.[^\\/]*)?|\.ssh|\.git|\.aws|\.gnupg|id_(rsa|ed25519|ecdsa)[^\\/]*|credentials[^\\/]*|[^\\/]*\.(pem|key|p12|pfx|sqlite3?|db))($|[\\/])/i;

/** 这条消息带的文件；没有就是 undefined。 */
export function fileIn(m) {
  const photo = m.photo?.at(-1); // 最后一个最大
  if (photo) return { id: photo.file_id, size: photo.file_size, name: "图片.jpg" };
  const f = m.document ?? m.video ?? m.audio ?? m.voice ?? m.animation ?? m.video_note;
  return f && { id: f.file_id, size: f.file_size, name: f.file_name ?? (m.voice ? "语音.ogg" : m.audio ? "音频.mp3" : m.document ? "文件" : "视频.mp4") };
}

const safeName = (name) => basename(name).replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^\.+/, "").slice(-80) || "文件";

/** 存进 `home/files/`；同一条消息重来时是同一个文件名（`id`）。返回路径，图片另带上能直接给 agent 看的内容。 */
export async function receive(telegram, home, file, id) {
  if (file.size > GET_MAX) throw new Error(`“${file.name}”超过 20 MB，收不了。可以放到电脑上，再告诉我在哪。`);
  const data = await telegram.download(file.id);
  const dir = join(home, "files");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}-${safeName(file.name)}`);
  writeFileSync(path, data, { mode: 0o600 });
  const mimeType = IMAGE[extname(path).toLowerCase()];
  const image = mimeType && data.length <= PHOTO_MAX ? { type: "image", name: basename(path), mimeType, sizeBytes: data.length, dataUrl: `data:${mimeType};base64,${data.toString("base64")}` } : null;
  return { path, image };
}

/** 回答里写成 `![说明](本机路径)` 的，挑出能发的；`roots` 是允许的文件夹。返回要发的，和不能发的原因。 */
export function outgoing(markdown, roots) {
  const real = roots.filter((r) => r && existsSync(r)).map((r) => realpathSync(r) + sep);
  const send = [];
  const refused = [];
  const seen = new Set();
  for (const [, caption, raw] of markdown.matchAll(/!\[([^\]\n]*)\]\(<?((?:\/|[A-Za-z]:\\|file:\/\/)[^)>\n]*)>?\)/g)) {
    const no = (why) => refused.push(`${basename(raw)}：${why}`);
    let path;
    try {
      path = realpathSync(raw.startsWith("file://") ? fileURLToPath(raw) : existsSync(raw) ? raw : decodeURI(raw)); // 快捷方式指到哪就算哪
    } catch {
      no("找不到");
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const info = statSync(path);
    if (!real.some((r) => path.startsWith(r))) no("不在能碰的文件夹里");
    else if (SECRET.test(path)) no("像是密钥或数据库，不发");
    else if (!info.isFile() || !info.size) no("不是文件，或者是空的");
    else if (info.size > SEND_MAX) no("超过 50 MB");
    else if (send.length >= AT_ONCE) no(`一次最多发 ${AT_ONCE} 个`);
    else send.push({ path, caption: caption === basename(path) ? "" : caption.slice(0, 1000), photo: info.size <= PHOTO_MAX && [".png", ".jpg", ".jpeg", ".webp"].includes(extname(path).toLowerCase()) });
  }
  return { send, refused };
}

export const asUpload = ({ path }) => new File([readFileSync(path)], basename(path));
