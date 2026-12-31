// Toasts and the offline banner. A toast is for something that happened and is over; being offline is a condition, so
// it gets a banner that stays until the connection is back.

import { h } from "./dom.js";
import { mount, type MountHandle } from "./host.js";
import { createStore } from "./store.js";

export type ToastTone = "info" | "positive" | "warning" | "negative";
export type Toast = { id: number; message: string; tone: ToastTone };
export type Toasts = {
  show(message: string, tone?: ToastTone): void;
  get(): readonly Toast[];
  subscribe(listener: () => void): () => void;
};

export function createToasts({ timeoutMs = 4000 }: { timeoutMs?: number } = {}): Toasts {
  const store = createStore<{ list: Toast[] }>({ list: [] });
  let next = 0;
  return {
    show: (message, tone = "info") => {
      const id = ++next;
      store.set({ list: [...store.get().list, { id, message, tone }] });
      setTimeout(() => store.set({ list: store.get().list.filter((t) => t.id !== id) }), timeoutMs);
    },
    get: () => store.get().list,
    subscribe: store.subscribe,
  };
}

export type MountToastsOptions = {
  toasts?: Toasts;
  /** Say so while the browser is offline. Default true. */
  offlineBanner?: boolean;
  offlineLabel?: string;
};

export function mountToasts(container: HTMLElement, options: MountToastsOptions = {}): MountHandle<MountToastsOptions> {
  return mount(container, options, (redraw) => ({
    class: "sc-toasthost",
    follow: ({ toasts }) => {
      window.addEventListener("online", redraw);
      window.addEventListener("offline", redraw);
      const stop = toasts?.subscribe(redraw);
      return () => {
        stop?.();
        window.removeEventListener("online", redraw);
        window.removeEventListener("offline", redraw);
      };
    },
    changed: (before, after) => before.toasts !== after.toasts,
    draw: ({ toasts, offlineBanner, offlineLabel }) => [
      offlineBanner !== false && !navigator.onLine ? h("div", { key: "banner", class: "sc-connbanner", role: "alert" }, offlineLabel ?? "You're offline — messages will fail to send.") : null,
      // The region exists even when empty: one created at announcement time is not announced.
      h(
        "div",
        { key: "toasts", class: "sc-toasts", role: "status", "aria-live": "polite" },
        (toasts?.get() ?? []).map((t) => h("div", { key: t.id, class: `sc-toast${t.tone !== "info" ? ` sc-toast--${t.tone}` : ""}` }, t.message)),
      ),
    ],
  }));
}
