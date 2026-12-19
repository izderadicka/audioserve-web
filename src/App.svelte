<script lang="ts">
  import "@picocss/pico";
  import Login from "./components/Login.svelte";
  import Menu from "./components/Menu.svelte";
  import SearchIcon from "svelte-material-icons/Magnify.svelte";
  import CollectionsIcon from "svelte-material-icons/LibraryShelves.svelte";
  import CloseIcon from "svelte-material-icons/Close.svelte";
  import DownloadIcon from "svelte-material-icons/DownloadMultiple.svelte";
  import SleepIcon from "svelte-material-icons/AlarmSnooze.svelte";
  import SleepCancelIcon from "svelte-material-icons/AlarmOff.svelte";
  import { SvelteToast, toast } from "@zerodevx/svelte-toast";

  import {
    apiConfig,
    colApi,
    isAuthenticated,
    collections,
    transcodings,
    selectedCollection,
    config,
    currentFolder,
    windowSize,
    playItem,
    pendingDownloads,
    sleepTime,
    positionsApi,
    group,
    positionWsApi,
  } from "./state/stores";
  import { onMount, setContext } from "svelte";
  import { Configuration, ResponseError } from "./client";
  import { deleteCookie } from "./util/auth";
  import CollectionSelector from "./components/CollectionSelector.svelte";
  import Browser from "./components/Browser.svelte";
  import { FolderType, StorageKeys } from "./types/enums";
  import Breadcrumb from "./components/Breadcrumb.svelte";
  import { baseUrl, otherTheme } from "./util/browser";
  import { gainFocus } from "./util/dom";
  import Player from "./components/Player.svelte";
  import type { Cache, PrefetchRequest } from "./cache";
  import { APP_COMMIT, APP_VERSION, isDevelopment } from "./util/version";
  import ConfirmDialog from "./components/ConfirmDialog.svelte";
  import { createAudioContext, loadAudioFile, playBuffer } from "./util/audio";
  import { ShakeDetector } from "./util/movement";
  import ConfigEditor from "./components/ConfigEditor.svelte";
  import { HistoryWrapper, parseHistoryFragment } from "./util/history";
  import { API_CACHE_NAME, SMALL_SCREEN_WIDTH_LIMIT } from "./types/constants";
  import Recent from "./components/Recent.svelte";
  import { PlayItem } from "./types/play-item";

  export let cache: Cache;
  if (cache) {
    cache.maxParallelLoads = $config.maxParallelDownload;
    cache.onQueueSizeChanged((n) => pendingDownloads.set(n));
    setContext("cache", cache);
  }
  export let initialHash: string | undefined;

  if (initialHash) {
    const fld = parseHistoryFragment(initialHash);
    if (fld) {
      $selectedCollection = fld.collection;
      $currentFolder = { type: fld.folderType, value: fld.value };
    }
  }

  const historyChanged = () => {
    showComponent = "browser";
  };
  const history = new HistoryWrapper(historyChanged);
  setContext("history", history);

  const themePreference = localStorage.getItem(StorageKeys.THEME);
  if (themePreference) {
    document.querySelector("html").setAttribute("data-theme", themePreference);
  }

  const API_BASE_URL = baseUrl(isDevelopment);
  apiConfig.set(
    new Configuration({
      basePath: API_BASE_URL,
      credentials: "include",
    })
  );

  let container: HTMLDivElement;
  let browser: Browser;
  let isInitialized = false;

  async function loadCollections() {
    const res = Promise.all([
      $colApi.collectionsGet().then((cols) => {
        console.debug("Got collections list", cols);
        $collections = cols;
        let parsedCollection: number = parseInt(
          localStorage.getItem(StorageKeys.LAST_COLLECTION) || "0"
        );
        if (parsedCollection >= cols.names.length) parsedCollection = 0;
        $selectedCollection = parsedCollection;
      }),
      $colApi.transcodingsGet().then((trans) => {
        console.debug("Got transcodings list", trans);
        $transcodings = trans;
      }),
    ]);

    await res;
    isInitialized = true;
  }

  function markFolderAsRead() {
    if (
      $group &&
      $currentFolder &&
      $currentFolder.type === FolderType.REGULAR
    ) {
      let folder = $currentFolder.value;
      if ($playItem && $playItem.path.startsWith(folder)) {
        player.pause();
        $positionWsApi.clearPendingPosition();
      }
      $positionsApi
        .positionsGroupPost({
          group: $group,
          position: {
            timestamp: new Date().getTime(),
            collection: $selectedCollection,
            folder: folder,
            file: "",
            position: 0,
            folderFinished: true,
          },
        })
        .then(() => {
          toast.push("Folder marked as finished");
        })
        .catch((err) => {
          console.error("Failed to mark folder as read", err);
        });
    }
  }

  function actOnMenu(menuEvt) {
    const menuSelection: string = menuEvt.detail;
    console.debug("Menu selected", menuSelection);
    switch (menuSelection) {
      case "logout":
        logout();
        break;
      case "switch-theme":
        const theme = otherTheme();
        document.querySelector("html").setAttribute("data-theme", theme);
        localStorage.setItem(StorageKeys.THEME, theme);
        break;
      case "clear-cache":
        clearCache().then(() => window.location.reload());
        break;
      case "show-preferences":
        showComponent = "config";
        break;
      case "about":
        showAboutDialog();
        break;
      case "recent":
        showComponent = "recent";
        break;
      case "download":
        showComponent = "browser";
        downloadCurrentFolder();
        break;
      case "mark-read":
        markFolderAsRead();
        break;
    }
  }

  function clearCache() {
    return Promise.all([
      cache?.clearCache().then(() => {
        cache.cancelPendingLoads("", true);
      }),
      window?.caches?.delete(API_CACHE_NAME),
    ]).catch((e) => console.error("Error clearing cache " + e));
  }

  function logout() {
    $isAuthenticated = false;
    $playItem = null;
    deleteCookie();
    clearCache();
  }

  function downloadCurrentFolder() {
    if (!cache || !browser) return;
    const preCaches: PrefetchRequest[] = [];
    const files = browser.getFiles();
    for (let i = 0; i < files.length; i++) {
      const nextFile = files[i];
      if (!nextFile.cached) {
        const item = new PlayItem({
          file: nextFile,
          collection: $selectedCollection,
          position: i,
        });
        preCaches.push({
          url: item.url,
          folderPosition: item.position,
          lowPriority: true,
        });
      }
    }
    if (cache && preCaches.length > 0) {
      console.log(`Try to cache ${preCaches.length} files`);
      cache.cacheAhead(preCaches);
    }
  }

  let searchValue: string;

  function checkSearch(evt: KeyboardEvent) {
    if (evt.key === "Enter" && searchValue.length > 0) {
      $currentFolder = { value: searchValue, type: FolderType.SEARCH };
    }
  }

  let error: string = null;

  onMount(async () => {
    try {
      await loadCollections();
    } catch (e) {
      console.error("Error loading initial lists", e);
      if (e instanceof ResponseError) {
        if (e.response.status === 401) {
          $isAuthenticated = false;
          // try to load again after authentication
          const unsubscribeAuthentication = isAuthenticated.subscribe(
            async (ok) => {
              if (ok) {
                try {
                  await loadCollections();
                } catch (e) {
                  error = `Fail to load collections after authentication, one reason can be insecure context and API on different origin`;
                }
              }
            },
            () => unsubscribeAuthentication()
          );
        } else {
          error = `Unexpected respose from server: ${e.response.status} ${e}`;
        }
      } else {
        error = `Cannot contact server: ${e}`;
      }
    }
  });

  $: console.debug("Selected collection is " + $selectedCollection);

  let showSearch = true;
  let showCollectionSelect = true;
  let showLogo = true;
  let smallScreen = false;

  windowSize.subscribe((sz) => {
    if (sz.width <= SMALL_SCREEN_WIDTH_LIMIT) {
      if (!smallScreen) {
        showSearch = false;
        showCollectionSelect = false;
        showLogo = true;
      }
      smallScreen = true;
    } else {
      showSearch = true;
      showCollectionSelect = true;
      smallScreen = false;
      showLogo = true;
    }
  });

  function toggleCollectionsSelect() {
    if (showCollectionSelect) {
      showCollectionSelect = false;
      showSearch = false;
      showLogo = true;
    } else {
      showCollectionSelect = true;
      showSearch = false;
      showLogo = false;
    }
  }

  function toggleSearch() {
    if (showSearch) {
      showSearch = false;
      showCollectionSelect = false;
      showLogo = true;
    } else {
      showSearch = true;
      showCollectionSelect = false;
      showLogo = false;
    }
  }

  function closeNavInput() {
    showSearch = false;
    showCollectionSelect = false;
    showLogo = true;
  }

  // Preferch Download section

  const DOWNLOAD_DIALOG_ID = "cancel-prefetch-dialog";
  const ABOUT_DIALOG_ID = "about-dialog";

  let cancelPrefetchDialog: ConfirmDialog;

  function showDownloadDialog(evt) {
    cancelPrefetchDialog.toggleModal(evt);
  }

  function cancelAllPrefetch() {
    console.debug("Cancel all prefetch loads");
    cache.cancelPendingLoads("", true, true);
  }

  // About Dialog

  let aboutDialog: ConfirmDialog;

  function showAboutDialog() {
    aboutDialog.toggleModal();
  }

  // Sleep Timer Section

  let sleepTimer: number | null = null;
  let player: Player;
  let shakeDetector: ShakeDetector = null;
  const clearShakeDetector = () => {
    if (shakeDetector) {
      shakeDetector.finish();
      shakeDetector = null;
    }
  };

  function startSleepTimer() {
    if (sleepTimer !== null) return;
    // Interval must be registered synchronously, otherwise repeated changes of sleepTime
    // while sounds are loading would start several intervals and only last one is cleared.
    const ac = createAudioContext();
    let soundSleep: AudioBuffer | null = null;
    let soundExtended: AudioBuffer | null = null;
    loadAudioFile("static/will_sleep_soon.mp3", ac)
      .then((s) => (soundSleep = s))
      .catch((e) => console.error("Cannot load sleep sound", e));
    loadAudioFile("static/extended.mp3", ac)
      .then((s) => (soundExtended = s))
      .catch((e) => console.error("Cannot load extended sound", e));

    sleepTimer = window.setInterval(() => {
      const nextTime = $sleepTime - 1;

      if (nextTime <= 0) {
        try {
          player?.pause();
        } finally {
          stopSleepTimer();
        }
        return;
      }

      if (nextTime === 1) {
        if (soundSleep) playBuffer(soundSleep, ac);
        clearShakeDetector();
        shakeDetector = new ShakeDetector((how) => {
          $sleepTime += $config.sleepTimerExtend;
          if (soundExtended) playBuffer(soundExtended, ac);
          clearShakeDetector();
        });
      }
      $sleepTime = nextTime;
    }, 60000);
  }

  sleepTime.subscribe((time) => {
    if (time <= 0) {
      stopSleepTimer();
      return;
    }
    if (time > 1 && shakeDetector != null) {
      clearShakeDetector();
    }

    if (sleepTimer === null) {
      startSleepTimer();
    }
  });

  function stopSleepTimer() {
    if (sleepTimer !== null) window.clearInterval(sleepTimer);
    sleepTimer = null;
    clearShakeDetector();
    if ($sleepTime !== 0) $sleepTime = 0;
  }

  let showComponent: "browser" | "config" | "recent" = "browser";

  selectedCollection.subscribe((_col) => {
    showComponent = "browser";
  });

  currentFolder.subscribe((_folder) => {
    showComponent = "browser";
  });
