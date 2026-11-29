// The style sheets are imported for their effect: the build links them from the page.
/* oxlint-disable import/no-unassigned-import */
import { mount } from "svelte";
import "../shared/styles/tokens.css";
import "../shared/styles/base.css";
import "../shared/styles/components.css";
import App from "./App.svelte";

const target = document.querySelector("#app");
if (target) mount(App, { target });
