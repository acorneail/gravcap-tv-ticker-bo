# GravCap TV ticker back office

Back-office app for GravCap Brewing TV tickers, built as a Cloudflare Worker with D1 and a vanilla front end. Keep secrets in `.dev.vars` or Wrangler secrets, not in the repo.

## Tech

Cloudflare Workers, D1, and static assets in `public/`. Copy `.dev.vars.example` to `.dev.vars` if present, then `npm install` and `npm run dev`. See `SETUP.md`.

Built with Grok Bot.
