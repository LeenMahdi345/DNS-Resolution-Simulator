# DNS Resolution Simulator

An educational, browser-based simulation of how DNS resolution works internally. This is **not** a real DNS client — it does not perform actual network lookups. Instead, it walks through a small fake DNS hierarchy (Root → TLD → Authoritative) entirely in-browser, so you can see each step of a resolution, how CNAME chains are followed, how TTL caching works, and what a `dig +trace` looks like.

## Purpose

DNS resolution is normally invisible — a browser or OS resolver does it in milliseconds behind the scenes. This simulator makes every step visible and interactive, for learning how the Root → TLD → Authoritative referral chain works, how CNAME records redirect a query, and how caching avoids repeating the same walk.

## Features

- **Mini DNS hierarchy**: a Root zone, a `.com` TLD zone, and one or more authoritative zones (e.g. `example.com`), each modeled as plain JavaScript objects.
- **Record type support**: A, NS, MX, CNAME, and TXT records.
- **Step-by-step resolution**: every lookup walks Root → TLD → Authoritative, and each hop is displayed as its own step.
- **CNAME chain resolution**: automatically follows CNAME redirects to a final answer, with loop detection so a misconfigured chain can't hang the simulator.
- **TTL cache with live countdown**: successful answers are cached with their record's TTL; repeated lookups return the cached result until it expires, and the cache table counts down TTL remaining in real time.
- **Simulated `dig +trace` output**: a visual, card-based "journey" view (Root → TLD → Authoritative → Final Answer) generated dynamically from the actual resolution steps — nothing hardcoded.
- **Admin Panel**: add or delete DNS records and register new zones directly in the browser, with changes persisted to `localStorage` so they survive a page reload.

## Technologies used

- HTML5
- CSS3
- Vanilla JavaScript (no frameworks, no build step, no dependencies)

## How to run locally

No installation or build step is required — this is a static site.

1. Clone the repository:
   ```
   git clone https://github.com/LeenMahdi345/DNS-Resolution-Simulator.git
   ```
2. Open `index.html` directly in a browser, **or** serve the folder with any static file server, for example:
   ```
   npx serve .
   ```
   or
   ```
   python -m http.server
   ```
3. Use the **Resolver** tab to look up a domain (e.g. `www.example.com`, type `A`) and watch the resolution steps, final answer, and simulated trace. Use the **Admin Panel** tab to add, edit, or delete zones and records.
