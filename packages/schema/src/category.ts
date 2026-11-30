/**
 * Categories: the groups declarations are shown in, and how each behaves for regional rules and
 * Global Privacy Control (protocol §3, "Categories").
 */
import * as v from "valibot";

/** The base categories. Every category is one of them or names the one it behaves like. */
export const BASE_CATEGORIES = [
  "necessary",
  "functionality",
  "experience",
  "measurement",
  "marketing",
] as const;
/** One of {@link BASE_CATEGORIES}. */
export type BaseCategory = (typeof BASE_CATEGORIES)[number];
/** Valibot schema for {@link BaseCategory}. */
export const BaseCategorySchema = v.picklist(BASE_CATEGORIES);

/** The category of a required declaration that names none. */
export const DEFAULT_REQUIRED_CATEGORY: BaseCategory = "necessary";

/** A category ID: a base category, or one the policy adds. */
export type CategoryId = string;

/** True for a base category. */
export function isBaseCategory(value: unknown): value is BaseCategory {
  return (BASE_CATEGORIES as readonly unknown[]).includes(value);
}

/** Valibot schema for a category ID: 1 to 64 of `a-z 0-9 -`, not starting or ending with `-`. */
export const CategoryIdSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, "Expected a category ID"),
);

/** Valibot schema for a category's label: one line of 1 to 64 characters. */
export const CategoryLabelSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(64),
  // oxlint-disable-next-line no-control-regex
  v.regex(/^[^\u0000-\u001F\u007F"]*$/, "Expected one line of text without quotation marks"),
  v.check((value) => value === value.trim(), "Expected no surrounding whitespace"),
);

/**
 * Valibot schema for a category a policy adds (protocol §3): its ID, the base category it behaves
 * like, and optionally the label it is shown under.
 */
export const AddedCategorySchema = v.strictObject({
  id: CategoryIdSchema,
  base: BaseCategorySchema,
  label: v.exactOptional(CategoryLabelSchema),
});
/** A category a policy adds. */
export type AddedCategory = v.InferOutput<typeof AddedCategorySchema>;

/**
 * The base category a category behaves like: itself for a base category, the named base for an
 * added one, `undefined` for a category the policy does not know.
 */
export function baseCategory(
  category: CategoryId,
  added: readonly AddedCategory[] = [],
): BaseCategory | undefined {
  if (isBaseCategory(category)) return category;
  return added.find((entry) => entry.id === category)?.base;
}

/** The labels of the base categories, for the languages consentedge has texts in. */
export const CATEGORY_LABELS: Readonly<
  Record<"en" | "de", Readonly<Record<BaseCategory, string>>>
> = {
  en: {
    necessary: "Necessary",
    functionality: "Functionality",
    experience: "Experience",
    measurement: "Measurement",
    marketing: "Marketing",
  },
  de: {
    necessary: "Erforderlich",
    functionality: "Funktionen",
    experience: "Nutzungserlebnis",
    measurement: "Messung",
    marketing: "Marketing",
  },
};

/**
 * The order in which categories are shown: the base categories in the order of
 * {@link BASE_CATEGORIES}, each followed by the added categories that behave like it, in the order
 * the policy adds them.
 */
export function categoryOrder(added: readonly AddedCategory[] = []): CategoryId[] {
  const order: CategoryId[] = [];
  for (const base of BASE_CATEGORIES) {
    order.push(base);
    for (const entry of added) if (entry.base === base) order.push(entry.id);
  }
  return order;
}
