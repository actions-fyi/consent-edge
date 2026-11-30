/**
 * The script of the consent page and the merge prompt (protocol §7, "Proof of consent"). It
 * records the interaction on this page only: pointer, touch and scroll samples and the class of
 * each key press, with the time since the page was shown. Nothing leaves the browser until a
 * button is pressed; leaving the page discards it. With the press it submits the choice, the
 * samples, the pressed button's text and boundaries, and where the policy ends.
 */

interface PageData {
  post: string;
  policy: boolean;
  return: string;
  echo: Record<string, unknown>;
  failed: string;
  changed: string;
}

type PointSample = [kind: "m" | "d" | "u" | "a" | "t" | "e" | "s", t: number, x: number, y: number];
type KeySample = [kind: "k", t: number, key: string];
type Sample = PointSample | KeySample;

const whole = (value: number): number => Math.min(1_000_000, Math.max(0, Math.round(value)));

const keyClass = (key: string): string => {
  if (key === "Tab") return "t";
  if (key === "Enter") return "e";
  if (key === " " || key === "Spacebar") return "s";
  if (key.startsWith("Arrow")) return "a";
  if (key === "PageUp" || key === "PageDown" || key === "Home" || key === "End") return "p";
  return "o";
};

const needs = (box: HTMLInputElement): string[] =>
  (box.dataset["depends"] ?? "").split(" ").filter((id) => id !== "");

