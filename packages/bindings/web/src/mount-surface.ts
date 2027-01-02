// A surface drawn anywhere: beside the conversation, on a canvas. It is live from the client's state.

import type { AgentClient } from "@supersolutions/super-chat-client";
import type { SurfaceSpec } from "@supersolutions/super-harness-core";
import { createEnvBase, makeEnv, mount, type CardOptions, type MountHandle } from "./host.js";
import { surface } from "./surface.js";
import type { Env } from "./env.js";

export type MountSurfaceOptions = CardOptions & {
  client: AgentClient;
  surfaceId: string;
  /** Shown until the client knows this surface. */
  fallback?: SurfaceSpec;
};

export function mountSurface(container: HTMLElement, options: MountSurfaceOptions): MountHandle<MountSurfaceOptions> {
  return mount(container, options, (redraw) => {
    const base = createEnvBase(redraw);
    let env: Env;
    return {
      class: "sc-surfacehost",
      options: (current) => {
        env = makeEnv(current.client, current, base);
      },
      follow: ({ client }) => client.store.subscribe(redraw),
      changed: (before, after) => before.client !== after.client,
      draw: ({ client, surfaceId, fallback }) => {
        const state = client.store.get();
        const live = state.surfaces[surfaceId];
        const spec = live ?? fallback;
        if (!spec) return null;
        return surface({ key: surfaceId, env, spec, activity: state.surfaceActivity[surfaceId], ...(live ? { surfaceId } : {}) });
      },
    };
  });
}
