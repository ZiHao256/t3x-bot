// 扩展的后台脚本。宿主只加载这一个文件，所以它有三个身份：在 T3 后台里负责启动和看管，另起的进程里是 bot（每个 bot 一个进程），agent 运行 ./google、./muse 时是那个命令。
import { fork } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runChild } from "./child.mjs";
import { runGoogle } from "./google.mjs";
import { runMuse } from "./muse.mjs";
import { openStore, readPeers, writePeers } from "./store.mjs";
import { defaultT3Home } from "./t3-client.mjs";

const CALLS = ["status", "setToken", "removeToken", "pair", "addProjects", "removeProject", "setAccess", "setModel", "setAvatar", "appAvatar", "setHookBase", "setGoogle", "removeGoogle", "setWatch", "setMuse", "removeMuse", "shareWithMuse", "museSetup", "setMachines", "setTask", "setLimits", "newChat", "models"];

/** 起一个 bot 进程并看着它：退了就重启。`env` 说它用哪个文件夹；概况变了就叫一声 `changed()`。 */
function watch(t3x, env, changed) {
  let child = null;
  let stopped = false;
  let wait = 1000;
  let timer = null;
  let lastError = null;
  let nextId = 0;
  let overview = null;
  const waiting = new Map();
  let ready = Promise.withResolvers();
  let gone = Promise.withResolvers();

  function start() {
    gone = Promise.withResolvers();
    const startedAt = Date.now();
    child = fork(fileURLToPath(import.meta.url), [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", T3X_BOT: "1", ...env }, execArgv: ["--disable-warning=ExperimentalWarning"], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    for (const out of [child.stdout, child.stderr]) out.setEncoding("utf8").on("data", (text) => {
      lastError = text.trim().slice(-300) || lastError;
      t3x.log(text.trimEnd());
    });
    child.on("message", ({ ready: up, overview: next, id, ok, result, error }) => {
      if (up) return ready.resolve();
      if (next) return (overview = next), changed();
      const w = waiting.get(id);
      waiting.delete(id);
      ok ? w?.resolve(result) : w?.reject(new Error(error));
    });
    child.on("error", (e) => (lastError = e.message));
    const me = child;
    const ended = (code) => {
      if (child !== me) return;
      child = null;
      gone.resolve();
      ready = Promise.withResolvers();
      for (const w of waiting.values()) w.reject(new Error("bot 进程退出了，正在重新启动"));
      waiting.clear();
      if (stopped) return;
      overview = { ...overview, state: "error", error: "bot 进程已退出，正在重新启动" };
      changed();
      wait = Date.now() - startedAt > 60_000 ? 1000 : Math.min(wait * 2, 60_000);
      t3x.log(`bot 进程退出（${code}），${wait / 1000} 秒后重启`);
      timer = setTimeout(start, wait);
    };
    child.once("exit", ended); // 主动断开过的，Node 不一定会给 close
    child.once("close", ended); // 没起来的只有 close
  }

  async function call(name, data) {
    const late = new Promise((_, reject) => setTimeout(() => reject(new Error(`bot 还没启动好${lastError ? `：${lastError}` : ""}`)), 15_000).unref());
    await Promise.race([ready.promise, late]);
    if (!child?.connected) throw new Error("bot 进程刚退出，稍等再试");
    const id = ++nextId;
    const reply = Promise.withResolvers();
    waiting.set(id, reply);
    child.send({ id, name, data });
    return reply.promise;
  }

  start();
  return {
    call,
    /** 还没起来时是 null。 */
    overview: () => overview,
    /** 让它收尾退出；返回它真的退了的时候。 */
    stop() {
      stopped = true;
      clearTimeout(timer);
      if (!child) return Promise.resolve();
      if (child.connected) child.disconnect(); // 它收到后自己收尾退出
      return gone.promise;
    },
  };
}

