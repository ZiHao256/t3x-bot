// 只读看 Gmail 和日历；几个 bot 分工。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "node:tls";
import { eventsIn } from "../src/calendar.mjs";
import { agenda, checkAccount, newMail, readCalendar, readMail, runGoogle, searchMail } from "../src/google.mjs";
import { activate } from "../src/index.mjs";
import { mailText, unword } from "../src/mime.mjs";
import { TOKEN, cleanups, setup, until } from "./helpers.mjs";

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "t3x-g-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const crlf = (s) => s.replace(/\n/g, "\r\n");
const MAIL = crlf(`From: =?UTF-8?B?${Buffer.from("小王").toString("base64")}?= <w@x.com>
To: me@gmail.com
Subject: =?gbk?Q?=B2=E2=CA=D4?=
Date: Fri, 25 Dec 2026 09:00:00 +0800
Content-Type: multipart/mixed; boundary="A"

--A
Content-Type: multipart/alternative; boundary="B"

--B
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

=E4=BD=A0=E5=A5=BD=
=EF=BC=8C=E8=A7=81=E9=9D=A2

--B
Content-Type: text/html

<p>网页版</p>
--B--
--A
Content-Type: application/pdf; name="a.pdf"
Content-Disposition: attachment; filename="合同.pdf"
Content-Transfer-Encoding: base64

AAAA
--A--
`);

/** 假的 Gmail：记下收到的每条命令；回应故意切成小块发。 */
async function fakeGmail({ next = 13, all = '"[Gmail]/&YkBnCZCuTvY-"', body = MAIL } = {}) {
  const dir = temp();
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k"), "-out", join(dir, "c"), "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "pipe" });
  const cert = readFileSync(join(dir, "c"));
  const seen = [];
  const server = createServer({ key: readFileSync(join(dir, "k")), cert }, (s) => {
    s.on("error", () => {});
    const send = (text) => { const b = Buffer.from(crlf(text)); for (let i = 0; i < b.length; i += 700) s.write(b.subarray(i, i + 700)); };
    send("* OK hi\n");
    let wait = null;
    s.on("data", (d) => {
      const line = d.toString("utf8").trim();
      if (wait) return seen.push(line), send(`* SEARCH ${line.includes("没有") ? "" : "3 12 7"}\n${wait} OK\n`), (wait = null);
      seen.push(line);
      const [tag, ...rest] = line.split(" ");
      const c = rest.join(" ");
      if (c.startsWith("LOGIN")) return send(c.includes('"goodpassword"') ? `${tag} OK\n` : `${tag} NO bad\n`);
      if (c.startsWith("EXAMINE")) return send(`* OK [UIDVALIDITY 5] ok\n* OK [UIDNEXT ${next}] ok\n${tag} OK\n`);
      if (c.startsWith("LIST")) return send(`* LIST (\\HasNoChildren) "/" "INBOX"\n* LIST (\\All \\HasNoChildren) "/" ${all}\n${tag} OK\n`);
      if (c.includes("X-GM-RAW")) return (wait = tag), send("+ go\n");
      if (c.includes("HEADER.FIELDS")) {
        const h = (n) => crlf(`From: a${n}@x.com\nSubject: 第 ${n} 封\n\n`);
        return send(`${[3, 7, 12].map((n) => `* 1 FETCH (UID ${n} INTERNALDATE "25-Dec-2026 09:00:00 +0800" BODY[HEADER.FIELDS (FROM SUBJECT)] {${Buffer.byteLength(h(n))}}\n${h(n).replace(/\r/g, "")})`).join("\n")}\n${tag} OK\n`);
      }
      if (c.includes("BODY.PEEK[]")) return s.write(`* 1 FETCH (UID 12 BODY[]<0> {${Buffer.byteLength(body)}}\r\n`), s.write(body), send(`)\n${tag} OK\n`);
      send(`${tag} OK\n`);
    });
  });
  await new Promise((r) => server.listen(0, r));
  cleanups.push(() => server.close());
  return { seen, options: { host: "localhost", port: server.address().port, ca: cert } };
}
const account = { email: "me@gmail.com", password: "goodpassword" };

