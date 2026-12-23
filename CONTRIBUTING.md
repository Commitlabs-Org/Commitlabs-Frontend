# Contributing to CommitLabs

First off, thank you for considering contributing to CommitLabs! It's people like you that make this tool great.

Before diving into the code, please read through our [Developer Guide](./DEVELOPER_GUIDE.md) for comprehensive instructions on local setup, coding standards, and system architecture.

## Branching

1. Fork the repository and clone it locally.
2. Ensure your fork is synced with the upstream `master` branch.
3. Create a feature branch off of `master` using standard prefixes: `feat/<description>`, `fix/<description>`, `docs/<description>`, or `test/<description>`.

## Editor Configuration

This repository ships an [`.editorconfig`](./.editorconfig) at the root to keep whitespace, charset, and line endings consistent across editors. Most editors support it natively or via a plugin. It enforces UTF-8, LF line endings, 2-space indentation, a final newline, and trailing-whitespace trimming (Markdown excepted, so hard line breaks are preserved). These rules are aligned with the ESLint config to avoid formatting-only diffs.

## Toolchain

This project specifies its toolchain so contributors and CI run a consistent environment:

- **Node.js**: version `20` (see [`.nvmrc`](./.nvmrc); run `nvm use` to switch). The `engines` field in `package.json` enforces `>=20 <21`.
- **Package manager**: npm, using the committed `package-lock.json`.

`engine-strict=true` is set in `.npmrc`, so installs fail fast on an unsupported Node version rather than producing subtle errors later.

## Pull Request Flow

1. Commit your changes logically and with clear, descriptive commit messages.
2. Push your feature branch to your fork.
3. Open a Pull Request (PR) against the `master` branch of the upstream repository.
4. Provide a clear PR description explaining the context, what was changed, and how to verify it.
5. Wait for a review from the maintainers and address any feedback promptly.

## Test and Coverage Expectations

- All new features and bug fixes must be accompanied by appropriate tests (Vitest).
- We require a **minimum of 95% test coverage** on any new or changed logic.
- Before opening your PR, run tests and check coverage locally using `npm run test:coverage` (or `pnpm test:coverage`), and run build/script checks with `npm run test:scripts` and `npm run test:size`.
- The build, tests, and linters must pass in CI before the PR can be merged.

### End-to-End Tests (Playwright)

Browser end-to-end tests live under `e2e/` and run against a production build using Chromium. The default `chromium` project runs in demo mode (`NEXT_PUBLIC_ESCROW_CONTRACT_ID` unset):

1. Install the Chromium browser binary once: `npx playwright install chromium`
2. Run the suite: `npm run e2e` (this builds and starts the app automatically via `playwright.config.ts`).

The `chromium-onchain` project runs the on-chain flow specs against a build configured with a fake contract ID. Soroban RPC, Horizon, and Freighter are mocked by the specs; no testnet account or wallet extension is needed:

```sh
npm run e2e -- --project=chromium-onchain
```

### Accessibility Testing (`vitest-axe`)

Every route and shared layout component must have a co-located `*.a11y.test.tsx` suite using the shared helper in [`src/test/axe.ts`](./src/test/axe.ts):

```tsx
import { render } from '@testing-library/react';
import { axe } from '@/test/axe';

it('has no axe violations', async () => {
  const { container } = render(
    <main id="main-content">
      <MyPage />
    </main>,
  );
  expect(await axe(container)).toHaveNoViolations();
});
```

- `src/test/axe.ts` registers the `toHaveNoViolations` matcher and disables only `color-contrast` because jsdom cannot compute rendered styles or canvas pixel contrast (contrast is audited in real browsers via Lighthouse CI).
- Route tests should wrap page components in `<main id="main-content">` (matching `RootLayout`) so landmark rules are evaluated accurately and nested `<main>` elements are caught.
- `RootLayout` provides a visible-on-focus skip link targeting `#main-content`; keep it as the first focusable element in `<body>`.

## Frontend Performance Budgets

The production build is checked against gzip-compressed first-load JavaScript budgets for `/`, `/create`, and `/dashboard`. The baseline comes from the Next.js build output: 96.2 kB, 100 kB, and 99.8 kB, respectively. The exact byte baselines and limits (10% headroom) are recorded in [`performance-budgets.json`](./performance-budgets.json); `/` has its own lower limit. The check also fails if the Freighter API implementation appears in the `/` first-load chunks.

After building, run `npm run size`; run `npm run test:size` to test the manifest parser and budget failure cases. To inspect bundle contents, run `npm run analyze` (which enables the analyzer only for that build).

Lighthouse CI checks `/`, `/create`, and `/dashboard` using three mobile runs and median assertions for performance, LCP, CLS, and TBT. Run it locally after building with `npx lhci autorun`. To intentionally update the budgets, rebuild and compare the route first-load values, confirm that Freighter remains out of `/` first-load JavaScript, then update the corresponding baseline and 10%-headroom maximum in `performance-budgets.json` in the same change.

## 96-Hour Timeframe Convention

To keep the momentum of the project moving, we enforce a **96-hour timeframe convention**:

- Once an issue is assigned to you, you are expected to submit a draft or open a PR within 96 hours.
- If you receive feedback on your PR, please address it within 96 hours.
- If there is no activity or communication within this window, the issue may be reassigned to another contributor.
