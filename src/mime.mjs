// 把一封原始邮件变成能读的文字：拆开各部分，解开编码；有纯文字就用纯文字，没有就从网页版里取。
function decode(bytes, charset) {
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // 不认识的编码
  }
}
const quoted = (s) => Buffer.from(s.replace(/=\r?\n/g, "").replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1");

/** 邮件头里的 =?utf-8?B?…?= 解成原来的字。 */
export const unword = (s) =>
  s.replace(/(=\?[^?\s]+\?[bq]\?[^?]*\?=)\s+(?==\?)/gi, "$1").replace(/((?:=\?[^?\s]+\?[bq]\?[^?]*\?=)+)/gi, (all) => {
    // 一个字可能被切在相邻两段里：同一种编码的先接起来再解
    let out = "";
    let pending = null;
    const flush = () => pending && ((out += decode(Buffer.concat(pending.bytes), pending.charset)), (pending = null));
    for (const [, charset, kind, text] of all.matchAll(/=\?([^?\s*]+)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi)) {
      if (pending?.charset !== charset.toLowerCase()) flush(), (pending = { charset: charset.toLowerCase(), bytes: [] });
      pending.bytes.push(kind.toLowerCase() === "b" ? Buffer.from(text, "base64") : quoted(text.replaceAll("_", " ")));
    }
    flush();
    return out;
  }).trim();

const ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", middot: "·", copy: "©" };
const fromHtml = (html) =>
  html
    .replace(/<!--[\s\S]*?-->|<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e) => {
      const code = e[0] === "#" ? (/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : NaN;
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : (ENTITY[e.toLowerCase()] ?? all);
    });

/** `raw` 用 latin1 存着，一个字符就是一个字节。 */
function walk(raw, depth = 0) {
  const at = raw.search(/(^|\r?\n)\r?\n/); // 一开头就是空行的，是没有头的一段
  const head = (at < 0 ? raw : raw.slice(0, at)).replace(/\r?\n[ \t]+/g, " ");
  const body = at < 0 ? "" : raw.slice(at).replace(/^(\r?\n){1,2}/, "");
  const field = (name) => head.match(new RegExp(`^${name}:[ \\t]*(.*)$`, "im"))?.[1] ?? "";
  const type = field("content-type") || "text/plain";
  const param = (from, name) => {
    const find = (star) => from.match(new RegExp(`\\b${name}${star}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i"))?.slice(1).find(Boolean);
    // filename*=utf-8''%E5%90%88.pdf；旁边常常还有一个给老程序看的 filename=，以带星号的为准
    const [, charset, coded] = find("\\*")?.match(/^([^']*)'[^']*'(.*)$/) ?? [];
    return coded === undefined ? find("") : Buffer.from(decode(Buffer.from(coded.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1"), charset)).toString("latin1");
  };
  const disposition = field("content-disposition");
  const attached = /^attachment/i.test(disposition);
  const boundary = !attached && /^multipart\//i.test(type) && param(type, "boundary");
  if (boundary && depth < 10) {
    const mark = `\\r?\\n--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
    const parts = `\n${body}`.split(new RegExp(`${mark}--`))[0].split(new RegExp(`${mark}[ \\t]*(?=\\r?\\n|$)`)).slice(1).map((p) => walk(p.replace(/^\r?\n/, ""), depth + 1));
    const files = parts.flatMap((p) => p.files);
    if (!/^multipart\/alternative/i.test(type)) return { files, text: parts.map((p) => p.text).filter((t) => t.trim()).join("\n\n"), plain: true };
    return { ...(parts.find((p) => p.plain && p.text.trim()) ?? parts.findLast((p) => p.text.trim()) ?? { text: "" }), files };
  }
  const name = param(disposition, "filename") ?? param(type, "name");
  if (attached || !/^text\//i.test(type)) return { text: "", files: [name ? unword(Buffer.from(name, "latin1").toString("utf8")) : "没有名字的附件"] };
  const how = field("content-transfer-encoding").trim().toLowerCase();
  const text = decode(how === "base64" ? Buffer.from(body, "base64") : how === "quoted-printable" ? quoted(body) : Buffer.from(body, "latin1"), param(type, "charset"));
  const plain = !/^text\/html/i.test(type);
  return { files: [], plain, text: plain ? text : fromHtml(text) };
}

export function mailText(raw) {
  const { text, files } = walk(raw.toString("latin1"));
  return { files, text: text.replace(/\r/g, "").replace(/[ \t\u00a0\u200b\u200c\u034f]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() };
}
