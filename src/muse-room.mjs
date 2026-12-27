// Muse 来问项目的事：开一段锁住的会话，看一份拷贝，回答给它；它在等主人时，提醒主人过去。
import { existsSync, readdirSync, rmSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { AUTO } from "./github.mjs";
import { copyProject, lockDown } from "./groups.mjs";
import { MUSE_RULES } from "./muse.mjs";
import { inert, line } from "./prompts.mjs";
import { ENDED, lastReply } from "./reports.mjs";
import { forPublic } from "./telegram.mjs";

/** `bot` 是 bot 的名字；`shared()` 是主人选了给 Muse 看的项目 id；`stray` 见 bot.mjs。 */
export function createMuseRoom({ room, bot, state, log, link, threads, allowed, usable, shared, routines, groups, projectAt, openAside, asideOf, stray, later, leaving }) {
  /** 开放给 Muse 看的项目：名字 -> 文件夹。名字也是拷贝的文件夹名，所以去掉怪字符，也不能只差大小写。取消了授权的跟着不开放。 */
  function folders(ids) {
    const found = {};
    const used = new Set(["claude.md"]); // 那里放着给会话看的规则
    for (const p of allowed().filter((p) => ids.includes(p.id))) {
      const name = p.title.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[._-]+/, "").slice(0, 60) || "project";
      let at = name;
      for (let n = 2; used.has(at.toLowerCase()); n++) at = `${name}-${n}`;
      used.add(at.toLowerCase());
      found[at] = p.workspaceRoot;
    }
    return found;
  }

  const asked = new Map(); // Muse 问过的：编号 -> { name, folder }。主人关掉任何一个项目就全部作废：会话看得到所有拷贝，回答里可能有刚关掉的那个。重启后也没有了，它再问一次就是
  const opened = ({ name, folder }) => folders(shared())[name] === folder;
  const valid = (id, q) => q !== undefined && asked.get(id) === q && opened(q);
  const copied = new Map(); // 给 Muse 看的项目，拷贝是从哪拷的、哪一版：名字 -> { folder, version }
  let copying = Promise.resolve();
  const inRoom = (work) => (copying = copying.catch(() => {}).then(work)); // 一件一件来，不同时动那个文件夹
  /** 不再开放的、换了文件夹的，拷贝删掉。大文件夹本身留着：里面可能还有没答完的会话。 */
  function tidy() {
    rmSync(`${room}.new`, { recursive: true, force: true }); // 拷到一半的
    if (!existsSync(room)) return;
    for (const d of readdirSync(room, { withFileTypes: true })) if (d.isDirectory() && d.name !== ".claude" && !(copied.has(d.name) && opened({ name: d.name, ...copied.get(d.name) }))) rmSync(join(room, d.name), { recursive: true, force: true }), copied.delete(d.name);
  }
  function changed(fewer) {
    if (fewer) asked.clear();
    inRoom(tidy).catch((e) => log(`给 Muse 看的拷贝没删掉：${e.message}`));
  }

  /** Muse 来问一个项目的事：和群里问的一样，只给看一份拷贝，只剩读文件的工具。 */
  // shortcut: 拷贝是共用的，项目有新提交时，正在看的那段可能读到一半换了；真遇到了再一问一份
  async function ask(id, folder, name, question) {
    const key = `${AUTO}muse:${id}`;
    const q = { name, folder };
    asked.set(id, q);
    const still = () => !leaving() && valid(id, q);
    if (link.error) throw new Error("主人的 T3 没连上，稍后再试");
    try {
      if (!routines.count(key)) throw new Error("今天的次数用完了，请主人调高上限或明天再问");
      await inRoom(async () => {
        if (!still()) return;
        await lockDown(room, MUSE_RULES);
        tidy();
        copied.set(name, { folder, version: await copyProject(folder, join(room, name), copied.get(name)?.version) });
      });
      const prepare = async () => ({ selection: await groups.claude(), where: { projectId: await projectAt(room, `Muse 来问的${bot ? ` · ${bot}` : ""}`), runtimeMode: "approval-required" } });
      if (!(await openAside(`Muse 问项目“${name}”（在 ${name}/ 里）：\n\n${question}`, key, `Muse 问：${line(question, 50)}`, still, prepare))) throw new Error("没能开始，稍后再试");
    } catch (e) {
      routines.giveBack(key);
      throw e;
    }
  }

  /** 给 Muse 的回答；还在看是 null。 */
  async function answer(id) {
    const key = `${AUTO}muse:${id}`;
    const thread = asideOf(key);
    if (link.error) return null; // 还没收到会话清单，不能说没有
    const q = asked.get(id);
    const gone = () => new Error("没有这个编号，或者项目不再开放了；还开放的可以重新问");
    if (!valid(id, q) || !threads.has(thread)) throw gone();
    const p = await link.read(thread, ["runs", "messages"]);
    const run = p.runs.find((r) => r.userMessageId === key);
    if (!run || !ENDED.has(run.status)) return null;
    if (await stray(thread, run.id)) throw new Error("这个问题没法回答");
    const said = run.status === "completed" && forPublic(lastReply(p, run).replaceAll(`${await realpath(room)}${sep}`, "").replaceAll(`${room}${sep}`, ""));
    if (!valid(id, q)) throw gone(); // 读会话的时候主人可能关掉了
    if (!said) throw new Error("没能答出来，可以换个问法再问");
    return said;
  }

  /** Muse 停下来等主人：在这边答不了，只能提醒主人过去。 */
  // shortcut: 不知道是哪段对话交的，发到主人最近聊的那段；常有几段同时交活时，再让 ./muse 记下是哪段
  function waits({ text, confirm }) {
    const [at] = Object.keys(state.homes).filter((id) => usable(threads.get(id)) && !state.routines[id] && !state.handed[id]).sort((a, b) => String(threads.get(b).updatedAt).localeCompare(String(threads.get(a).updatedAt)));
    later(`⏳ **Muse 在等你确认**\n\n${inert(line(confirm, 300))}\n\n交给它的事：${inert(line(text, 100))}\n\n请到 Muse 里批准或回答，在这里回复它收不到。`, at);
  }

  return { folders, ask, answer, waits, changed, settled: () => copying };
}
