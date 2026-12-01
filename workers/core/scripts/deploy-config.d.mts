/** Types of `deploy-config.mjs`, for the tests. */

/** A wrangler configuration, as far as the deploy step touches it. */
export interface WranglerConfig {
  $schema?: string;
  name: string;
  vars: Record<string, string>;
  keep_vars?: boolean;
  routes?: { pattern: string; custom_domain: boolean }[];
  d1_databases: {
    binding: string;
    database_name: string;
    database_id: string;
    migrations_dir?: string;
  }[];
  kv_namespaces: { binding: string; id?: string }[];
  r2_buckets: { binding: string; bucket_name: string }[];
  queues: {
    producers: { binding: string; queue: string }[];
    consumers: { queue: string; dead_letter_queue?: string; max_retries?: number }[];
  };
  // oxlint-disable-next-line typescript/no-explicit-any
  [key: string]: any;
}

export const BUILD_VARIABLES: Record<string, string>;
export class DeployConfigError extends Error {}
export function parseJsonc(text: string): WranglerConfig;
export function deploymentConfig(
  generic: WranglerConfig,
  variables: Record<string, string | undefined>,
): WranglerConfig;
