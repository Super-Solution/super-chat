# Visual regression baselines

`visual.spec.ts` screenshots the playground's card renderers, the run page (empty, and after a scripted turn
that draws a table card) and the memory panel, in four projects: `desktop-light`, `desktop-dark`,
`mobile-light`, `mobile-dark`. The baselines are the PNGs in `__screenshots__/`.

```sh
pnpm test:visual          # compare with the baselines (starts the playground on port 3317)
pnpm test:visual:update   # rewrite them
```

It is not part of `pnpm verify`: it needs Chromium and a dev server, and takes a few minutes on a cold Next build.

## When a screenshot differs

Playwright writes the actual image, the baseline and a diff to `test-results/`. If the change is intended (you
restyled something on purpose), run `pnpm test:visual:update`, look at the changed PNGs in the diff of your
commit, and commit them with the change that caused them. If it is not intended, it is a regression.

## Platforms

Font rasterising differs between operating systems, so each platform has its own baselines: Playwright puts it
in the file name (`cards-table-desktop-light-win32.png`, `…-linux.png`, `…-darwin.png`). A platform with no
baselines yet fails every test with "A snapshot doesn't exist"; run `pnpm test:visual:update` once on that
platform and commit the new files. Only the platform you changed needs updating when its own pixels moved, but a
style change moves all of them: update each platform you have baselines for, or delete the stale ones and say so
in the pull request.

## What keeps it deterministic

Set in `playwright.visual.config.ts` and the `beforeEach` of the spec:

- web fonts from Google are blocked, so every run uses the same system fallback;
- Playwright freezes CSS animations and transitions, `prefers-reduced-motion` is on, the caret is hidden;
- the clock is fixed (`2026-06-01T09:30:00Z`), with time zone `UTC` and locale `en-US`;
- the memory store is seeded with three facts, and storage is cleared before each test;
- replies come from the playground's scripted demo transport, never a model;
- one device pixel per CSS pixel, and the Next dev indicator is hidden (`screenshot.css`);
- a small tolerance (`maxDiffPixelRatio: 0.002`) absorbs anti-aliasing, not a moved or recoloured element.

A new screenshot that is not stable on two consecutive runs needs one of these extended (or a `mask` over the
part that changes), not a bigger tolerance.
