// Draws a chat into an element and keeps it up to date with its AgentClient.

import type { AgentClient } from "@supersolutions/super-chat-client";
import { h, render, unmount } from "./dom.js";
import type { Clips } from "./clips.js";
import { composer, type ComposerOptions } from "./composer.js";
import { createEnvBase, makeEnv, mount, type CardOptions, type MountHandle } from "./host.js";
import { watchSelection } from "./selection.js";
import type { SideChat } from "./side-chat.js";
import { threadView, type ThreadOptions } from "./thread.js";
import type { Env } from "./env.js";

export type SuperChatOptions = ThreadOptions &
  ComposerOptions &
  CardOptions & {
    /** The agent this chat talks to. */
    client: AgentClient;
    /** Reopen the conversation saved last. Needs a `threadStore` on the client. */
    resume?: boolean;
    /** What the next message carries besides words (`createClips()`). Pass yours to add to it from your own page. */
    clips?: Clips;
    /** Offer "Add to chat" and "Ask in side chat" on words selected in the conversation. Default true. */
    selectionActions?: boolean;
    /** The side chat "Ask in side chat" opens (`createSideChat`). Draw it with `mountSideChat`. */
    sideChat?: SideChat;
    /** Where "Add to chat" puts the words. Default: this chat's `clips`. The side chat points it at the main one. */
    selectionClips?: Clips;
    /**
     * Draw the composer in another element of yours, so the messages and the box can sit apart. `false` draws none:
     * a conversation to read. Quotes, clips and the rest work as they do together.
     */
    composerIn?: HTMLElement | false | null;
  };

export type SuperChatHandle = MountHandle<SuperChatOptions>;

export function mountSuperChat(container: HTMLElement, options: SuperChatOptions): SuperChatHandle {
  let resumed = false;
  let current = options;
  let gone = false;
  /** The composer's own place, when the host gave one. */
  let apart: { host: HTMLElement; root: HTMLElement } | undefined;
  const leave = () => {
    if (!apart) return;
    unmount(apart.root);
    apart.root.remove();
    apart = undefined;
  };

  /** Open the conversation saved last, once, if nothing is on screen yet. */
  const resume = async (client: AgentClient) => {
    const store = client.getConfig().threadStore;
    if (!store) return;
    const [latest] = await store.list();
    if (gone || client !== current.client) return;
    const state = client.store.get();
    if (latest && !state.messages.length && latest.id !== state.id) await client.openThread(latest.id);
  };

  const handle = mount(container, options, (redraw) => {
    const base = createEnvBase(redraw, options.clips);
    let env: Env;
    let detachSide: (() => void) | undefined;
    return {
      class: "sc-chat",
      options: (next) => {
        current = next;
        env = makeEnv(next.client, next, base);
      },
      follow: (next, _redraw, root) => {
        const { client, sideChat, panel } = next;
        const stops = [client.store.subscribe(redraw), env.clips.subscribe(redraw)];
        // A tool registered late (an MCP import) shows up in the `@` menu.
        const tools = client.getConfig().tools;
        if (tools?.subscribe) stops.push(tools.subscribe(redraw));
        if (panel) stops.push(panel.follow(client));
        detachSide = sideChat?.attach(env.clips);
        // A background job outlives the page, so a reload picks it back up.
        void client.resumeBackgroundJobs();
        if (next.resume && !resumed) {
          resumed = true;
          void resume(client).catch((error) => console.error("[super-chat] The saved conversation could not be opened.", error));
        }
        stops.push(
          watchSelection(root, {
            labels: () => env.labels,
            add:
              next.selectionActions === false
                ? undefined
                : (clip) => {
                    (current.selectionClips ?? env.clips).add(clip);
                    (apart?.root ?? root).querySelector<HTMLElement>(".sc-composer__input")?.focus({ preventScroll: true });
                  },
            ask: next.selectionActions === false || !sideChat ? undefined : (clip) => sideChat.openWith(clip),
          }),
        );
        return () => {
          for (const stop of stops) stop();
          detachSide?.();
        };
      },
      changed: (before, next) => before.client !== next.client || before.panel !== next.panel || before.sideChat !== next.sideChat || before.selectionActions !== next.selectionActions,
      draw: (next) => {
        const state = env.client.store.get();
        const place = next.composerIn || undefined;
        if (apart?.host !== place) leave();
        const box = next.composerIn === false ? null : composer({ key: "composer", env, state, options: next });
        if (place && box) {
          if (!apart) {
            apart = { host: place, root: document.createElement("div") };
            apart.root.className = "sc-chat sc-chat--composer";
            place.appendChild(apart.root);
          }
          render(apart.root, box);
        }
        return [
          threadView({ key: "thread", env, state, options: next }),
          place ? null : box,
          h("div", { key: "refs", class: "sc-sr-only", role: "status", "aria-live": "polite" }, base.announcement()),
        ];
      },
    };
  });

  return {
    update: handle.update,
    destroy() {
      gone = true;
      handle.destroy();
      leave();
    },
  };
}
