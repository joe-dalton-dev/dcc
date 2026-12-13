# Crawler Tools

Free table tools for game night, built spec-first by a team of AI agents and secured on Cloudflare's free tier.

- **Crawler intake** (the builder): turn yourself into a crawler, by personality questions or real-world measures, then print a sheet or copy a party code.
- **Party tracker**: run the party at the table. Health slots, damage with the working shown, rests, Dying, and attack, spell, skill and stat rolls. Start a live party and every phone at the table sees the same crawlers.

This is a fan-made tool. It ships the game's mechanics, written in our own words, and none of its characters, items or monsters.

![The party tracker's Roll tab: an attack chosen from the sheet, the d20 and total, and the degree buttons](src/site/tour/img/tracker-roll.png)

## Try it

- The site: [https://dcc.joedalton.us/](https://dcc.joedalton.us/), for the group, behind sign-in. The public demo is retired; an explanation page comes later.
- The guided tour: [https://dcc.joedalton.us/tour/](https://dcc.joedalton.us/tour/) (after sign-in). Eight steps, about five minutes, from an empty sheet to a live combat round on two devices.

| Build a crawler                                                                               | Play live on a phone                                                                           |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| ![The builder's life path stage, with the live sheet](src/site/tour/img/builder-lifepath.png) | ![A player's phone in a live party, with This is me buttons](src/site/tour/img/party-join.png) |

## How it's built

- One codebase, one Cloudflare Worker. The pages are static files under a strict Content Security Policy; the Worker adds the security headers and serves the party API.
- Each live party is one Durable Object holding the game state in SQLite. Every device talks to it over a WebSocket. The server rolls the dice and recomputes every number with the same rules modules the pages use, so a client can't fake a roll.
- The rules (character creation, damage, rests, rolls and degrees) live in plain JavaScript modules shared by the builder, the tracker and the server, at 95% test coverage.
- The work runs spec-first: every requirement in [docs/SPEC.md](docs/SPEC.md) has acceptance criteria, tests are written from the spec by a different agent from the one writing the code, and slices that carry risk get an independent review before they merge.

The full story, with the agent roles, the threat model and the test evidence, is in [docs/SHOWCASE.md](docs/SHOWCASE.md). The architecture is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Security

- A strict Content Security Policy with Trusted Types: no inline script or style, nothing loaded from another origin.
- Party links carry their secret in the URL fragment, so it never reaches a server log. The page trades it once for a signed `__Host-` cookie and clears it from the address bar. Secrets are stored only as hashes.
- An exact Origin check on every state-changing request and WebSocket upgrade, and no CORS headers.
- Every message is validated with zod, and every op is checked against the sender's role on the server.
- Usage caps per party and per site, so a busy day shows a "back tomorrow" page instead of a bill.

The threat and control table is in [docs/SHOWCASE.md](docs/SHOWCASE.md#threat-model).

## Tests

Every pull request runs the full pipeline in [.github/workflows/ci.yml](.github/workflows/ci.yml). A failure at any step stops everything after it:

1. Lint, formatting and a content denylist check that keeps the game's names out.
2. Unit tests with enforced coverage.
3. Build.
4. Integration tests in Cloudflare's local Workers runtime.
5. Browser and accessibility checks with Playwright and axe-core, at phone and laptop widths, light and dark, under the real security headers, plus a two-device live party run.
6. CodeQL, dependency audits and a response-header scan.

Run it locally:

```sh
npx npm@11 ci && (cd vendor && npm ci) && pip install -r requirements-dev.txt
npm run lint
bash scripts/test.sh
```

## Licence

MIT. See [LICENSE](LICENSE).
