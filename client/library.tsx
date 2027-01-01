import { storageMessage } from "../shared/storage";
import { QuickLook } from "./quick-look";
import { starArtifact } from "../shared/gallery-marks";
import { usePaseo, useRpc, useSettings, useWorkspaces, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { formatSchema, listArchived } from "../shared/library";

import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { projectless, workspaceOptions } from "./destinations";
import { fileTarget, type OpenStudio } from "./workspace";
import { NewArtifact, unfinishedCreate } from "./gallery-create";
import { briefSettings, defined, type libraryDrafts } from "./briefs";
import { LibraryActions } from "./library-actions";
import { type Card, galleryBatch, listGallery, loadingNotice, recent, resultCount } from "../shared/gallery";
import { isPhone, phoneScreen, recentOnPhone } from "./phone";
import { useGallerySearch } from "./use-gallery-search";
import { GalleryCard } from "./gallery";
import { duplicateDetails } from "./artifact-labels";
import { cardId, merged, newestFirst, type Shown } from "../shared/one-library";

const lastWorkspace = defineSettings({
  id: "library",
  scope: "device",
  version: 1,
  schema: z.object({
    workspaceId: z.string().optional(),
    draftWorkspaceId: z.string().optional(),
    formats: z.record(z.string(), formatSchema).default({}),
  }),
});

// Paseo remounts screens when switching between compact and wide layouts.
const openBrief = new WeakMap<ReturnType<typeof libraryDrafts>, string>();

// The other computers in this app. Without them this is one computer's Library.
export type Others = {
  // This computer, unless its cards are filtered out.
  mine?: Shown["computer"];
  cards: Shown[];
  titles: boolean;
  // The header already says why there may be nothing here.
  quiet: boolean;
  header: ReactNode;
  // Its own cards after a finished read, and the workspaces that couldn't be read.
  report: (cards: Card[], seen: number, missing: string[]) => void;
  refresh: () => void;
  open: (card: Shown) => void;
};

export function Library({
  host,
  layout,
  theme,
  open,
  beforeChat,
  params,
  drafts,
  navigation,
  openScreen,
  others,
}: PluginScreenProps & {
  others?: Others;
  drafts: ReturnType<typeof libraryDrafts>;
  open: OpenStudio;
  beforeChat: (id: string) => void;
}) {
  const phone = isPhone(layout);
  const web = Platform.OS === "web";
  const paseo = usePaseo();
  const toast = useToast();
  const list = useRpc(listGallery);
  const choice = useSettings(lastWorkspace);
  const createIn = web ? params?.createIn : undefined;
  // A Create still working or failed takes the form back to its own draft, from any route.
  const mutations = useQueryClient().getMutationCache();
  const [resumed, resume] = useState(() => unfinishedCreate(mutations, host.id));
  const [creating, showBrief] = useState(
    () => !!createIn || !!resumed || openBrief.get(drafts) === host.id,
  );
  function setCreating(value: boolean) {
    if (value) openBrief.set(drafts, host.id);
    else openBrief.delete(drafts);
    showBrief(value);
    if (!value) setFirst(false);
  }
  const [draftOwner, setDraftOwner] = useState(resumed ?? createIn);
  // Invalidate both lists when the sidebar adds or archives a workspace.
  // The paged SDK list remains authoritative. Chat activity must not trigger scans.
  const members = useWorkspaces({
    hosts: [host.id],
    where: (workspace) => !workspace.background && !projectless(workspace),
    orderBy: "id",
  }).map((ref) => ref.id);
  const workspaces = useQuery({
    queryKey: ["paseo-artifacts", host.id, "workspaces", members],
    queryFn: () => workspaceOptions(paseo),
    retry: false,
  });
  const last = choice.status === "ready" ? choice.values : undefined;
  const device = useSettings(briefSettings);
  useLayoutEffect(() => drafts.sync(device), [device, drafts]);
  // The brief stays in its original draft slot while its destination changes.
  const owner = draftOwner ?? last?.draftWorkspaceId ?? last?.workspaceId ?? "library";
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(host.id, owner));
  const options = workspaces.data ?? [];
  // Bound simultaneous workspace scans and paint the first batch while the rest load.
  const artifacts = useInfiniteQuery({
    queryKey: ["paseo-artifacts", host.id, "gallery", options],
    enabled: options.length > 0,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => galleryBatch(options.slice(pageParam, pageParam + 4), list),
    getNextPageParam: (_last, _pages, start) =>
      start + 4 < options.length ? start + 4 : undefined,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const { hasNextPage, isFetching, fetchNextPage } = artifacts;
  useEffect(() => {
    if (hasNextPage && !isFetching) void fetchNextPage();
  }, [hasNextPage, isFetching, fetchNextPage]);
  const rows = artifacts.data?.pages.flat() ?? [];
  const [choosing, choose] = useState(false);
  const [card, manage] = useState<Card>();
  const [width, setWidth] = useState(0);
  const compact = width < 590;
  const columns = width >= 1340 ? 4 : width >= 760 ? 3 : width >= 305 ? 2 : 1;
  const gap = compact ? 12 : 22;
  const cardWidth = Math.floor((width - (columns - 1) * gap) / columns);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const history = useRpc(listArchived);

  const archived = useQuery({
    queryKey: ["paseo-artifacts", host.id, "archive", members],
    queryFn: () => history({ includeWarnings: true }),
    retry: false,
  });
  const archive = Array.isArray(archived.data) ? { items: archived.data, warnings: [] } : archived.data;
  const cards = recent(rows, archive?.items);
  const { colors, fontSize } = theme;
  const text = { color: colors.foreground, fontSize: fontSize?.base ?? 14 };
  const muted = { color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 13 };
  const panel = { borderColor: colors.border, borderWidth: 1, borderRadius: 12 };
  const unavailable = rows.filter((row) => row.unavailable);
  const loading = archived.isFetching || workspaces.isFetching || isFetching || hasNextPage;
  // Archived cards can arrive before the first workspace batch, which then counts as more.
  const more = !!hasNextPage || (isFetching && !artifacts.data);
  const shown: (Card & Partial<Shown>)[] = others
    ? [...(others.mine ? merged([{ ...others.mine, cards }]) : []), ...others.cards].sort(newestFirst)
    : cards;
  const notice = loadingNotice({ cards: shown.length, fetching: loading, more });
  const report = others?.report;
  const { dataUpdatedAt } = artifacts;
  const finished = !loading && !artifacts.isError && !workspaces.isError;
  useEffect(() => {
    if (finished)
      report?.(cards.filter((card) => !card.archive), dataUpdatedAt, unavailable.map((row) => row.id));
  }, [finished, report, cards, dataUpdatedAt, unavailable]);
  const empty =
    web &&
    !others &&
    !cards.length &&
    !loading &&
    !unavailable.length &&
    !archived.isError &&
    !artifacts.isError &&
    !workspaces.isError;
  // Keep the page while the empty Library reloads or fills. Only leaving it closes it.
  const [first, setFirst] = useState(false);
  if (empty && !first) setFirst(true);
  const firstVisit = empty || first;
  const find = useGallerySearch(
    drafts,
    host.id,
    phone ? recentOnPhone(shown) : shown,
    loading || (!width && shown.length > 0),
    Math.max(artifacts.dataUpdatedAt, archived.dataUpdatedAt),
    !!card || creating || firstVisit,
    others?.titles,
    phone,
  );
  const { items, limit, preview, show } = find;
  const details = duplicateDetails(items, now);
  const refresh = () => {
    if (toggle.isError) toggle.reset();
    void workspaces.refetch();
    void archived.refetch();
    if (options.length) void artifacts.refetch();
    others?.refresh();
    setNow(Date.now());
  };
  const star = useRpc(starArtifact);
  const toggle = useMutation({ mutationFn: star, onSuccess: refresh });
  const starError = toggle.isError && items.slice(0, limit).some((item) => item.artifactId === toggle.variables.artifactId)
    ? storageMessage(toggle.error) ?? "Couldn’t save the star. Check storage and try again."
    : undefined;
  if (card)
    return (
      <LibraryActions
        theme={theme}
        card={card.archive ? cards.find(c => c.archive && c.archive.project === card.archive?.project &&
          c.id === card.id && c.artifactId === card.artifactId) ?? card : card}
        choosing={choosing}
        host={host.id}
        options={options}
        back={() => {
          choose(false);
          manage(undefined);
        }}
        refresh={refresh}
        open={(workspaceId, key) => {
          choose(false);
          manage(undefined);
          setCreating(false);
          navigation?.openWorkspace({ workspaceId });
          open(workspaceId, fileTarget(card.type, key));
        }}
      />
    );
  const form =
    web &&
    (creating || firstVisit) &&
    device.status !== "loading" &&
    choice.status !== "loading" ? (
      <NewArtifact
        theme={theme}
        host={host.id}
        registration={drafts}
        compact={layout.compact}
        inline={firstVisit}
        // Spreadsheets can't be a starting point yet; the server refuses them too.
        cards={cards.filter((card) => card.type !== "spreadsheet")}
        version={Math.max(artifacts.dataUpdatedAt, archived.dataUpdatedAt)}
        members={members}
        // A draft remembers its workspace. Otherwise it starts where it was opened.
        from={resumed ? undefined : createIn ?? (last?.draftWorkspaceId ? last.workspaceId : undefined)}
        draft={draft}
        change={(value) => drafts.set(host.id, owner, value)}
        storageError={
          device.status === "invalid" || device.status === "error" || !!device.saveError
        }
        retryStorage={() => void device.reload()}
        // An empty Library has nothing behind the page to go back to.
        close={firstVisit && !cards.length ? undefined : () => setCreating(false)}
        select={(id) => {
          setDraftOwner(owner);
          if (choice.status === "ready")
            void choice.save(
              defined({ ...choice.values, workspaceId: id, draftWorkspaceId: owner }),
              choice.revision,
            );
        }}
        imported={(workspaceId, key, show) => {
          find.reset();
          refresh();
          if (!show) return;
          setCreating(false);
          navigation?.openWorkspace({ workspaceId });
          open(workspaceId, fileTarget("spreadsheet", key));
        }}
        owner={owner}
        created={({ workspaceId, brief, key, format, agentId, known }) => {
          setCreating(false);
          drafts.complete(host.id, owner, brief);
          setDraftOwner(undefined);
          resume(undefined);
          if (choice.status === "ready")
            void choice.save(
              defined({ ...choice.values, workspaceId, draftWorkspaceId: undefined }),
              choice.revision,
            );
          find.reset();
          refresh();
          if (known === undefined) return;
          // The artifact exists, so never offer Retry here. Its card opens it.
          if (!known) return toast.show("Your artifact is on its way. Open it from the Library.");
          navigation?.openWorkspace({ workspaceId });
          beforeChat(workspaceId);
          navigation?.openAgent({ agentId });
          open(workspaceId, fileTarget(format, key, agentId));
        }}
      />
    ) : null;
  if (form && (firstVisit || layout.compact))
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, padding: layout.compact ? 16 : 32, paddingTop: layout.compact ? 6 : 32 }}
      >
        {form}
      </ScrollView>
    );
  const search = (
    <View
      style={{
        ...panel,
        borderRadius: 8,
        flexDirection: "row",
        gap: 8,
        alignItems: "center",
        paddingHorizontal: 10,
        height: 36,
        backgroundColor: colors.surface1,
      }}
    >
      <Icon name="Search" color={colors.foregroundMuted} size={16} />
      <TextInput
        accessibilityLabel="Search artifacts"
        ref={find.input}
        role="searchbox"
        value={find.query}
        onChangeText={find.change}
        maxLength={256}
        autoCorrect={false}
        returnKeyType="search"
        placeholder={others?.titles ? "Search titles" : "Search artifacts"}
        placeholderTextColor={colors.foregroundMuted}
        style={{ ...text, flex: 1, minWidth: 0 }}
      />
      {!!find.query && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear query"
          onPress={() => find.change("")}
          hitSlop={8}
        >
          <Icon name="X" size={16} color={colors.foregroundMuted} />
        </Pressable>
      )}
    </View>
  );
  const gallery = (
    <ScrollView
      ref={find.scroll}
      scrollEventThrottle={16}
      onScroll={(event) => find.remember(event.nativeEvent.contentOffset.y)}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 32 }}
    >
      <View
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={{ width: "100%", maxWidth: 1600, alignSelf: "center", gap: 20 }}
      >
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
            <Text
              accessibilityRole="header"
              style={{ ...text, flex: 1, fontSize: fontSize?.["2xl"] ?? 24, fontWeight: "600" }}
            >
              Your library
            </Text>
            {!compact && <View style={{ width: "40%", maxWidth: 420 }}>{search}</View>}
            {web && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: creating }}
                onPress={() => setCreating(!creating)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 14,
                  height: 36,
                  borderRadius: 8,
                  gap: 6,
                  backgroundColor: colors.accent,
                }}
              >
                <Icon
                  name={creating ? "X" : "Plus"}
                  size={16}
                  color={colors.accentForeground}
                />
                <Text
                  style={{
                    ...text,
                    fontWeight: "600",
                    color: colors.accentForeground,
                  }}
                >
                  {creating ? "Close" : "New artifact"}
                </Text>
              </Pressable>
            )}
          </View>
          {compact && search}
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            flexWrap: "wrap",
            borderBottomWidth: 1,
            borderColor: colors.border,
            paddingBottom: 10,
          }}
        >
          {!compact && (
            <>
              <Text style={muted}>All projects</Text>
              <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
            </>
          )}
          {["Recent", "Starred"].map((tab, i) => {
            const selected = find.stars === !!i;
            return (
              <Pressable
                key={tab}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => find.selectStars(!!i)}
                style={{ paddingVertical: 7, paddingHorizontal: 4 }}
              >
                <Text
                  style={{
                    ...text,
                    fontWeight: selected ? "600" : "400",
                    color: selected ? colors.foreground : colors.foregroundMuted,
                  }}
                >
                  {tab}
                </Text>
              </Pressable>
            );
          })}
          {(find.count > 0 || find.updated) && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={find.updated ? "Clear Updated filter" : "Filter by Updated"}
              accessibilityState={{ selected: find.updated }}
              onPress={find.toggleUpdated}
              style={{
                padding: 6,
                borderRadius: 7,
                backgroundColor: find.updated ? colors.surface2 : colors.surface1,
                flexDirection: "row",
                gap: 4,
                alignItems: "center",
              }}
            >
              <View
                style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent }}
              />
              <Text style={muted}>
                Updated {find.count}
                {find.updated ? " ×" : ""}
              </Text>
            </Pressable>
          )}
          <View style={{ flex: 1 }} />
          <Text
            role="status"
            accessibilityLiveRegion="polite"
            accessibilityLabel={
              find.busy
                ? "Searching"
                : !items.length && find.active
                  ? "No results for " + find.query.trim()
                  : resultCount(items.length)
            }
            style={muted}
          >
            {find.busy ? "…" : resultCount(items.length)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh"
            onPress={refresh}
            disabled={loading}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 6 }}
          >
            <Icon name="RefreshCw" size={14} color={colors.foregroundMuted} />
            {!compact && <Text style={muted}>Refresh</Text>}
          </Pressable>
        </View>
        {others?.header}
        {archive?.warnings.filter((message) => message !== starError).map((message) => (
          <Text key={message} accessibilityRole="alert" style={muted}>
            {message}
          </Text>
        ))}
        {notice && <Text style={muted}>{notice}</Text>}
        {(workspaces.isError || artifacts.isError || unavailable.length > 0) && (
          <View style={{ gap: 6 }}>
            <Text accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>
              {workspaces.isError
                ? "Couldn’t load workspaces. Check your host connection."
                : "Couldn’t load artifacts. Check workspace access and refresh."}
            </Text>
            {unavailable.map((row) => (
              <Text style={muted} key={row.id}>
                {row.label} · Unavailable
              </Text>
            ))}
            <Pressable accessibilityRole="button" onPress={refresh} disabled={loading}>
              <Text style={{ color: colors.accent }}>Retry</Text>
            </Pressable>
          </View>
        )}
        {find.busy && !loading && <Text style={muted}>Searching…</Text>}
        {find.failed && (
          <Text accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>
            Some items couldn’t be searched. Refresh to retry.
          </Text>
        )}
        {!loading &&
          !find.busy &&
          !find.failed &&
          !archived.isError &&
          !workspaces.isError &&
          !artifacts.isError &&
          !unavailable.length &&
          !items.length &&
          (find.active || !others?.quiet) &&
          (find.updated ? (
            <Pressable accessibilityRole="button" onPress={find.toggleUpdated}>
              <Text style={text}>No updated artifacts here. Clear Updated</Text>
            </Pressable>
          ) : find.active ? (
            <View style={{ gap: 12, paddingVertical: 28, alignItems: "center" }}>
              <Text style={text}>
                No results for “{find.query.trim()}”{find.stars ? " in Starred" : ""}
              </Text>
              <Pressable accessibilityRole="button" onPress={() => find.change("")}>
                <Text style={{ color: colors.accent }}>Clear search</Text>
              </Pressable>
            </View>
          ) : (
            <Text style={muted}>
              {find.stars
                ? web && (!others || others.mine)
                  ? "No starred artifacts yet. Select a star in Recent to save an artifact here."
                  : "No starred artifacts yet."
                : others && !others.mine
                ? "No artifacts here yet."
                : options.length
                  ? web
                    ? "No artifacts yet. Choose New artifact to get started."
                    : "No artifacts yet. Create one on desktop or web."
                  : "Open a workspace in Paseo, then refresh."}
            </Text>
          ))}
        {cardWidth > 0 && (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              columnGap: gap,
              rowGap: 28,
              paddingTop: 5,
            }}
          >
            {items.slice(0, limit).map((item) => (
              <GalleryCard
                key={cardId(item)}
                item={item}
                detail={phone && item === items[0] && item.openedAt && !find.stars && !find.query && !find.updated ? "Last open" : details.get(item)}
                hit={find.hit(item)}
                width={cardWidth}
                now={now}
                hostId={host.id}
                theme={theme}
                onRetry={refresh}
                onManage={() => manage(item)}
                onPreview={() => show(item.artifactId)}
                pending={toggle.isPending || loading}
                starError={toggle.variables?.artifactId === item.artifactId ? starError : undefined}
                onStar={() =>
                  toggle.mutate({ artifactId: item.artifactId!, starred: !item.starred })
                }
                onOpen={() => {
                  if (item.archive) return manage(item);
                  setCreating(false);
                  if (item.computer && item.computer.id !== host.id) return others?.open(item as Shown);
                  if (phone) return openScreen(phoneScreen(item.id, item.type, item.key, item.title));
                  navigation?.openWorkspace({ workspaceId: item.id });
                  open(item.id, fileTarget(item.type, item.key));
                }}
              />
            ))}
          </View>
        )}
        {items.length > limit && (
          <Pressable
            accessibilityRole="button"
            onPress={find.more}
            style={{ ...panel, padding: 12, alignSelf: "center" }}
          >
            <Text style={text}>Show more</Text>
          </Pressable>
        )}
        {archived.isError && (
          <Text style={muted}>Couldn’t load archived artifacts. Check storage and refresh.</Text>
        )}
      </View>
    </ScrollView>
  );
  return (
    <>
      {gallery}
      {form}
      {web && (
        <QuickLook
          items={items.filter(item => !item.archive?.damage && (!item.computer || item.computer.id === host.id))}
          selected={preview}
          select={show}
          theme={theme}
          host={host.id}
          compact={compact}
          project={(id) => options.find((o) => o.project === id)?.projectLabel}
          chat={(agentId) => {
            show(undefined);
            navigation?.openAgent({ agentId });
          }}
          open={(item) => {
            show(undefined);
            if (item.archive) {
              choose(true);
              manage(item);
              return;
            }
            setCreating(false);
            navigation?.openWorkspace({ workspaceId: item.id });
            open(item.id, fileTarget(item.type, item.key));
          }}
        />
      )}
    </>
  );
}
