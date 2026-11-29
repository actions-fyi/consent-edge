/**
 * A route that has not been converted. It uses the raw binding exactly as it did before the
 * framework arrived, and keeps working next to the converted routes.
 */

/** `GET /legacy/users/:id`: answers with the user's locale. */
export async function legacyUser(env: Env, id: string): Promise<Response> {
  const user = await env.DB.prepare("SELECT locale FROM users WHERE id = ?1 LIMIT 1")
    .bind(id)
    .first<{ locale: string }>();
  return user ? Response.json(user) : new Response(null, { status: 404 });
}
