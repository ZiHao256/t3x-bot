// Telegram 话题：私聊里每个话题是一段对话，可以同时聊几件事。没打开话题时，全都在一处。
// 现在在处理哪个话题记在 AsyncLocalStorage 里：发消息时自动发回那个话题，不用每一处都传。
import { AsyncLocalStorage } from "node:async_hooks";
import { TelegramError } from "./telegram.mjs";

export function createTopics({ state, save, threads, telegram, log }) {
  const at = new AsyncLocalStorage();
  const here = () => at.getStore() ?? null;

  /** 会话的结果发到哪个话题：主对话看它在哪聊的，派出去的活看派它的那段。 */
  function topicOf(threadId) {
    const root = threads.get(threadId)?.lineage?.rootThreadId ?? threadId;
    return state.topicOf[state.workers[root]?.home ?? root] ?? null;
  }

  function forget(topic) {
    delete state.topics[topic];
    delete state.unnamed[topic];
    for (const [id, t] of Object.entries(state.topicOf)) if (t === topic) delete state.topicOf[id];
    save();
  }

  /** 套在 Telegram 外面：发的消息都带上现在的话题；话题被主人删了，就发到外面。 */
  function wrap(tg) {
    const inTopic = (send) => async (method, params = {}, options) => {
      const topic = method.startsWith("send") ? here() : null;
      if (!topic) return send(method, params, options);
      try {
        return await send(method, { ...params, message_thread_id: topic }, options);
      } catch (e) {
        if (!(e instanceof TelegramError && e.code === 400 && /thread|topic/i.test(e.message))) throw e;
        if (!/closed/i.test(e.message)) forget(topic); // 只是关上的，还会再打开
        return send(method, params, options);
      }
    };
    const call = inTopic(tg.call);
    return { ...tg, call, once: inTopic(tg.once), say: (chatId, markdown, extra, options) => tg.say(chatId, markdown, (method, params) => call(method, { ...params, ...extra }, options)) };
  }

  return {
    wrap,
    /** 在这个话题里做一件事。 */
    inside: (topic, f) => at.run(topic ?? null, f),
    /** 在这个会话所在的话题里做一件事。 */
    insideOf: (threadId, f) => at.run(topicOf(threadId), f),
    /** 现在这个话题正在用的主对话。 */
    current: () => (here() ? (state.topics[here()] ?? null) : state.current),
    setCurrent(threadId) {
      if (here()) state.topics[here()] = threadId;
      else state.current = threadId;
      if (!threadId) return;
      this.taken(threadId);
      // 一段对话只在一个地方接着聊：从别处 /resume 过来，那边就空出来
      for (const [topic, id] of Object.entries(state.topics)) if (id === threadId && Number(topic) !== here()) state.topics[topic] = null;
      if (here() && state.current === threadId) state.current = null;
    },
    /** 在聊天软件里接着聊了：以后结果和批准也发到这个话题。返回的函数改回原样。 */
    taken(threadId) {
      const was = state.inT3.includes(threadId);
      const move = (topic) => (topic ? (state.topicOf[threadId] = topic) : delete state.topicOf[threadId]);
      const topic = state.topicOf[threadId];
      state.inT3 = state.inT3.filter((id) => id !== threadId);
      move(here());
      return () => (was && state.inT3.push(threadId), move(topic));
    },
    /** 每个话题正在用的主对话 [话题, 会话]。 */
    all: () => [[null, state.current], ...Object.entries(state.topics).map(([topic, id]) => [Number(topic), id])].filter(([, id]) => id),
    reset: () => Object.assign(state, { topics: {}, topicOf: {}, unnamed: {} }),
    /** 话题新建了，或主人改了名：Telegram 替主人起的名字才由 bot 改。 */
    noted(m) {
      if (m.forum_topic_created?.is_name_implicit) state.unnamed[here()] = null;
      else if (m.forum_topic_edited?.name) delete state.unnamed[here()];
      else return;
      save();
    },
    /** 这个话题里的对话刚开，标题还只是第一句话。 */
    titled: (title) => here() in state.unnamed && (state.unnamed[here()] = title),
    /** 对话的标题起好了，“新聊天”就改成它。 */
    // shortcut: T3 没起出标题，或改名那一下断网，就一直叫“新聊天”；常遇到时再改成重试
    rename(t) {
      const topic = state.topicOf[t.id];
      if (!telegram() || !Object.hasOwn(state.unnamed, topic) || state.topics[topic] !== t.id || !t.title || state.unnamed[topic] === t.title) return;
      delete state.unnamed[topic];
      save();
      telegram().call("editForumTopic", { chat_id: state.owner.id, message_thread_id: Number(topic), name: t.title.slice(0, 128) }).catch((e) => log(`话题没改成名：${e.message}`));
    },
  };
}
