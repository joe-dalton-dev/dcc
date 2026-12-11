// The Usage Durable Object (spec F "Interfaces"; one instance named `usage`). F3 binds it so the migration and the
// class exist from the first deploy; its counting and the busy flag (F4-AC9, AC10) arrive in F4. Until then it holds
// nothing and answers every request 404.
export class Usage {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  fetch() {
    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
