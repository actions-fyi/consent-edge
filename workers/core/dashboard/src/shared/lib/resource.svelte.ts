/**
 * Something loaded from the API: its value, whether it is loading, and why loading failed.
 */

/** A loaded value with its loading state. */
export interface Resource<T> {
  /** The value; undefined until the first load succeeded. */
  readonly value: T | undefined;
  readonly loading: boolean;
  /** What the last load failed with; undefined if it succeeded. */
  readonly error: unknown;
  /** Loads again. The previous value stays visible meanwhile. */
  reload(): Promise<void>;
}

/** Loads a value now and on every `reload()`. A slower earlier load never replaces a later one. */
export function resource<T>(load: () => Promise<T>): Resource<T> {
  const state = $state<{ value: T | undefined; loading: boolean; error: unknown }>({
    value: undefined,
    loading: true,
    error: undefined,
  });
  let latest = 0;

  async function reload(): Promise<void> {
    const run = ++latest;
    state.loading = true;
    try {
      const value = await load();
      if (run !== latest) return;
      state.value = value;
      state.error = undefined;
    } catch (error) {
      if (run !== latest) return;
      state.error = error;
    } finally {
      if (run === latest) state.loading = false;
    }
  }

  void reload();

  return {
    get value() {
      return state.value;
    },
    get loading() {
      return state.loading;
    },
    get error() {
      return state.error;
    },
    reload,
  };
}