(() => {
  const element = document.getElementById("consentedge-data");
  const form = document.getElementById("consentedge-form");
  const status = document.getElementById("consentedge-status");
  if (!element || !form || !status) return;
  const data = JSON.parse(element.textContent ?? "{}") as PageData;

  const MAX_SAMPLES = 8000;
  const shown = performance.now();
  let samples: Sample[] = [];
  let dropped = 0;
  let lastTime = 0;
  let lastMove = -100;
  let lastScroll = -100;
  let scrollPending = false;

  const time = (): number => {
    lastTime = Math.max(lastTime, Math.round(performance.now() - shown));
    return lastTime;
  };
  const isMove = (sample: Sample | undefined): boolean =>
    sample !== undefined && (sample[0] === "m" || sample[0] === "t" || sample[0] === "s");
  const thin = (): void => {
    // Every second sample inside a run of moves or scrolls goes; presses and keys stay.
    const kept: Sample[] = [];
    let run = 0;
    samples.forEach((sample, index) => {
      const inRun = isMove(sample);
      run = inRun && samples[index - 1]?.[0] === sample[0] ? run + 1 : 0;
      if (inRun && samples[index + 1]?.[0] === sample[0] && run % 2 === 1) return;
      kept.push(sample);
    });
    dropped += samples.length - kept.length;
    samples = kept;
  };
  const push = (sample: Sample): void => {
    samples.push(sample);
    if (samples.length > MAX_SAMPLES) thin();
  };
  const scrolled = (): void => {
    scrollPending = false;
    lastScroll = time();
    push(["s", lastScroll, whole(window.scrollX), whole(window.scrollY)]);
  };
  const settle = (): void => {
    if (scrollPending) scrolled();
  };

  addEventListener(
    "scroll",
    () => {
      if (time() - lastScroll >= 40) scrolled();
      else scrollPending = true;
    },
    { passive: true },
  );
  addEventListener(
    "pointermove",
    (event) => {
      const now = time();
      if (now - lastMove < 16) return;
      lastMove = now;
      push([
        event.pointerType === "touch" ? "t" : "m",
        now,
        whole(event.pageX),
        whole(event.pageY),
      ]);
    },
    { passive: true, capture: true },
  );
  addEventListener(
    "pointerdown",
    (event) => {
      settle();
      push([
        event.pointerType === "touch" ? "a" : "d",
        time(),
        whole(event.pageX),
        whole(event.pageY),
      ]);
    },
    { passive: true, capture: true },
  );
  addEventListener(
    "pointerup",
    (event) => {
      settle();
      push([
        event.pointerType === "touch" ? "e" : "u",
        time(),
        whole(event.pageX),
        whole(event.pageY),
      ]);
    },
    { passive: true, capture: true },
  );
  addEventListener(
    "keydown",
    (event) => {
      if (event.repeat) return;
      settle();
      // The class of the key only. Which key was pressed is not recorded.
      push(["k", time(), keyClass(event.key)]);
    },
    { passive: true, capture: true },
  );

  // A box that needs another is ticked with it, and unticked with it.
  const boxes = [...form.querySelectorAll<HTMLInputElement>('input[name="declaration"]')];
  form.addEventListener("change", (event) => {
    const changed = event.target;
    if (!(changed instanceof HTMLInputElement) || changed.name !== "declaration") return;
    for (let pass = 0; pass < boxes.length; pass += 1) {
      for (const box of boxes) {
        const required = needs(box).map((id) => boxes.find((other) => other.value === id));
        if (changed.checked) {
          if (box.checked) for (const other of required) if (other) other.checked = true;
        } else if (required.some((other) => other && !other.checked)) {
          box.checked = false;
        }
      }
    }
  });

  const buttons = [...form.querySelectorAll<HTMLButtonElement>("button[data-button]")];
  const say = (text: string): void => {
    status.textContent = text;
    status.hidden = text === "";
  };

  /** Ends the recording with the press and says how the button was pressed. */
  const activation = (): "pointer" | "touch" | "keyboard" => {
    // Moves and scrolls after the release are after the press: they are not part of it.
    let end = samples.length;
    while (end > 0 && isMove(samples[end - 1])) end -= 1;
    const last = samples[end - 1];
    if (last && (last[0] === "u" || last[0] === "e")) {
      samples.length = end;
      return last[0] === "u" ? "pointer" : "touch";
    }
    const tail = samples[samples.length - 1];
    if (!(tail && tail[0] === "k" && (tail[2] === "e" || tail[2] === "s"))) {
      // Pressed without a pointer or key event, as assistive technology does: recorded as the
      // activation key it stands for.
      push(["k", time(), "e"]);
    }
    return "keyboard";
  };

  const submit = async (button: HTMLButtonElement): Promise<void> => {
    settle();
    const how = activation();
    const rect = button.getBoundingClientRect();
    const left = Math.floor(rect.left + window.scrollX);
    const top = Math.floor(rect.top + window.scrollY);
    const end = document.getElementById("choice");
    const body = {
      ...data.echo,
      button: button.dataset["button"],
      selected: boxes.filter((box) => box.checked).map((box) => box.value),
      return: data.return,
      capture: {
        samples,
        dropped,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        policyEnd:
          data.policy && end ? whole(end.getBoundingClientRect().top + window.scrollY) : null,
        button: {
          id: button.dataset["button"],
          text: (button.textContent ?? "").trim(),
          rect: {
            x: Math.max(0, left),
            y: Math.max(0, top),
            width: Math.ceil(rect.right + window.scrollX) - left,
            height: Math.ceil(rect.bottom + window.scrollY) - top,
          },
        },
        activation: how,
      },
    };
    for (const other of buttons) other.disabled = true;
    say("");
    try {
      const response = await fetch(data.post, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin",
      });
      if (response.ok) {
        const answer = (await response.json()) as { redirect?: string };
        location.assign(answer.redirect ?? data.return);
        return;
      }
      if (response.status === 409) {
        say(data.changed);
        setTimeout(() => location.reload(), 1500);
        return;
      }
    } catch {
      // Reported below.
    }
    say(data.failed);
    for (const other of buttons) other.disabled = false;
  };

  for (const button of buttons) {
    button.addEventListener("click", (event) => {
      // Only a press of the user counts. A click a script made up is ignored.
      if (!event.isTrusted) return;
      void submit(button);
    });
  }
})();
