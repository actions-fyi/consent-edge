<script lang="ts">
  /** The frame of the user dashboard, the privacy centre. */
  import LanguageSwitch from "../shared/components/LanguageSwitch.svelte";
  import Problem from "../shared/components/Problem.svelte";
  import { locale, t } from "../shared/i18n/locale.svelte.ts";
  import type { MessageKey } from "../shared/i18n/translate.ts";
  import { matchPath } from "../shared/lib/router.svelte.ts";
  import { describeSubject } from "../shared/lib/subject.ts";
  import { router, session, start } from "./app.svelte.ts";
  import Choices from "./views/Choices.svelte";
  import DocumentView from "./views/DocumentView.svelte";
  import Documents from "./views/Documents.svelte";
  import History from "./views/History.svelte";
  import Requests from "./views/Requests.svelte";

  const NAV: readonly { path: string; label: MessageKey }[] = [
    { path: "/", label: "user.nav.choices" },
    { path: "/documents", label: "user.nav.documents" },
    { path: "/requests", label: "user.nav.requests" },
    { path: "/history", label: "user.nav.history" },
  ];

  void start();

  const current = $derived(session());
  const path = $derived(router.path);
  const section = $derived(`/${path.split("/")[1] ?? ""}`);
  const documentRoute = $derived(
    matchPath("/documents/:document", path) ?? matchPath("/documents/:document/:version", path),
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
    {#if current.info.org}
      <div class="notice" role="note" data-testid="org-context">
        <div class="grow stack tight">
          <strong
            >{t("user.org.title", { org: describeSubject(current.info.org).id })}</strong
          >
          <span
            >{who.kind === "organisation" ? t("user.org.acting") : t("user.org.member")}</span
          >
        </div>
      </div>
    {/if}

    {#if path === "/"}
      <Choices api={current.api} session={current.info} />
    {:else if path === "/documents"}
      <Documents api={current.api} />
    {:else if documentRoute}
      {#key path}
        <DocumentView
          api={current.api}
          session={current.info}
          document={documentRoute["document"] ?? ""}
          version={documentRoute["version"] ?? null}
        />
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
