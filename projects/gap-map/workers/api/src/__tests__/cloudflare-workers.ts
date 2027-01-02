/** "cloudflare:workers" for the tests, which run in Node (vitest.config.ts). */
export class WorkerEntrypoint<Env> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
