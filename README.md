# nowdothis

A minimalist "now do this" PWA: https://hnasar.github.io/nowdothis/

## Tests

```sh
npm ci
npx playwright install chromium
npm test
```

`npm run test:worker` runs the Worker unit tests with Node's test runner. `npm run test:web` runs the Playwright browser tests against a local static server. CI runs both on pushes and pull requests. On `main`, after tests pass:

- GitHub Pages deploys the static site.
- The Cloudflare Worker deploys automatically when repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are configured.
