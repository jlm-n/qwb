# Build the documentation site

The VitePress site lives in [docs/site](site/index.md). The guides use Markdown and live in `docs/site/guides/`.

With Node.js and pnpm installed, run these commands from the repository root.

```sh
pnpm --dir docs/site install --frozen-lockfile
pnpm --dir docs/site dev
```

The documentation server uses `http://localhost:5173` by default. If QWB is already using that port, run `pnpm --dir docs/site dev --port 4174`.

Build and preview the static site.

```sh
pnpm --dir docs/site build
pnpm --dir docs/site preview
```

The output is in `docs/site/.vitepress/dist/`. To host the site under a path such as `/qwb/`, pass the prefix when you build and preview.

```sh
QWB_DOCS_BASE=/qwb/ pnpm --dir docs/site build
QWB_DOCS_BASE=/qwb/ pnpm --dir docs/site preview
```

The static site runs independently of the QWB server. Its screenshots show the QWB interface populated with fictional data.
