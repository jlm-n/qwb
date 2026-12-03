# Vite & NextUI Template

This is a template for creating applications using Vite and NextUI (v2).

[Try it on CodeSandbox](https://githubbox.com/nextui-org/vite-template)

## Technologies Used

- [Vite](https://vitejs.dev/guide/)
- [NextUI](https://nextui.org)
- [Tailwind CSS](https://tailwindcss.com)
- [Tailwind Variants](https://tailwind-variants.org)
- [TypeScript](https://www.typescriptlang.org)
- [Framer Motion](https://www.framer.com/motion)

## How to Use

To clone the project, run the following command:

```bash
git clone https://github.com/nextui-org/vite-template.git
```

### Install dependencies

Use the Node.js version pinned in `.node-version`.

You can use one of them `npm`, `yarn`, `pnpm`, `bun`, Example using `npm`:

```bash
npm install
```

### Run the development server

```bash
npm run dev
```

### Run the dev proxy

Copy the sample to `tools/.env` and set `QBITTORRENT_INSTANCE_URL` to the qBittorrent WebUI base URL. Set `QBITTORRENT_API_TOKEN` to the API key from qBittorrent's WebUI settings (qBittorrent 5.2.0 or later).

```bash
cp tools/.env.sample tools/.env
```

After editing `tools/.env`, start the proxy.

```bash
pnpm proxy
```

Open `http://127.0.0.1:5173` and leave the app's server base URL blank so its API requests go through the proxy.

### Setup pnpm (optional)

Use the pnpm version pinned in `package.json` and run:

```bash
pnpm install
```

## License

Licensed under the [MIT license](https://github.com/nextui-org/vite-template/blob/main/LICENSE).
