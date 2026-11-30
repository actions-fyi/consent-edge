<script lang="ts">
  /** The frame of the privacy portal. */
  import LanguageSwitch from "../shared/components/LanguageSwitch.svelte";
  import Problem from "../shared/components/Problem.svelte";
  import { locale, t } from "../shared/i18n/locale.svelte.ts";
  import type { MessageKey } from "../shared/i18n/translate.ts";
  import { matchPath } from "../shared/lib/router.svelte.ts";
  import { describeSubject } from "../shared/lib/subject.ts";
  import { router, session, start } from "./app.svelte.ts";
  import Choices from "./views/Choices.svelte";
  import History from "./views/History.svelte";
  import Requests from "./views/Requests.svelte";
  import Versions from "./views/Versions.svelte";
  import VersionView from "./views/VersionView.svelte";

  const NAV: readonly { path: string; label: MessageKey }[] = [
    { path: "/", label: "user.nav.choices" },
    { path: "/versions", label: "user.nav.versions" },
    { path: "/requests", label: "user.nav.requests" },
    { path: "/history", label: "user.nav.history" },
  ];

  void start();

  const current = $derived(session());
  const path = $derived(router.path);
  const section = $derived(`/${path.split("/")[1] ?? ""}`);
  const versionRoute = $derived(matchPath("/versions/:number", path));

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
    <a class="brand" href={router.href("/")}>{t("user.title")}</a>
    <LanguageSwitch />
  </div>
</header>

{#if current.status === "open"}
  {@const who = describeSubject(current.info.subject)}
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
    <p class="small muted" data-testid="context">
      {t("user.context.app", { app: current.info.app })}
      {#if who.kind === "organisation"}
        · {t("user.context.for_org", { org: who.id })}
      {:else if who.kind === "device"}
        · {t("user.context.device")}
      {/if}
    </p>
    {#if who.kind === "organisation"}
      <div class="notice" role="note" data-testid="org-context">
        <div class="grow stack tight">
          <strong>{t("user.org.title", { org: who.id })}</strong>
          <span>{t("user.org.acting")}</span>
        </div>
      </div>
    {/if}

    {#if path === "/"}
      <Choices api={current.api} session={current.info} />
    {:else if path === "/versions"}
      <Versions api={current.api} />
    {:else if versionRoute}
      {#key path}
        <VersionView api={current.api} number={Number(versionRoute["number"])} />
      {/key}
    {:else if path === "/requests"}
      <Requests api={current.api} session={current.info} />
    {:else if path === "/history"}
      <History api={current.api} />
    {:else}
      <div class="stack">
        <h1>{t("notfound.title")}</h1>
        <p><a href={router.href("/")}>{t("notfound.back")}</a></p>
      </div>
    {/if}
  </main>
{:else}
  <main id="main" class="frame-main stack prose" tabindex="-1">
    {#if current.status === "opening"}
      <p class="muted" role="status">{t("state.loading")}</p>
    {:else}
      <h1>
        {current.status === "expired" ? t("user.session.expired_title") : t("user.session.title")}
      </h1>
      {#if current.status === "refused"}
        <Problem error={current.error} />
      {/if}
      <p>
        {current.status === "expired" ? t("user.session.expired_text") : t("user.session.text")}
      </p>
      <p class="muted">{t("user.session.why")}</p>
    {/if}
  </main>
{/if}
