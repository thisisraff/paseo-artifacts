import type { AgentToolContext, PluginSettings } from "@getpaseo/plugin/server";
import type { creating } from "../shared/settings";

// With automatic creation off, a tool call that would make an artifact is an offer. It is made only
// when called again in the turn that the person's next message starts. What that message says is for
// the agent to judge. Offers live in memory: after a restart the agent has to offer again.
export function consent(settings: Pick<PluginSettings<typeof creating.schema>, "read">) {
  const offers = new Map<string, { requests: Set<string>; asked: number; ended?: number }>();
  // A setting that can't be read must not create anything.
  const automatic = () =>
    settings.read().then((state) => state.status === "ready" && state.values.automatic, () => false);
  return {
    automatic,
    // What to tell the agent instead of making this artifact, or nothing when it may be made.
    // `source` is what the tool makes it from: a create's request or an import's path. Titles can repeat.
    async ask(source: string, title: string, tool: string, { agent, paseo }: Pick<AgentToolContext, "agent" | "paseo">) {
      if (await automatic()) return;
      const request = tool + "\n" + source;
      const chat = paseo.agents.ref(agent.id);
      await chat.refresh();
      const answered = Date.parse(chat.current()?.lastUserMessageAt ?? "");
      let offer = offers.get(agent.id);
      if (offer?.ended && answered > offer.ended && offer.requests.size) {
        // The person may have asked for something else. Each yes still covers one artifact per offer.
        offer.requests.delete(offer.requests.has(request) ? request : [...offer.requests][0]);
        return;
      }
      if (!offer || offer.ended) offers.set(agent.id, (offer = { requests: new Set(), asked: 0 }));
      offer.requests.add(request);
      offer.asked = Date.now();
      return `Nothing was made. The user wants to be asked first. In your reply, ask in one short line whether to make ${JSON.stringify(title)} as an artifact, then end your turn. If they say yes, call ${tool} again in that turn. If not, answer in chat and don’t write a file instead.`;
    },
    // An offer is open for one reply: the turn that asked ends, then the turn that answers does.
    // A reply that interrupts the turn that asked arrives before that turn's end.
    turnEnded(agentId: string, interrupted: boolean) {
      const offer = offers.get(agentId);
      if (offer?.ended) offers.delete(agentId);
      else if (offer) offer.ended = interrupted ? offer.asked : Date.now();
    },
  };
}
export type Consent = ReturnType<typeof consent>;
