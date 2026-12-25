// bot 进程的入口：由扩展另起（IPC 传设置页的调用），或者在 VPS 上直接 `T3X_BOT=1 node server.mjs`。
import { mkdirSync } from "node:fs";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createBot } from "./bot.mjs";
import { createDiscord, isDiscord } from "./discord.mjs";
import { openStore } from "./store.mjs";
import { defaultT3Home, t3Cli } from "./t3-client.mjs";
import { createTelegram } from "./telegram.mjs";

/** 升级时新旧进程会短暂并存：同一个 bot 只能一个在跑，等旧的退了再开始。锁由系统管着，进程怎么死都会放开。 */
let lock; // 要一直拿着：没人引用时会被回收，锁就悄悄放开了
async function takeLock(file) {
  lock = new DatabaseSync(file);
  for (;;) {
    try {
      return lock.exec("BEGIN EXCLUSIVE");
    } catch (e) {
      if (!/locked/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

export async function runChild() {
  const t3Home = defaultT3Home();
  const root = join(t3Home, "t3x-bot"); // 第一个 bot 就在这里，后加的在它的 bots/ 里
  const dir = process.env.T3X_BOT_DIR || root;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = (text) => console.log(`${new Date().toISOString()} ${text}`);

  const reply = (message) => process.send?.(message, () => {}); // T3 后台刚好退了就发不出去，不能因此崩掉：还要收尾
  let stop = () => process.exit(0);
  process.once("disconnect", () => stop()); // T3 后台退了（被强行结束也一样），跟着退
  process.once("SIGTERM", () => stop());
  process.once("SIGINT", () => stop());
  if (process.connected === false) return stop(); // 还没走到这里，T3 后台就退了

  await takeLock(join(dir, "bot.lock"));
  const bot = createBot({ store: openStore(dir, dir.startsWith(root + sep) ? root : dir), telegram: (token) => (isDiscord(token) ? createDiscord(token) : createTelegram(token)), cli: t3Cli(t3Home), t3Home, log });
  process.on("message", async ({ id, name, data }) => {
    try {
      if (!Object.hasOwn(bot.actions, name)) throw new Error(`没有 ${name} 这个操作`);
      reply({ id, ok: true, result: await bot.actions[name](data) });
    } catch (e) {
      reply({ id, ok: false, error: e.message });
    }
  });
  const running = bot.start();
  let shown = null;
  // 概况由很多处的变化拼成：隔一秒算一次，变了才推给 T3 的界面
  if (process.send) setInterval(() => {
    const overview = bot.overview();
    if (JSON.stringify(overview) !== shown) reply({ overview });
    shown = JSON.stringify(overview);
  }, 1000).unref();
  stop = async () => {
    setTimeout(() => process.exit(0), 5000).unref(); // 撤销通行证要点时间，但不能一直占着
    await bot.stop();
    await running;
    process.exit(0);
  };
  reply({ ready: true });
}
