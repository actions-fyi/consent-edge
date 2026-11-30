/**
 * Entry point of the test Worker. The tests call the SDK directly; this exists so that workerd
 * has a Worker to run them in, and a consumer for the test queue: it keeps every message body it
 * receives, so that a test can see what the SDK sent through the real queue.
 */
export default {
  fetch(): Response {
    return new Response(null, { status: 204 });
  },
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS queue_seen (body TEXT NOT NULL)").run();
    for (const message of batch.messages) {
      await env.DB.prepare("INSERT INTO queue_seen (body) VALUES (?)")
        .bind(JSON.stringify(message.body))
        .run();
      message.ack();
    }
  },
} satisfies ExportedHandler<Env>;
