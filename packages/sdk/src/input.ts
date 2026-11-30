/**
 * Inputs of a request. Data enters through these functions and is labelled here: each names the
 * declaration the data is collected under.
 */
import { withoutReceived } from "@consentedge/schema";
import * as v from "valibot";
import { InputError, ScopeError } from "./errors.ts";
import { seal, type Labelled } from "./labelled.ts";
import type { DeclarationId } from "./register.ts";
import { currentScope, type Scope } from "./scope.ts";

function requestOf(scope: Scope): Request {
  if (!scope.request) throw new ScopeError("There is no request outside a fetch handler");
  return scope.request;
}

async function parseBody(request: Request): Promise<unknown> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  try {
    if (type === "application/x-www-form-urlencoded" || type === "multipart/form-data") {
      const fields: Record<string, string> = {};
      for (const [name, value] of await request.formData()) {
        if (typeof value === "string") fields[name] = value;
      }
      return fields;
    }
    return await request.json();
  } catch {
    throw new InputError([{ path: "", message: "The body is not JSON or a form" }]);
  }
}

/** Validates a raw input against a schema. Throws {@link InputError} without the value. */
export function validate<S extends v.GenericSchema>(schema: S, value: unknown): v.InferOutput<S> {
  const parsed = v.safeParse(schema, value);
  if (parsed.success) return parsed.output;
  throw new InputError(
    parsed.issues.map((issue) => ({
      path: v.getDotPath(issue) ?? "",
      message: withoutReceived(issue.message),
    })),
  );
}

/**
 * Reads the request body (JSON, or the string fields of a form), validates it with a Valibot
 * schema and labels the result with a declaration. The body is read once per request: several
 * calls with different schemas each take their part of it. Throws `InputError` (status 400 when
 * the handler lets it pass) for a body that does not fit.
 */
export async function readBody<const Id extends DeclarationId, S extends v.GenericSchema>(
  declaration: Id,
  schema: S,
): Promise<Labelled<v.InferOutput<S>, Id>> {
  const scope = currentScope();
  scope.body ??= parseBody(requestOf(scope));
  return seal(validate(schema, await scope.body), [declaration]);
}

/** Reads one query parameter, labelled with a declaration. `null` when it is absent. */
export function readQuery<const Id extends DeclarationId>(
  declaration: Id,
  name: string,
): Labelled<string | null, Id> {
  const request = requestOf(currentScope());
  return seal(new URL(request.url).searchParams.get(name), [declaration]);
}

/** Reads one request header, labelled with a declaration. `null` when it is absent. */
export function readHeader<const Id extends DeclarationId>(
  declaration: Id,
  name: string,
): Labelled<string | null, Id> {
  return seal(requestOf(currentScope()).headers.get(name), [declaration]);
}

/** Reads one cookie of the request, labelled with a declaration. `null` when it is absent. */
export function readCookie<const Id extends DeclarationId>(
  declaration: Id,
  name: string,
): Labelled<string | null, Id> {
  const header = requestOf(currentScope()).headers.get("cookie") ?? "";
  let found: string | null = null;
  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index > 0 && pair.slice(0, index).trim() === name) {
      found = pair.slice(index + 1).trim();
      break;
    }
  }
  return seal(found, [declaration]);
}

/**
 * Labels a path parameter the app's router took from the URL. The SDK does not know the app's
 * routes, so the router's value is handed over here, with the parameter's name.
 */
export function readParam<const Id extends DeclarationId, T extends string | number>(
  declaration: Id,
  _name: string,
  value: T,
): Labelled<T, Id> {
  currentScope();
  return seal(value, [declaration]);
}