</script>

<main>
  {#if error}
    <h2>Error!</h2>
    <p>{error}</p>
  {:else if !$isAuthenticated}
    <Login />
  {:else}
    <div class="head">
      <nav class="nav-bar">
        {#if showLogo}
          <ul>
            <li>
              <h4 class="logo">
                <a href=".">
                  {#if smallScreen}
                    as
                  {:else}
                    audioserve
                  {/if}
                </a>
              </h4>
            </li>
          </ul>
        {/if}
        <ul class="right-bar">
          <li class="search-bar-box">
            <div class="search-bar">
              {#if showCollectionSelect}
                <CollectionSelector selected={$selectedCollection} />
                {#if smallScreen}
                  <!-- svelte-ignore a11y-click-events-have-key-events -->
                  <span
                    role="button"
                    tabindex="0"
                    class="button-like"
                    aria-label="Close collection list"
                    on:click={closeNavInput}><CloseIcon size="1.6rem" /></span
                  >
                {/if}
              {/if}

              {#if showSearch}
                <input
                  type="text"
                  name="search"
                  enterkeyhint="search"
                  inputmode="search"
                  placeholder="Search"
                  on:keyup={checkSearch}
                  bind:value={searchValue}
                  use:gainFocus
                />
                {#if smallScreen}
                  <!-- svelte-ignore a11y-click-events-have-key-events -->
                  <span
                    role="button"
                    tabindex="0"
                    class="button-like"
                    aria-label="Close search"
                    on:click={closeNavInput}><CloseIcon size="1.6rem" /></span
                  >
                {/if}
              {/if}
            </div>
          </li>
          <li class="icons">
            {#if !showCollectionSelect && !showSearch && smallScreen}
              <!-- svelte-ignore a11y-click-events-have-key-events -->
              <span
                role="button"
                tabindex="0"
                class="button-like"
                aria-label="Open collection list"
                on:click={toggleCollectionsSelect}
                ><CollectionsIcon size="1.5rem" /></span
              >
              <!-- svelte-ignore a11y-click-events-have-key-events -->
              <span
                role="button"
                tabindex="0"
                class="button-like"
                aria-label="Open search"
                on:click={toggleSearch}><SearchIcon size="1.5rem" /></span
              >
            {/if}
            {#if (!showCollectionSelect && !showSearch) || !smallScreen}
              {#if $pendingDownloads > 0}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <span
                  role="button"
                  tabindex="0"
                  aria-label="Pending downloads"
                  on:click={showDownloadDialog}
                  class="with-text button-like"
                >
                  <DownloadIcon size="1.5rem" />
                  <span>{$pendingDownloads}</span>
                </span>
              {/if}

              {#if $sleepTime > 0}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <span
                  role="button"
                  tabindex="0"
                  aria-label="Stop sleep timer"
                  on:click={() => {
                    $sleepTime = 0;
                  }}
                  class="with-text button-like"
                >
                  <SleepCancelIcon size="1.5rem" />
                  <span>{$sleepTime}</span>
                </span>
              {:else}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <span
                  role="button"
                  tabindex="0"
                  class="button-like"
                  aria-label="Start sleep timer"
                  on:click={() => {
                    $sleepTime = $config.sleepTimerPeriod;
                  }}
                >
                  <SleepIcon size="1.5rem" />
                </span>
              {/if}
            {/if}
            <Menu on:menu={actOnMenu} />
          </li>
        </ul>
      </nav>
    </div>

    {#if showComponent == "config"}
      <div class="browser">
        <ConfigEditor
          on:finished={() => {
            showComponent = "browser";
          }}
        />
      </div>
    {:else if showComponent == "recent"}
      <div class="browser">
        <Recent on:close={() => (showComponent = "browser")} />
      </div>
    {:else}
      <Breadcrumb />
      <div class="browser" bind:this={container}>
        {#if isInitialized}
          <Browser {container} infoOpen={!smallScreen} bind:this={browser} />
        {/if}
      </div>
    {/if}
    {#if $playItem}
      <div class="player" role="region" aria-label="Player">
        <Player
          bind:this={player}
          on:navigate={(evt) => browser?.navigate(evt.detail)}
        />
      </div>
    {/if}
  {/if}
</main>

<ConfirmDialog
  id={DOWNLOAD_DIALOG_ID}
  bind:this={cancelPrefetchDialog}
  confirmAction={cancelAllPrefetch}
>
  <svelte:fragment slot="header">Cancel All Running Loads?</svelte:fragment>
  <svelte:fragment slot="body"
    >Do you want to cancel all currently running loads of audio files?</svelte:fragment
  >
</ConfirmDialog>

<ConfirmDialog id={ABOUT_DIALOG_ID} noConfirm={true} bind:this={aboutDialog}>
  <svelte:fragment slot="header">Audioserve Web Client</svelte:fragment>
  <svelte:fragment slot="body">
    <p>
      New PWA client built with Svelte and TypeScript<br />
      <a href="https://github.com/izderadicka/audioserve-web">Check it's site</a
      >
    </p>
    {#if !cache}
      <p class="red">Cache via service worker is not available</p>
    {/if}
    <p>Version: {APP_VERSION}({APP_COMMIT})</p>
    <p>Server Version: {$collections?.version} ({$collections?.commit})</p>
  </svelte:fragment>
</ConfirmDialog>

<div class="toaster">
  <SvelteToast options={{ pausable: true, initial: 0, next: 1 }} />
</div>

<style>
  .icons span.with-text {
    display: inline-flex;
  }

  .red {
    color: red;
  }

  .with-text span {
    color: var(--contrast);
    margin-left: 0.2rem;
  }

  .logo {
    margin-bottom: 0;
  }

  .icons {
    display: flex;
  }
  .right-bar {
    flex-grow: 1;
  }

  .search-bar {
    display: flex;
    flex-direction: row;
  }

  .search-bar-box {
    flex-grow: 1;
  }

  .search-bar-box input {
    margin-bottom: 0;
  }
  main {
    padding: 16px;
    display: flex;
    flex-flow: column;
    height: 100%;
  }

  .head {
    flex: 0 1 auto;
  }
  .browser {
    flex: 1 1 auto;
    overflow-y: scroll;
    position: relative;
  }
  .player {
    flex: 0 1 auto;
  }

  @media (max-height: 740px) {
    main {
      padding-top: 4px;
      padding-bottom: 0px;
    }
  }
</style>
