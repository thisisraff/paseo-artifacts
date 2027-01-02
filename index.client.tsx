import { artifactScreen } from "./client/artifact-screen";
import { registerSearch } from "./client/use-gallery-search";
import { Platform } from "react-native";
import { source } from "./shared/feedback";
import { chatPane } from "./client/workspace";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { DraftModel } from "./client/models";
import { libraryDrafts } from "./client/briefs";
import { Library } from "./client/library";
import { OneLibrary } from "./client/one-library";
import { share } from "./client/copies";

import { ArtifactPill, studios } from "./client/studios";
import { CreatingSettings } from "./client/settings";
import { artifactsIcon } from "./shared/icon";

const screen = { id: "artifacts-library", title: "Artifacts" };

function LibraryItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={artifactsIcon}
      active={currentScreen?.screenId === screen.id}
      onPress={() => openScreen({ screenId: screen.id })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const removeSearch = registerSearch(client);
  const web = Platform.OS === "web";
  const removeDraft =
    web &&
    client.addComposerItem({
      id: "artifacts-draft-model",
      Component: DraftModel,
    });
  const removeSource = web && client.addAttachmentSource(source);
  const panels = studios(client);
  const removePill =
    web &&
    client.addComposerPillItem({
      id: "artifacts-brief",
      title: "Create an artifact",
      Component: ({ workspaceId, agentId }) => (
        <ArtifactPill workspaceId={workspaceId} agentId={agentId} open={panels.open} />
      ),
    });
  const drafts = libraryDrafts();
  // The phone keeps one computer's Library for now.
  const leave = web && share(client, panels.open);
  const Page = web ? OneLibrary : Library;
  const removeScreen = client.addScreen({
    ...screen,
    Component: (props) => (
      <Page
        {...props}
        drafts={drafts}
        open={panels.open}
        beforeChat={(id) => {
          const layout = client.workspaceLayout(id);
          const tab = chatPane(layout.get().tabs);
          if (tab) layout.focus(tab);
        }}
        key={JSON.stringify([props.host.id, props.params?.createIn])}
      />
    ),
  });
  const removeArtifact = client.addScreen({
    id: "artifact",
    title: (params) => params.title || "Artifact",
    Component: artifactScreen(),
  });
  const removeSettings = client.addSettingsScreen({ id: "creating", title: "Artifacts", icon: artifactsIcon, Component: CreatingSettings });
  const removeItem = client.addSidebarHeaderItem({ ...screen, Component: LibraryItem });
  return () => {
    if (leave) leave();
    removeSearch();
    if (removeDraft) removeDraft();
    if (removeSource) removeSource();
    if (removePill) removePill();
    panels.dispose();
    removeSettings();
    removeItem();
    removeArtifact();
    removeScreen();
  };
}
