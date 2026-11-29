/**
 * Entry point of the test Worker. The tests call the SDK directly; this only has to exist so that
 * workerd has a Worker to run them in.
 */
export default {
  fetch(): Response {
    return new Response(null, { status: 204 });
  },
} satisfies ExportedHandler<Env>;