export function activate(t3x) {
  // 第一个 bot 直接在 t3x-bot/ 里，后加的每个一个文件夹，名字就是主人起的
  const shared = join(defaultT3Home(), "t3x-bot");
  const root = join(shared, "bots");
  const bots = new Map();
  const overviews = () => [...bots].map(([bot, b]) => ({ bot, ...b.overview() }));
  const changed = () => t3x.emit("overview"); // 只说变了，界面自己来取：整份可能超过一个事件的上限
  const open = (name) => bots.set(name, watch(t3x, name ? { T3X_BOT_DIR: join(root, name) } : {}, changed));
  open("");
  if (existsSync(root)) for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith(".")) open(d.name);

  const ask = async (bot, name, data) => {
    if (!bots.has(bot)) throw new Error("没有这个 bot");
    return { ...(await bots.get(bot).call(name, data)), bot, bots: [...bots.keys()] };
  };
  t3x.handle("overview", overviews);
  for (const name of CALLS) t3x.handle(name, ({ bot = "", data } = {}) => ask(bot, name, data));
  /** 交活的清单变了：每个 bot 都要知道。没起来的，起来时自己会看。 */
  const tellAll = () => Promise.allSettled([...bots.values()].map((b) => b.call("peersChanged")));
  t3x.handle("setPeers", async ({ bot = "", data } = {}) => {
    if (!bots.has(bot)) throw new Error("没有这个 bot");
    mkdirSync(shared, { recursive: true, mode: 0o700 });
    writePeers(shared, { ...readPeers(shared), [bot]: [...new Set(data)].filter((x) => x !== bot && bots.has(x)) });
    await tellAll();
    return ask(bot, "status");
  });
  t3x.handle("addBot", ({ data } = {}) => {
    const name = String(data ?? "").trim();
    if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,29}$/u.test(name)) throw new Error("名字用文字和数字，最多 30 个字");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    // 移除过的名字也不能再用：T3 里的项目按文件夹认，会把上一个的对话、定时任务和 webhook 接过来。“第一个 bot”是设置页给第一个的名字
    const used = ["第一个 bot", ...readdirSync(root).map((x) => x.replace(/^\.removed-\d+-/, ""))];
    if (used.some((x) => x.toLowerCase() === name.toLowerCase())) throw new Error("这个名字用过了，换一个");
    mkdirSync(join(root, name), { mode: 0o700 });
    open(name);
    changed();
    return ask(name, "status");
  });
  const removing = new Map(); // bot -> 正在进行的移除：再点一次，等的是同一次
  t3x.handle("removeBot", ({ bot } = {}) => {
    if (!bot || !bots.has(bot)) throw new Error("这个 bot 不能移除");
    if (!removing.has(bot)) {
      const job = remove(bot).finally(() => removing.delete(bot));
      job.catch((e) => t3x.log(`移除“${bot}”失败：${e.message}`)); // 界面可能已经不等了
      removing.set(bot, job);
    }
    const slow = new Promise((_, reject) => setTimeout(() => reject(new Error("仍在移除，正在等待任务停止。完成后会自动从列表中消失。")), 40_000).unref()); // 宿主最多等 50 秒，超时会让人以为没在做了
    return Promise.race([removing.get(bot), slow]);
  });
  async function remove(bot) {
    await bots.get(bot).call("retire"); // 没停成就不移除
    await bots.get(bot).stop();
    try {
      renameSync(join(root, bot), join(root, `.removed-${Date.now()}-${bot}`)); // 说明和记忆留着，后悔了还能找回来
    } catch (e) {
      open(bot); // 还在列表里，能再移除一次
      changed();
      throw new Error(`任务已停止、Token 已清除，但文件夹归档失败：${e.message}`, { cause: e });
    }
    bots.delete(bot);
    changed();
    await tellAll();
    return ask("", "status");
  }
  return () => {
    for (const b of bots.values()) b.stop();
  };
}

if (process.env.T3X_BOT === "1") await runChild();
if (["google", "muse"].includes(process.env.T3X_BOT)) {
  const dir = process.env.T3X_BOT_DIR;
  const args = process.argv.slice(2);
  try {
    console.log(await (process.env.T3X_BOT === "muse" ? runMuse(args, dir) : runGoogle(args, openStore(dir).state.google)));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
