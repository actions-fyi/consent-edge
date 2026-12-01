<script lang="ts">
  /** The frame of the admin dashboard: header, navigation, setup banner and the current view. */
  import { ApiError } from "../shared/api/client.ts";
  import LanguageSwitch from "../shared/components/LanguageSwitch.svelte";
  import Problem from "../shared/components/Problem.svelte";
  import { locale, t } from "../shared/i18n/locale.svelte.ts";
  import type { MessageKey } from "../shared/i18n/translate.ts";
  import { matchPath } from "../shared/lib/router.svelte.ts";
  import { router, setup } from "./app.svelte.ts";
  import AppEdit from "./views/AppEdit.svelte";
  import Apps from "./views/Apps.svelte";
  import Findings from "./views/Findings.svelte";
  import Log from "./views/Log.svelte";
  import Overview from "./views/Overview.svelte";
  import Policy from "./views/Policy.svelte";
  import PolicyDetail from "./views/PolicyDetail.svelte";
  import PolicyEditor from "./views/PolicyEditor.svelte";
  import Proof from "./views/Proof.svelte";
  import Records from "./views/Records.svelte";
  import Requests from "./views/Requests.svelte";
  import Ropa from "./views/Ropa.svelte";
  import Setup from "./views/Setup.svelte";
  import SignIn from "./views/SignIn.svelte";
  import Tasks from "./views/Tasks.svelte";

  const NAV: readonly { path: string; label: MessageKey }[] = [
    { path: "/", label: "nav.overview" },
    { path: "/policy", label: "nav.policy" },
    { path: "/findings", label: "nav.findings" },
    { path: "/requests", label: "nav.requests" },
    { path: "/tasks", label: "nav.tasks" },
    { path: "/records", label: "nav.records" },
    { path: "/apps", label: "nav.apps" },
    { path: "/processing", label: "nav.ropa" },
    { path: "/log", label: "nav.log" },
    { path: "/setup", label: "nav.setup" },
  ];

  const path = $derived(router.path);
  const section = $derived(`/${path.split("/")[1] ?? ""}`);
  const params = (pattern: string): Record<string, string> | null => matchPath(pattern, path);

  /** A sign-in that is missing or not configured: nothing but an explanation can be shown. */
  const refused = $derived(
    setup.error instanceof ApiError && [401, 403, 404].includes(setup.error.status)
      ? setup.error
      : null,
  );

  $effect(() => {
    document.documentElement.lang = locale();
  });
  let first = true;
  $effect(() => {
    void router.path;
    if (first) first = false;
    else document.body.dataset["navigated"] = "true";
  });
</script>

<svelte:document onclick={router.follow} />

<a class="skip" href="#main">{t("nav.skip")}</a>
<header class="frame-head">
  <div class="frame-head-inner">
    <a class="brand" href={router.href("/")}>{t("app.name")}<small>{t("admin.title")}</small></a>
    <div class="row">
      {#if setup.value}
        <span class="small muted" data-testid="identity"
          >{t("admin.signed_in", { identity: setup.value.identity })}</span
        >
      {/if}
      <LanguageSwitch />
    </div>
  </div>
</header>

{#if refused}
  <main id="main" class="frame-main" tabindex="-1"><SignIn error={refused} /></main>
{:else}
  <nav class="nav" aria-label={t("nav.label")}>
    <ul>
      {#each NAV as item (item.path)}
        <li>
          <a href={router.href(item.path)} aria-current={section === item.path ? "page" : undefined}
            >{t(item.label)}</a
          >
        </li>
      {/each}
    </ul>
  </nav>
  <main id="main" class="frame-main stack loose" tabindex="-1">
    {#if setup.error !== undefined}
      <Problem error={setup.error} retry={() => void setup.reload()} />
    {/if}
    {#if setup.value && !setup.value.complete}
      <div class="notice warn" role="status" data-testid="setup-banner">
        <div class="grow stack tight">
          <strong>{t("setup.banner.title")}</strong>
          <span>{t("setup.banner.text")}</span>
        </div>
        {#if path !== "/setup"}
          <a class="button" href={router.href("/setup")}>{t("setup.banner.action")}</a>
        {/if}
      </div>
    {/if}

    {#if path === "/"}
      <Overview />
    {:else if path === "/setup"}
      <Setup />
    {:else if path === "/apps"}
      <Apps />
    {:else if path === "/apps/new"}
      <AppEdit app={null} />
    {:else if params("/apps/:app")}
      {#key path}<AppEdit app={params("/apps/:app")?.["app"] ?? null} />{/key}
    {:else if path === "/policy"}
      <Policy app={null} />
    {:else if params("/policy/:app/edit")}
      {#key path}<PolicyEditor app={params("/policy/:app/edit")?.["app"] ?? ""} />{/key}
    {:else if params("/policy/:app/:number")}
      {#key path}
        <PolicyDetail
          app={params("/policy/:app/:number")?.["app"] ?? ""}
          number={Number(params("/policy/:app/:number")?.["number"])}
        />
      {/key}
    {:else if params("/policy/:app")}
      {#key path}<Policy app={params("/policy/:app")?.["app"] ?? null} />{/key}
    {:else if path === "/findings"}
      <Findings />
    {:else if params("/records/:app/:id")}
      {#key path}
        <Proof
          app={params("/records/:app/:id")?.["app"] ?? ""}
          id={params("/records/:app/:id")?.["id"] ?? ""}
        />
      {/key}
    {:else if path === "/records"}
      <Records />
    {:else if path === "/requests"}
      <Requests />
    {:else if path === "/tasks"}
      <Tasks />
    {:else if path === "/processing"}
      <Ropa />
    {:else if path === "/log"}
      <Log />
    {:else}
      <div class="stack">
        <h1>{t("notfound.title")}</h1>
        <p><a href={router.href("/")}>{t("notfound.back")}</a></p>
      </div>
    {/if}
  </main>
{/if}
