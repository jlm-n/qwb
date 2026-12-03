# QWB repository guide

QWB is a browser-based frontend for qBittorrent's Web API. It uses React 18, strict TypeScript, Vite, React Router, HeroUI, Tailwind CSS, and Tabler icons. Use `package.json`, `vite.config.ts`, and `src/main.tsx` as the references for the active stack. The README and `next.config.js` are template leftovers.

## Development and verification

- Use the pnpm version declared in `package.json` and the Node version in `.node-version`, which the GitHub workflows also use.
- `pnpm install` installs dependencies. `pnpm dev` starts Vite, and `pnpm preview` serves a production build locally.
- `pnpm build` runs TypeScript and generates the static site in `dist/`. Keep Vite's relative asset base and hash routes compatible with hosting under a subpath. The Pages and release workflows both package `dist/`.
- `pnpm lint` runs Biome with warnings treated as errors. For a scoped check, use `pnpm exec biome lint --error-on-warnings <files>`. Format edited files with `pnpm exec biome format --write <files>`.
- `pnpm proxy` starts the optional development proxy in `tools/dev-proxy.js`. Check its hard-coded upstream before running it. An empty Server URL in App Settings sends API requests to the frontend's origin.
- `pnpm test` runs the colocated Vitest tests in jsdom. For UI or API changes, also verify the affected flow in the browser with a configured qBittorrent instance.

## Where changes belong

| Area | Entry points and responsibilities |
| --- | --- |
| App shell | `src/main.tsx` mounts the app under `HashRouter`. `src/App.tsx` defines `/` and `/login`. `src/provider.tsx` wraps the routes with settings, HeroUI, and the theme class. |
| Main screen | `src/pages/index.tsx` owns the live torrent table, selection, refresh, and resizable details panel. The files under `src/components/torrentTable/` supply the toolbar, pagination, column definitions, and cell renderers. |
| Torrent actions and details | `src/components/torrentContextMenu/` holds row and bulk actions and their dialogs. `src/components/torrentDetails/` holds the General, Trackers, Peers, and Content tabs. `src/components/TorrentAddModal.tsx` handles adding files and magnet links. |
| API and models | `src/api/` holds endpoint-specific React hooks. `src/types/` holds shared qBittorrent payloads and UI types. `src/pages/login.tsx` handles sign-in. |
| Settings | `src/contexts/SettingsProvider.tsx` exposes browser preferences via `useSettings()`. `src/components/settingsForm/` contains the app settings and qBittorrent preferences forms. |

## Coding conventions

- Follow `biome.json` for TypeScript and JSX. Use tabs (width 4), single quotes in TypeScript, semicolons only where required, ES5 trailing commas, and a 140-column line width. Keep imports organized and use `import type` for type-only dependencies.
- Prefer named exports, PascalCase component names and files, `useX` names for hooks, and `const` for bindings that stay fixed. Type props and API payloads explicitly where inference is insufficient. Narrow uncertain values and avoid `any`.
- Use the `@/` alias for imports across `src/` and relative imports with file extensions for nearby modules in the same feature. Put UI components in `.tsx` and pure helpers and shared types in `.ts`. Keep component state local unless it already belongs to the page or settings context.
- Reuse HeroUI controls and Tailwind utility classes, including semantic theme classes such as `bg-background` and `text-foreground`. Use Tabler icons, preserve accessible labels and keyboard behavior, and follow existing memoized cell patterns for frequently rendered table content.

## Data flow and change patterns

- **Web API.** Follow the neighboring hook's typed `[request, isLoading, error]` pattern and clear the loading state in `finally`. Build URLs with `useServerBaseUrl()` and `/api/v2`, include session cookies with `credentials: 'include'`, and match the endpoint's HTTP method and payload. Most form requests use `URLSearchParams`, while `useAddTorrents` uses `FormData`. Bulk torrent endpoints that accept `hashes` use pipe-delimited torrent hashes. Preserve qBittorrent's field names and units in API payloads.
- **Incremental sync.** `useGetIncrementalMaindata()` starts with `rid = 0` and uses the returned `rid` for the next request. `useQBittorrentMaindata()` merges partial updates into a hash-keyed map, applies torrent removals, and derives normalized fields and filter totals. Preserve fields omitted from a delta and keep derived values in sync with the merged record. Keep timer cleanup and the app's manual and automatic refresh controls intact.
- **Torrent table.** Keep filtering, sorting, and pagination in `sortAndFilterTorrents.ts` in that order. When adding a column, update `torrentColumns.ts` and `cells/renderCells.tsx`, and check `ColumnOption`, sorting, and `useVisibleColumns` as needed. Use torrent hashes as row keys and preserve HeroUI's `Selection` contract, which supports both a set of keys and `'all'`.
- **Details polling.** Details receive a torrent hash only when exactly one torrent is selected. Guard requests when the hash is absent, use the relevant refresh rate from `useSettings()`, and clean up timers when the selection or active panel changes. The tabs unmount inactive panels.
- **App settings.** Add shared browser preferences through `SettingsContext`, `SettingsProvider`, and `useSettings()`. Use `usePersistentState` for JSON-backed local storage and keep existing keys and value formats compatible. `useVisibleColumns` serializes sets as arrays and preserves `'all'`.
- **Server preferences.** Wire fields through the relevant settings section, `QBittorrentPreferences.ts`, and `assembleQBittorrentPreferences.ts`. Keep form field names aligned with qBittorrent and convert form strings and checkbox presence to the expected types before passing the payload to `useSetPreferences`.
