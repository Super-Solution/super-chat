// The React tree behind `<super-chat>`. It is the same thread and composer a React app renders.
import { useEffect, useRef, type ReactNode } from "react";
import type { AgentClient } from "@supersolutions/super-chat-client";
import type { CardRefHost } from "@supersolutions/super-chat-core";
import { AgentProvider, useThread, useThreadList } from "@supersolutions/super-chat-react";
import {
  BUILTIN_RENDERERS,
  CardRefProvider,
  CardRendererProvider,
  Composer,
  LabelsProvider,
  Thread,
  type CardRendererMap,
  type LabelsOverride,
} from "@supersolutions/super-chat-ui";

/** What the empty conversation shows. Pressing a suggestion sends it. */
export type SuperChatWelcome = { title?: string; text?: string; suggestions?: string[] };

export type ViewProps = {
  client: AgentClient;
  renderers: CardRendererMap | undefined;
  cardRefHost: CardRefHost | undefined;
  welcome: SuperChatWelcome | undefined;
  labels: LabelsOverride | undefined;
  placeholder: string | undefined;
  resume: boolean;
};

function Welcome({ welcome }: { welcome: SuperChatWelcome }) {
  const { send } = useThread();
  return (
    <div className="sc-emptystate">
      {welcome.title ? <h2 className="sc-emptystate__title">{welcome.title}</h2> : null}
      {welcome.text ? <p className="sc-emptystate__text">{welcome.text}</p> : null}
      {welcome.suggestions?.length ? (
        <ul className="sc-suggestions">
          {welcome.suggestions.map((text) => (
            <li key={text}>
              <button type="button" className="sc-suggestion" onClick={() => void send(text)}>
                {text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Opens the conversation saved last, once. It does nothing without a `threadStore` on the client. */
function Resume() {
  const { threads, activeId, open } = useThreadList();
  const { messages } = useThread();
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || threads.length === 0) return;
    resumed.current = true;
    const latest = threads[0];
    if (latest && messages.length === 0 && latest.id !== activeId) void open(latest.id);
  }, [threads, messages.length, activeId, open]);
  return null;
}

export function View({ client, renderers, cardRefHost, welcome, labels, placeholder, resume }: ViewProps): ReactNode {
  const thread = <Thread {...(welcome ? { empty: <Welcome welcome={welcome} /> } : {})} />;
  const tree = (
    <AgentProvider client={client}>
      <CardRendererProvider renderers={renderers ?? BUILTIN_RENDERERS}>
        {resume ? <Resume /> : null}
        {cardRefHost ? <CardRefProvider host={cardRefHost}>{thread}</CardRefProvider> : thread}
        <Composer {...(placeholder === undefined ? {} : { placeholder })} />
      </CardRendererProvider>
    </AgentProvider>
  );
  return labels ? <LabelsProvider labels={labels}>{tree}</LabelsProvider> : tree;
}
