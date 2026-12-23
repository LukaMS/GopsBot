# The relay for online matches

A Cloudflare Worker with one Durable Object per room. It numbers the two players' messages, keeps them so that a player who drops out can catch up, and passes them on. It knows none of the game's rules: the browsers check each other's moves.

**What it keeps:** each room's messages (names, rules, sealed and opened bids) and two random seat tokens. A room is deleted once nobody has used it for a day.

Without a relay address the app doesn't offer matches with a friend, and everything else works.

## Run it on your computer

From the repository's root:

```powershell
npm ci --prefix relay
npm run dev --prefix relay                    # http://127.0.0.1:8788
npm test --prefix relay                       # in Cloudflare's local runtime
$env:VITE_RELAY_URL = 'http://127.0.0.1:8788' # then `npm run dev` as usual
```

## Put it online

It fits Cloudflare's free plan (checked in December 2026): 100,000 requests a day, and going over a limit makes requests fail until the next day instead of costing money.

1. Make a free account at https://dash.cloudflare.com/sign-up.
2. In `relay/`, run `npm ci`, then `npx wrangler login`, and allow access in the browser window that opens.
3. Run `npm run deploy`. The first time it asks for a `workers.dev` name. It prints the relay's address, like `https://gops-relay.<your-name>.workers.dev`; opening it should say "The GOPS relay is running."
4. On GitHub, under Settings → Secrets and variables → Actions → Variables, set the repository variable `VITE_RELAY_URL` to that address.
5. Publish the site again: re-run the latest "Quality and GitHub Pages" run on `main`, or push anything.
6. Create a room under "Play a friend", open its link on a second device, and play a match.

Deploy again only when `relay/` changes. If the site moves to another address, change `ALLOWED_ORIGINS` in `wrangler.jsonc` first.