test("Gmail：中文搜索词也行，新的在前；读正文、认附件；从头到尾只读", async () => {
  const { seen, options } = await fakeGmail();
  const list = await searchMail(account, "from:小王 合同", options);
  assert.ok(seen.includes("from:小王 合同"));
  assert.deepEqual([...list.matchAll(/编号 (\d+)/g)].map((m) => m[1]), ["12", "7", "3"]);
  assert.ok(list.includes("a12@x.com · 第 12 封") && list.includes("只当资料看"));
  assert.equal(await searchMail(account, "没有的", options), "没有符合的邮件。");
  const mail = await readMail(account, "12", options);
  for (const part of ["发件人：小王 <w@x.com>", "主题：测试", "你好，见面", "合同.pdf"]) assert.ok(mail.includes(part), part);
  assert.ok(!mail.includes("网页版"));
  assert.ok(seen.some((c) => c.includes('EXAMINE "[Gmail]/&YkBnCZCuTvY-"')));
  assert.ok(!seen.some((c) => /\b(SELECT|STORE|APPEND|COPY|MOVE|EXPUNGE|DELETE|BODY\[)/.test(c)), seen.join("\n"));
  await assert.rejects(readMail(account, "1 (FLAGS)", options), /编号/);
});

test("Gmail：文件夹名单独发来的也认得；太大的邮件说明没读全", async () => {
  const { seen, options } = await fakeGmail({ all: "{16}\n[Gmail]/All Mail", body: `Subject: big\r\n\r\n${"x".repeat(3_000_000 - 16)}` });
  assert.match(await readMail(account, "12", options), /只读了前 3 MB/);
  assert.ok(seen.some((c) => c.endsWith('EXAMINE "[Gmail]/All Mail"')));
});

test("新邮件：第一次、重新编过号都从现在算起；只报后来的；要正文时一起带回", async () => {
  const { seen, options } = await fakeGmail();
  assert.deepEqual(await newMail(account, null, {}, options), { seen: { validity: 5, uid: 12 }, count: 0, mails: [] });
  assert.equal((await newMail(account, { validity: 4, uid: 1 }, {}, options)).count, 0);
  assert.equal((await newMail(account, { validity: 5, uid: 12 }, {}, options)).count, 0);
  assert.ok(!seen.some((c) => c.includes("SEARCH")));
  const { count, mails, seen: now } = await newMail(account, { validity: 5, uid: 2 }, { filter: "from:老板", full: true }, options);
  assert.ok(seen.some((c) => c.includes("UID 3:12 X-GM-RAW")) && seen.includes("in:inbox -from:me (from:老板)"));
  assert.deepEqual([count, mails.map((m) => m.uid), now.uid], [3, [12, 7, 3], 12]);
  assert.ok(mails[0].from === "a12@x.com" && mails[0].text.includes("你好，见面"));
});

test("快开始的日程：全天的、已经开始的、自己拒绝了的不算", async () => {
  const at = (h) => `202612${h}`;
  const event = (title, start, extra = "") => `BEGIN:VEVENT\nUID:${title}\nSUMMARY:${title}\nDTSTART${start}\n${extra}END:VEVENT\n`;
  const ics = `BEGIN:VCALENDAR\n${event("全天", ";VALUE=DATE:20261225")}${event("开始了", `:${at("25T005900Z")}`)}${event("要去", `:${at("25T011000Z")}`, 'ATTENDEE;CN="别人";PARTSTAT=DECLINED:mailto:b@x.com\nATTENDEE;PARTSTAT=ACCEPTED;CN=me:mailto:me@gmail.com\n')}${event("拒绝了", `:${at("25T011500Z")}`, "ATTENDEE;CUTYPE=INDIVIDUAL;PARTSTAT=DECLINED;CN=Me:mailto:ME@gmail.com\n")}END:VCALENDAR`;
  const found = await agenda({ email: "Me@gmail.com", calendar: "x" }, new Date("2026-12-25T01:00:00Z"), new Date("2026-12-25T01:30:00Z"), { get: async () => new Response(ics) });
  assert.deepEqual(found.map((e) => e.title), ["要去"]);
});

test("填账号：先试再存；口令和日历网址不给设置页、不进说明；断开后命令也没了", async () => {
  const { options } = await fakeGmail();
  await assert.rejects(checkAccount({ ...account, password: "wrongpassword" }, options), /不认这个账号/);
  await assert.rejects(checkAccount({ ...account, calendar: "https://evil.example/a.ics" }, options), /iCal/);
  await assert.rejects(checkAccount({ email: 'a"b@x.com', password: "goodpassword" }, options), /邮箱/);
  const env = await setup({ bot: { checkGoogle: (a) => checkAccount(a, options) } });
  await assert.rejects(env.bot.actions.setGoogle({ ...account, password: "wrongpassword" }));
  assert.equal(env.state().google, null);
  const view = await env.bot.actions.setGoogle({ ...account, password: "good pass word" });
  assert.deepEqual(view.google, { email: "me@gmail.com", calendar: false, mail: "off", filter: "", before: null });
  assert.ok(!JSON.stringify(view).includes("goodpassword"));
  const home = join(env.dir, "home");
  assert.equal(statSync(join(home, "google")).mode & 0o777, 0o700);
  const all = () => readdirSync(home).map((f) => readFileSync(join(home, f), "utf8")).join("\n");
  assert.ok(all().includes("./google mail") && !all().includes("goodpassword"));
  env.bot.actions.removeGoogle();
  assert.ok(!existsSync(join(home, "google")) && !all().includes("./google mail"));
  await assert.rejects(runGoogle(["mail"], env.state().google), /还没有填/);
});

test("邮件：只有网页版时取出文字；编码不认识也不报错；一个字切在两段里也接得上", () => {
  assert.equal(mailText(Buffer.from("Content-Type: text/html; charset=utf-8\n\n<style>a{}</style><p>你好&nbsp;&#x4F60;</p><script>x</script><div>再见</div>")).text, "你好 你\n再见");
  assert.ok(mailText(Buffer.from("Content-Type: text/plain; charset=x-nope\n\nhi")).text === "hi");
  assert.equal(mailText(Buffer.from("没有头也没有正文")).text, "");
  const mixed = mailText(Buffer.from(crlf('Content-Type: multipart/mixed; boundary = "x"\n\n--x\nContent-Type: multipart/alternative; boundary=y\n\n--y\nContent-Type: text/html\n\n<p>正文</p>\n--y--\n尾注\n--x\nContent-Disposition: attachment; filename="old.pdf"; filename*=utf-8\'\'%E5%90%88%E5%90%8C=20.pdf\n\nA\n--x\nContent-Type: image/png\n\nA\n--x--\n再来一句')));
  assert.deepEqual(mixed, { text: "正文", files: ["合同=20.pdf", "没有名字的附件"] });
  assert.deepEqual(mailText(Buffer.from(crlf('Content-Type: multipart/mixed; boundary=x\n\n--x\n\n正文\n--x\nContent-Type: multipart/mixed; boundary=y; name="转发.eml"\nContent-Disposition: attachment\n\n--y\n\n附件里的话\n--y--\n--x--'))), { text: "正文", files: ["转发.eml"] });
  const b = Buffer.from("你好");
  assert.equal(unword(`=?utf-8?B?${b.subarray(0, 4).toString("base64")}?= =?utf-8?B?${b.subarray(4).toString("base64")}?=`), "你好");
});

const ics = (...events) => crlf(`BEGIN:VCALENDAR\n${events.map((e) => `BEGIN:VEVENT\n${e}\nEND:VEVENT`).join("\n")}\nEND:VCALENDAR\n`);
const span = (a, b) => [new Date(a), new Date(b)];
const found = (text, a, b) => eventsIn(text, ...span(a, b)).events.map((e) => `${e.start.toISOString().slice(0, 16)} ${e.title}`);

test("日历：重复的展开，改期的、取消的、截止和次数都算对", () => {
  const weekly = "UID:w\nSUMMARY:周会\\, 全员\nDTSTART;TZID=Asia/Shanghai:20261207T100000\nDTEND;TZID=Asia/Shanghai:20261207T110000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE\nEXDATE;TZID=Asia/Shanghai:20261209T100000";
  const moved = "UID:w\nSUMMARY:周会改期\nRECURRENCE-ID;TZID=Asia/Shanghai:20261214T100000\nDTSTART;TZID=Asia/Shanghai:20261215T150000\nDTEND;TZID=Asia/Shanghai:20261215T160000";
  const gone = "UID:w\nSTATUS:CANCELLED\nRECURRENCE-ID;TZID=Asia/Shanghai:20261216T100000\nDTSTART;TZID=Asia/Shanghai:20261216T100000";
  assert.deepEqual(found(ics(weekly, moved, gone), "2026-12-07T00:00:00Z", "2026-12-23T00:00:00Z"), ["2026-12-07T02:00 周会, 全员", "2026-12-15T07:00 周会改期", "2026-12-21T02:00 周会, 全员"]);
  const rule = (r, start = "20260131T000000Z") => found(ics(`UID:x\nSUMMARY:x\nDTSTART:${start}\nRRULE:${r}`), "2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z").map((x) => x.slice(0, 10));
  assert.deepEqual(rule("FREQ=DAILY;INTERVAL=2;COUNT=3"), ["2026-01-31", "2026-02-02", "2026-02-04"]);
  assert.deepEqual(rule("FREQ=MONTHLY;UNTIL=20260601T000000Z"), ["2026-01-31", "2026-03-31", "2026-05-31"]); // 没有 31 号的月份跳过
  assert.deepEqual(rule("FREQ=MONTHLY;BYDAY=2TU;COUNT=3", "20260113T000000Z"), ["2026-01-13", "2026-02-10", "2026-03-10"]);
  assert.deepEqual(rule("FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", "20260130T000000Z"), ["2026-01-30", "2026-02-27", "2026-03-27"]);
  assert.deepEqual(rule("FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3"), ["2026-01-31", "2026-02-28", "2026-03-31"]);
  assert.deepEqual(rule("FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,SU;COUNT=4"), ["2026-01-31", "2026-02-01", "2026-02-14", "2026-02-15"]);
  assert.deepEqual(rule("FREQ=YEARLY"), ["2026-01-31"]);
  assert.deepEqual(rule("FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,SU;WKST=SU;COUNT=4", "20260110T000000Z"), ["2026-01-10", "2026-01-18", "2026-01-24", "2026-02-01"]); // 一周从周日算起
  assert.deepEqual(rule("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3", "20260130T000000Z"), ["2026-01-30", "2026-02-27", "2026-03-31"]); // 最后一个工作日
  assert.deepEqual(rule("FREQ=MONTHLY;BYMONTHDAY=-2;COUNT=3", "20260130T000000Z"), ["2026-01-30", "2026-02-27", "2026-03-30"]);
  assert.deepEqual(rule("FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13", "20260213T000000Z"), ["2026-02-13", "2026-03-13", "2026-11-13"]);
  assert.deepEqual(rule("FREQ=WEEKLY;BYDAY=MO;COUNT=2978", "19690106T090000Z").at(0), "2026-01-05"); // 1970 年以前开始的
  assert.deepEqual(rule("FREQ=YEARLY;BYMONTH=01;BYMONTHDAY=5", "20250105T000000Z"), ["2026-01-05"]);
  assert.deepEqual(rule("FREQ=YEARLY;BYMONTH=5;BYDAY=2SU", "20260510T000000Z"), ["2026-05-10"]);
});

test("日历：认不全的重复规则说出来；全天的跨夏令时不多算一天", async () => {
  const odd = ics("UID:o\nSUMMARY:怪会\nDTSTART:20260105T000000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=2,20");
  assert.deepEqual(eventsIn(odd, ...span("2026-05-01T00:00:00Z", "2026-06-01T00:00:00Z")), { events: [], unsure: ["怪会"] });
  const alarm = "UID:a\nBEGIN:VALARM\nTRIGGER:-PT5M\nSUMMARY:提醒\nEND:VALARM\nSUMMARY:在后面\nDTSTART:20260105T000000Z";
  assert.deepEqual(found(ics(alarm, "UID:b\nSUMMARY:坏的\nRECURRENCE-ID:INVALID\nDTSTART:20260106T000000Z"), "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"), ["2026-01-05T00:00 在后面", "2026-01-06T00:00 坏的"]);
  const daily = "UID:d\nSUMMARY:每天\nDTSTART:20260105T000000Z\nRRULE:FREQ=DAILY;COUNT=3";
  assert.deepEqual(found(ics(daily, "UID:d\nSTATUS:CANCELLED\nRECURRENCE-ID:20260106T000000Z"), "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z").length, 2);
  assert.deepEqual(found(ics("UID:n\nSUMMARY:夜班\nDTSTART:20260105T230000Z\nDURATION:PT2H"), "2026-01-06T00:00:00Z", "2026-01-07T00:00:00Z"), ["2026-01-05T23:00 夜班"]);
  assert.deepEqual(eventsIn(ics("UID:r\nSUMMARY:另列几天\nDTSTART:20260105T000000Z\nRDATE:20260108T000000Z"), ...span("2026-01-07T00:00:00Z", "2026-01-09T00:00:00Z")).unsure, ["另列几天"]);
  const calendar = "https://calendar.google.com/calendar/ical/me/private-abc/basic.ics";
  assert.match(await readCalendar({ calendar }, 7, { get: async () => new Response(odd), now: new Date("2026-05-01T00:00:00Z") }), /认不全.*怪会/);
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const days = ics("UID:d\nSUMMARY:d\nDTSTART;VALUE=DATE:20260307\nDTEND;VALUE=DATE:20260308\nRRULE:FREQ=DAILY;COUNT=2");
    assert.deepEqual(found(days, "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"), ["2026-03-08T05:00 d"]);
    assert.equal(found(days, "2026-03-09T04:00:00Z", "2026-03-10T04:00:00Z").length, 0);
    assert.equal(found(days.replace("COUNT=2", "UNTIL=20260308"), "2026-03-09T04:00:00Z", "2026-03-10T04:00:00Z").length, 0);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("日历：夏令时前后钟点不变；很久以前开始的也展得开；网址不出现在报错里", async () => {
  const ny = ics("UID:n\nSUMMARY:n\nDTSTART;TZID=America/New_York:20150105T090000\nRRULE:FREQ=DAILY");
  assert.deepEqual(found(ny, "2026-03-07T00:00:00Z", "2026-03-09T23:00:00Z"), ["2026-03-07T14:00 n", "2026-03-08T13:00 n", "2026-03-09T13:00 n"]);
  const calendar = "https://calendar.google.com/calendar/ical/me/private-abc/basic.ics";
  await assert.rejects(readCalendar({ calendar }, 7, { get: async () => { throw new Error(`fetch ${calendar} failed`); } }), (e) => !e.message.includes("private-abc"));
  const today = new Date();
  const day = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, "0")}${String(today.getDate()).padStart(2, "0")}`;
  const text = await readCalendar({ calendar }, 7, { get: async () => new Response(ics(`UID:d\nSUMMARY:放假\nLOCATION:家\nDTSTART;VALUE=DATE:${day}`)) });
  assert.match(text, /全天 · 放假 · 地点：家/);
});

test("几个 bot：各有各的文件夹和进程，互不影响；名字不能乱写；停不掉定时任务就不移除", async () => {
  const home = temp();
  const { fakeTelegram } = await import("./fake-telegram.mjs");
  const tg = await fakeTelegram();
  Object.assign(process.env, { T3CODE_HOME: home, T3X_TELEGRAM_API: tg.base });
  const handlers = {};
  const pushed = [];
  mkdirSync(join(home, "t3x-bot/bots/用过"), { recursive: true });
  writeFileSync(join(home, "t3x-bot/bots/用过/state.json"), JSON.stringify({ homeProjectId: "x" }));
  const stop = activate({ handle: (name, f) => (handlers[name] = f), emit: (...a) => pushed.push(a), log: () => {} });
  cleanups.push(async () => (stop(), delete process.env.T3CODE_HOME, delete process.env.T3X_TELEGRAM_API, await new Promise((r) => setTimeout(r, 500)), await tg.close()));
  const root = join(home, "t3x-bot");
  assert.deepEqual((await handlers.status({})).bots, ["", "用过"]);
  const added = await handlers.addBot({ data: "写作" });
  assert.deepEqual([added.bot, added.bots], ["写作", ["", "用过", "写作"]]);
  mkdirSync(join(root, "bots/.removed-1-旧的")); // 移除过的名字不能再用，不然会接过它的会话和 webhook
  for (const bad of ["写作", "旧的", "第一个 bot", "../x", ".x", "", "a/b"]) await assert.rejects(async () => handlers.addBot({ data: bad }));
  const set = await handlers.setToken({ bot: "写作", data: TOKEN });
  assert.equal(set.username, "demo_bot");
  assert.equal((await handlers.status({})).username, null);
  assert.ok(existsSync(join(root, "bots/写作/state.json")) && existsSync(join(root, "bot.lock")) && existsSync(join(root, "bots/写作/bot.lock")));
  // 概况：变了只通知一声，界面来取；token 不在里面
  const seen = await until(() => handlers.overview().find((x) => x.bot === "写作" && x.username), "新的概况");
  assert.deepEqual([seen.state, seen.app, handlers.overview().map((x) => x.bot)], ["error", "Telegram", ["", "用过", "写作"]]);
  assert.ok(pushed.length > 0 && pushed.every((a) => a.length === 1 && a[0] === "overview"));
  assert.ok(!JSON.stringify(handlers.overview()).includes(TOKEN));
  await assert.rejects(async () => handlers.status({ bot: "没有的" }));
  await assert.rejects(async () => handlers.removeBot({ bot: "" }));
  await assert.rejects(async () => handlers.removeBot({ bot: "用过" }), /T3/); // 看不到定时任务时不移除，免得没人管了还在跑
  chmodSync(join(root, "bots"), 0o500); // 文件夹挪不走：还留在列表里，能再来一次
  await assert.rejects(async () => handlers.removeBot({ bot: "写作" }), /归档失败/);
  chmodSync(join(root, "bots"), 0o700);
  assert.deepEqual((await handlers.status({ bot: "写作" })).bots, ["", "用过", "写作"]);
  const twice = await Promise.all([handlers.removeBot({ bot: "写作" }), handlers.removeBot({ bot: "写作" })]); // 点了两下，只移除一次；没派过活的不用等 T3
  assert.deepEqual(twice.map((x) => x.bots), [["", "用过"], ["", "用过"]]);
  const [kept] = readdirSync(join(root, "bots")).filter((x) => /^\.removed-\d+-写作$/.test(x));
  assert.equal(JSON.parse(readFileSync(join(root, "bots", kept, "state.json"), "utf8")).token, null);
  assert.ok(existsSync(join(root, "bots", kept, "home/ROLE.md")));
  await assert.rejects(async () => handlers.addBot({ data: "写作" }));
});
